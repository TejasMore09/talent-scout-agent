"""Batch analysis: the LLM reads postings in parallel batches (Send); code merges the answers.

    collect_postings --[route_enough]--> Send("analyse_batch", batch) x N --> merge_analysis

Each batch returns, per posting: relevant, overseas, seniority_level and skills (words only).
The graph's `max_concurrency` (set by the service from MAX_LLM_CONCURRENCY) caps how many
batches call the LLM at once. merge_analysis then merges skill aliases (each skill once per
posting) and decides which postings the stats use: relevant AND not overseas.
"""

import logging
import time
from typing import Any, Literal, TypedDict

from langgraph.types import Send

from scout import llm
from scout.analysis import fallback_analysis, filter_skills, merge_skill_aliases, split_by_relevance
from scout.config import COUNTRY_NAMES, get_settings
from scout.log_utils import timed_node
from scout.prompts import BATCH_ANALYSIS_SYSTEM, batch_postings_text
from scout.state import AgentState, BatchAnalysis, BatchResult, Posting, PostingAnalysis

logger = logging.getLogger("scout.nodes.analyse")

DESCRIPTION_CHARS = 350  # enough to read the job; keeps each batch prompt short and fast


class BatchInput(TypedDict):
    """What one Send branch receives (not the whole graph state)."""

    postings: list[Posting]          # the postings in this batch
    index: int                       # 1-based batch number
    count: int                       # number of batches
    role: str                        # the requested role, for the relevance judgement
    titles_searched: list[str]       # every title searched, incl. broadened ones: all count as the role
    country_code: str                # the requested country, for the overseas judgement


MIN_BATCH = 5  # below this, a call's fixed overhead (~1.5 s) outweighs the parallelism gained


