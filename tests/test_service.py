"""End-to-end graph behaviour through the service layer, with a scripted LLM and fake Adzuna."""

import asyncio
from typing import Any

import pytest

from scout import llm, tools
from scout.graph import build_graph, default_checkpointer
from scout.service import InMemoryRunStore, InvalidRunState, RunEvent, ScoutService
from scout.state import (
    BroadenTitles,
    ClarityCheck,
    HiringRequest,
    SearchPlan,
    WiderLocation,
)
from tests.fakes import ScriptedLLM, ToolCallFn, fake_search, scripted_tool_llm

CLEAR = ClarityCheck(is_clear=True)
UNCLEAR = ClarityCheck(
    is_clear=False,
    questions=["Which kind of engineer: software, civil or mechanical?", "The whole of Texas or one city?"],
    assumptions=["Software engineering roles", "All of Texas"],
)
PLAN = SearchPlan(title_variants=["Software Engineer", "Software Developer"], location="Austin", country_code="us")


def make_service(
    monkeypatch: pytest.MonkeyPatch,
    clarity: list[ClarityCheck],
    role: str = "Software Engineer",
    location: str = "Austin",
    plan: SearchPlan = PLAN,
    tool_llm: ToolCallFn | None = None,
    search: Any = None,
    **scripted: Any,
) -> ScoutService:
    monkeypatch.setattr(llm, "structured_call", ScriptedLLM(clarity, plan, HiringRequest(role=role, location=location),
                                                            **scripted))
    monkeypatch.setattr(llm, "tool_call", tool_llm or scripted_tool_llm())
    monkeypatch.setattr(tools, "search_jobs_impl", search or fake_search())
    return ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())


async def collect(service: ScoutService, run_id: str) -> list[RunEvent]:
    return [event async for event in service.stream_run(run_id)]


async def run_to_end(service: ScoutService, text: str) -> tuple[list[RunEvent], dict[str, Any]]:
    record = await service.start_run(text)
    events = await collect(service, record.run_id)
    return events, (await service.get_run(record.run_id)).state


# --- Phase 1 behaviour (clarify loop) -------------------------------------------------


def test_clear_request_runs_straight_through(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        events, state = await run_to_end(service, "Software Engineer, Austin")

        types = [e.type for e in events]
        assert "interrupt" not in types
        assert types[-1] == "done"
        assert [e.data["node"] for e in events if e.type == "progress"] == [
            "understand_request", "plan_search", "fetch_agent", "tools", "fetch_agent", "collect_postings",
            *["analyse_batch"] * 4,   # 50 postings fill the 4 concurrency slots
            "merge_analysis", "compute_stats", "write_brief", "render",
        ]
        assert len(state["postings"]) == 50          # 2 titles x 25 postings, all kept
        assert state["request"]["raw_text"] == "Software Engineer, Austin"
        assert state["messages"] == []               # tool conversation cleared after collecting
        assert {t["node"] for t in state["timings"]} >= {"understand_request", "tools", "collect_postings"}

    asyncio.run(scenario())


def test_ambiguous_request_pauses_and_resumes_on_same_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [UNCLEAR, CLEAR], "Engineer", "Texas")

    async def scenario() -> None:
        record = await service.start_run("Engineer, Texas")
        first = await collect(service, record.run_id)

        assert first[-1].type == "interrupt"
        assert first[-1].data["questions"] == UNCLEAR.questions
        assert first[-1].data["round"] == 1
        assert (await service.get_run(record.run_id)).run.status == "awaiting_input"

        await service.resume_run(record.run_id, ["Software", "Austin only"])
        second = await collect(service, record.run_id)

        assert second[-1].type == "done"
        state = (await service.get_run(record.run_id)).state
        assert state["clarify_rounds"] == 1
        assert state["qa_log"] == [
            {"question": UNCLEAR.questions[0], "answer": "Software"},
            {"question": UNCLEAR.questions[1], "answer": "Austin only"},
        ]
        assert state["assumptions"] == []  # the answers made it clear, nothing assumed

    asyncio.run(scenario())


