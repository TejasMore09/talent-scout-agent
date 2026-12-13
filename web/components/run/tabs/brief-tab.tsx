/** The brief: summary and outlook, insights with confidence and evidence counts, recommendations. */
import { Briefcase, FileText, Lightbulb, Wallet } from "lucide-react";

import { ConfidenceChip, OutlookBadge } from "@/components/run/status-badges";
import { EmptyState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { MarketBrief } from "@/lib/api/types";
import { plural } from "@/lib/format";

export function BriefTab({ brief }: { brief: MarketBrief | null }) {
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
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 sm:flex-row sm:items-center">
              <OutlookBadge rating={brief.hiring_outlook.rating} className="w-fit" />
              <p className="text-sm text-muted-foreground">{brief.hiring_outlook.reason}</p>
            </div>
          </CardContent>
        </Card>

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