def make_batches(postings: list[Posting], size: int, slots: int = 1) -> list[list[Posting]]:
    """At most `size` postings per batch, balanced: 61 postings at size 25 -> 21, 20, 20 (not 25, 25, 11),
    so parallel batches finish at about the same time.

    `slots` is how many batches run at once (MAX_LLM_CONCURRENCY). A batch's time grows with its size, so
    every wave is filled: 74 postings with 4 slots -> 4 batches of 18-19 (not 3 of 25), one wave."""
    count = -(-len(postings) // size)  # ceiling division
    waves = -(-count // max(1, slots))
    count = max(count, min(waves * slots, -(-len(postings) // MIN_BATCH)))
    base, extra = divmod(len(postings), count) if count else (0, 0)
    batches, start = [], 0
    for i in range(count):
        end = start + base + (1 if i < extra else 0)
        batches.append(postings[start:end])
        start = end
    return batches


def requested_role(state: AgentState) -> str:
    """The role as planned (after any clarifying answers): "Engineer" + "Software" -> "Software Engineer"."""
    plan, request = state["plan"], state["request"]
    if plan and plan.title_variants:
        return plan.title_variants[0]
    return request.role or "the requested role"


def titles_searched(state: AgentState) -> list[str]:
    """Every title searched across all fetch attempts, in order. After broadening ("Underwater Welder"
    -> "Welder") the wider titles are what the brief is about, so they count as relevant too."""
    titles = list(state["plan"].title_variants) if state["plan"] else []
    for entry in state["fetch_log"]:
        titles.extend(entry.get("titles", []))
    return list(dict.fromkeys(titles))


def fan_out_batches(state: AgentState) -> list[Send] | Literal["merge_analysis"]:
    """One Send per batch (at most BATCH_SIZE kept postings, filling MAX_LLM_CONCURRENCY slots);
    straight to merge if there are none."""
    postings = state["postings"]
    if not postings:
        return "merge_analysis"
    plan = state["plan"]
    role = requested_role(state)
    settings = get_settings()
    country = plan.country_code if plan else settings.adzuna_default_country
    batches = make_batches(postings, max(1, settings.batch_size), settings.max_llm_concurrency)
    searched = titles_searched(state)
    return [
        Send("analyse_batch", BatchInput(postings=batch, index=i, count=len(batches), role=role,
                                         titles_searched=searched, country_code=country))
        for i, batch in enumerate(batches, start=1)
    ]


def batch_rows(postings: list[Posting]) -> list[tuple[str, str, str, str, str]]:
    return [
        (p.id, p.title, p.company or "unknown employer", p.location or "unknown location",
         " ".join(p.description.split())[:DESCRIPTION_CHARS])
        for p in postings
    ]


def clean_answer(item: PostingAnalysis) -> PostingAnalysis:
    """Tidy one LLM answer: id without brackets, short non-empty skills, at most 8."""
    skills = [s.strip() for s in item.skills if s.strip() and len(s.strip()) <= 40][:8]
    return item.model_copy(update={"id": item.id.strip(" []"), "skills": skills, "source": "llm"})


def match_answers(postings: list[Posting], result: BatchAnalysis | None) -> list[PostingAnalysis]:
    """One analysis per posting, in posting order: the LLM's answer, or the code fallback if it gave none.
    Answers for ids not in the batch are ignored."""
    answered: dict[str, PostingAnalysis] = {}
    for item in result.postings if result else []:
        cleaned = clean_answer(item)
        answered.setdefault(cleaned.id, cleaned)
    return [answered.get(p.id) or fallback_analysis(p) for p in postings]


async def analyse_batch(state: BatchInput) -> dict[str, Any]:
    """Ask the LLM to read one batch (`state` is this branch's Send payload, not the graph state).
    Never raises: missing answers are filled in code and logged."""
    start = time.perf_counter()
    batch = state
    postings, index, count = batch["postings"], batch["index"], batch["count"]
    country = COUNTRY_NAMES.get(batch["country_code"], batch["country_code"].upper())
    result = await llm.structured_call(
        BatchAnalysis,
        BATCH_ANALYSIS_SYSTEM.format(country=country),
        batch_postings_text(batch["role"], batch["titles_searched"], batch_rows(postings)),
        fast=True,
    )
    analyses = match_answers(postings, result)
    by_llm = sum(1 for a in analyses if a.source == "llm")
    errors = []
    if result is None:
        errors.append(f"analyse_batch {index}/{count}: LLM gave no answer; {len(postings)} postings kept as "
                      "relevant, level from title, skills not read")
    elif by_llm < len(postings):
        errors.append(f"analyse_batch {index}/{count}: LLM skipped {len(postings) - by_llm} postings; "
                      "kept as relevant, level from title, skills not read")

    ms = round((time.perf_counter() - start) * 1000)
    logger.info("node=analyse_batch batch=%d/%d postings=%d by_llm=%d duration_ms=%d",
                index, count, len(postings), by_llm, ms)
    relevant = sum(1 for a in analyses if a.relevant and not a.overseas)
    overseas = sum(1 for a in analyses if a.overseas)
    return {
        "batch_results": [BatchResult(index=index, count=count, size=len(postings), ms=ms,
                                      analysed_by_llm=by_llm, postings=analyses)],
        "run_notes": [(f"Batch {index}/{count}: {len(postings)} postings → {relevant} relevant, "
                       f"{overseas} overseas ({ms / 1000:.1f} s)")],
        "errors": errors,
        "timings": [{"node": f"analyse_batch_{index}", "ms": ms}],
    }


@timed_node("merge_analysis")
async def merge_analysis(state: AgentState) -> dict[str, Any]:
    """Merge the batches: one analysis per kept posting, skill aliases merged, relevance decided."""
    answered: dict[str, PostingAnalysis] = {}
    for batch in sorted(state["batch_results"], key=lambda b: b.index):
        for item in batch.postings:
            answered.setdefault(item.id, item)
    postings = state["postings"]
    merged = merge_skill_aliases([answered.get(p.id) or fallback_analysis(p) for p in postings])
    analyses, dropped = filter_skills(merged, titles_searched(state))
    kept, overseas, unrelated = split_by_relevance(postings, {a.id: a for a in analyses})
    notes = [(f"Relevance: {len(postings)} analysed → {len(kept)} relevant. Excluded {len(overseas)} overseas "
              f"postings and {len(unrelated)} not relevant to the role.")]
    if dropped:
        shown = ", ".join(dropped[:5]) + (", …" if len(dropped) > 5 else "")
        notes.append(f"Skills: dropped {len(dropped)} vague or role-restating skill names ({shown})")
    return {
        "posting_analysis": analyses,
        "relevant_ids": [p.id for p in kept],
        "run_notes": notes,
    }
