"use client";

/** The brief: summary, hiring outlook, insights with confidence and evidence counts, recommendations. */
import { Briefcase, FileText, Gauge, Lightbulb, Wallet } from "lucide-react";

import { EvidenceLink } from "@/components/run/evidence-link";
import { ConfidenceChip, LimitedDataBadge, OutlookBadge } from "@/components/run/status-badges";
import { EmptyState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { MarketBrief, OutlookSignal, Stats } from "@/lib/api/types";
import { formatPercent, plural } from "@/lib/format";

/** The outlook signals in display order, with the most points each can earn (7 in total). */
const SIGNALS: readonly { key: OutlookSignal; label: string; max: number }[] = [
  { key: "kept", label: "Relevant postings", max: 2 },
  { key: "share_7d", label: "Posted in the last 7 days", max: 2 },
  { key: "distinct_employers", label: "Distinct employers", max: 2 },
  { key: "pay_spread", label: "Pay spread (P75 ÷ P25)", max: 1 },
];

function signalValue(key: OutlookSignal, outlook: Stats["outlook"]): string {
  const value = outlook.signals[key];
  if (value === null) return "n/a";
  if (key === "share_7d") return formatPercent(value);
  if (key === "pay_spread") return value.toFixed(2);
  return String(value);
}

/** The outlook from the stats: rating, confidence, the rule's basis verbatim and the points behind it. */
function OutlookCard({ stats, briefReason }: { stats: Stats; briefReason: string }) {
  const { outlook } = stats;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Gauge className="size-4 text-muted-foreground" aria-hidden="true" />
          Hiring outlook
        </CardTitle>
        <CardDescription>A demand-side rule computed from the postings; candidate supply isn&apos;t measured.</CardDescription>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.outlook} reason={stats.confidence.reasons.outlook} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <OutlookBadge rating={outlook.rating} />
          {outlook.limited_data && <LimitedDataBadge />}
        </div>
        <p className="text-sm">{outlook.basis}</p>
        {briefReason && briefReason !== outlook.basis && (
          <p className="text-sm text-muted-foreground">{briefReason}</p>
        )}
        <table className="w-full text-sm">
          <caption className="sr-only">Demand points behind the outlook</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="py-1.5 font-medium">Signal</th>
              <th scope="col" className="py-1.5 text-right font-medium">Value</th>
              <th scope="col" className="py-1.5 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {SIGNALS.map((signal) => (
              <tr key={signal.key} className="border-b last:border-0">
                <th scope="row" className="py-1.5 text-left font-normal">{signal.label}</th>
                <td className="py-1.5 text-right tabular-nums">
                  <EvidenceLink path={`outlook.signals.${signal.key}`} metric={signal.label.toLowerCase()}>
                    {signalValue(signal.key, outlook)}
                  </EvidenceLink>
                </td>
                <td className="py-1.5 text-right tabular-nums">
                  {outlook.points[signal.key]} / {signal.max}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t font-medium">
              <th scope="row" className="py-1.5 text-left">Total</th>
              <td />
              <td className="py-1.5 text-right tabular-nums">{outlook.total_points} / 7</td>
            </tr>
          </tfoot>
        </table>
        <p className="text-xs text-muted-foreground">
          0–2 points: Favourable · 3–4: Competitive · 5–7: Hard to fill.
          {outlook.limited_data && " With limited data the rating is adjusted, as the basis above says."}
        </p>
      </CardContent>
    </Card>
  );
}

export function BriefTab({ brief, stats }: { brief: MarketBrief | null; stats: Stats | null }) {
  if (!brief) {
    return <EmptyState title="No brief for this run" description="The run ended before a brief was written." />;
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
              Summary
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-base leading-relaxed">{brief.summary}</p>
            {!stats && (
              <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 sm:flex-row sm:items-center">
                <OutlookBadge rating={brief.hiring_outlook.rating} className="w-fit" />
                <p className="text-sm text-muted-foreground">{brief.hiring_outlook.reason}</p>
              </div>
            )}
          </CardContent>
        </Card>

        {stats && <OutlookCard stats={stats} briefReason={brief.hiring_outlook.reason} />}

        <section aria-labelledby="insights-heading" className="space-y-3">
          <h2 id="insights-heading" className="flex items-center gap-2 font-semibold">
            <Lightbulb className="size-4 text-muted-foreground" aria-hidden="true" />
            Insights
          </h2>
          {brief.insights.length === 0 ? (
            <EmptyState title="No insights" description="The evidence was too thin to state findings." />
          ) : (
            <ul className="space-y-3">
              {brief.insights.map((insight) => (
                <li key={insight.finding} className="rounded-xl border bg-card p-4">
                  <p className="leading-relaxed">{insight.finding}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <ConfidenceChip confidence={insight.confidence} />
                    <span>Based on {plural(insight.postings_behind, "posting")}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle>Recommendations</CardTitle>
          <CardDescription>For your job ad, from the computed stats.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="space-y-5">
            <div className="space-y-1">
              <dt className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                <Briefcase className="size-3.5" aria-hidden="true" />
                Job title
              </dt>
              <dd className="text-lg font-semibold">{brief.recommendations.job_title}</dd>
            </div>
            <div className="space-y-1">
              <dt className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                <Wallet className="size-3.5" aria-hidden="true" />
                Salary band
              </dt>
              <dd className="font-medium">{brief.recommendations.salary_band}</dd>
            </div>
            <div className="space-y-2">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Lead with these skills</dt>
              <dd>
                <ul className="flex flex-wrap gap-1.5">
                  {brief.recommendations.lead_skills.map((skill) => (
                    <li key={skill}>
                      <Badge variant="secondary">{skill}</Badge>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