def test_vague_answers_stop_after_two_rounds_with_assumptions(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [UNCLEAR], "Engineer", "Texas")  # never becomes clear

    async def scenario() -> None:
        record = await service.start_run("Engineer, Texas")
        pauses = 0
        while True:
            events = await collect(service, record.run_id)
            if events[-1].type != "interrupt":
                break
            pauses += 1
            await service.resume_run(record.run_id, ["not sure", ""])

        assert pauses == 2
        assert events[-1].type == "done"
        state = (await service.get_run(record.run_id)).state
        assert state["clarify_rounds"] == 2
        assert "Software engineering roles" in state["assumptions"]
        assert any("without a fully clear answer" in a for a in state["assumptions"])

    asyncio.run(scenario())


def test_resume_is_rejected_when_run_is_not_paused(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        record = await service.start_run("Data Analyst, Bangalore")
        with pytest.raises(InvalidRunState):
            await service.resume_run(record.run_id, ["anything"])

    asyncio.run(scenario())


def test_empty_request_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])
    with pytest.raises(InvalidRunState):
        asyncio.run(service.start_run("   "))


# --- Phase 2 behaviour (fetch loop, dedupe, filter, broaden) ------------------------------


def test_model_searches_all_titles_then_more_pages(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = PLAN.model_copy(update={"title_variants": ["Software Engineer", "Software Developer", "Backend Engineer"]})
    calls: list[dict[str, Any]] = []
    service = make_service(
        monkeypatch, [CLEAR], plan=plan, search=fake_search(calls=calls),
        tool_llm=scripted_tool_llm(more_pages={"Software Engineer": 3}),
    )

    async def scenario() -> None:
        _, state = await run_to_end(service, "Software Engineer, Austin")

        assert [(c["what"], c["pages"]) for c in calls] == [
            ("Software Engineer", 1), ("Software Developer", 1), ("Backend Engineer", 1), ("Software Engineer", 3)
        ]
        assert all(c["where"] == "Austin" and c["country"] == "us" for c in calls)  # injected from the plan
        [entry] = state["fetch_log"]
        assert entry["fetched"] == 25 * 3 + 75       # round 1 + round 2 (pages 1-3 overlap page 1)
        assert entry["new_unique"] == 25 * 3 + 50    # the repeated page-1 postings are deduped
        assert entry["kept"] == len(state["postings"]) == 125
        assert entry["fetched_by_code"] == []
        assert state["fetch_attempt"] == 1           # enough kept: no broadening

    asyncio.run(scenario())


def test_titles_the_model_skips_are_fetched_by_code(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR], tool_llm=scripted_tool_llm(skip=["Software Developer"]))

    async def scenario() -> None:
        _, state = await run_to_end(service, "Software Engineer, Austin")

        [entry] = state["fetch_log"]
        assert entry["fetched_by_code"] == ["Software Developer"]
        assert [c["what"] for c in entry["model_calls"]] == ["Software Engineer"]
        assert len(state["postings"]) == 50
        assert any("did not search 'Software Developer'; fetched by code" in n for n in state["run_notes"])

    asyncio.run(scenario())


def test_broaden_counts_kept_postings_not_raw_fetched(monkeypatch: pytest.MonkeyPatch) -> None:
    # 2 titles x 30 = 60 raw postings, but only every 5th is a software job: 12 kept < 20.
    def mostly_civil(what: str, index: int) -> str:
        return what if index % 5 == 0 else "Civil Engineer"

    service = make_service(
        monkeypatch, [CLEAR], search=fake_search(per_page=30, title_for=mostly_civil),
        broaden_titles=BroadenTitles(titles=["Backend Developer"]),
    )

    async def scenario() -> None:
        _, state = await run_to_end(service, "Software Engineer, Austin")

        first = state["fetch_log"][0]
        assert (first["fetched"], first["new_unique"], first["kept"], first["dropped_by_title"]) == (60, 60, 12, 48)
        assert state["fetch_attempt"] >= 2           # raw 60 >= 20 would not have broadened; kept 12 did
        assert any("12 kept < 20 needed, broadening" in n for n in state["run_notes"])

    asyncio.run(scenario())


