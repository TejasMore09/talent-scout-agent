"""The opt-in plan review pause: approve, edit, validation, restart-then-resume, and both pauses in one run.
Scripted LLM and fake Adzuna; no network or database."""

import asyncio
from typing import Any

import pytest

from scout.graph import route_plan_review
from scout.nodes.review import MAX_TITLES, apply_plan_decision, clean_titles
from scout.service import InvalidResume
from scout.state import SearchPlan, initial_state
from tests.fakes import fake_search
from tests.test_api import World, client_for, run, sse, start
from tests.test_service import CLEAR, PLAN, UNCLEAR, collect, make_service

# --- The decision, validated in code (pure) ---------------------------------------------------------


def test_approve_keeps_the_plan() -> None:
    for decision in ("approve", {"action": "approve"}, {"action": "APPROVE"}):
        plan, note = apply_plan_decision(PLAN, decision)
        assert plan == PLAN and note == "Approved as planned"


def test_edit_cleans_titles_and_location() -> None:
    raw = ["  Backend   Engineer ", "backend engineer", "", "Platform Engineer", *[f"Title {i}" for i in range(9)]]
    plan, note = apply_plan_decision(PLAN, {"action": "edit", "titles": raw, "location": "  Dallas  "})
    assert plan.title_variants == ["Backend Engineer", "Platform Engineer", "Title 0", "Title 1", "Title 2"]
    assert len(plan.title_variants) == MAX_TITLES
    assert plan.location == "Dallas" and plan.country_code == PLAN.country_code     # country is not editable
    assert note == "Edited: titles Backend Engineer, Platform Engineer, Title 0, Title 1, Title 2; location Dallas"


def test_edit_of_location_only_keeps_titles() -> None:
    plan, note = apply_plan_decision(PLAN, {"action": "edit", "titles": [], "location": "Houston"})
    assert plan.title_variants == PLAN.title_variants and plan.location == "Houston"
    assert note == "Edited: location Houston"


@pytest.mark.parametrize("decision", [None, 42, ["x"], {"action": "delete"}, "maybe"])
def test_unusable_decision_falls_back_to_the_plan(decision: Any) -> None:
    plan, note = apply_plan_decision(PLAN, decision)
    assert plan == PLAN and note == "No valid decision given; searched the plan as it was"


def test_edit_without_changes_falls_back_to_the_plan() -> None:
    plan, note = apply_plan_decision(PLAN, {"action": "edit", "titles": ["  ", None], "location": ""})
    assert plan == PLAN and note.startswith("Edit had no usable changes")
    assert clean_titles("not a list") == []
    assert clean_titles(["x" * 200]) == ["x" * 80]


# --- Routing --------------------------------------------------------------------------------------


def test_route_is_off_by_default_and_skips_unsupported_countries() -> None:
    state = initial_state("Software Engineer, Austin")
    state["plan"] = PLAN
    assert route_plan_review(state) == "fetch_agent"                 # default flow: no pause
    state["review_plan"] = True
    assert route_plan_review(state) == "review_plan"
    state["plan"] = SearchPlan(title_variants=["Nurse"], location="Tokyo", country_code="jp")
    assert route_plan_review(state) == "fetch_agent"                 # nothing to search, nothing to approve


# --- Through the service -----------------------------------------------------------------------


def test_approve_resumes_and_runs_the_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        record = await service.start_run("Software Engineer, Austin", review_plan=True)
        paused = await collect(service, record.run_id)
        assert paused[-1].type == "interrupt" and paused[-1].data["kind"] == "plan_review"
        assert paused[-1].data["plan"] == {"titles": ["Software Engineer", "Software Developer"],
                                           "location": "Austin", "country": "us", "max_days_old": 30,
                                           "target_postings": 100}
        waiting = (await service.get_run(record.run_id)).run
        assert waiting.status == "awaiting_input" and waiting.pending_plan == paused[-1].data["plan"]
        assert waiting.questions == []

        with pytest.raises(InvalidResume):                         # answers do not fit a plan review
            await service.resume_run(record.run_id, ["Software engineer"])
        await service.resume_run(record.run_id, plan_decision={"action": "approve"})
        done = await collect(service, record.run_id)
        assert done[0].data["node"] == "review_plan" and done[-1].type == "done"

        state = (await service.get_run(record.run_id)).state
        assert state["plan"]["title_variants"] == ["Software Engineer", "Software Developer"]
        assert state["qa_log"] == [{"question": "Review the search plan before fetching",
                                    "answer": "Approved as planned"}]
        assert state["brief"]["run_notes"]["answers_given"] == ["Approved as planned"]

    asyncio.run(scenario())


