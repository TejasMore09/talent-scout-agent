"""collect_postings: code merges one fetch attempt into the kept postings.

1. Read the postings from this attempt's tool results (ToolMessage artifacts).
2. Coverage guarantee: search any planned title the model skipped.
3. Dedupe (Adzuna id, then title + company + location).
4. Title pre-filter: drop postings whose title is clearly another job.
5. After retry 2 (wider location) is still short: search the whole country in the same retry,
   labelled as a proxy for the local market (country_fallback = True caps confidence at Low).
6. Log the attempt (fetch_log + run notes), including the pay-disclosure counts.

`state["postings"]` only ever holds KEPT postings, so route_enough counts kept, not raw fetched.
"""

import asyncio
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, RemoveMessage, ToolMessage
from langgraph.graph.message import REMOVE_ALL_MESSAGES
from pydantic import ValidationError

from scout import tools
from scout.analysis import (
    country_proxy_note,
    dedupe_postings,
    needs_broaden,
    needs_country_fallback,
    pay_disclosure_counts,
    pay_note,
    title_matches,
)
from scout.config import COUNTRY_NAMES, get_settings
from scout.log_utils import timed_node
from scout.state import AgentState, Posting, SearchPlan


def to_postings(raw_postings: list[dict[str, Any]]) -> tuple[list[Posting], int]:
    """Validate tool output into Posting models; count (and skip) malformed ones."""
    postings: list[Posting] = []
    skipped = 0
    for raw in raw_postings:
        try:
            postings.append(Posting.model_validate(raw))
        except ValidationError:
            skipped += 1
    return postings, skipped


def tool_results(messages: list[BaseMessage]) -> tuple[list[dict[str, Any]], list[str]]:
    """Search results (artifacts) from ToolMessages, plus the error text of tool calls that failed."""
    results: list[dict[str, Any]] = []
    failures: list[str] = []
    for message in messages:
        if not isinstance(message, ToolMessage):
            continue
        if isinstance(message.artifact, dict) and "postings" in message.artifact:
            results.append(message.artifact)
        else:  # e.g. the model sent bad arguments; ToolNode turned the exception into a message
            failures.append(f"tool call failed: {str(message.content)[:200]}")
    return results, failures


