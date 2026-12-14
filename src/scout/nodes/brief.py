"""write_brief: the LLM writes the words, code owns every number and every rating.

1. Code turns the stats into FACTS: [key] + a sentence with the exact numbers + confidence.
2. The LLM fills MarketBrief via with_structured_output (summary, insights citing fact keys,
   the outlook reason). Recommendations and the rating are given to it to copy.
3. Code overwrites everything it owns: recommendations, rating, insight confidence and
   postings_behind (from the cited keys' evidence), role, location, run notes. It adds the
   seniority insight itself.
4. The number validator checks every number in the summary, insights and reason. A failing
   sentence is regenerated once with the exact facts; if it still fails it is dropped and logged.
If the LLM gives no brief, code writes a plain template brief from the facts.
"""

import asyncio
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from scout import llm
from scout.analysis import confidence_for
from scout.config import COUNTRY_NAMES
from scout.log_utils import timed_node
from scout.nodes.analyse import requested_role
from scout.prompts import BRIEF_SYSTEM, SENTENCE_FIX_SYSTEM
from scout.state import (
    AgentState,
    Confidence,
    Insight,
    MarketBrief,
    MarketStats,
    Outlook,
    RecencyStats,
    Recommendations,
    RunNotes,
    SentenceFix,
)
from scout.validator import allowed_numbers, split_sentences, unsupported_numbers

logger = logging.getLogger("scout.nodes.brief")

Dimension = Literal["demand", "pay", "skills"]
MAX_INSIGHTS = 5
NO_BAND = "Not enough disclosed pay to suggest a band"
_LEVEL_ORDER: dict[Confidence, int] = {"Low": 0, "Medium": 1, "High": 2}


@dataclass(frozen=True)
class Fact:
    key: str                 # a stats path with evidence, e.g. "pay.median"
    text: str                # the fact in words, with the exact numbers
    confidence: Confidence   # its dimension's level, lowered by its own count (a skill in 5 postings is Low)

    def line(self) -> str:
        return f"[{self.key}] {self.text} (confidence {self.confidence})"


def money(amount: float, currency: str) -> str:
    return f"{currency} {amount:,.0f}"


def fact_confidence(stats: MarketStats, dimension: Dimension, own_count: int | None = None) -> Confidence:
    """The dimension's level (already capped for broadening / country fallback), lowered to what the
    fact's own posting count supports, e.g. one employer's 3 postings or one skill's 5 postings."""
    level = {"demand": stats.confidence.demand, "pay": stats.confidence.pay,
             "skills": stats.confidence.skills}[dimension]
    if own_count is None:
        return level
    return lowest([level, confidence_for(own_count, "skills" if dimension == "skills" else "demand")[0]])


def recency_text(rec: RecencyStats) -> str:
    """"41 of 84 dated postings (49%) were posted in the last 7 days": count, base and share in one clause,
    so the writer cannot attach the count to the wrong noun."""
    dated = rec.le_30d + rec.older          # le_30d already includes the 7- and 14-day buckets
    return f"{rec.le_7d} of {dated} dated postings ({rec.share_7d:.0%}) were posted in the last 7 days"


