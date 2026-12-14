"""compute_stats: every number for the brief, computed in code (no LLM).

Reads the kept postings plus the batch analysis: overseas and not-relevant postings are
excluded from every stat and counted. Stores a typed MarketStats with the posting ids behind
each number. Run notes summarise it in words.
"""

from datetime import UTC, datetime
from typing import Any

from scout.analysis import build_stats, funnel_line
from scout.config import COUNTRY_CURRENCY, FX_PER_EUR, get_settings
from scout.log_utils import timed_node
from scout.state import AgentState, MarketStats, PostingAnalysis


def analysis_lookup(state: AgentState) -> dict[str, PostingAnalysis] | None:
    """Posting id -> analysis, or None if the batches have not run (stats then use all kept postings)."""
    if state["relevant_ids"] is None:
        return None
    return {item.id: item for item in state["posting_analysis"]}

def money(amount: float | None, currency: str) -> str:
    return "n/a" if amount is None else f"{currency} {amount:,.0f}"


def stats_notes(stats: MarketStats) -> list[str]:
    """Plain-language summary lines for the run notes (numbers copied from stats, never re-derived)."""
    rec, pay, conf, out = stats.recency, stats.pay, stats.confidence, stats.outlook
    lines = [f"Funnel: {funnel_line(stats.funnel)}"] if stats.funnel else []
    lines += [
        (f"Demand: {stats.postings_relevant} postings, {rec.share_7d:.0%} posted in the last 7 days, "
         f"{stats.distinct_employers} employers; confidence {conf.demand} ({conf.reasons['demand']})"),
    ]
    if pay.median is None:
        lines.append(f"Pay: no disclosed pay to analyse; confidence {conf.pay}")
    else:
        line = (f"Pay: median {money(pay.median, pay.currency)}/yr, P25-P75 {money(pay.p25, pay.currency)}-"
                f"{money(pay.p75, pay.currency)}, from {pay.used_count} disclosed salaries; confidence {conf.pay}")
        if pay.note:
            line += f"; {pay.note}"
        lines.append(line)
    if pay.excluded_implausible:
        lines.append(f"Pay: {pay.excluded_implausible} disclosed salaries excluded "
                     "(ambiguous range or implausible amount)")
    if stats.skills:
        top = ", ".join(f"{s.skill} ({s.count} postings, {s.employers} employers)" for s in stats.skills[:5])
        lines.append(f"Skills: {top}; read from {stats.postings_with_skills} postings; confidence {conf.skills}")
    if stats.employer_concentration is not None:
        conc = stats.employer_concentration
        lines.append(f"Employer concentration: {conc.name} posted {conc.count} of {stats.postings_relevant} "
                     f"relevant postings ({conc.share:.0%}); counts lean on one employer")
    if stats.seniority is not None:
        sen = stats.seniority
        lines.append(f"Seniority: {sen.matched} of {stats.postings_relevant} postings ({sen.share_requested:.0%}) "
                     f"target {sen.level} level ('{sen.requested}' requested)")
    lines.append(f"Outlook: {out.rating}, confidence {conf.outlook}; {out.basis}")
    return lines


def currency_assumptions(country: str, requested: str | None, stats: MarketStats) -> list[str]:
    local = COUNTRY_CURRENCY.get(country, "")
    fx = stats.pay.fx
    if fx is not None:
        return [(f"Pay converted from {fx.from_currency} to {fx.to_currency} at {fx.rate:.6g} "
                 f"({fx.source}, {fx.rate_date}).")]
    if requested and requested != local:
        reason = "no dated rate for it" if requested not in FX_PER_EUR else "conversion not possible"
        return [f"Pay shown in {local} (local currency); {requested} requested but {reason}."]
    return []


@timed_node("compute_stats")
async def compute_stats(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    plan = state["plan"]
    country = plan.country_code if plan else settings.adzuna_default_country
    requested = state["request"].currency
    stats = build_stats(
        state["postings"],
        country=country,
        requested_currency=requested,
        as_of=datetime.now(UTC),
        fetch_attempt=state["fetch_attempt"],
        country_fallback=state["country_fallback"],
        postings_fetched=sum(entry["fetched"] for entry in state["fetch_log"]),
        postings_unique=sum(entry["new_unique"] for entry in state["fetch_log"]),
        analysis=analysis_lookup(state),
        requested_seniority=(plan.seniority if plan else None) or state["request"].seniority,
    )
    return {
        "stats": stats,
        "run_notes": stats_notes(stats),
        "assumptions": currency_assumptions(country, requested, stats),
    }
