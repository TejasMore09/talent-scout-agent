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


class RequestUnderstanding(BaseModel):
    """One LLM answer for understand_request: the parsed request and the clarity verdict together."""

    request: HiringRequest = Field(description="The structured hiring request.")
    clarity: ClarityCheck = Field(description="Whether the request is specific enough to search.")


class SearchPlan(BaseModel):
    """How we will search Adzuna for this request."""

    title_variants: list[str] = Field(
        min_length=1, max_length=5, description="2-4 job titles employers use for this role, most common first."
    )
    location: str = Field(description="Location to search, as Adzuna's 'where' parameter, e.g. 'Bangalore'.")
    country_code: str = Field(description="Two-letter ISO code, lowercase, of the country the location is in, "
                                          "e.g. 'in', 'us', 'gb'; 'jp' for Tokyo even though Adzuna has no Japan.")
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


# --- Batch analysis (LLM reads words; Phase 4) -------------------------------------

SeniorityLevel = Literal["intern", "junior", "mid", "senior", "unknown"]


class PostingAnalysis(BaseModel):
    """The LLM's reading of one posting. Code counts these; the LLM never counts."""

    id: str = Field(description="The posting id exactly as given.")
    relevant: bool = Field(description="True if the job is the requested role (same kind of work), not another job.")
    overseas: bool = Field(
        description="True if the job itself is located outside the requested country "
        "(e.g. 'Welder for Dubai' advertised in India). Remote jobs for employers in the country are not overseas.",
    )
    seniority_level: SeniorityLevel = Field(
        description="Level the ad targets: intern, junior (fresher/graduate/entry), mid, senior (incl. lead), "
        "or unknown if the ad does not say.",
    )
    skills: list[str] = Field(
        default_factory=list, max_length=8,
        description="Up to 8 concrete skills, tools or certifications the ad asks for, short names "
        "(e.g. 'SQL', 'Power BI', 'TIG welding'). No generic phrases like 'team player'.",
    )
    source: Literal["llm", "code"] = Field(default="llm", description="Leave as 'llm'.")


class BatchAnalysis(BaseModel):
    """One result per posting in the batch."""

    postings: list[PostingAnalysis] = Field(description="Exactly one entry per posting id given.")


class BatchResult(BaseModel):
    """What one analyse_batch run produced (one Send branch)."""

    index: int                       # 1-based batch number
    count: int                       # number of batches in this run
    size: int                        # postings in this batch
    ms: int                          # duration of this batch
    analysed_by_llm: int             # postings the LLM answered for; the rest were filled in code
    postings: list[PostingAnalysis]

# --- Market stats (computed in code, Phase 3) ------------------------------------
# Every number here comes from Python over the postings. `MarketStats.evidence` maps each
# number's path (e.g. "pay.median") to the posting ids behind it.

Confidence = Literal["High", "Medium", "Low"]
OutlookRating = Literal["Favourable", "Competitive", "Hard to fill"]


class RecencyStats(BaseModel):
    le_7d: int                       # posted in the last 7 days (cumulative buckets)
    le_14d: int                      # ... last 14 days (includes le_7d)
    le_30d: int                      # ... last 30 days (includes le_14d)
    older: int                       # more than 30 days old
    unknown_date: int                # no posting date
    share_7d: float                  # le_7d / postings with a known date (0..1)


class EmployerCount(BaseModel):
    name: str                        # display name as first seen
    count: int                       # postings from this employer
    posting_ids: list[str]


class SalaryBucket(BaseModel):
    min: float                       # annualised, in the reported currency
    max: float
    count: int
    posting_ids: list[str]


class FxConversion(BaseModel):
    from_currency: str
    to_currency: str
    rate: float                      # multiply local amounts by this
    rate_date: str
    source: str


class PostingPay(BaseModel):
    """How one posting's disclosed salary was read (so the UI can show and sort pay on one basis)."""

    period: Literal["hourly", "daily", "monthly", "annual"] | None  # detected period; None if excluded
    annual: float | None             # annualised midpoint in the reported currency; None if excluded
    used: bool                       # True = feeds median/P25/P75; False = excluded (ambiguous/implausible)


class PayStats(BaseModel):
    currency: str                    # local currency, or the requested one if converted
    period: Literal["annual"] = "annual"
    disclosed_count: int             # employer-disclosed salary (Adzuna estimates never count)
    predicted_only_count: int        # only Adzuna's estimate: counted, never used
    no_pay_count: int
    disclosure_share: float          # disclosed / all postings (0..1)
    used_count: int                  # disclosed AND a plausible amount: these feed the numbers below
    excluded_implausible: int        # disclosed but an ambiguous range (max > 8x min) or implausible amount
    periods: dict[str, int]          # detected period of the used salaries: hourly/daily/monthly/annual
    median: float | None             # of salary midpoints, annualised
    p25: float | None
    p75: float | None
    spread: float | None             # p75 / p25
    distribution: list[SalaryBucket]
    fx: FxConversion | None = None
    note: str | None = None          # e.g. "based on only 5 postings"
    by_posting: dict[str, PostingPay] = {}  # posting id -> period + annualised pay, disclosed salaries only


