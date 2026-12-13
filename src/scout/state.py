"""The typed state that flows through the graph, plus the Pydantic models it holds.

Models with `Field(description=...)` are also the schemas the LLM fills via
`with_structured_output`, so the descriptions are part of the prompt.
"""

import operator
from datetime import datetime
from typing import Annotated, Any, Literal, TypedDict

from langgraph.graph.message import add_messages
from pydantic import BaseModel, Field

# --- Request and clarification ------------------------------------------------


class HiringRequest(BaseModel):
    """What the user wants to hire for, as parsed from their words (and answers)."""

    raw_text: str = Field(default="", description="The request exactly as the user typed it.")
    role: str | None = Field(default=None, description="Job role, e.g. 'Data Analyst'. None if not stated.")
    location: str | None = Field(default=None, description="City, region or country. None if not stated.")
    seniority: str | None = Field(default=None, description="junior, mid, senior or lead, if stated.")
    work_mode: str | None = Field(default=None, description="remote, onsite or hybrid, if stated.")
    currency: str | None = Field(default=None, description="ISO currency code for pay, if the user asked for one.")
    country: str | None = Field(default=None, description="Two-letter country code if the user chose one, e.g. 'in'.")


class ClarityCheck(BaseModel):
    """The LLM's verdict on whether the request is specific enough to search."""

    is_clear: bool = Field(description="True if role and location are specific enough to search for.")
    questions: list[str] = Field(
        default_factory=list,
        max_length=3,
        description="1-3 short, targeted questions if not clear; empty if clear.",
    )
    assumptions: list[str] = Field(
        default_factory=list,
        description="What we will assume if the user stays vague, e.g. 'software engineering roles'.",
    )


class SearchPlan(BaseModel):
    """How we will search Adzuna for this request."""

    title_variants: list[str] = Field(
        min_length=1, max_length=5, description="2-4 job titles employers use for this role, most common first."
    )
    location: str = Field(description="Location to search, as Adzuna's 'where' parameter, e.g. 'Bangalore'.")
    country_code: str = Field(description="Two-letter Adzuna country code, lowercase, e.g. 'in', 'us', 'gb'.")
    max_days_old: int = Field(default=30, ge=1, le=90, description="Only postings from the last N days.")
    target_postings: int = Field(default=100, ge=10, le=300, description="How many postings we aim to analyse.")
    seniority: str | None = Field(
        default=None,
        description="Seniority the user asked for (e.g. 'fresher', 'senior'). Kept for analysis, NEVER put in titles.",
    )
    work_mode: str | None = Field(
        default=None,
        description="remote, onsite or hybrid if the user asked. Kept for analysis, NEVER put in titles.",
    )


class BroadenTitles(BaseModel):
    """Extra job titles to try when a search returned too few postings."""

    titles: list[str] = Field(
        min_length=1, max_length=3,
        description="1-3 related job titles employers post for the same work, not already tried. No seniority words.",
    )


class WiderLocation(BaseModel):
    """A wider area to search when a city returned too few postings."""

    location: str = Field(
        description="The state, region or metro area that contains the location, as typed into a job site. "
        "Empty string if the location is already a state, region or whole country.",
    )


# --- Postings -------------------------------------------------------------------


class Posting(BaseModel):
    """One job ad, flattened from Adzuna's response."""

    id: str                          # Adzuna's ad id, used to dedupe
    title: str                       # job title as posted
    company: str | None              # employer display name
    location: str | None             # location display name
    created: datetime | None         # when the ad was posted (recency)
    description: str                 # Adzuna gives a snippet, not the full text
    salary_min: float | None         # lower bound as posted (period not stated by Adzuna)
    salary_max: float | None         # upper bound as posted
    salary_is_predicted: bool        # True = Adzuna's estimate, so NOT counted as disclosed pay
    contract_time: str | None = None  # full_time / part_time, when given
    url: str                         # link to the ad (evidence)


# --- Brief (filled in Phase 4; defined now for the state and the API contract) ---


class Insight(BaseModel):
    finding: str = Field(description="One specific finding, using only numbers from the provided stats.")
    confidence: Literal["High", "Medium", "Low"] = Field(description="Set in code from the evidence count.")
    postings_behind: int = Field(ge=0, description="How many postings support this finding.")


