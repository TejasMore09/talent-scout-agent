"""plan_search: turn the clarified request into a concrete Adzuna search plan."""

from typing import Any

from scout import llm
from scout.analysis import strip_seniority_words
from scout.config import get_settings
from scout.log_utils import timed_node
from scout.nodes.understand import qa_lines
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

    plan = finalise_plan(plan, request)
    level_note = level_assumption(plan)
    if level_note:
        update["assumptions"] = [*update.get("assumptions", []), level_note]

    if plan.country_code not in settings.adzuna_countries:
        update["errors"] = [*update.get("errors", []), unsupported_country_error(plan.country_code,
                                                                                  settings.adzuna_countries)]
    update["plan"] = plan
    update["search_titles"] = plan.title_variants  # attempt 1 searches every variant
    update["fetch_attempt"] = 1
    update["run_notes"] = [
        (f"Search plan: {', '.join(plan.title_variants)} in {plan.location or '(anywhere)'} "
         f"({plan.country_code}), last {plan.max_days_old} days")
    ]
    return update


def unsupported_country_error(country: str, supported: list[str]) -> str:
    """The run stops searching: Adzuna has no postings for this country, and no other country stands in."""
    return (f"plan_search: Adzuna has no job postings for country '{country}', so no market data could be "
            f"fetched. Supported countries: {', '.join(supported)}")


def finalise_plan(plan: SearchPlan, request: HiringRequest) -> SearchPlan:
    """Rules applied in code, whatever the LLM returned.

    - A country the user picked explicitly wins over the LLM's guess.
    - Titles are base roles: seniority and work-mode words are stripped so they never narrow the
      search ("fresher remote" would hide most of the market). They are kept as plan fields instead.
    """
    country = (request.country or plan.country_code).lower().strip()
    titles = strip_seniority_words(plan.title_variants) or strip_seniority_words([request.role or ""])
    return plan.model_copy(update={
        "country_code": country,
        "title_variants": titles or plan.title_variants,
        "seniority": plan.seniority or request.seniority,
        "work_mode": plan.work_mode or request.work_mode,
    })


def level_assumption(plan: SearchPlan) -> str | None:
    """Say in run notes that seniority / work mode were kept for analysis, not searched."""
    parts = []
    if plan.seniority:
        parts.append(f"seniority '{plan.seniority}'")
    if plan.work_mode:
        parts.append(f"work mode '{plan.work_mode}'")
    if not parts:
        return None
    return f"Searched the base role; {' and '.join(parts)} kept for analysis, not used as search terms."