def test_edited_titles_and_location_are_what_gets_searched(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []
    service = make_service(monkeypatch, [CLEAR], search=fake_search(calls=calls))

    async def scenario() -> None:
        record = await service.start_run("Software Engineer, Austin", review_plan=True)
        await collect(service, record.run_id)
        assert calls == []                                          # nothing fetched before the approval
        await service.resume_run(record.run_id, plan_decision={
            "action": "edit", "titles": ["Backend Engineer", "Platform Engineer"], "location": "Dallas"})
        events = await collect(service, record.run_id)
        assert events[-1].type == "done"
        assert {c["what"] for c in calls} == {"Backend Engineer", "Platform Engineer"}
        assert {c["where"] for c in calls} == {"Dallas"}
        state = (await service.get_run(record.run_id)).state
        assert state["plan"]["location"] == "Dallas"
        assert "Search plan review: Edited: titles Backend Engineer, Platform Engineer; location Dallas" \
            in state["run_notes"]

    asyncio.run(scenario())


def test_questions_pause_rejects_a_plan_decision(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [UNCLEAR, CLEAR])

    async def scenario() -> None:
        record = await service.start_run("Engineer, Texas")
        await collect(service, record.run_id)
        with pytest.raises(InvalidResume):
            await service.resume_run(record.run_id, plan_decision={"action": "approve"})

    asyncio.run(scenario())


# --- Over HTTP: both pauses, and a restart at the plan pause ----------------------------------------


def test_both_pauses_then_restart_and_resume_at_the_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [UNCLEAR, CLEAR])
    world = World()

    async def scenario() -> None:
        async with client_for(world) as before:
            created = await before.post("/runs", json={"request": "Engineer, Texas", "review_plan": True})
            assert created.status_code == 201 and created.json()["review_plan"] is True
            run_id = created.json()["run_id"]

            questions = sse((await before.get(f"/runs/{run_id}/stream")).text)
            assert questions[-1]["data"]["data"]["kind"] == "questions"
            wrong = await before.post(f"/runs/{run_id}/resume", json={"plan": {"action": "approve"}})
            assert wrong.status_code == 422 and wrong.json()["error"]["code"] == "invalid_resume"
            assert (await before.post(f"/runs/{run_id}/resume",
                                      json={"answers": ["Software engineer", "Austin"]})).status_code == 200
            plan_pause = sse((await before.get(f"/runs/{run_id}/stream")).text)
            assert plan_pause[-1]["event"] == "interrupt"
            assert plan_pause[-1]["data"]["data"]["kind"] == "plan_review"
            listed = (await before.get("/runs")).json()["runs"][0]
            assert listed["status"] == "awaiting_input" and listed["pending_plan"]["titles"]

        # A new app instance (the restart): same checkpoints and run store.
        async with client_for(world) as after:
            too_many = {"plan": {"action": "edit", "titles": [f"T{i}" for i in range(6)]}}
            assert (await after.post(f"/runs/{run_id}/resume", json=too_many)).status_code == 422
            edit = {"plan": {"action": "edit", "titles": ["Backend Engineer"], "location": None}}
            resumed = await after.post(f"/runs/{run_id}/resume", json=edit)
            assert resumed.status_code == 200 and resumed.json()["pending_plan"] is None
            done = sse((await after.get(f"/runs/{run_id}/stream")).text)
            assert done[0]["id"] == plan_pause[-1]["id"] + 1 and done[-1]["event"] == "done"
            detail = (await after.get(f"/runs/{run_id}")).json()
            assert detail["plan"]["title_variants"] == ["Backend Engineer"]
            assert [q["question"] for q in detail["qa_log"]] == [*UNCLEAR.questions,
                                                                 "Review the search plan before fetching"]

    run(scenario)


def test_default_run_never_pauses_for_the_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [CLEAR])

    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client)
            events = sse((await client.get(f"/runs/{run_id}/stream")).text)
            assert "interrupt" not in [e["event"] for e in events] and events[-1]["event"] == "done"

    run(scenario)
