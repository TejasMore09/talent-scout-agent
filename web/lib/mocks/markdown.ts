/**
 * brief.md for mock mode: a port of the backend's render_markdown (src/scout/nodes/render.py),
 * so a mock download looks like a real one. With the API, the Markdown comes from the server.
 */
import type { MarketBrief, Posting, Stats } from "@/lib/api/types";
import { funnelLine } from "@/lib/mocks/fixtures";

const EVIDENCE_SAMPLE = 5;

const percent = (share: number): string => `${Math.round(share * 100)}%`;

function money(amount: number | null, currency: string): string {
  return amount === null ? "n/a" : `${currency} ${Math.round(amount).toLocaleString("en-US")}`;
}

function keyNumbers(stats: Stats): string[] {
  const { pay, recency } = stats;
  const funnel = stats.funnel ? funnelLine(stats.funnel) : `${stats.postings_relevant} relevant`;
  const spread = pay.spread !== null ? `P75 is ${pay.spread.toFixed(2)}x P25` : "n/a";
  const rows: [string, string, string][] = [
    ["Postings funnel", funnel, stats.confidence.demand],
    ["Posted in the last 7 days", `${recency.le_7d} (${percent(recency.share_7d)} of dated postings)`, stats.confidence.demand],
    ["Distinct employers", String(stats.distinct_employers), stats.confidence.demand],
    ["Median pay (annual)", money(pay.median, pay.currency), stats.confidence.pay],
    ["Pay P25-P75", `${money(pay.p25, pay.currency)} – ${money(pay.p75, pay.currency)}`, stats.confidence.pay],
    ["Pay spread", spread, stats.confidence.pay],
    [
      "Postings disclosing pay",
      `${pay.disclosed_count} (${percent(pay.disclosure_share)}); ${pay.predicted_only_count} Adzuna estimates not used`,
      stats.confidence.pay,
    ],
  ];
  return ["| Metric | Value | Confidence |", "|---|---|---|", ...rows.map(([a, b, c]) => `| ${a} | ${b} | ${c} |`)];
}

export function renderBriefMarkdown(
  brief: MarketBrief,
  stats: Stats | null,
  postings: readonly Posting[],
  relevantIds: readonly string[] | null,
): string {
  const out = [`# Talent market brief: ${brief.role} in ${brief.location}`, "", brief.summary, ""];
  const outlook = brief.hiring_outlook;
  out.push("## Hiring outlook", "", `**${outlook.rating}**: ${outlook.reason}`, "");
  if (stats) out.push(`_Basis: ${stats.outlook.basis}. Demand-side heuristic; candidate supply is not measured._`, "");

  out.push("## Insights", "");
  out.push(...brief.insights.map((i) => `- ${i.finding} _(confidence ${i.confidence}; ${i.postings_behind} postings)_`));
  const rec = brief.recommendations;
  out.push(
    "",
    "## Recommendations",
    "",
    `- **Job title:** ${rec.job_title}`,
    `- **Salary band:** ${rec.salary_band}`,
    `- **Lead skills:** ${rec.lead_skills.join(", ") || "not enough skill evidence"}`,
    "",
  );

  if (stats) {
    out.push("## Key numbers", "", ...keyNumbers(stats), "");
    if (stats.skills.length > 0) {
      out.push("## Top skills (ranked by employers asking)", "", "| Skill | Postings | Employers | Share |", "|---|---|---|---|");
      out.push(...stats.skills.map((s) => `| ${s.skill} | ${s.count} | ${s.employers} | ${percent(s.share)} |`), "");
    }
    if (stats.top_employers.length > 0) {
      out.push("## Top employers", "", ...stats.top_employers.map((e) => `- ${e.name}: ${e.count} postings`), "");
    }
  }

  const relevant = new Set(relevantIds ?? postings.map((posting) => posting.id));
  const sample = postings.filter((posting) => relevant.has(posting.id)).slice(0, EVIDENCE_SAMPLE);
  if (sample.length > 0) {
    out.push("## Evidence sample", "");
    out.push(...sample.map((p) => `- [${p.title}](${p.url}) | ${p.company ?? "unknown employer"} | ${p.location ?? ""}`));
    out.push("");
  }

  const notes = brief.run_notes;
  const postingsLine = stats?.funnel
    ? funnelLine(stats.funnel)
    : `${notes.postings_fetched} fetched, ${notes.postings_relevant} relevant`;
  out.push("## Run notes", "", `- Postings: ${postingsLine}; fetch attempts: ${notes.fetch_attempts}`);
  notes.questions_asked.forEach((question, index) => {
    out.push(`- Asked: ${question} / Answer: ${notes.answers_given[index] || "(no answer)"}`);
  });
  out.push(...notes.assumptions.map((a) => `- Assumption: ${a}`));
  out.push(...notes.errors.map((e) => `- Error: ${e}`));
  const timings = Object.entries(notes.timings_ms);
  if (timings.length > 0) out.push(`- Timings: ${timings.map(([node, ms]) => `${node} ${ms} ms`).join(", ")}`);
  return `${out.join("\n")}\n`;
}
