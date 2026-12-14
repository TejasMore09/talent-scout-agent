"""Edge cases end to end (fakes only): a large result set and Adzuna being down for the whole run."""

import asyncio
from typing import Any

import pytest

from scout import llm, tools
from scout.graph import build_graph, default_checkpointer
from scout.service import InMemoryRunStore, ScoutService
from scout.state import ClarityCheck, HiringRequest, SearchPlan
from tests.fakes import ScriptedLLM, fake_search, scripted_tool_llm


def service_with(monkeypatch: pytest.MonkeyPatch, plan: SearchPlan, search: Any) -> ScoutService:
    scripted = ScriptedLLM([ClarityCheck(is_clear=True)], plan, HiringRequest(role="Data Analyst", location="Pune"))
    monkeypatch.setattr(llm, "structured_call", scripted)
    monkeypatch.setattr(llm, "tool_call", scripted_tool_llm(more_pages={"Data Analyst": 6}))
    monkeypatch.setattr(tools, "search_jobs_impl", search)
    return ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())


def finish(service: ScoutService, text: str) -> dict[str, Any]:
    async def scenario() -> dict[str, Any]:
        record = await service.start_run(text)
        events = [e async for e in service.stream_run(record.run_id)]
        assert events[-1].type == "done"
        return (await service.get_run(record.run_id)).state

    return asyncio.run(scenario())


def test_more_than_200_postings_are_all_analysed_in_capped_batches(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = SearchPlan(title_variants=["Data Analyst", "BI Analyst"], location="Pune", country_code="in",
                      target_postings=300)
    state = finish(service_with(monkeypatch, plan, fake_search(per_page=50)), "Data Analyst, Pune")
    kept = len(state["postings"])
    assert kept > 200
    sizes = [b["size"] for b in state["batch_results"]]
    assert sum(sizes) == kept and max(sizes) <= 50                 # BATCH_SIZE pinned to 50 in conftest
    assert len(sizes) % 4 == 0                                     # every wave fills the 4 slots
    assert state["stats"]["postings_relevant"] == kept
    assert state["stats"]["funnel"]["analysed"] == kept


def test_adzuna_down_for_the_whole_run_still_ends_with_a_brief(monkeypatch: pytest.MonkeyPatch) -> None:
    async def down(what: str, where: str, country: str, max_days_old: int = 30, pages: int = 1,
                   **_: Any) -> dict[str, Any]:
        return {"ok": False, "total_available": 0, "postings": [], "pages_fetched": 0,
                "errors": [f"Adzuna HTTP 503 on page 1 after 3 attempts ({what})"],
                "query": {"what": what, "where": where, "country": country, "max_days_old": max_days_old,
                          "pages": pages}}

    plan = SearchPlan(title_variants=["Data Analyst"], location="Pune", country_code="in")
    state = finish(service_with(monkeypatch, plan, down), "Data Analyst, Pune")
    assert state["postings"] == [] and state["fetch_attempt"] == 3          # broadened twice, then stopped
    brief = state["brief"]
    assert brief is not None and brief["run_notes"]["postings_relevant"] == 0
    assert any("503" in e for e in brief["run_notes"]["errors"])             # the notes say what went wrong
    assert brief["recommendations"]["salary_band"]                           # a code-written fallback, not a crash


def test_unsupported_country_stops_cleanly_without_broadening(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []

    async def search(what: str, where: str, country: str, max_days_old: int = 30, pages: int = 1,
                     **_: Any) -> dict[str, Any]:
        calls.append({"country": country})
        return {"ok": False, "total_available": 0, "postings": [], "pages_fetched": 0,
                "errors": [f"Adzuna does not cover country '{country}'"],
                "query": {"what": what, "where": where, "country": country, "max_days_old": max_days_old,
                          "pages": pages}}

    plan = SearchPlan(title_variants=["Nurse"], location="Tokyo", country_code="jp")
    state = finish(service_with(monkeypatch, plan, search), "Nurse, Tokyo")
    assert state["fetch_attempt"] == 1 and state["postings"] == []          # no broaden, no country proxy
    assert {c["country"] for c in calls} == {"jp"}                          # never searched another country
    errors = state["brief"]["run_notes"]["errors"]
    assert any("no job postings for country 'jp'" in e for e in errors)
