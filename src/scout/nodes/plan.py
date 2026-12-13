"""plan_search: turn the clarified request into a concrete Adzuna search plan."""

from typing import Any

from scout import llm
from scout.config import get_settings
from scout.log_utils import timed_node
from scout.nodes.clarity import qa_lines
from scout.prompts import PLAN_SYSTEM, describe_request
from scout.state import AgentState, HiringRequest, SearchPlan


def fallback_plan(request: HiringRequest, default_country: str) -> SearchPlan:
    """Without the LLM: search the role as typed, in the location as typed."""
    return SearchPlan(
        title_variants=[request.role or request.raw_text or "jobs"],
        location=request.location or "",
        country_code=request.country or default_country,
    )


def unresolved_assumptions(state: AgentState) -> list[str]:
    """The clarity check's assumptions, if we proceeded while the request was still unclear."""
    clarity = state["clarity"]
    if clarity is None or clarity.is_clear:
        return []
    rounds = state["clarify_rounds"]
    return [*clarity.assumptions, f"Proceeded after {rounds} clarifying round(s) without a fully clear answer."]


@timed_node("plan_search")
async def plan_search(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    request = state["request"]
    update: dict[str, Any] = {}

    # If we stopped asking while the request was still unclear, the search must follow
    # the same assumptions the brief will report, so they go into the prompt too.
    assumptions = unresolved_assumptions(state)
    if assumptions:
        update["assumptions"] = assumptions

    system = PLAN_SYSTEM.format(countries=", ".join(settings.adzuna_countries))
    user = describe_request(request.model_dump_json(), qa_lines(state["qa_log"]))
    if assumptions:
        user += "\n\nThe user did not clarify. Apply these assumptions:\n" + "\n".join(assumptions)

    plan = await llm.structured_call(SearchPlan, system, user)
    if plan is None:
        plan = fallback_plan(request, settings.adzuna_default_country)
        update["errors"] = ["plan_search: LLM unavailable, searched the role and location as typed"]

    # A country the user picked explicitly wins over the LLM's guess.
    country = (request.country or plan.country_code).lower().strip()
    plan = plan.model_copy(update={"country_code": country})

    update["plan"] = plan
    update["run_notes"] = [
        f"Search plan: {', '.join(plan.title_variants)} in {plan.location or '(anywhere)'} "
        f"({plan.country_code}), last {plan.max_days_old} days"
    ]
    return update
