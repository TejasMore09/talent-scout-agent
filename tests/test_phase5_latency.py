"""Phase 5 latency changes: one understand_request call, code stops the fetch loop at the target,
and the high-volume calls ask for low thinking."""

import asyncio
from typing import Any

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from pydantic import BaseModel

from scout import llm
from scout.graph import route_after_tools
from scout.nodes.understand import understand_request
from scout.state import BatchAnalysis, ClarityCheck, HiringRequest, MarketBrief, RequestUnderstanding, SearchPlan
from tests.test_service import CLEAR, UNCLEAR, make_service, run_to_end

PLAN = SearchPlan(title_variants=["Data Analyst"], location="Bangalore", country_code="in", target_postings=100)


def tool_result(count: int, call_id: str) -> ToolMessage:
    return ToolMessage(content="ok", tool_call_id=call_id, artifact={"postings": [{}] * count})


def test_code_stops_the_fetch_loop_once_the_target_is_reached() -> None:
    asked = AIMessage(content="", tool_calls=[{"name": "search_jobs", "args": {"what": "x"}, "id": "a"},
                                              {"name": "search_jobs", "args": {"what": "y"}, "id": "b"}])
    enough: Any = {"plan": PLAN, "messages": [asked, tool_result(50, "a"), tool_result(50, "b")]}
    short: Any = {"plan": PLAN, "messages": [asked, tool_result(50, "a"), tool_result(49, "b")]}
    assert route_after_tools(enough) == "collect_postings"
    assert route_after_tools(short) == "fetch_agent"


def understand_state(request: HiringRequest, qa: list[dict[str, str]] | None = None) -> Any:
    return {"request": request, "qa_log": qa or []}


def test_answers_update_the_parsed_request(monkeypatch: pytest.MonkeyPatch) -> None:
    async def answer(schema: type[BaseModel], system: str, user: str, fast: bool = False) -> BaseModel:
        assert schema is RequestUnderstanding and "A: Software engineer" in user
        return RequestUnderstanding(request=HiringRequest(role="Software Engineer", location="Houston",
                                                          currency="EUR", country="gb"),
                                    clarity=ClarityCheck(is_clear=True))

    monkeypatch.setattr(llm, "structured_call", answer)
    current = HiringRequest(raw_text="Engineer, Texas", role="Engineer", location="Texas", country="us")
    qa = [{"question": "Which kind of engineer?", "answer": "Software engineer"}]
    update = asyncio.run(understand_request(understand_state(current, qa)))
    request = update["request"]
    assert (request.role, request.location) == ("Software Engineer", "Houston")
    assert request.raw_text == "Engineer, Texas" and request.country == "us"   # the user's own choices win
    assert request.currency == "EUR" and update["clarity"].is_clear


def test_outage_keeps_an_earlier_parse_and_checks_role_and_location(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_llm(*_: Any, **__: Any) -> None:
        return None

    monkeypatch.setattr(llm, "structured_call", no_llm)
    first = asyncio.run(understand_request(understand_state(HiringRequest(raw_text="Data Analyst, Bangalore"))))
    assert (first["request"].role, first["request"].location) == ("Data Analyst", "Bangalore")
    assert first["clarity"].is_clear and first["errors"][0].startswith("understand_request: LLM unavailable")

    parsed = HiringRequest(raw_text="Engineer", role="Software Engineer", location="Houston")
    again = asyncio.run(understand_request(understand_state(parsed)))
    assert again["request"] == parsed                                   # not re-split from the raw text

    vague = asyncio.run(understand_request(understand_state(HiringRequest(raw_text="Hiring someone"))))
    assert not vague["clarity"].is_clear
    assert vague["clarity"].questions == ["Which city or region should we search?"]


def test_one_llm_call_per_understanding_round(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [UNCLEAR, CLEAR])
    calls: list[str] = []
    scripted = llm.structured_call

    async def counting(schema: type[BaseModel], system: str, user: str, fast: bool = False) -> BaseModel | None:
        calls.append(schema.__name__)
        return await scripted(schema, system, user, fast)

    monkeypatch.setattr(llm, "structured_call", counting)

    async def scenario() -> None:
        record = await service.start_run("Engineer, Texas")
        [_ async for _ in service.stream_run(record.run_id)]
        await service.resume_run(record.run_id, ["Software engineer", "Houston"])
        [_ async for _ in service.stream_run(record.run_id)]

    asyncio.run(scenario())
    assert calls.count("RequestUnderstanding") == 2          # once before the pause, once after
    assert "HiringRequest" not in calls and "ClarityCheck" not in calls


def test_batch_brief_and_fix_calls_ask_for_fast_thinking(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])
    fast_by_schema: dict[str, bool] = {}
    scripted = llm.structured_call

    async def recording(schema: type[BaseModel], system: str, user: str, fast: bool = False) -> BaseModel | None:
        fast_by_schema[schema.__name__] = fast
        return await scripted(schema, system, user, fast)

    monkeypatch.setattr(llm, "structured_call", recording)
    asyncio.run(run_to_end(service, "Data Analyst, Bangalore"))
    assert fast_by_schema[BatchAnalysis.__name__] and fast_by_schema[MarketBrief.__name__]
    assert not fast_by_schema["RequestUnderstanding"] and not fast_by_schema["SearchPlan"]


def test_fast_flag_sets_the_configured_thinking_level(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GOOGLE_API_KEY", "test-key-not-real")
    monkeypatch.setenv("LLM_FAST_THINKING_LEVEL", "low")
    llm.get_settings.cache_clear()
    assert llm.get_llm(fast=True).reasoning_effort == "low"
    assert llm.get_llm().reasoning_effort is None
    monkeypatch.setenv("LLM_FAST_THINKING_LEVEL", "none")
    llm.get_settings.cache_clear()
    assert llm.get_llm(fast=True).reasoning_effort is None


def test_slow_fetch_model_times_out_and_code_searches_every_title(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service(monkeypatch, [CLEAR])
    monkeypatch.setenv("FETCH_AGENT_TIMEOUT_SECONDS", "0.05")
    llm.get_settings.cache_clear()

    async def slow_tool_call(*_: Any, **__: Any) -> AIMessage:
        await asyncio.sleep(1)
        return AIMessage(content="done")

    monkeypatch.setattr(llm, "tool_call", slow_tool_call)
    _, state = asyncio.run(run_to_end(service, "Data Analyst, Bangalore"))
    assert state["brief"] is not None
    assert any("the model took over 0.05 s; code searched the planned titles" in e for e in state["errors"])
    planned = state["plan"]["title_variants"]
    assert state["fetch_log"][0]["fetched_by_code"] == planned            # every planned title still searched
