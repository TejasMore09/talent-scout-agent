"use client";

/** Pay and skills: headline numbers, salary distribution, top skills, employers and recency. */
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { ConfidenceChip } from "@/components/run/status-badges";
import { EmptyState } from "@/components/states";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { SkillCount, Stats } from "@/lib/api/types";
import { formatMoney, formatPercent, plural } from "@/lib/format";

function KpiTile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
      {detail && <dd className="mt-0.5 text-xs text-muted-foreground">{detail}</dd>}
    </div>
  );
}

const tooltipStyle = {
  borderRadius: 8,
  border: "1px solid var(--border)",
  background: "var(--popover)",
  color: "var(--popover-foreground)",
  fontSize: 12,
};

function SalaryDistribution({ stats }: { stats: Stats }) {
  const { pay } = stats;
  const money = (value: number): string => formatMoney(value, pay.currency);
  const data = pay.distribution.map((bucket) => ({ ...bucket, range: `${money(bucket.min)}–${money(bucket.max)}` }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Salary distribution</CardTitle>
        <CardDescription>
          Midpoints of {plural(pay.disclosed_count, "disclosed salary", "disclosed salaries")}, annual {pay.currency}.
          Estimates are excluded.
        </CardDescription>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.pay} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <EmptyState title="No disclosed pay" description="None of the postings stated a salary, so there's nothing to chart." />
        ) : (
          <figure>
            <div className="h-64" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} margin={{ top: 20, right: 8, bottom: 4, left: -16 }}>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  {/* Ticks show each bucket's lower bound (full ranges overlap); the tooltip shows the range. */}
                  <XAxis
                    dataKey="range"
                    tickFormatter={(_value: string, index: number) => (data[index] ? money(data[index].min) : "")}
                    tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                    tickLine={false}
                    axisLine={false}
                    interval={0}
                  />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} />
                  <Tooltip
                    cursor={{ fill: "var(--muted)" }}
                    contentStyle={tooltipStyle}
                    formatter={(value) => [`${String(value)} postings`, "Count"]}
                  />
                  <Bar dataKey="count" fill="var(--chart-1)" radius={[4, 4, 0, 0]} maxBarSize={56}>
                    <LabelList dataKey="count" position="top" fontSize={11} fill="var(--foreground)" />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            {/* The same data as text, for screen readers. */}
            <figcaption className="sr-only">
              {data.map((bucket) => `${bucket.range}: ${bucket.count} postings`).join("; ")}
            </figcaption>
          </figure>
        )}
      </CardContent>
    </Card>
  );
}

function TopSkills({ skills, stats }: { skills: SkillCount[]; stats: Stats }) {
  const data = skills.map((skill) => ({ ...skill, label: `${skill.count} · ${formatPercent(skill.share)}` }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Top skills</CardTitle>
        <CardDescription>
          Postings mentioning each skill (counted once per posting), out of {stats.postings_relevant} relevant postings.
        </CardDescription>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.skills} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <EmptyState title="No skills found" />
        ) : (
          <figure>
            <div style={{ height: Math.max(data.length * 34, 120) }} aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} layout="vertical" margin={{ top: 0, right: 72, bottom: 0, left: 8 }}>
                  <XAxis type="number" hide domain={[0, "dataMax"]} />
                  <YAxis
                    type="category"
                    dataKey="skill"
                    width={150}
                    tick={{ fontSize: 12, fill: "var(--foreground)" }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: "var(--muted)" }}
                    contentStyle={tooltipStyle}
                    formatter={(value) => [`${String(value)} postings`, "Mentioned in"]}
                  />
                  <Bar dataKey="count" fill="var(--chart-2)" radius={[0, 4, 4, 0]} barSize={18}>
                    <LabelList dataKey="label" position="right" fontSize={11} fill="var(--muted-foreground)" />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="sr-only">
              {data.map((skill) => `${skill.skill}: ${skill.count} postings (${formatPercent(skill.share)})`).join("; ")}
            </figcaption>
          </figure>
        )}
      </CardContent>
    </Card>
  );
}

function EmployersAndRecency({ stats }: { stats: Stats }) {
  const maxCount = Math.max(...stats.top_employers.map((employer) => employer.count), 1);
  const recency = [
    { label: "Last 7 days", count: stats.recency.le_7d },
    { label: "Last 14 days", count: stats.recency.le_14d },
    { label: "Last 30 days", count: stats.recency.le_30d },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Who is hiring, and how recently</CardTitle>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.demand} />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Top employers</h3>
          {stats.top_employers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No employer names in the postings.</p>
          ) : (
            <ol className="space-y-2">
              {stats.top_employers.map((employer) => (
                <li key={employer.name} className="text-sm">
                  <div className="flex justify-between gap-2">
                    <span>{employer.name}</span>
                    <span className="text-muted-foreground tabular-nums">{plural(employer.count, "posting")}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden="true">
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${(employer.count / maxCount) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Posted within</h3>
          <dl className="grid grid-cols-3 gap-2">
            {recency.map((item) => (
              <div key={item.label} className="flex flex-col-reverse rounded-lg bg-muted/60 p-3 text-center">
                <dt className="text-xs text-muted-foreground">{item.label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{item.count}</dd>
              </div>
            ))}
          </dl>
        </div>
      </CardContent>
    </Card>
  );
}

export function PaySkillsTab({ stats, skills }: { stats: Stats | null; skills: SkillCount[] }) {
  if (!stats) {
    return <EmptyState title="No stats for this run" description="Stats are computed once postings are analysed." />;
  }
  const { pay } = stats;
  const money = (value: number | null): string => (value === null ? "n/a" : formatMoney(value, pay.currency));

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile label="Median pay" value={money(pay.median)} detail={`Annual, disclosed only (${pay.currency})`} />
        <KpiTile
          label="Middle half (P25–P75)"
          value={pay.p25 !== null && pay.p75 !== null ? `${money(pay.p25)}–${money(pay.p75)}` : "n/a"}
          detail={`From ${plural(pay.disclosed_count, "posting")}`}
        />
        <KpiTile
          label="Pay disclosed"
          value={formatPercent(pay.disclosure_share)}
          detail={`${pay.disclosed_count} of ${stats.postings_relevant} postings`}
        />
        <KpiTile
          label="Relevant postings"
          value={String(stats.postings_relevant)}
          detail={`Of ${stats.postings_fetched} fetched`}
        />
      </dl>

      <div className="grid gap-6 lg:grid-cols-2">
        <SalaryDistribution stats={stats} />
        <TopSkills skills={skills} stats={stats} />
      </div>

      <EmployersAndRecency stats={stats} />
    </div>
  );
}