class ConfidenceLevels(BaseModel):
    demand: Confidence
    pay: Confidence
    skills: Confidence               # from postings with at least one skill read
    outlook: Confidence
    reasons: dict[str, str]          # why each level, e.g. "74 postings (High needs 30+)"


class OutlookAssessment(BaseModel):
    rating: OutlookRating            # demand-side heuristic; candidate supply is not measured
    total_points: int                # 0..7
    points: dict[str, int]           # per signal
    signals: dict[str, float | int | None]  # kept, share_7d, distinct_employers, pay_spread
    limited_data: bool               # kept < 10 or country fallback: the guard applied
    basis: str                       # plain-language basis; the brief's reason must reflect it
    max_points: dict[str, int] = {}  # most points each signal can give (2/2/2/1), so the UI need not copy them
    rating_bands: dict[OutlookRating, list[int]] = {}  # rating -> [min, max] total points, e.g. "Competitive": [3, 4]


class SkillCount(BaseModel):
    skill: str                       # canonical name after the alias merge
    count: int                       # postings asking for it (once per posting)
    employers: int                   # distinct employers asking for it (the ranking key)
    share: float                     # count / relevant postings (0..1)
    posting_ids: list[str]


class Funnel(BaseModel):
    """One funnel for every count in the brief: run notes, key numbers and the summary all read it."""

    fetched: int                     # raw postings from Adzuna, all attempts (traced via fetch_log)
    unique: int                      # after dedupe (traced via fetch_log)
    after_title_filter: int          # kept: deduped and passed the title filter
    analysed: int                    # read by the batch analysis (LLM or code fallback)
    relevant: int                    # relevant and in-country: every stat uses these
    excluded_overseas: int
    excluded_not_relevant: int


class EmployerConcentration(BaseModel):
    name: str                        # the top employer
    count: int                       # its relevant postings
    share: float                     # count / relevant postings (> 0.20 to be flagged)


class SeniorityStats(BaseModel):
    requested: str                   # the user's word, e.g. "fresher"
    level: SeniorityLevel            # what it maps to, e.g. "junior"
    counts: dict[str, int]           # postings per level (intern/junior/mid/senior/unknown)
    matched: int                     # postings at the requested level
    share_requested: float           # matched / relevant postings (0..1)


class RecommendationStats(BaseModel):
    job_title: str | None            # most common relevant title, seniority words and suffixes removed
    job_title_count: int             # postings using that title
    salary_band: str | None          # P25-P75, rounded, with currency and period; None if no pay
    salary_low: float | None         # the rounded band edges, as shown in salary_band
    salary_high: float | None
    lead_skills: list[str]           # top 3-5 skills seen in at least 2 postings

class MarketStats(BaseModel):
    as_of: datetime                  # "now" used for recency, so reruns give the same numbers
    postings_fetched: int            # raw fetched across attempts (traced via fetch_log, not evidence)
    postings_relevant: int           # postings the stats are computed on
    recency: RecencyStats
    top_employers: list[EmployerCount]
    distinct_employers: int
    unknown_employer: int            # postings with no company name
    pay: PayStats
    confidence: ConfidenceLevels
    outlook: OutlookAssessment
    excluded_overseas: int = 0       # judged to be jobs outside the country: not in any stat
    excluded_not_relevant: int = 0   # judged to be another job: not in any stat
    skills: list[SkillCount] = []    # top 10
    postings_with_skills: int = 0    # postings with at least one skill read (skills confidence)
    funnel: Funnel | None = None     # fetched -> unique -> title filter -> analysed -> relevant
    employer_concentration: EmployerConcentration | None = None  # top employer > 20% of relevant postings
    seniority: SeniorityStats | None = None  # only when the user asked for a seniority
    recommendation: RecommendationStats | None = None
    evidence: dict[str, list[str]]   # number path -> posting ids behind it


# --- Brief (Phase 4) -------------------------------------------------------------
# The LLM fills MarketBrief via with_structured_output, but it only owns the WORDS: the summary,
# each insight's finding + evidence_keys, and the outlook reason. Code overwrites every other
# field (confidence, postings_behind, recommendations, rating, role, location, run notes).


class Insight(BaseModel):
    finding: str = Field(description="One specific finding in one sentence, using only numbers from the facts, "
                                     "written exactly as they appear there.")
    evidence_keys: list[str] = Field(
        default_factory=list,
        description="The [keys] of the facts this finding uses, e.g. ['pay.median']. At least one.",
    )
    confidence: Confidence = Field(default="Low", description="Set in code; leave the default.")
    postings_behind: int = Field(default=0, ge=0, description="Set in code; leave the default.")