def brief_facts(stats: MarketStats, country_name: str) -> list[Fact]:
    """The numbers the brief may use, worded by code. Only keys with evidence are kept."""
    demand, pay_level = fact_confidence(stats, "demand"), fact_confidence(stats, "pay")
    funnel = stats.funnel
    if funnel is not None:
        text = (f"Of {funnel.fetched} postings fetched, {funnel.after_title_filter} passed the title filter and "
                f"{funnel.relevant} were relevant ({funnel.excluded_not_relevant} not relevant and "
                f"{funnel.excluded_overseas} overseas excluded)")
    else:
        text = f"{stats.postings_relevant} relevant postings were analysed"
    facts = [Fact("postings_relevant", text, demand)]
    if stats.excluded_overseas:
        facts.append(Fact("excluded_overseas", f"{stats.excluded_overseas} postings were for jobs outside "
                                               f"{country_name} and were excluded", demand))
    rec = stats.recency
    facts.append(Fact("recency.share_7d", recency_text(rec), demand))
    facts.append(Fact("distinct_employers", f"{stats.distinct_employers} different employers are hiring", demand))
    for i, employer in enumerate(stats.top_employers[:3]):
        facts.append(Fact(f"top_employers.{i}.count", f"{employer.name} has {employer.count} postings",
                          fact_confidence(stats, "demand", employer.count)))

    pay = stats.pay
    if pay.median is not None and pay.p25 is not None and pay.p75 is not None:
        few = f" (based on only {pay.used_count} postings)" if pay.note and "only" in pay.note else ""
        facts.append(Fact("pay.median", f"Median disclosed pay is {money(pay.median, pay.currency)} per year, from "
                                        f"{pay.used_count} postings with disclosed pay{few}", pay_level))
        spread = f"; P75 is {pay.spread:.2f}x P25" if pay.spread is not None else ""
        facts.append(Fact("pay.p25", f"The middle half of disclosed pay is {money(pay.p25, pay.currency)} to "
                                     f"{money(pay.p75, pay.currency)} per year{spread}", pay_level))
    facts.append(Fact("pay.disclosure_share", f"{pay.disclosure_share:.0%} of postings disclose pay "
                                              f"({pay.disclosed_count} postings); {pay.predicted_only_count} more show "
                                              "only Adzuna estimates, which are not used", pay_level))
    for i, skill in enumerate(stats.skills[:5]):
        employers = "1 employer" if skill.employers == 1 else f"{skill.employers} employers"
        facts.append(Fact(f"skills.{i}.count", f"{skill.skill} is asked for in {skill.count} postings "
                                               f"({skill.share:.0%}) from {employers}",
                          fact_confidence(stats, "skills", skill.employers)))
    return [f for f in facts if stats.evidence.get(f.key)]



def brief_prompt(role: str, location: str, stats: MarketStats, facts: list[Fact]) -> str:
    rec = stats.recommendation
    lines = [f"Role: {role}", f"Location: {location}", "", "FACTS (use only these numbers):"]
    lines += [fact.line() for fact in facts]
    lines += [
        "",
        "Recommendations to copy exactly:",
        f"- job_title: {rec.job_title if rec and rec.job_title else role}",
        f"- salary_band: {rec.salary_band if rec and rec.salary_band else NO_BAND}",
        f"- lead_skills: {', '.join(rec.lead_skills) if rec else ''}",
        "",
        f"Hiring outlook to copy: rating = {stats.outlook.rating}; basis: {stats.outlook.basis}",
    ]
    return "\n".join(lines)


# --- Code-owned fields ----------------------------------------------------------------------


def lowest(levels: list[Confidence]) -> Confidence:
    return min(levels, key=lambda level: _LEVEL_ORDER[level]) if levels else "Low"


def ground_insight(insight: Insight, stats: MarketStats, facts: dict[str, Fact]) -> Insight | None:
    """Keep only cited keys that are facts; set confidence (lowest of its dimensions) and postings_behind
    (union of the keys' evidence). None if no valid key is left."""
    keys = list(dict.fromkeys(k.strip(" []") for k in insight.evidence_keys if k.strip(" []") in facts))
    if not keys:
        return None
    ids = {pid for key in keys for pid in stats.evidence[key]}
    level = lowest([facts[key].confidence for key in keys])
    return insight.model_copy(update={"evidence_keys": keys, "confidence": level, "postings_behind": len(ids)})


def concentration_insight(stats: MarketStats) -> Insight | None:
    """Written in code: one employer posted more than 20% of the relevant postings."""
    conc = stats.employer_concentration
    if conc is None:
        return None
    finding = (f"{conc.name} posted {conc.count} of {stats.postings_relevant} relevant postings ({conc.share:.0%}), "
               "so counts lean on one employer")
    return Insight(finding=finding, evidence_keys=["employer_concentration.share"],
                   confidence=stats.confidence.demand, postings_behind=conc.count)


# Hedging the LLM sometimes adds; the confidence chip already says how strong the evidence is.
_FILLER_START = re.compile(r"^(the\s+)?(\w+\s+)?evidence\s+(is|remains)\s+limited\b"
                           r"(\s+(because|as|since)\s+|[^,.]*,\s*((but|and|as|so|with)\s+)?)", re.IGNORECASE)
_FILLER_INLINE = [
    re.compile(r",?\s*(though|but|while|where|and)?\s*(the\s+)?evidence\s+(is|remains)\s+limited"
               r"(\s+(for|on|regarding)\b)?", re.IGNORECASE),
    re.compile(r",?\s*(based\s+on|with)\s+limited\s+evidence\b", re.IGNORECASE),
    re.compile(r"(^|\s+)limited\s+evidence\s+(shows|showing|suggests|suggesting)\b", re.IGNORECASE),
]


