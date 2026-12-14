"""The jobs tool: Adzuna search exposed as a LangChain @tool.

Design rules:
- Never raise. Every failure becomes an error string in the returned dict, so the
  graph keeps going and the brief's run notes can say what went wrong.
- Fetch several result pages concurrently (asyncio.gather) within the page cap.
- Cache successful pages in-process for 1 hour (same query, same day -> same answer), and on disk
  too when ADZUNA_CACHE_DIR is set (the eval set uses it so reruns are cheap).
- Only individual postings are used; Adzuna's salary histogram/history endpoints never are.
"""

import asyncio
import hashlib
import json
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import date
from pathlib import Path
from typing import Annotated, Any

import httpx
from langchain_core.tools import tool
from langgraph.prebuilt import InjectedState

from scout.config import get_settings
from scout.state import SearchPlan

logger = logging.getLogger("scout.tools")

ADZUNA_URL = "https://api.adzuna.com/v1/api/jobs/{country}/search/{page}"
RESULTS_PER_PAGE = 50
REQUEST_TIMEOUT_S = 10.0
MAX_ATTEMPTS = 3                 # 1 try + 2 retries
BACKOFF_S = (1.0, 2.0)           # wait before retry 1 and retry 2
RETRYABLE_STATUS = {429, 500, 502, 503, 504}

Sleep = Callable[[float], Awaitable[None]]

# (what, where, country, max_days_old, page, date) -> (expires_at, page_result)
_CACHE: dict[tuple[Any, ...], tuple[float, dict[str, Any]]] = {}


def clear_cache() -> None:
    """Forget every in-process cached page (used by tests). The disk cache is a folder you can delete."""
    _CACHE.clear()


def disk_cache_path(key: tuple[Any, ...]) -> Path | None:
    """Where a page lives in the disk cache, or None if the disk cache is off."""
    folder = get_settings().adzuna_cache_dir
    if not folder or folder.strip().lower() == "none":
        return None
    digest = hashlib.sha256(json.dumps(key).encode("utf-8")).hexdigest()[:32]
    return Path(folder) / f"{digest}.json"


def read_disk_cache(key: tuple[Any, ...]) -> dict[str, Any] | None:
    path = disk_cache_path(key)
    if path is None or not path.is_file():
        return None
    try:
        result: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("adzuna_disk_cache_unreadable path=%s error=%s", path.name, type(exc).__name__)
        return None
    return result


def write_disk_cache(key: tuple[Any, ...], result: dict[str, Any]) -> None:
    """Save a successful page (written to a temp file, then renamed, so readers never see half a file)."""
    path = disk_cache_path(key)
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(result), encoding="utf-8")
        temp.replace(path)
    except OSError as exc:
        logger.warning("adzuna_disk_cache_write_failed path=%s error=%s", path.name, type(exc).__name__)


def compact_posting(raw: dict[str, Any]) -> dict[str, Any]:
    """Flatten one Adzuna result into the fields we use (keeps tokens and memory low)."""
    company = raw.get("company") or {}
    location = raw.get("location") or {}
    return {
        "id": str(raw.get("id", "")),
        "title": raw.get("title") or "",
        "company": company.get("display_name"),
        "location": location.get("display_name"),
        "created": raw.get("created"),
        "description": raw.get("description") or "",
        "salary_min": raw.get("salary_min"),
        "salary_max": raw.get("salary_max"),
        # Adzuna sends 0/1 (sometimes as strings). 1 means the salary is Adzuna's estimate.
        "salary_is_predicted": str(raw.get("salary_is_predicted", "0")) == "1",
        "contract_time": raw.get("contract_time"),
        "url": raw.get("redirect_url") or "",
    }


async def fetch_adzuna_page(
    client: httpx.AsyncClient,
    country: str,
    page: int,
    params: dict[str, Any],
    sleep: Sleep = asyncio.sleep,
) -> dict[str, Any]:
    """GET one results page with retry + backoff. Returns {"ok": True, ...} or {"ok": False, "error"}."""
    url = ADZUNA_URL.format(country=country, page=page)
    last_error = "unknown error"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            response = await client.get(url, params=params, timeout=REQUEST_TIMEOUT_S)
        except httpx.TimeoutException:
            last_error = f"timeout after {REQUEST_TIMEOUT_S:.0f}s"
        except httpx.TransportError as exc:
            last_error = f"connection error ({type(exc).__name__})"
        else:
            if response.status_code == 200:
                body = response.json()
                return {
                    "ok": True,
                    "total_available": int(body.get("count", 0)),
                    "postings": [compact_posting(r) for r in body.get("results", [])],
                }
            if response.status_code not in RETRYABLE_STATUS:
                return {"ok": False, "error": f"Adzuna HTTP {response.status_code} on page {page}"}
            last_error = f"Adzuna HTTP {response.status_code}"
        if attempt < MAX_ATTEMPTS:
            logger.info("adzuna_retry page=%d attempt=%d reason=%s", page, attempt, last_error)
            await sleep(BACKOFF_S[attempt - 1])
    return {"ok": False, "error": f"{last_error} on page {page} after {MAX_ATTEMPTS} attempts"}