class Recommendations(BaseModel):
    job_title: str = Field(description="Copy the job title given.")
    salary_band: str = Field(description="Copy the salary band given.")
    lead_skills: list[str] = Field(description="Copy the lead skills given.")


class Outlook(BaseModel):
    rating: OutlookRating = Field(description="Copy the rating given.")
    reason: str = Field(description="One line explaining the rating from its basis, with its numbers.")


class RunNotes(BaseModel):
    questions_asked: list[str] = Field(default_factory=list)
    answers_given: list[str] = Field(default_factory=list)
    postings_fetched: int = 0
    postings_relevant: int = 0
    fetch_attempts: int = 0
    assumptions: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    timings_ms: dict[str, int] = Field(default_factory=dict)


class MarketBrief(BaseModel):
    role: str = Field(default="", description="Filled in code; leave empty.")
    location: str = Field(default="", description="Filled in code; leave empty.")
    summary: str = Field(description="2-3 sentences on the market for this role and location, "
                                     "using only numbers from the facts.")
    insights: list[Insight] = Field(description="3-5 insights, each citing the fact keys it uses.")
    recommendations: Recommendations
    hiring_outlook: Outlook
    run_notes: RunNotes = Field(default_factory=RunNotes, description="Filled in code; leave empty.")


class SentenceFix(BaseModel):
    """A sentence rewritten so that every number in it comes from the facts."""

    sentence: str = Field(description="The rewritten sentence, or an empty string if it cannot be supported.")

# --- Graph state ----------------------------------------------------------------


class AgentState(TypedDict):
    request: HiringRequest                                  # the parsed hiring request
    clarity: ClarityCheck | None                            # latest clarity verdict (router reads it)
    clarify_rounds: int                                     # pauses so far (max 2)
    qa_log: Annotated[list[dict[str, str]], operator.add]   # {"question", "answer"} pairs, appended
    assumptions: Annotated[list[str], operator.add]         # assumptions we made, shown in run notes
    review_plan: bool                                       # opt-in: pause after planning so the user approves/edits
    plan: SearchPlan | None                                 # the search plan (after the user's edits, if reviewed)
    messages: Annotated[list[Any], add_messages]            # fetch agent's tool conversation, cleared per attempt
    search_titles: list[str]                                # titles to search in the current fetch attempt
    postings: list[Posting]                                 # KEPT postings: deduped + passed the title filter
    fetch_attempt: int                                      # 1 = first fetch; up to 1 + 2 broadens
    fetch_log: Annotated[list[dict[str, Any]], operator.add]  # one entry per fetch attempt (counts, query, errors)
    country_fallback: bool                                  # True = country-wide postings stand in for local ones;
                                                            #   every insight's confidence is capped at Low (Phase 4)
    fetch_errors: Annotated[list[str], operator.add]        # Adzuna failures (rate limit, timeout...)
    errors: Annotated[list[str], operator.add]              # LLM/node failures, prefixed by node
    batch_results: Annotated[list[BatchResult], operator.add]  # one per Send branch (analyse_batch)
    posting_analysis: list[PostingAnalysis]                 # merged: one per kept posting, skills alias-merged
    relevant_ids: list[str] | None                          # relevant AND not overseas; None = not analysed yet
    stats: MarketStats | None                               # code-computed numbers + evidence (Phase 3-4)
    brief: MarketBrief | None                               # the final brief (Phase 4)
    brief_markdown: str | None                              # the brief rendered as Markdown (render node)
    timings: Annotated[list[dict[str, Any]], operator.add]  # {"node", "ms"} per node run
    run_notes: Annotated[list[str], operator.add]           # human-readable notes about the run


def initial_state(raw_text: str, country: str | None = None, currency: str | None = None,
                  review_plan: bool = False) -> AgentState:
    """A complete starting state: only the request is set, everything else is empty."""
    return {
        "request": HiringRequest(raw_text=raw_text, country=country, currency=currency),
        "clarity": None,
        "clarify_rounds": 0,
        "qa_log": [],
        "assumptions": [],
        "review_plan": review_plan,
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
        "posting_analysis": [],
        "relevant_ids": None,
        "stats": None,
        "brief": None,
        "brief_markdown": None,
        "timings": [],
        "run_notes": [],
    }


# Pydantic classes the checkpointer is allowed to rebuild when it loads a saved state.
CHECKPOINT_TYPES: list[tuple[str, str]] = [
    ("scout.state", name)
    for name in (
        "HiringRequest", "ClarityCheck", "SearchPlan", "BroadenTitles", "WiderLocation", "Posting",
        "RecencyStats", "EmployerCount", "SalaryBucket", "FxConversion", "PayStats", "ConfidenceLevels",
        "OutlookAssessment", "MarketStats", "PostingPay", "PostingAnalysis", "BatchAnalysis", "BatchResult",
        "SkillCount", "Funnel", "EmployerConcentration",
        "SeniorityStats", "RecommendationStats",
        "Insight", "Recommendations", "Outlook", "RunNotes", "MarketBrief", "SentenceFix",
    )
]
