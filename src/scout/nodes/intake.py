"""intake: turn the raw request text into a structured HiringRequest."""

from typing import Any

from scout import llm
from scout.log_utils import timed_node
from scout.prompts import INTAKE_SYSTEM
from scout.state import AgentState, HiringRequest


def split_request(text: str) -> tuple[str | None, str | None]:
    """Fallback parser: 'Data Analyst, Bangalore' -> ('Data Analyst', 'Bangalore')."""
    role, _, location = text.partition(",")
    return (role.strip() or None, location.strip() or None)


@timed_node("intake")
async def intake(state: AgentState) -> dict[str, Any]:
    request = state["request"]
    parsed = await llm.structured_call(HiringRequest, INTAKE_SYSTEM, request.raw_text)

    if parsed is None:
        role, location = split_request(request.raw_text)
        fallback = request.model_copy(update={"role": role, "location": location})
        return {"request": fallback, "errors": ["intake: LLM unavailable, split the request on the first comma"]}

    # Keep what the user set explicitly (raw text, chosen country/currency); take the rest from the LLM.
    merged = parsed.model_copy(
        update={
            "raw_text": request.raw_text,
            "country": request.country,
            "currency": request.currency or parsed.currency,
        }
    )
    return {"request": merged}