def strip_filler(text: str) -> str:
    """Remove "evidence is limited"-style hedging and tidy the sentence that is left."""
    cleaned = _FILLER_START.sub("", text.strip())
    for pattern in _FILLER_INLINE:
        cleaned = pattern.sub("", cleaned)
    cleaned = re.sub(r"\s+([,.;)])", r"\1", re.sub(r"\s{2,}", " ", cleaned)).strip(" ,;")
    if not cleaned:
        return text
    cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned if cleaned.endswith((".", "!", "?")) else f"{cleaned}."


def seniority_insight(stats: MarketStats) -> Insight | None:
    """Written in code: the share of postings at the level the user asked for."""
    sen = stats.seniority
    if sen is None or not stats.postings_relevant:
        return None
    lead = "Only " if sen.share_requested < 0.25 else ""
    finding = (f"{lead}{sen.share_requested:.0%} of relevant postings ({sen.matched} of {stats.postings_relevant}) "
               f"target {sen.level}-level candidates ('{sen.requested}' requested)")
    return Insight(finding=finding, evidence_keys=["seniority.share_requested"] if sen.matched else [],
                   confidence=stats.confidence.demand, postings_behind=sen.matched)


def recommendations(stats: MarketStats, role: str) -> Recommendations:
    rec = stats.recommendation
    return Recommendations(
        job_title=(rec.job_title if rec and rec.job_title else role),
        salary_band=(rec.salary_band if rec and rec.salary_band else NO_BAND),
        lead_skills=(rec.lead_skills if rec else []),
    )


def run_notes(state: AgentState, stats: MarketStats, extra_errors: list[str]) -> RunNotes:
    timings: dict[str, int] = {}
    for entry in state["timings"]:
        timings[entry["node"]] = timings.get(entry["node"], 0) + entry["ms"]
    return RunNotes(
        questions_asked=[item["question"] for item in state["qa_log"]],
        answers_given=[item["answer"] for item in state["qa_log"]],
        postings_fetched=stats.postings_fetched,
        postings_relevant=stats.postings_relevant,
        fetch_attempts=state["fetch_attempt"],
        assumptions=list(state["assumptions"]),
        errors=[*state["fetch_errors"], *state["errors"], *extra_errors],
        timings_ms=timings,
    )


def template_brief(stats: MarketStats, facts: list[Fact]) -> MarketBrief:
    """Used when the LLM gives no brief: the facts themselves, as plain sentences."""
    by_key = {f.key: f for f in facts}
    lead = [by_key[k].text for k in ("postings_relevant", "recency.share_7d", "pay.median") if k in by_key]
    summary = ". ".join(lead) + f". Hiring outlook: {stats.outlook.rating}."
    insights = [Insight(finding=f.text + ".", evidence_keys=[f.key]) for f in facts[1:MAX_INSIGHTS + 1]]
    return MarketBrief(summary=summary, insights=insights, recommendations=recommendations(stats, ""),
                       hiring_outlook=Outlook(rating=stats.outlook.rating, reason=stats.outlook.basis))


# --- Validation -------------------------------------------------------------------------


async def fix_sentence(sentence: str, facts_text: str) -> str:
    result = await llm.structured_call(SentenceFix, SENTENCE_FIX_SYSTEM,
                                       f"FACTS:\n{facts_text}\n\nSentence:\n{sentence}", fast=True)
    return result.sentence.strip() if result else ""


async def checked(text: str, allowed: list[float], facts_text: str, log: list[str]) -> str | None:
    """`text` if all its numbers are supported; else one regeneration; else None (logged)."""
    bad = unsupported_numbers(text, allowed)
    if not bad:
        return text
    fixed = await fix_sentence(text, facts_text)
    if fixed and not unsupported_numbers(fixed, allowed):
        log.append(f"validator: regenerated a sentence with unsupported numbers ({', '.join(bad)})")
        return fixed
    log.append(f"validator: dropped a sentence with unsupported numbers ({', '.join(bad)}): {text!r}")
    return None


