"""understand_request: one LLM call that parses the request (plus any answers so far) AND judges
whether it is specific enough to search.

It runs first and again after every clarifying round, so answers like "Software engineer, Houston"
update the parsed request, not just the clarity verdict. Without the LLM, code splits the text on
the first comma and checks that a role and a location are present.
"""

from typing import Any

from scout import llm
from scout.log_utils import timed_node
from scout.prompts import UNDERSTAND_SYSTEM, describe_request
from scout.state import AgentState, ClarityCheck, HiringRequest, RequestUnderstanding


def split_request(text: str) -> tuple[str | None, str | None]:
    """Fallback parser: 'Data Analyst, Bangalore' -> ('Data Analyst', 'Bangalore')."""
    role, _, location = text.partition(",")
    return (role.strip() or None, location.strip() or None)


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


def fallback_request(request: HiringRequest) -> HiringRequest:
    """Keep an earlier parse if there is one; otherwise split the raw text on the first comma."""
    if request.role or request.location:
        return request
    role, location = split_request(request.raw_text)
    return request.model_copy(update={"role": role, "location": location})


def keep_user_choices(parsed: HiringRequest, current: HiringRequest) -> HiringRequest:
    """The raw text and the country/currency the user picked in the form always win over the LLM."""
    return parsed.model_copy(update={
        "raw_text": current.raw_text,
        "country": current.country,
        "currency": current.currency or parsed.currency,
    })


@timed_node("understand_request")
async def understand_request(state: AgentState) -> dict[str, Any]:
    current = state["request"]
    user = describe_request(current.raw_text, qa_lines(state["qa_log"]))
    answer = await llm.structured_call(RequestUnderstanding, UNDERSTAND_SYSTEM, user)

    if answer is None:
        request = fallback_request(current)
        return {
            "request": request,
            "clarity": fallback_clarity(request),
            "errors": [("understand_request: LLM unavailable, split the request on the first comma and "
                        "checked only that role and location are present")],
        }
    return {"request": keep_user_choices(answer.request, current), "clarity": answer.clarity}
