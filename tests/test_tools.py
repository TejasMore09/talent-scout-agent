"""The Adzuna tool against a mocked HTTP transport: no network, no real keys."""

import asyncio
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from scout import tools
from scout.config import Settings
from scout.tools import compact_posting, search_jobs_impl
from tests.fakes import fake_posting


def adzuna_result(index: int, **overrides: Any) -> dict[str, Any]:
    raw = {
        "id": index, "title": "Data Analyst", "company": {"display_name": f"Co {index}"},
        "location": {"display_name": "Bangalore"}, "created": "2026-12-10T09:00:00Z",
        "description": "SQL", "salary_min": 500000, "salary_max": 700000,
        "salary_is_predicted": "0", "redirect_url": f"https://adzuna.in/{index}",
    }
    raw.update(overrides)
    return raw


async def no_sleep(_: float) -> None:
    return None


@pytest.fixture(autouse=True)
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(_env_file=None, adzuna_app_id="test-id", adzuna_app_key="test-key")
    monkeypatch.setattr(tools, "get_settings", lambda: settings)
    tools.clear_cache()


def run_search(handler: Callable[[httpx.Request], httpx.Response], **kwargs: Any) -> dict[str, Any]:
    async def go() -> dict[str, Any]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            args = {"what": "data analyst", "where": "Bangalore", "country": "in", **kwargs}
            return await search_jobs_impl(client=client, sleep=no_sleep, **args)

    return asyncio.run(go())


def test_compact_posting_flattens_and_reads_predicted_flag() -> None:
    posting = compact_posting(adzuna_result(7, salary_is_predicted=1))
    assert posting["id"] == "7"
    assert posting["company"] == "Co 7"
    assert posting["salary_is_predicted"] is True
    assert compact_posting(adzuna_result(1, salary_is_predicted="0"))["salary_is_predicted"] is False


def test_compact_posting_handles_missing_fields() -> None:
    posting = compact_posting({"id": 3, "title": "X"})
    assert posting["company"] is None
    assert posting["salary_min"] is None
    assert posting["salary_is_predicted"] is False
    assert posting["url"] == ""


def test_retries_after_rate_limit_then_succeeds() -> None:
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429)
        return httpx.Response(200, json={"count": 1, "results": [adzuna_result(1)]})

    result = run_search(handler)
    assert result["ok"] is True
    assert calls["n"] == 2
    assert len(result["postings"]) == 1


def test_server_errors_return_error_dict_without_raising() -> None:
    result = run_search(lambda request: httpx.Response(500))
    assert result["ok"] is False
    assert "after 3 attempts" in result["errors"][0]


def test_timeout_returns_error_dict() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    result = run_search(handler)
    assert result["ok"] is False
    assert "timeout" in result["errors"][0]


def test_unsupported_country_is_rejected_before_any_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request should be made")

    result = run_search(handler, country="ke")
    assert result["ok"] is False
    assert "does not cover country 'ke'" in result["errors"][0]


def test_concurrent_pages_are_merged_and_deduped() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        page = int(request.url.path.rsplit("/", 1)[-1])
        results = [adzuna_result(page * 10 + i) for i in range(2)] + [adzuna_result(999)]  # 999 on every page
        return httpx.Response(200, json={"count": 250, "results": results})

    result = run_search(handler, pages=3)
    assert result["pages_fetched"] == 3
    assert len(result["postings"]) == 7  # 2 unique per page + one shared id
    assert result["total_available"] == 250


def test_cache_skips_repeat_requests() -> None:
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json={"count": 1, "results": [adzuna_result(1)]})

    run_search(handler)
    run_search(handler)
    assert calls["n"] == 1


def test_fake_posting_matches_compact_shape() -> None:
    assert set(fake_posting(1)) == set(compact_posting(adzuna_result(1)))


def test_disk_cache_survives_a_new_process_and_never_stores_the_key(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    settings = Settings(_env_file=None, adzuna_app_id="test-id", adzuna_app_key="secret-key-123",
                        adzuna_cache_dir=str(tmp_path))
    monkeypatch.setattr(tools, "get_settings", lambda: settings)
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, json={"count": 1, "results": [adzuna_result(1)]})

    first = run_search(handler)
    tools.clear_cache()                      # a new process: the in-memory cache is empty
    second = run_search(handler)
    assert calls["n"] == 1 and second["postings"] == first["postings"]
    files = list(tmp_path.iterdir())
    assert len(files) == 1 and files[0].suffix == ".json"
    text = files[0].read_text(encoding="utf-8")
    assert "secret-key-123" not in text and "test-id" not in text


def test_failed_pages_are_not_cached_on_disk(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    settings = Settings(_env_file=None, adzuna_app_id="test-id", adzuna_app_key="k", adzuna_cache_dir=str(tmp_path))
    monkeypatch.setattr(tools, "get_settings", lambda: settings)
    run_search(lambda request: httpx.Response(401, json={}))
    assert list(tmp_path.iterdir()) == []


def test_unreadable_disk_cache_falls_back_to_the_api(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    settings = Settings(_env_file=None, adzuna_app_id="test-id", adzuna_app_key="k", adzuna_cache_dir=str(tmp_path))
    monkeypatch.setattr(tools, "get_settings", lambda: settings)
    handler = lambda request: httpx.Response(200, json={"count": 1, "results": [adzuna_result(1)]})  # noqa: E731
    run_search(handler)
    tools.clear_cache()
    next(tmp_path.iterdir()).write_text("{not json", encoding="utf-8")
    assert len(run_search(handler)["postings"]) == 1