async def search_jobs_impl(
    what: str,
    where: str,
    country: str,
    max_days_old: int = 30,
    pages: int = 1,
    client: httpx.AsyncClient | None = None,
    sleep: Sleep = asyncio.sleep,
) -> dict[str, Any]:
    """Fetch `pages` result pages concurrently and merge them. Never raises.

    Returns {"ok", "total_available", "postings", "pages_fetched", "errors", "query"}.
    "query" echoes what was searched, so code can tell which titles were covered.
    """
    settings = get_settings()
    country = country.lower().strip()
    pages = max(1, min(pages, settings.max_pages_per_fetch))
    query = {"what": what, "where": where, "country": country, "max_days_old": max_days_old, "pages": pages}
    if country not in settings.adzuna_countries:
        supported = ", ".join(settings.adzuna_countries)
        return {**_failure(f"Adzuna does not cover country '{country}'. Supported: {supported}"), "query": query}
    if not settings.adzuna_app_id or settings.adzuna_app_key is None:
        return {**_failure("ADZUNA_APP_ID / ADZUNA_APP_KEY are not set"), "query": query}

    params = {
        "app_id": settings.adzuna_app_id,
        "app_key": settings.adzuna_app_key.get_secret_value(),
        "what": what,
        "where": where,
        "max_days_old": max_days_old,
        "results_per_page": RESULTS_PER_PAGE,
        "content-type": "application/json",
    }

    async def one_page(http: httpx.AsyncClient, page: int) -> dict[str, Any]:
        key = (what.lower(), where.lower(), country, max_days_old, page, date.today().isoformat())
        cached = _CACHE.get(key)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        result = read_disk_cache(key)
        if result is None:
            result = await fetch_adzuna_page(http, country, page, params, sleep)
            if result["ok"]:
                write_disk_cache(key, result)
        if result["ok"]:
            _CACHE[key] = (time.monotonic() + settings.adzuna_cache_ttl_seconds, result)
        return result

    if client is not None:
        results = await asyncio.gather(*(one_page(client, p) for p in range(1, pages + 1)))
    else:
        async with httpx.AsyncClient() as http:
            results = await asyncio.gather(*(one_page(http, p) for p in range(1, pages + 1)))

    return {**_merge_pages(results), "query": query}


def _merge_pages(results: list[dict[str, Any]]) -> dict[str, Any]:
    """Combine page results, dropping duplicate ids, and collect page errors."""
    postings: list[dict[str, Any]] = []
    seen: set[str] = set()
    errors: list[str] = []
    total_available = 0
    for result in results:
        if not result["ok"]:
            errors.append(result["error"])
            continue
        total_available = max(total_available, result["total_available"])
        for posting in result["postings"]:
            if posting["id"] not in seen:
                seen.add(posting["id"])
                postings.append(posting)
    return {
        "ok": bool(postings) or not errors,
        "total_available": total_available,
        "postings": postings,
        "pages_fetched": sum(1 for r in results if r["ok"]),
        "errors": errors,
    }


def _failure(message: str) -> dict[str, Any]:
    return {"ok": False, "total_available": 0, "postings": [], "pages_fetched": 0, "errors": [message]}


def summarise_result(result: dict[str, Any]) -> str:
    """The one line the model sees for a search (the postings themselves travel as the artifact)."""
    query = result["query"]
    where = query["where"] or "anywhere"
    line = (
        f"'{query['what']}' in {where} ({query['country']}): {len(result['postings'])} postings "
        f"from {result['pages_fetched']} page(s); {result['total_available']} available on Adzuna"
    )
    if result["errors"]:
        line += f". Errors: {'; '.join(result['errors'])}"
    return line


@tool(response_format="content_and_artifact")
async def search_jobs(
    what: str,
    plan: Annotated[SearchPlan, InjectedState("plan")],
    pages: int = 1,
) -> tuple[str, dict[str, Any]]:
    """Search real job postings on Adzuna for one job title.

    Args:
        what: one job title, e.g. "Data Analyst".
        pages: result pages to fetch (50 postings each, fetched concurrently). Capped by the server.

    Location, country and date range come from the search plan, not from you.
    Returns a one-line summary with how many postings were fetched and how many are available.
    """
    # `plan` is injected by ToolNode from the graph state and hidden from the model's tool schema,
    # so the model can choose titles and pages but cannot change where or how far back we search.
    result = await search_jobs_impl(what, plan.location, plan.country_code, plan.max_days_old, pages)
    return summarise_result(result), result
