"""review_plan: the optional second pause. The user approves or edits the search plan before fetching.

Opt-in per run (`review_plan` in the state, default off), so the default flow never pauses here.
Like `clarify`, `interrupt(payload)` saves the state and stops the run; `Command(resume=decision)`
re-runs this node from the top, and `interrupt()` then returns the decision. Nothing with side
effects happens before the `interrupt()` call.

The decision is validated in code, never trusted:
    "approve" or {"action": "approve"}                         -> the plan as it is
    {"action": "edit", "titles": [...], "location": "..."}     -> cleaned titles (max 5) / location
Anything unusable falls back to the plan as it is, and the run notes say so.
"""

import re
from typing import Any

from langgraph.types import interrupt

from scout.log_utils import timed_node
from scout.state import AgentState, SearchPlan

MAX_TITLES = 5
MAX_TITLE_CHARS = 80
MAX_LOCATION_CHARS = 100
REVIEW_QUESTION = "Review the search plan before fetching"


def plan_for_review(plan: SearchPlan) -> dict[str, Any]:
    """What the user sees at the pause: titles, location, country, date window and target."""
    return {
        "titles": plan.title_variants,
        "location": plan.location,
        "country": plan.country_code,
        "max_days_old": plan.max_days_old,
        "target_postings": plan.target_postings,
    }


def _clean(text: Any, limit: int) -> str:
    """One line of user text: whitespace collapsed, trimmed, cut to `limit` characters."""
    return re.sub(r"\s+", " ", str(text)).strip()[:limit].strip() if text is not None else ""


def clean_titles(raw: Any) -> list[str]:
    """Non-empty, de-duplicated (case-insensitive) titles, at most MAX_TITLES."""
    if not isinstance(raw, list):
        return []
    titles: list[str] = []
    for item in raw:
        title = _clean(item, MAX_TITLE_CHARS)
        if title and title.casefold() not in {t.casefold() for t in titles}:
            titles.append(title)
    return titles[:MAX_TITLES]


def apply_plan_decision(plan: SearchPlan, decision: Any) -> tuple[SearchPlan, str]:
    """The reviewed plan and a one-line note for the run notes. Pure function."""
    action = decision if isinstance(decision, str) else decision.get("action") if isinstance(decision, dict) else None
    if str(action).strip().lower() == "approve":
        return plan, "Approved as planned"
    if not isinstance(decision, dict) or action != "edit":
        return plan, "No valid decision given; searched the plan as it was"

    titles = clean_titles(decision.get("titles"))
    location = _clean(decision.get("location"), MAX_LOCATION_CHARS)
    changes: dict[str, Any] = {}
    if titles and titles != plan.title_variants:
        changes["title_variants"] = titles
    if location and location != plan.location:
        changes["location"] = location
    if not changes:
        return plan, "Edit had no usable changes; searched the plan as it was"

    reviewed = plan.model_copy(update=changes)
    parts = []
    if "title_variants" in changes:
        parts.append(f"titles {', '.join(reviewed.title_variants)}")
    if "location" in changes:
        parts.append(f"location {reviewed.location}")
    return reviewed, f"Edited: {'; '.join(parts)}"


@timed_node("review_plan")
async def review_plan(state: AgentState) -> dict[str, Any]:
    plan = state["plan"]
    if plan is None:  # cannot happen after plan_search; kept so the node never crashes
        return {}

    decision = interrupt({"kind": "plan_review", "plan": plan_for_review(plan)})  # pauses here

    reviewed, note = apply_plan_decision(plan, decision)
    return {
        "plan": reviewed,
        "search_titles": reviewed.title_variants,   # attempt 1 searches every (reviewed) title
        "qa_log": [{"question": REVIEW_QUESTION, "answer": note}],
        "run_notes": [f"Search plan review: {note}"],
    }
