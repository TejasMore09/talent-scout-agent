from typing import Any

from scout.graph import route_clarity
from scout.nodes.clarify import normalise_answers
from scout.nodes.understand import split_request
from scout.state import ClarityCheck


def state_with(clarity: ClarityCheck | None, rounds: int) -> Any:
    return {"clarity": clarity, "clarify_rounds": rounds}


UNCLEAR = ClarityCheck(is_clear=False, questions=["Which city?"])


def test_clear_request_skips_the_pause() -> None:
    assert route_clarity(state_with(ClarityCheck(is_clear=True), 0)) == "plan_search"


def test_unclear_request_pauses_while_rounds_remain() -> None:
    assert route_clarity(state_with(UNCLEAR, 0)) == "clarify"
    assert route_clarity(state_with(UNCLEAR, 1)) == "clarify"


def test_unclear_request_proceeds_after_two_rounds() -> None:
    assert route_clarity(state_with(UNCLEAR, 2)) == "plan_search"


def test_unclear_but_nothing_to_ask_does_not_pause() -> None:
    assert route_clarity(state_with(ClarityCheck(is_clear=False, questions=[]), 0)) == "plan_search"


def test_split_request() -> None:
    assert split_request("Data Analyst, Bangalore") == ("Data Analyst", "Bangalore")
    assert split_request("Engineer") == ("Engineer", None)
    assert split_request(" , ") == (None, None)


def test_normalise_answers() -> None:
    assert normalise_answers(["a", "b"], 2) == ["a", "b"]
    assert normalise_answers("only one", 2) == ["only one", ""]
    assert normalise_answers(["a", "b", "c"], 2) == ["a", "b"]
    assert normalise_answers(None, 1) == [""]
    assert normalise_answers(["﻿Software"], 1) == ["Software"]


# --- Phase 2 routers -----------------------------------------------------------------


def test_route_tools_runs_tools_only_when_the_model_asked() -> None:
    from langchain_core.messages import AIMessage, HumanMessage

    from scout.graph import route_tools

    call = {"name": "search_jobs", "args": {"what": "x"}, "id": "1", "type": "tool_call"}
    assert route_tools({"messages": [HumanMessage("go"), AIMessage("", tool_calls=[call])]}) == "tools"
    assert route_tools({"messages": [HumanMessage("go"), AIMessage("done")]}) == "collect_postings"
    assert route_tools({"messages": [HumanMessage("go")]}) == "collect_postings"  # LLM failed


def test_route_enough_counts_kept_postings() -> None:
    from scout.graph import route_enough
    from scout.state import HiringRequest, Posting
    from tests.fakes import fake_posting

    kept_12 = [Posting.model_validate(fake_posting(i)) for i in range(12)]
    assert route_enough({"postings": kept_12, "fetch_attempt": 1}) == "broaden"
    state = {"postings": kept_12, "fetch_attempt": 3, "plan": None, "request": HiringRequest(role="Data Analyst"),
             "fetch_log": []}
    sends = route_enough(state)
    # 12 kept postings: one batch would do, but 3 batches of 4 fill the parallel slots (MIN_BATCH 5 caps it)
    assert isinstance(sends, list) and [s.node for s in sends] == ["analyse_batch"] * 3
    assert route_enough({**state, "postings": []}) == "merge_analysis"             # nothing to analyse