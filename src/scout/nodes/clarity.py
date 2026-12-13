"""assess_clarity: decide if the request (plus any answers so far) is specific enough to search."""

from typing import Any

from scout import llm
from scout.log_utils import timed_node
from scout.prompts import CLARITY_SYSTEM, describe_request
from scout.state import AgentState, ClarityCheck, HiringRequest


def qa_lines(qa_log: list[dict[str, str]]) -> list[str]:
    """Format the Q&A log for a prompt."""
    return [f"Q: {item['question']}\nA: {item['answer'] or '(no answer)'}" for item in qa_log]


def fallback_clarity(request: HiringRequest) -> ClarityCheck:
    """Without the LLM: clear if we have both a role and a location, else ask for what's missing."""
    questions = []
    if not request.role:
        questions.append("Which job role are you hiring for?")
    if not request.location:
        questions.append("Which city or region should we search?")
    return ClarityCheck(is_clear=not questions, questions=questions, assumptions=[])


@timed_node("assess_clarity")
async def assess_clarity(state: AgentState) -> dict[str, Any]:
    request = state["request"]
    user = describe_request(request.model_dump_json(), qa_lines(state["qa_log"]))
    check = await llm.structured_call(ClarityCheck, CLARITY_SYSTEM, user)

    if check is None:
        return {
            "clarity": fallback_clarity(request),
            "errors": ["assess_clarity: LLM unavailable, checked only that role and location are present"],
        }
    return {"clarity": check}