class Recommendations(BaseModel):
    job_title: str = Field(description="Suggested title for the job ad.")
    salary_band: str = Field(description="Suggested band, from the computed P25-P75 range.")
    lead_skills: list[str] = Field(description="Top skills to lead the job description with.")


class Outlook(BaseModel):
    rating: Literal["Favourable", "Competitive", "Hard to fill"]
    reason: str = Field(description="One line explaining the rating.")


class RunNotes(BaseModel):
    questions_asked: list[str]
    answers_given: list[str]
    postings_fetched: int
    postings_relevant: int
    fetch_attempts: int
    assumptions: list[str]
    errors: list[str]
    timings_ms: dict[str, int]


class MarketBrief(BaseModel):
    role: str
    location: str
    summary: str = Field(description="2-3 sentences on the market for this role and location.")
    insights: list[Insight]
    recommendations: Recommendations
    hiring_outlook: Outlook
    run_notes: RunNotes


# --- Graph state ----------------------------------------------------------------


class AgentState(TypedDict):
    request: HiringRequest                                  # the parsed hiring request
    clarity: ClarityCheck | None                            # latest clarity verdict (router reads it)
    clarify_rounds: int                                     # pauses so far (max 2)
    qa_log: Annotated[list[dict[str, str]], operator.add]   # {"question", "answer"} pairs, appended
    assumptions: Annotated[list[str], operator.add]         # assumptions we made, shown in run notes
    plan: SearchPlan | None                                 # the search plan
    messages: Annotated[list[Any], add_messages]            # fetch agent's tool conversation, cleared per attempt
    search_titles: list[str]                                # titles to search in the current fetch attempt
    postings: list[Posting]                                 # KEPT postings: deduped + passed the title filter
    fetch_attempt: int                                      # 1 = first fetch; up to 1 + 2 broadens
    fetch_log: Annotated[list[dict[str, Any]], operator.add]  # one entry per fetch attempt (counts, query, errors)
    country_fallback: bool                                  # True = country-wide postings stand in for the local market;
                                                            #   every insight's confidence is capped at Low (Phase 4)
    fetch_errors: Annotated[list[str], operator.add]        # Adzuna failures (rate limit, timeout...)
    errors: Annotated[list[str], operator.add]              # LLM/node failures, prefixed by node
    batch_results: Annotated[list[dict[str, Any]], operator.add]  # per-batch LLM results from Send (Phase 4)
    relevant_ids: list[str]                                 # posting ids judged relevant (Phase 4)
    skills: list[dict[str, Any]]                            # merged skill counts (Phase 4)
    stats: dict[str, Any] | None                            # code-computed numbers (Phase 3)
    brief: MarketBrief | None                               # the final brief (Phase 4)
    timings: Annotated[list[dict[str, Any]], operator.add]  # {"node", "ms"} per node run
    run_notes: Annotated[list[str], operator.add]           # human-readable notes about the run


def initial_state(raw_text: str, country: str | None = None, currency: str | None = None) -> AgentState:
    """A complete starting state: only the request is set, everything else is empty."""
    return {
        "request": HiringRequest(raw_text=raw_text, country=country, currency=currency),
        "clarity": None,
        "clarify_rounds": 0,
        "qa_log": [],
        "assumptions": [],
        "plan": None,
        "messages": [],
        "search_titles": [],
        "postings": [],
        "fetch_attempt": 0,
        "fetch_log": [],
        "country_fallback": False,
        "fetch_errors": [],
        "errors": [],
        "batch_results": [],
        "relevant_ids": [],
        "skills": [],
        "stats": None,
        "brief": None,
        "timings": [],
        "run_notes": [],
    }


# Pydantic classes the checkpointer is allowed to rebuild when it loads a saved state.
CHECKPOINT_TYPES: list[tuple[str, str]] = [
    ("scout.state", name)
    for name in (
        "HiringRequest", "ClarityCheck", "SearchPlan", "BroadenTitles", "WiderLocation", "Posting",
        "Insight", "Recommendations", "Outlook", "RunNotes", "MarketBrief",
    )
]