def test_niche_request_broadens_twice_in_order(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = SearchPlan(title_variants=["Underwater Welder"], location="Shimla", country_code="in")
    calls: list[dict[str, Any]] = []
    service = make_service(
        monkeypatch, [CLEAR], "Underwater Welder", "Shimla", plan=plan,
        search=fake_search(per_page=2, total_available=2, calls=calls),
        broaden_titles=BroadenTitles(titles=["Welder", "Senior Diver Welder"]),
        wider=WiderLocation(location="Himachal Pradesh"),
    )

    async def scenario() -> None:
        events, state = await run_to_end(service, "Underwater Welder, Shimla")

        assert events[-1].type == "done"
        log = state["fetch_log"]
        assert [(e["attempt"], e["scope"]) for e in log] == [(1, "local"), (2, "local"), (3, "local"), (3, "country")]
        assert log[0]["titles"] == ["Underwater Welder"]
        assert log[1]["titles"] == ["Welder", "Diver Welder"]               # new titles only, seniority stripped
        assert (log[2]["location"], log[2]["max_days_old"]) == ("Himachal Pradesh", 90)
        assert log[2]["titles"] == ["Underwater Welder", "Welder", "Diver Welder"]
        assert log[3]["location"] == ""                                     # country-wide, same retry
        assert {c["where"] for c in calls} == {"Shimla", "Himachal Pradesh", ""}
        assert state["fetch_attempt"] == 3                                  # still only 2 retries

        broadened = [n for n in state["run_notes"] if n.startswith("Broadened")]
        assert "added titles 'Welder', 'Diver Welder'" in broadened[0]
        assert "location 'Shimla' → 'Himachal Pradesh'" in broadened[1]
        assert "date range 30 → 90 days" in broadened[2]
        proxy = ("Only 12 postings in Shimla or Himachal Pradesh; "
                 "brief uses India-wide postings as a proxy for this market")
        assert proxy in state["run_notes"]
        assert any("no broadening left" in n for n in state["run_notes"])   # 18 kept even country-wide
        assert any("fewer than 20" in a for a in state["assumptions"])
        assert state["country_fallback"] is True
        assert state["plan"]["location"] == "Himachal Pradesh"

    asyncio.run(scenario())


def test_country_fallback_fills_a_thin_local_market(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = SearchPlan(title_variants=["Underwater Welder"], location="Shimla", country_code="in")
    local, national = fake_search(per_page=1), fake_search(per_page=25)

    async def search(what: str, where: str, country: str, max_days_old: int = 30, pages: int = 1,
                     **_: Any) -> dict[str, Any]:
        return await (national if where == "" else local)(what, where, country, max_days_old, pages)

    service = make_service(
        monkeypatch, [CLEAR], "Underwater Welder", "Shimla", plan=plan, search=search,
        broaden_titles=BroadenTitles(titles=["Diver Welder"]), wider=WiderLocation(location="Himachal Pradesh"),
    )

    async def scenario() -> None:
        events, state = await run_to_end(service, "Underwater Welder, Shimla")

        assert events[-1].type == "done"
        assert events[-1].data["summary"]["country_fallback"] is True
        assert state["fetch_attempt"] == 3                                  # retry 2 included the country search
        assert len(state["postings"]) == 6 + 3 * 25                         # 6 local + 75 country-wide
        proxy = ("Only 6 postings in Shimla or Himachal Pradesh; "
                 "brief uses India-wide postings as a proxy for this market")
        assert proxy in state["run_notes"]
        assert f"{proxy}. Every insight's confidence is capped at Low." in state["assumptions"]
        assert not any("fewer than 20" in a for a in state["assumptions"])
        assert any("searching all of India" in n for n in state["run_notes"])

    asyncio.run(scenario())


def test_seniority_and_work_mode_do_not_narrow_the_search(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = SearchPlan(title_variants=["Fresher Software Engineer", "Remote Junior Software Developer"],
                      location="Houston", country_code="us", seniority="fresher", work_mode="remote")
    calls: list[dict[str, Any]] = []
    service = make_service(monkeypatch, [CLEAR], plan=plan, search=fake_search(calls=calls))

    async def scenario() -> None:
        _, state = await run_to_end(service, "Software engineer, fresher, remote, Houston")

        assert state["plan"]["title_variants"] == ["Software Engineer", "Software Developer"]
        assert {c["what"] for c in calls} == {"Software Engineer", "Software Developer"}
        assert any("seniority 'fresher' and work mode 'remote' kept for analysis" in a for a in state["assumptions"])

    asyncio.run(scenario())


def test_pay_note_counts_estimates_but_does_not_use_them(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        _, state = await run_to_end(service, "Software Engineer, Austin")
        # fake_search: per title, 9 of 25 disclose pay, 8 have only an Adzuna estimate, 8 none.
        assert "Pay: 18 of 50 postings show pay; 16 more have Adzuna estimates (not used)" in state["run_notes"]

    asyncio.run(scenario())


def test_llm_outage_falls_back_without_crashing(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_llm(*_: object, **__: object) -> None:
        return None

    monkeypatch.setattr(llm, "structured_call", no_llm)
    monkeypatch.setattr(llm, "tool_call", no_llm)
    monkeypatch.setattr(tools, "search_jobs_impl", fake_search())
    service = ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())

    async def scenario() -> None:
        events, state = await run_to_end(service, "Data Analyst, Bangalore")
        assert events[-1].type == "done"
        assert state["plan"]["title_variants"] == ["Data Analyst"]
        assert state["fetch_log"][0]["fetched_by_code"] == ["Data Analyst"]  # code covered the search
        assert len(state["postings"]) == 25
        nodes = [e.split(":")[0] for e in state["errors"]]
        batches = [f"analyse_batch {i}/4" for i in range(1, 5)]          # parallel: any order
        assert nodes[:3] == ["understand_request", "plan_search", "fetch_agent"]
        assert sorted(nodes[3:7]) == batches and nodes[7:] == ["write_brief"]
        assert state["relevant_ids"] == [p["id"] for p in state["postings"]]   # fallback: all kept
        assert state["brief"]["hiring_outlook"]["rating"] == state["stats"]["outlook"]["rating"]  # template brief

    asyncio.run(scenario())


def test_progress_events_carry_the_attempt_detail(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        events, _ = await run_to_end(service, "Software Engineer, Austin")
        collected = next(e for e in events if e.type == "progress" and e.data["node"] == "collect_postings")
        assert collected.data["detail"] == "Attempt 1: 2 title(s), 50 fetched → 50 unique → 50 kept"

    asyncio.run(scenario())


def test_stats_are_computed_last_and_traceable(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        events, state = await run_to_end(service, "Software Engineer, Austin")
        progress = [e.data["node"] for e in events if e.type == "progress"]
        assert progress[-4:] == ["merge_analysis", "compute_stats", "write_brief", "render"]
        stats = state["stats"]
        ids = {p["id"] for p in state["postings"]}
        assert stats["postings_relevant"] == 50
        assert stats["pay"]["currency"] == "USD" and stats["pay"]["used_count"] == 18
        assert set(stats["evidence"]["pay.median"]) <= ids
        assert any(n.startswith("Pay: median USD") for n in state["run_notes"])
        assert any(n.startswith("Outlook: ") for n in state["run_notes"])

    asyncio.run(scenario())


def test_run_detail_carries_the_summary(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        record = await service.start_run("Software Engineer, Austin")
        [_ async for _ in service.stream_run(record.run_id)]
        detail = await service.get_run(record.run_id)
        assert detail.summary["country_fallback"] is False
        assert detail.summary["fetch_attempts"] == 1 and detail.summary["postings"] == 50
        assert detail.summary["searched_location"] == detail.state["fetch_log"][0]["location"]

    asyncio.run(scenario())
