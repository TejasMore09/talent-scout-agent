"use client";

/**
 * Pay and skills: headline pay numbers, which salaries were used, the salary distribution,
 * top skills, employers and recency. Numbers with posting ids behind them are evidence links.
 */
import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { ConcentrationWarning } from "@/components/run/concentration-warning";
import { EvidenceLink, useShowEvidence } from "@/components/run/evidence-link";
import { ConfidenceChip } from "@/components/run/status-badges";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PayPeriod, PayStats, Stats } from "@/lib/api/types";
import { formatDate, formatMoney, formatPercent, plural } from "@/lib/format";

function KpiTile({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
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

const PERIOD_LABEL: Record<PayPeriod, string> = {
  annual: "per year",
  monthly: "per month",
  daily: "per day",
  hourly: "per hour",
};
const PERIOD_ORDER: readonly PayPeriod[] = ["annual", "monthly", "daily", "hourly"];

/** The pay note ("based on only N postings") and the FX line, when present. */
function PayCaveats({ pay }: { pay: PayStats }) {
  if (!pay.note && !pay.fx) return null;
  return (
    <ul className="space-y-1 text-sm">
      {pay.note && (
        <li className="flex items-start gap-1.5 text-warning">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>Pay figures {pay.note}.</span>
        </li>
      )}
      {pay.fx && (
        <li className="flex items-start gap-1.5 text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            Converted from {pay.fx.from_currency} to {pay.fx.to_currency} at {pay.fx.rate.toFixed(4)}, {pay.fx.source}{" "}
            {formatDate(pay.fx.rate_date)}.
          </span>
        </li>
      )}
    </ul>
  );
}

/** Which salaries fed the pay numbers, and why the rest didn't. */
function PayBreakdown({ stats }: { stats: Stats }) {
  const { pay } = stats;
  const rows: { path: string; label: string; metric: string; count: number; hint?: string }[] = [
    { path: "pay.used_count", label: "Used for pay figures", metric: "the pay figures", count: pay.used_count },
    {
      path: "pay.disclosed_count",
      label: "Stated a salary",
      metric: "disclosed salaries",
      count: pay.disclosed_count,
      hint: `${formatPercent(pay.disclosure_share)} of postings`,
    },
    {
      path: "pay.excluded_implausible",
      label: "Excluded: unusable range",
      metric: "excluded salaries",
      count: pay.excluded_implausible,
      hint: "max over 8× min, or implausible",
    },
    {
      path: "pay.predicted_only_count",
      label: "Adzuna estimate only (not used)",
      metric: "estimated salaries",
      count: pay.predicted_only_count,
    },
    { path: "pay.no_pay_count", label: "No pay stated", metric: "postings with no pay", count: pay.no_pay_count },
  ];
  const periods = PERIOD_ORDER.filter((period) => (pay.periods[period] ?? 0) > 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Which salaries count</CardTitle>
        <CardDescription>Only salaries the employer stated are used; Adzuna&apos;s estimates never are.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="divide-y text-sm">
          {rows.map((row) => (
            <div key={row.path} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
              <dt>
                {row.label}
                {row.hint && <span className="block text-xs text-muted-foreground">{row.hint}</span>}
              </dt>
              <dd className="font-medium tabular-nums">
                <EvidenceLink path={row.path} metric={row.metric}>
                  {row.count}
                </EvidenceLink>
              </dd>
            </div>
          ))}
        </dl>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">How used salaries were quoted</h3>
          {periods.length === 0 ? (
            <p className="text-sm text-muted-foreground">No usable salaries.</p>
          ) : (
            <>
              <ul className="flex flex-wrap gap-2 text-sm">
                {periods.map((period) => (
                  <li key={period} className="rounded-lg bg-muted/60 px-2.5 py-1">
                    <EvidenceLink path={`pay.periods.${period}`} metric={`salaries quoted ${PERIOD_LABEL[period]}`}>
                      <span className="font-medium tabular-nums">{pay.periods[period]}</span>
                    </EvidenceLink>{" "}
                    <span className="text-muted-foreground">{PERIOD_LABEL[period]}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">All converted to annual amounts before the figures above.</p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function SalaryDistribution({ stats }: { stats: Stats }) {
  const { pay } = stats;
  const showEvidence = useShowEvidence();
  const money = (value: number): string => formatMoney(value, pay.currency);
  const data = pay.distribution.map((bucket, index) => ({
    ...bucket,
    index,
    range: `${money(bucket.min)}–${money(bucket.max)}`,
  }));
  const openBucket = (index: number): void => showEvidence?.(`pay.distribution.${index}.count`, `salaries ${data[index].range}`);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Salary distribution</CardTitle>
        <CardDescription>
          Annual midpoints of {plural(pay.used_count, "usable salary", "usable salaries")}, in {pay.currency}. Click a
          range to see its postings.
        </CardDescription>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.pay} reason={stats.confidence.reasons.pay} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        <PayCaveats pay={pay} />
        {data.length === 0 ? (
          <EmptyState title="No disclosed pay" description="None of the postings stated a usable salary, so there's nothing to chart." />
        ) : (
          <>
            {/* The chart is a visual aid; the list below carries the same data and the links. */}
            <div className="h-56" aria-hidden="true">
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
                  <Bar
                    dataKey="count"
                    fill="var(--chart-1)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={56}
                    className="cursor-pointer"
                    onClick={(_entry, index) => openBucket(index)}
                  >
                    <LabelList dataKey="count" position="top" fontSize={11} fill="var(--foreground)" />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3" aria-label="Salary ranges">
              {data.map((bucket) => (
                <li key={bucket.index} className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{bucket.range}</span>
                  <EvidenceLink
                    path={`pay.distribution.${bucket.index}.count`}
                    metric={`salaries ${bucket.range}`}
                    className="font-medium tabular-nums"
                  >
                    {bucket.count}
                  </EvidenceLink>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** How the skills list is ordered: by distinct employers (the backend's ranking) or by postings. */
type SkillSort = "employers" | "postings";

const SKILL_SORTS: readonly { value: SkillSort; label: string }[] = [
  { value: "employers", label: "By employers" },
  { value: "postings", label: "By postings" },
];

/**
 * stats.skills (top 10, concrete tools only): a bar chart plus a table whose numbers link to the
 * postings. Ranked by employers by default, so one employer's many ads can't make the top skill.
 */
function TopSkills({ stats }: { stats: Stats }) {
  const showEvidence = useShowEvidence();
  const [sort, setSort] = useState<SkillSort>("employers");
  // `index` keeps each skill's position in stats.skills: its evidence paths use it.
  const data = stats.skills
    .map((skill, index) => ({
      ...skill,
      index,
      value: sort === "employers" ? skill.employers : skill.count,
      label:
        sort === "employers"
          ? `${plural(skill.employers, "employer")} · ${skill.count}`
          : `${skill.count} · ${formatPercent(skill.share)}`,
    }))
    .sort((a, b) => (sort === "employers" ? a.index - b.index : b.count - a.count || b.employers - a.employers));
  const openSkill = (position: number): void => {
    const skill = data[position];
    showEvidence?.(`skills.${skill.index}.count`, `the skill ${skill.skill}`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Top skills</CardTitle>
        <CardDescription>
          Concrete skills and tools asked for in the {stats.postings_relevant} relevant postings, each counted once per
          posting. Skills were read from{" "}
          <EvidenceLink path="postings_with_skills" metric="the postings skills were read from">
            {plural(stats.postings_with_skills, "posting")}
          </EvidenceLink>
          . Click a skill to see its postings.
        </CardDescription>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.skills} reason={stats.confidence.reasons.skills} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {data.length === 0 ? (
          <EmptyState title="No skills found" description="The analysis read no concrete skills from the relevant postings." />
        ) : (
          <>
            <div role="group" aria-label="Sort skills" className="inline-flex rounded-lg border p-0.5">
              {SKILL_SORTS.map((option) => (
                <Button
                  key={option.value}
                  variant={sort === option.value ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={sort === option.value}
                  onClick={() => setSort(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            {/* The chart is a visual aid; the table below carries the same data and the links. */}
            <div style={{ height: Math.max(data.length * 34, 120) }} aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} layout="vertical" margin={{ top: 0, right: 96, bottom: 0, left: 8 }}>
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
                    formatter={(value) => [String(value), sort === "employers" ? "Employers" : "Postings"]}
                  />
                  <Bar
                    dataKey="value"
                    fill="var(--chart-2)"
                    radius={[0, 4, 4, 0]}
                    barSize={18}
                    className="cursor-pointer"
                    onClick={(_entry, position) => openSkill(position)}
                  >
                    <LabelList dataKey="label" position="right" fontSize={11} fill="var(--muted-foreground)" />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <table className="w-full text-sm">
              <caption className="sr-only">
                Top skills with the number of employers and relevant postings asking for each
              </caption>
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-1.5 font-medium">Skill</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Employers</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Postings</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.map((skill) => (
                  <tr key={skill.skill} className="border-b last:border-0">
                    <th scope="row" className="py-1.5 text-left font-normal">{skill.skill}</th>
                    <td className="py-1.5 text-right tabular-nums">
                      <EvidenceLink path={`skills.${skill.index}.employers`} metric={`the employers asking for ${skill.skill}`}>
                        {skill.employers}
                      </EvidenceLink>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      <EvidenceLink path={`skills.${skill.index}.count`} metric={`the skill ${skill.skill}`}>
                        {skill.count}
                      </EvidenceLink>
                    </td>
                    <td className="py-1.5 text-right text-muted-foreground tabular-nums">{formatPercent(skill.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function EmployersAndRecency({ stats }: { stats: Stats }) {
  const maxCount = Math.max(...stats.top_employers.map((employer) => employer.count), 1);
  const recency = [
    { path: "recency.le_7d", label: "Last 7 days", metric: "postings from the last 7 days", count: stats.recency.le_7d },
    { path: "recency.le_14d", label: "Last 14 days", metric: "postings from the last 14 days", count: stats.recency.le_14d },
    { path: "recency.le_30d", label: "Last 30 days", metric: "postings from the last 30 days", count: stats.recency.le_30d },
    { path: "recency.older", label: "Older", metric: "postings older than 30 days", count: stats.recency.older },
    { path: "recency.unknown_date", label: "No date", metric: "postings with no date", count: stats.recency.unknown_date },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Who is hiring, and how recently</CardTitle>
        <CardAction>
          <ConfidenceChip confidence={stats.confidence.demand} reason={stats.confidence.reasons.demand} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Top employers</h3>
          {stats.top_employers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No employer names in the postings.</p>
          ) : (
            <ol className="space-y-2">
              {stats.top_employers.map((employer, index) => (
                <li key={employer.name} className="text-sm">
                  <div className="flex justify-between gap-2">
                    <span>{employer.name}</span>
                    <EvidenceLink
                      path={`top_employers.${index}.count`}
                      metric={`${employer.name}'s postings`}
                      className="text-muted-foreground tabular-nums"
                    >
                      {plural(employer.count, "posting")}
                    </EvidenceLink>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden="true">
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${(employer.count / maxCount) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ol>
          )}
          <p className="text-xs text-muted-foreground">
            <EvidenceLink path="distinct_employers" metric="all named employers">
              {plural(stats.distinct_employers, "employer")}
            </EvidenceLink>{" "}
            in total
            {stats.unknown_employer > 0 && (
              <>
                ;{" "}
                <EvidenceLink path="unknown_employer" metric="postings with no employer name">
                  {plural(stats.unknown_employer, "posting")}
                </EvidenceLink>{" "}
                with no employer name
              </>
            )}
            .
          </p>
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Posted within</h3>
          <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {recency.map((item) => (
              <div key={item.path} className="flex flex-col-reverse rounded-lg bg-muted/60 p-3 text-center">
                <dt className="text-xs text-muted-foreground">{item.label}</dt>
                <dd className="text-xl font-semibold tabular-nums">
                  <EvidenceLink path={item.path} metric={item.metric}>
                    {item.count}
                  </EvidenceLink>
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            The windows are cumulative. {formatPercent(stats.recency.share_7d)} of dated postings appeared in the last 7
            days.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export function PaySkillsTab({ stats }: { stats: Stats | null }) {
  if (!stats) {
    return <EmptyState title="No stats for this run" description="Stats are computed once postings are analysed." />;
  }
  const { pay } = stats;
  const money = (value: number | null): string => (value === null ? "n/a" : formatMoney(value, pay.currency));

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile
          label="Median pay"
          value={
            <EvidenceLink path="pay.median" metric="median pay">
              {money(pay.median)}
            </EvidenceLink>
          }
          detail={`Annual ${pay.currency}, stated salaries only`}
        />
        <KpiTile
          label="Middle half (P25–P75)"
          value={pay.p25 !== null && pay.p75 !== null ? `${money(pay.p25)}–${money(pay.p75)}` : "n/a"}
          detail={pay.spread !== null ? `P75 is ${pay.spread.toFixed(2)}x P25` : undefined}
        />
        <KpiTile
          label="Salaries used"
          value={
            <EvidenceLink path="pay.used_count" metric="the pay figures">
              {pay.used_count}
            </EvidenceLink>
          }
          detail={`${pay.disclosed_count} stated · ${pay.predicted_only_count} estimates not used`}
        />
        <KpiTile
          label="Relevant postings"
          value={
            <EvidenceLink path="postings_relevant" metric="all relevant postings">
              {stats.postings_relevant}
            </EvidenceLink>
          }
          detail={
            stats.funnel
              ? `Of ${stats.funnel.after_title_filter} after the title filter (${stats.funnel.fetched} fetched)`
              : `Of ${stats.postings_fetched} fetched`
          }
        />
      </dl>

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <SalaryDistribution stats={stats} />
        </div>
        <div className="lg:col-span-2">
          <PayBreakdown stats={stats} />
        </div>
      </div>

      <ConcentrationWarning stats={stats} />

      <div className="grid gap-6 lg:grid-cols-2">
        <TopSkills stats={stats} />
        <EmployersAndRecency stats={stats} />
      </div>
    </div>
  );
}
