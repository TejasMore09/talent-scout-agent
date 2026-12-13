"""compute_stats: every number for the brief, computed in code (no LLM).

Reads the kept postings (or, from Phase 4, only those judged relevant) and stores a typed
MarketStats with the posting ids behind each number. Run notes summarise it in words.
"""

from datetime import UTC, datetime
from typing import Any

from scout.analysis import build_stats
from scout.config import COUNTRY_CURRENCY, FX_PER_EUR, get_settings
from scout.log_utils import timed_node
from scout.state import AgentState, MarketStats, Posting


def stats_postings(state: AgentState) -> list[Posting]:
    """Relevant postings once Phase 4 has judged them; until then, all kept postings."""
    relevant = set(state["relevant_ids"])
    postings = state["postings"]
    return [p for p in postings if p.id in relevant] if relevant else postings


def money(amount: float | None, currency: str) -> str:
    return "n/a" if amount is None else f"{currency} {amount:,.0f}"


def stats_notes(stats: MarketStats) -> list[str]:
    """Plain-language summary lines for the run notes (numbers copied from stats, never re-derived)."""
    rec, pay, conf, out = stats.recency, stats.pay, stats.confidence, stats.outlook
    lines = [
        f"Demand: {stats.postings_relevant} postings, {rec.share_7d:.0%} posted in the last 7 days, "
        f"{stats.distinct_employers} employers; confidence {conf.demand} ({conf.reasons['demand']})",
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
        lines.append(f"Pay: {pay.excluded_implausible} disclosed salaries excluded (ambiguous range or implausible amount)")
    lines.append(f"Outlook: {out.rating}, confidence {conf.outlook}; {out.basis}")
    return lines


def currency_assumptions(country: str, requested: str | None, stats: MarketStats) -> list[str]:
    local = COUNTRY_CURRENCY.get(country, "")
    fx = stats.pay.fx
    if fx is not None:
        return [f"Pay converted from {fx.from_currency} to {fx.to_currency} at {fx.rate:.6g} "
                f"({fx.source}, {fx.rate_date})."]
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
        stats_postings(state),
        country=country,
        requested_currency=requested,
        as_of=datetime.now(UTC),
        fetch_attempt=state["fetch_attempt"],
        country_fallback=state["country_fallback"],
        postings_fetched=sum(entry["fetched"] for entry in state["fetch_log"]),
    )
    return {
        "stats": stats,
        "run_notes": stats_notes(stats),
        "assumptions": currency_assumptions(country, requested, stats),
    }
