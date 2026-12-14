"""render: the brief as Markdown (for download and the CLI) and as one JSON document.

Code only. The final timings (including write_brief) are copied into the brief's run notes here,
because the brief is written before its own node's timing exists.
"""

from typing import Any

from pydantic_core import to_jsonable_python

from scout.analysis import funnel_line
from scout.log_utils import timed_node
from scout.state import AgentState, MarketBrief, MarketStats, Posting

EVIDENCE_SAMPLE = 5


def money(amount: float | None, currency: str) -> str:
    return "n/a" if amount is None else f"{currency} {amount:,.0f}"


def key_numbers(stats: MarketStats) -> list[str]:
    pay, rec = stats.pay, stats.recency
    funnel = funnel_line(stats.funnel) if stats.funnel else f"{stats.postings_relevant} relevant"
    spread = f"P75 is {pay.spread:.2f}x P25" if pay.spread is not None else "n/a"
    rows: list[tuple[str, str, str]] = [
        ("Postings funnel", funnel, stats.confidence.demand),
        ("Posted in the last 7 days", f"{rec.le_7d} ({rec.share_7d:.0%} of dated postings)", stats.confidence.demand),
        ("Distinct employers", str(stats.distinct_employers), stats.confidence.demand),
        ("Median pay (annual)", money(pay.median, pay.currency), stats.confidence.pay),
        ("Pay P25-P75", f"{money(pay.p25, pay.currency)} – {money(pay.p75, pay.currency)}", stats.confidence.pay),
        ("Pay spread", spread, stats.confidence.pay),
        ("Postings disclosing pay", (f"{pay.disclosed_count} ({pay.disclosure_share:.0%}); "
                                     f"{pay.predicted_only_count} Adzuna estimates not used"), stats.confidence.pay),
    ]
    return ["| Metric | Value | Confidence |", "|---|---|---|", *(f"| {a} | {b} | {c} |" for a, b, c in rows)]


def render_markdown(brief: MarketBrief, stats: MarketStats | None, postings: list[Posting],
                    relevant_ids: list[str] | None) -> str:
    """The whole brief as Markdown: summary, outlook, insights, recommendations, numbers, notes."""
    out = [f"# Talent market brief: {brief.role} in {brief.location}", "", brief.summary, ""]
    outlook = brief.hiring_outlook
    out += ["## Hiring outlook", "", f"**{outlook.rating}**: {outlook.reason}", ""]
    if stats is not None:
        out += [f"_Basis: {stats.outlook.basis}. Demand-side heuristic; candidate supply is not measured._", ""]

    out += ["## Insights", ""]
    out += [f"- {i.finding} _(confidence {i.confidence}; {i.postings_behind} postings)_" for i in brief.insights]
    rec = brief.recommendations
    out += ["", "## Recommendations", "", f"- **Job title:** {rec.job_title}", f"- **Salary band:** {rec.salary_band}",
            f"- **Lead skills:** {', '.join(rec.lead_skills) or 'not enough skill evidence'}", ""]

    if stats is not None:
        out += ["## Key numbers", "", *key_numbers(stats), ""]
        if stats.skills:
            out += ["## Top skills (ranked by employers asking)", "",
                    "| Skill | Postings | Employers | Share |", "|---|---|---|---|"]
            out += [f"| {s.skill} | {s.count} | {s.employers} | {s.share:.0%} |" for s in stats.skills]
            out += [""]
        if stats.top_employers:
            out += ["## Top employers", ""]
            out += [f"- {e.name}: {e.count} postings" for e in stats.top_employers]
            out += [""]

    relevant = set(relevant_ids) if relevant_ids is not None else {p.id for p in postings}
    sample = [p for p in postings if p.id in relevant][:EVIDENCE_SAMPLE]
    if sample:
        out += ["## Evidence sample", ""]
        out += [f"- [{p.title}]({p.url}) | {p.company or 'unknown employer'} | {p.location or ''}" for p in sample]
        out += [""]

    notes = brief.run_notes
    postings_line = (funnel_line(stats.funnel) if stats is not None and stats.funnel is not None
                     else f"{notes.postings_fetched} fetched, {notes.postings_relevant} relevant")
    out += ["## Run notes", "", f"- Postings: {postings_line}; fetch attempts: {notes.fetch_attempts}"]
    out += [f"- Asked: {q} / Answer: {a or '(no answer)'}"
            for q, a in zip(notes.questions_asked, notes.answers_given, strict=False)]
    out += [f"- Assumption: {a}" for a in notes.assumptions]
    out += [f"- Error: {e}" for e in notes.errors]
    if notes.timings_ms:
        out += ["- Timings: " + ", ".join(f"{k} {v} ms" for k, v in notes.timings_ms.items())]
    return "\n".join(out) + "\n"


def brief_document(brief: MarketBrief | None, stats: MarketStats | None) -> dict[str, Any]:
    """brief.json: the brief plus the stats behind it (JSON-ready)."""
    return to_jsonable_python({"brief": brief, "stats": stats})


@timed_node("render")
async def render(state: AgentState) -> dict[str, Any]:
    brief = state["brief"]
    if brief is None:
        return {"brief_markdown": None}
    timings: dict[str, int] = {}
    for entry in state["timings"]:
        timings[entry["node"]] = timings.get(entry["node"], 0) + entry["ms"]
    brief = brief.model_copy(update={"run_notes": brief.run_notes.model_copy(update={"timings_ms": timings})})
    markdown = render_markdown(brief, state["stats"], state["postings"], state["relevant_ids"])
    return {"brief": brief, "brief_markdown": markdown}
