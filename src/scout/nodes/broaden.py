"""broaden: widen the search when too few postings were kept. Fixed order, one step per retry.

    retry 1: more title variants (only the new titles are searched)
    retry 2: wider location (city -> state/metro) AND a longer date range (90 days); all titles again

The assessment allows 2 retries, so the three widening moves are packed into two steps.
Every step is logged in run notes and as an assumption, so the brief says how it searched.
"""

from typing import Any

from scout import llm
from scout.analysis import broaden_step, core_title, strip_seniority_words
from scout.config import get_settings
from scout.log_utils import timed_node
from scout.nodes.collect import quoted, titles_tried
from scout.prompts import BROADEN_TITLES_SYSTEM, WIDER_LOCATION_SYSTEM
from scout.state import (
    AgentState,
    BroadenTitles,
    HiringRequest,
    SearchPlan,
    WiderLocation,
)

LONGEST_DAYS = 90  # Adzuna max_days_old we widen to


async def more_titles(request: HiringRequest, plan: SearchPlan, tried: list[str]) -> tuple[list[str], list[str]]:
    """New titles not tried yet: the role's head noun (code) plus the LLM's suggestions (cleaned in code).

    The head noun ("Underwater Welder" -> "Welder") is always tried first: the LLM tends to suggest
    equally niche titles ("Subsea Welder"), which find nothing when the niche itself is empty.
    """
    errors: list[str] = []
    user = f"Role: {request.role or request.raw_text}\nLocation: {plan.location}\nTitles already tried: {quoted(tried)}"
    suggestion = await llm.structured_call(BroadenTitles, BROADEN_TITLES_SYSTEM, user)
    if suggestion is None:
        errors.append("broaden: LLM unavailable, tried the role's head noun as a title")
    head = core_title(request.role or tried[0])
    candidates = [*([head] if head else []), *(suggestion.titles if suggestion else [])]
    tried_keys = {t.lower() for t in tried}
    return [t for t in strip_seniority_words(candidates) if t.lower() not in tried_keys], errors


async def wider_location(plan: SearchPlan) -> tuple[str, list[str]]:
    """The state/region containing the location, or "" (whole country) if it is already wide."""
    if not plan.location:
        return "", []
    answer = await llm.structured_call(WiderLocation, WIDER_LOCATION_SYSTEM, f"Location: {plan.location}")
    if answer is None:
        return "", ["broaden: LLM unavailable, searched the whole country"]
    wider = answer.location.strip()
    return ("" if wider.lower() == plan.location.lower() else wider), []


@timed_node("broaden")
async def broaden(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    plan = state["plan"]
    if plan is None:
        return {"fetch_attempt": state["fetch_attempt"] + 1, "errors": ["broaden: no search plan"]}
    attempt = state["fetch_attempt"]                 # the attempt that came up short (1 or 2)
    kept = len(state["postings"])
    tried = titles_tried(state["fetch_log"], [])
    label = f"Broadened ({attempt}/{settings.max_fetch_retries}): only {kept} postings kept"
    update: dict[str, Any] = {"fetch_attempt": attempt + 1}
    errors: list[str] = []

    if broaden_step(attempt) == "titles":
        new_titles, errors = await more_titles(state["request"], plan, tried)
        if new_titles:
            return {
                **update,
                "search_titles": new_titles,
                "errors": errors,
                "run_notes": [f"{label}; added titles {quoted(new_titles)}"],
                "assumptions": [f"Also searched related titles {quoted(new_titles)} because too few postings matched."],
            }
        errors.append("broaden: no new titles to try, widened location and dates instead")

    # Step 2 (or step 1 when no new titles exist): wider location, then longer date range.
    wider, location_errors = await wider_location(plan)
    days = max(plan.max_days_old, LONGEST_DAYS)
    where_to = wider or "the whole country"
    notes = [f"{label}; location '{plan.location}' → '{where_to}'"] if plan.location else []
    notes.append(f"{label}; date range {plan.max_days_old} → {days} days")
    scope = f"from {plan.location} to {where_to}" if plan.location else "to the whole country"
    return {
        **update,
        "plan": plan.model_copy(update={"location": wider, "max_days_old": days}),
        "search_titles": tried,
        "errors": [*errors, *location_errors],
        "run_notes": notes,
        "assumptions": [
            f"Widened the search {scope}, over the last {days} days, because too few postings matched."
        ],
    }
