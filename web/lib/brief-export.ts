/** Download the brief as JSON or Markdown. Markdown is built here from the typed detail. */
import type { RunDetail } from "@/lib/api/types";
import { formatDuration, formatMoney, formatPercent } from "@/lib/format";

/** Turns a run's brief (plus its computed stats and skills) into a readable Markdown report. */
export function briefToMarkdown(detail: RunDetail): string {
  const { brief, stats, skills, run } = detail;
  const lines: string[] = [];
  const bullet = (items: readonly string[]): void => {
    lines.push(...(items.length > 0 ? items.map((item) => `- ${item}`) : ["- None"]), "");
  };

  if (!brief) {
    lines.push(`# Talent market brief`, "", `No brief for this run (status: ${run.status}).`, "");
    if (run.error) lines.push(`Error: ${run.error}`, "");
    return lines.join("\n");
  }

  lines.push(
    `# ${brief.role}, ${brief.location}: talent market brief`,
    "",
    `_Request: "${run.request_text}" · Run ${run.run_id} · ${run.created_at}_`,
    "",
    "## Summary",
    "",
    brief.summary,
    "",
    `**Hiring outlook: ${brief.hiring_outlook.rating}.** ${brief.hiring_outlook.reason}`,
    "",
    "## Insights",
    "",
  );
  bullet(
    brief.insights.map(
      (insight) => `${insight.finding} _(${insight.confidence} confidence, ${insight.postings_behind} postings)_`,
    ),
  );

  lines.push(
    "## Recommendations",
    "",
    `- **Job title:** ${brief.recommendations.job_title}`,
    `- **Salary band:** ${brief.recommendations.salary_band}`,
    `- **Lead skills:** ${brief.recommendations.lead_skills.join(", ")}`,
    "",
  );

  if (stats) {
    const money = (value: number | null): string =>
      value === null ? "n/a" : formatMoney(value, stats.pay.currency, false);
    lines.push(
      "## Pay (disclosed salaries only, annual)",
      "",
      `- Median: ${money(stats.pay.median)}`,
      `- P25–P75: ${money(stats.pay.p25)} – ${money(stats.pay.p75)}`,
      `- Postings disclosing pay: ${stats.pay.disclosed_count} of ${stats.postings_relevant} (${formatPercent(stats.pay.disclosure_share)})`,
      "",
      "## Demand",
      "",
      `- Relevant postings: ${stats.postings_relevant} (of ${stats.postings_fetched} fetched)`,
      `- Posted in the last 7 / 14 / 30 days: ${stats.recency.le_7d} / ${stats.recency.le_14d} / ${stats.recency.le_30d}`,
      `- Top employers: ${stats.top_employers.map((employer) => `${employer.name} (${employer.count})`).join(", ")}`,
      "",
    );
  }

  if (skills.length > 0) {
    lines.push("## Top skills", "", "| Skill | Postings | Share |", "|---|---:|---:|");
    lines.push(...skills.map((skill) => `| ${skill.skill} | ${skill.count} | ${formatPercent(skill.share)} |`), "");
  }

  const notes = brief.run_notes;
  lines.push("## Run notes", "", "### Questions and answers", "");
  bullet(
    detail.qa_log.map((pair) => `${pair.question} → ${pair.answer ? `"${pair.answer}"` : "_(no answer)_"}`),
  );
  lines.push("### Assumptions", "");
  bullet(notes.assumptions);
  lines.push(
    "### Fetching",
    "",
    `- Fetch attempts: ${notes.fetch_attempts}`,
    `- Postings fetched: ${notes.postings_fetched}; relevant: ${notes.postings_relevant}`,
    "",
    "### Errors",
    "",
  );
  bullet(notes.errors);
  lines.push("### Timings", "");
  bullet(detail.timings.map((timing) => `${timing.node}: ${formatDuration(timing.ms)}`));

  return lines.join("\n");
}

/** Saves text as a file in the browser. */
export function downloadFile(filename: string, content: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** "data-analyst-bangalore-brief" from the brief, or the run id when there is none. */
export function exportFileStem(detail: RunDetail): string {
  const name = detail.brief ? `${detail.brief.role} ${detail.brief.location}` : `run ${detail.run.run_id.slice(0, 8)}`;
  return `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}-brief`;
}