def model_calls(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """The searches the model asked for, for the fetch log."""
    return [
        {"what": call["args"].get("what"), "pages": call["args"].get("pages", 1)}
        for message in messages if isinstance(message, AIMessage)
        for call in message.tool_calls
    ]


def titles_tried(fetch_log: list[dict[str, Any]], current: list[str]) -> list[str]:
    """Every title searched in earlier attempts plus this one, in order, without repeats."""
    seen: dict[str, str] = {}
    for title in [*(t for entry in fetch_log for t in entry["titles"]), *current]:
        seen.setdefault(title.lower(), title)
    return list(seen.values())


def quoted(items: list[str]) -> str:
    return ", ".join(f"'{item}'" for item in items)


def merge_results(
    previous: list[Posting], results: list[dict[str, Any]], filter_titles: list[str]
) -> tuple[list[Posting], dict[str, int]]:
    """Add search results to the kept postings: validate, dedupe, title-filter. Returns (kept, counts)."""
    fetched, malformed = to_postings([p for r in results for p in r["postings"]])
    merged = dedupe_postings([*previous, *fetched])
    kept = [p for p in merged if title_matches(p.title, filter_titles)]
    counts = {
        "fetched": len(fetched),
        "malformed": malformed,
        "new_unique": len(merged) - len(previous),
        "dropped_by_title": len(merged) - len(kept),
        "kept": len(kept),
    }
    return kept, counts


def attempt_line(label: str, titles: int, counts: dict[str, int], first: bool) -> str:
    unique_text = f"{counts['new_unique']} unique" if first else f"{counts['new_unique']} new unique"
    kept_text = f"{counts['kept']} kept" if first else f"{counts['kept']} kept in total"
    line = f"{label}: {titles} title(s), {counts['fetched']} fetched → {unique_text} → {kept_text}"
    if counts["dropped_by_title"]:
        line += f" ({counts['dropped_by_title']} unrelated titles dropped)"
    return line


def log_entry(attempt: int, scope: str, titles: list[str], location: str, plan: SearchPlan,
              results: list[dict[str, Any]], counts: dict[str, int], errors: list[str],
              calls: list[dict[str, Any]], by_code: list[str]) -> dict[str, Any]:
    """One fetch_log entry. scope = "local" (the planned location) or "country" (country-wide fallback)."""
    return {
        "attempt": attempt,
        "scope": scope,
        "titles": titles,
        "location": location,
        "country": plan.country_code,
        "max_days_old": plan.max_days_old,
        "model_calls": calls,
        "fetched_by_code": by_code,
        "fetched": counts["fetched"],
        "new_unique": counts["new_unique"],
        "dropped_by_title": counts["dropped_by_title"],
        "kept": counts["kept"],
        "available": {r["query"]["what"]: r["total_available"] for r in results},
        "errors": errors,
    }


async def search_titles_by_code(titles: list[str], where: str, plan: SearchPlan) -> list[dict[str, Any]]:
    """Search each title (1 page) directly, concurrently: no model involved."""
    return list(await asyncio.gather(*(
        tools.search_jobs_impl(t, where, plan.country_code, plan.max_days_old, 1) for t in titles
    )))


@timed_node("collect_postings")
async def collect_postings(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    plan = state["plan"]
    attempt = state["fetch_attempt"]
    titles = state["search_titles"]
    if plan is None:
        return {"errors": ["collect_postings: no search plan"], "messages": [RemoveMessage(id=REMOVE_ALL_MESSAGES)]}
    results, failures = tool_results(state["messages"])
    notes: list[str] = []
    assumptions: list[str] = []

    # Coverage guarantee: every planned title is searched, even if the model skipped it or failed.
    searched = {r["query"]["what"].lower() for r in results}
    skipped = [t for t in titles if t.lower() not in searched]
    if skipped:
        results += await search_titles_by_code(skipped, plan.location, plan)
        notes.append(f"The model did not search {quoted(skipped)}; fetched by code")

    filter_titles = titles_tried(state["fetch_log"], titles)
    kept, counts = merge_results(state["postings"], results, filter_titles)
    line = attempt_line(f"Attempt {attempt}", len(titles), counts, first=attempt == 1)
    errors = [*(e for r in results for e in r["errors"]), *failures]
    entries = [log_entry(attempt, "local", titles, plan.location, plan, results, counts, errors,
                         model_calls(state["messages"]), skipped)]

    # Retry 2 widened the location and it is still not enough: also search the whole country,
    # within the same retry. The brief must say these postings are a proxy for the local market.
    country_fallback = False
    country_counts: dict[str, int] = {"malformed": 0}
    if needs_country_fallback(len(kept), attempt, settings.min_postings, plan.location):
        local_kept = len(kept)
        country_results = await search_titles_by_code(filter_titles, "", plan)
        kept, country_counts = merge_results(kept, country_results, filter_titles)
        country_name = COUNTRY_NAMES.get(plan.country_code, plan.country_code.upper())
        country_errors = [e for r in country_results for e in r["errors"]]
        entries.append(log_entry(attempt, "country", filter_titles, "", plan, country_results, country_counts,
                                 country_errors, [], filter_titles))
        errors += country_errors
        city = state["fetch_log"][0]["location"] if state["fetch_log"] else plan.location
        proxy = country_proxy_note(local_kept, city, plan.location, country_name)
        notes.insert(0, f"{line}; {local_kept} kept < {settings.min_postings} needed, searching all of {country_name}")
        line = attempt_line(f"Attempt {attempt}, {country_name}-wide (same retry)", len(filter_titles),
                            country_counts, first=False)
        notes.append(proxy)
        assumptions.append(f"{proxy}. Every insight's confidence is capped at Low.")
        country_fallback = True

    if needs_broaden(len(kept), attempt, settings.min_postings, settings.max_fetch_retries):
        line += f"; {len(kept)} kept < {settings.min_postings} needed, broadening"
    elif len(kept) < settings.min_postings:
        line += f"; {len(kept)} kept < {settings.min_postings} needed, no broadening left"
        assumptions.append(
            f"Only {len(kept)} relevant postings found (fewer than {settings.min_postings}); findings are less certain."
        )
    notes.insert(1 if country_fallback else 0, line)
    malformed = counts["malformed"] + country_counts["malformed"]
    if malformed:
        notes.append(f"Skipped {malformed} malformed postings")
    notes.append(pay_note(pay_disclosure_counts(kept)))

    update: dict[str, Any] = {
        "postings": kept,
        "fetch_log": entries,
        "fetch_errors": [f"fetch: {e}" for e in errors],
        "assumptions": assumptions,
        "run_notes": notes,
        # The tool conversation has been read; clear it so the checkpoint and the next attempt stay small.
        "messages": [RemoveMessage(id=REMOVE_ALL_MESSAGES)],
    }
    if country_fallback:
        update["country_fallback"] = True
    return update
