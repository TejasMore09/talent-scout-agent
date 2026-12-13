"""fetch: one call to the search_jobs tool (Phase 2 replaces this with a tool-calling loop)."""

from typing import Any

from pydantic import ValidationError

from scout import tools
from scout.log_utils import timed_node
from scout.state import AgentState, Posting


def to_postings(raw_postings: list[dict[str, Any]]) -> tuple[list[Posting], int]:
    """Validate tool output into Posting models; count (and skip) malformed ones."""
    postings: list[Posting] = []
    skipped = 0
    for raw in raw_postings:
        try:
            postings.append(Posting.model_validate(raw))
        except ValidationError:
            skipped += 1
    return postings, skipped


@timed_node("fetch")
async def fetch(state: AgentState) -> dict[str, Any]:
    plan = state["plan"]
    if plan is None:
        return {"fetch_attempt": 1, "fetch_errors": ["fetch: no search plan, nothing fetched"]}

    what = plan.title_variants[0]
    result = await tools.search_jobs.ainvoke(
        {"what": what, "where": plan.location, "country": plan.country_code,
         "max_days_old": plan.max_days_old, "pages": 1}
    )
    postings, skipped = to_postings(result["postings"])

    notes = [f"Fetched {len(postings)} postings for '{what}' ({result['total_available']} available on Adzuna)"]
    if skipped:
        notes.append(f"Skipped {skipped} malformed postings")
    return {
        "postings": postings,
        "fetch_attempt": 1,
        "fetch_errors": [f"fetch: {e}" for e in result["errors"]],
        "run_notes": notes,
    }
