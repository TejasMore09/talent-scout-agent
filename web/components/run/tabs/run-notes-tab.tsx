/** Run notes: everything the agent asked, assumed, fetched, got wrong, and how long it took. */
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RunDetail } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";
import { nodeLabel } from "@/lib/graph-nodes";

function NoteCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function BulletList({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm">
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}

export function RunNotesTab({ detail }: { detail: RunDetail }) {
  const { qa_log: qaLog, plan, timings, errors, brief } = detail;
  const totalMs = timings.reduce((sum, timing) => sum + timing.ms, 0);
  const slowestMs = Math.max(...timings.map((timing) => timing.ms), 1);
  const assumptions = [...new Set([...detail.assumptions, ...(brief?.run_notes.assumptions ?? [])])];

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <NoteCard title="Clarifying questions" description="What the agent asked before searching, and your answers.">
        {qaLog.length === 0 ? (
          <p className="text-sm text-muted-foreground">The request was clear: no questions asked.</p>
        ) : (
          <ol className="space-y-3 text-sm">
            {qaLog.map((pair, index) => (
              <li key={`${index}-${pair.question}`} className="rounded-lg border p-3">
                <p className="font-medium">{pair.question}</p>
                <p className={pair.answer ? "mt-1" : "mt-1 text-muted-foreground italic"}>
                  {pair.answer ? `→ ${pair.answer}` : "→ No answer"}
                </p>
              </li>
            ))}
          </ol>
        )}
      </NoteCard>

      <NoteCard title="Assumptions" description="Stated by the agent wherever it had to fill a gap.">
        <BulletList items={assumptions} empty="No assumptions were needed." />
      </NoteCard>

      <NoteCard title="Search and fetching">
        <dl className="grid grid-cols-3 gap-2 text-center">
          {[
            { label: "Fetch attempts", value: brief?.run_notes.fetch_attempts },
            { label: "Fetched", value: brief?.run_notes.postings_fetched ?? detail.stats?.postings_fetched },
            { label: "Relevant", value: brief?.run_notes.postings_relevant ?? detail.stats?.postings_relevant },
          ].map((item) => (
            <div key={item.label} className="flex flex-col-reverse rounded-lg bg-muted/60 p-3">
              <dt className="text-xs text-muted-foreground">{item.label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{item.value ?? "—"}</dd>
            </div>
          ))}
        </dl>
        {plan && (
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Titles</dt>
            <dd>{plan.title_variants.join(", ")}</dd>
            <dt className="text-muted-foreground">Location</dt>
            <dd>
              {plan.location} ({plan.country_code.toUpperCase()})
            </dd>
            <dt className="text-muted-foreground">Window</dt>
            <dd>Last {plan.max_days_old} days, up to {plan.target_postings} postings</dd>
          </dl>
        )}
        {detail.run_notes.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium">Agent notes</h3>
            <BulletList items={detail.run_notes} empty="" />
          </div>
        )}
      </NoteCard>

      <NoteCard title="Errors" description="Failed fetches and steps. The run carries on where it safely can.">
        {errors.length === 0 ? (
          <p className="text-sm text-muted-foreground">No errors.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {errors.map((error, index) => (
              <li key={`${index}-${error}`} className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="font-mono text-xs leading-relaxed">{error}</span>
              </li>
            ))}
          </ul>
        )}
      </NoteCard>

      <div className="lg:col-span-2">
        <NoteCard title="Timings" description="Wall-clock time per graph step, in the order they ran.">
          {timings.length === 0 ? (
            <p className="text-sm text-muted-foreground">No steps recorded yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Step</TableHead>
                  <TableHead className="hidden sm:table-cell">Node</TableHead>
                  <TableHead className="w-1/3">
                    <span className="sr-only">Share of total time</span>
                  </TableHead>
                  <TableHead className="text-right">Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {timings.map((timing, index) => (
                  <TableRow key={`${index}-${timing.node}`}>
                    <TableCell>{nodeLabel(timing.node)}</TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">{timing.node}</TableCell>
                    <TableCell>
                      <div className="h-1.5 rounded-full bg-muted" aria-hidden="true">
                        <div className="h-full rounded-full bg-chart-1" style={{ width: `${(timing.ms / slowestMs) * 100}%` }} />
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(timing.ms)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3} className="font-medium">
                    Total agent time
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatDuration(totalMs)}</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          )}
        </NoteCard>
      </div>
    </div>
  );
}
