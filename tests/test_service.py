"""End-to-end graph behaviour through the service layer, with a scripted LLM and fake Adzuna."""

import asyncio

import pytest

from scout import llm, tools
from scout.graph import build_graph, default_checkpointer
from scout.service import InMemoryRunStore, InvalidRunState, RunEvent, ScoutService
from scout.state import ClarityCheck, HiringRequest, SearchPlan
from tests.fakes import ScriptedLLM, fake_search_jobs_impl

CLEAR = ClarityCheck(is_clear=True)
UNCLEAR = ClarityCheck(
    is_clear=False,
    questions=["Which kind of engineer: software, civil or mechanical?", "The whole of Texas or one city?"],
    assumptions=["Software engineering roles", "All of Texas"],
)
PLAN = SearchPlan(title_variants=["Software Engineer", "Software Developer"], location="Austin", country_code="us")


def make_service(monkeypatch: pytest.MonkeyPatch, clarity: list[ClarityCheck], role: str, location: str) -> ScoutService:
    scripted = ScriptedLLM(clarity, PLAN, HiringRequest(role=role, location=location))
    monkeypatch.setattr(llm, "structured_call", scripted)
    monkeypatch.setattr(tools, "search_jobs_impl", fake_search_jobs_impl)
    return ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())


async def collect(service: ScoutService, run_id: str) -> list[RunEvent]:
    return [event async for event in service.stream_run(run_id)]


def test_clear_request_runs_straight_through(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR], "Data Analyst", "Bangalore")

    async def scenario() -> None:
        record = await service.start_run("Data Analyst, Bangalore")
        events = await collect(service, record.run_id)

        types = [e.type for e in events]
        assert "interrupt" not in types
        assert types[-1] == "done"
        assert [e.data["node"] for e in events if e.type == "progress"] == [
            "intake", "assess_clarity", "plan_search", "fetch"
        ]
        detail = await service.get_run(record.run_id)
        assert detail.run.status == "completed"
        assert len(detail.state["postings"]) == 3
        assert detail.state["request"]["raw_text"] == "Data Analyst, Bangalore"
        assert {t["node"] for t in detail.state["timings"]} >= {"intake", "fetch"}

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
    service = make_service(monkeypatch, [CLEAR], "Data Analyst", "Bangalore")

    async def scenario() -> None:
        record = await service.start_run("Data Analyst, Bangalore")
        with pytest.raises(InvalidRunState):
            await service.resume_run(record.run_id, ["anything"])

    asyncio.run(scenario())


def test_llm_outage_falls_back_without_crashing(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_llm(*_: object) -> None:
        return None

    monkeypatch.setattr(llm, "structured_call", no_llm)
    monkeypatch.setattr(tools, "search_jobs_impl", fake_search_jobs_impl)
    service = ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())

    async def scenario() -> None:
        record = await service.start_run("Data Analyst, Bangalore")
        events = await collect(service, record.run_id)
        assert events[-1].type == "done"
        state = (await service.get_run(record.run_id)).state
        assert state["plan"]["title_variants"] == ["Data Analyst"]
        assert len(state["errors"]) == 3  # intake, assess_clarity and plan_search each recorded a fallback

    asyncio.run(scenario())


def test_empty_request_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR], "x", "y")
    with pytest.raises(InvalidRunState):
        asyncio.run(service.start_run("   "))