async def validate_brief(brief: MarketBrief, stats: MarketStats, facts: list[Fact],
                         log: list[str]) -> MarketBrief:
    """Check every number in the summary, the insights and the outlook reason against the stats."""
    facts_text = "\n".join(f.line() for f in facts)
    allowed = allowed_numbers(stats, [f.text for f in facts] + [stats.outlook.basis])
    sentences = split_sentences(brief.summary)
    results = await asyncio.gather(
        *(checked(s, allowed, facts_text, log) for s in sentences),
        *(checked(i.finding, allowed, facts_text, log) for i in brief.insights),
        checked(brief.hiring_outlook.reason, allowed, facts_text, log),
    )
    summary_parts = [s for s in results[:len(sentences)] if s]
    findings = results[len(sentences):len(sentences) + len(brief.insights)]
    reason = results[-1] or stats.outlook.basis
    insights = [i.model_copy(update={"finding": f}) for i, f in zip(brief.insights, findings, strict=True) if f]
    summary = " ".join(summary_parts) or template_brief(stats, facts).summary
    return brief.model_copy(update={"summary": summary, "insights": insights,
                                    "hiring_outlook": brief.hiring_outlook.model_copy(update={"reason": reason})})


# --- Node -----------------------------------------------------------------------------------


def problems(log: list[str]) -> list[str]:
    """Log lines that are errors (drops, no brief); a successful regeneration is only a note."""
    return [line for line in log if "regenerated" not in line]


def searched_location(values: Mapping[str, Any]) -> str | None:
    """The place first searched (broadening later widens the plan's location), without any proxy label."""
    plan, request, fetch_log = values.get("plan"), values.get("request"), values.get("fetch_log") or []
    first = fetch_log[0].get("location") if fetch_log else None
    return first or (plan.location if plan else None) or (request.location if request else None) or None


def place(state: AgentState) -> tuple[str, str, str]:
    """(role, location, country name) for the brief. The location is the one first searched, labelled
    when country-wide postings stand in for it."""
    plan = state["plan"]
    role = requested_role(state)
    code = plan.country_code if plan else ""
    country = COUNTRY_NAMES.get(code, code.upper())
    location = searched_location(state) or country
    if state["country_fallback"]:
        location = f"{location} ({country}-wide postings used as a proxy)"
    return role, location, country


async def finalise(draft: MarketBrief, state: AgentState, stats: MarketStats, facts: list[Fact],
                   log: list[str]) -> MarketBrief:
    """Overwrite every code-owned field, ground and validate the LLM's words, add the seniority insight."""
    role, location, _ = place(state)
    by_key = {f.key: f for f in facts}
    insights = []
    for insight in draft.insights[:MAX_INSIGHTS]:
        grounded = ground_insight(insight, stats, by_key)
        if grounded is None:
            log.append(f"validator: dropped an insight that cites no fact: {insight.finding!r}")
        else:
            insights.append(grounded)
    reason = stats.outlook.basis if stats.outlook.limited_data else draft.hiring_outlook.reason
    insights = [i.model_copy(update={"finding": strip_filler(i.finding)}) for i in insights]
    brief = draft.model_copy(update={
        "role": role, "location": location, "insights": insights, "summary": strip_filler(draft.summary),
        "recommendations": recommendations(stats, role),
        "hiring_outlook": Outlook(rating=stats.outlook.rating, reason=reason),
    })
    brief = await validate_brief(brief, stats, facts, log)
    for extra in (concentration_insight(stats), seniority_insight(stats)):
        if extra is not None:
            brief.insights.append(extra)
    return brief.model_copy(update={"run_notes": run_notes(state, stats, problems(log))})


@timed_node("write_brief")
async def write_brief(state: AgentState) -> dict[str, Any]:
    stats = state["stats"]
    if stats is None:
        return {"errors": ["write_brief: no stats to write a brief from"]}
    role, location, country_name = place(state)
    facts = brief_facts(stats, country_name)
    draft = await llm.structured_call(MarketBrief, BRIEF_SYSTEM, brief_prompt(role, location, stats, facts),
                                      fast=True)
    log: list[str] = []
    if draft is None:
        log.append("write_brief: LLM gave no brief; wrote a template brief from the facts")
        draft = template_brief(stats, facts)
    brief = await finalise(draft, state, stats, facts, log)
    for line in log:
        logger.warning(line)
    kept = len(brief.insights)
    return {
        "brief": brief,
        "run_notes": [f"Brief: {kept} insights, outlook {brief.hiring_outlook.rating}", *log],
        "errors": problems(log),
    }
