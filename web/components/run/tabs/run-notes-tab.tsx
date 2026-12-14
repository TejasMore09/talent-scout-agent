/** Run notes: everything the agent asked, assumed, fetched, got wrong, and how long it took. */
import type { ReactNode } from "react";
import { AlertTriangle, Globe, MapPin, ShieldCheck } from "lucide-react";

import { FunnelLine } from "@/components/run/funnel-line";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { BatchResult, FetchAttempt, NodeTiming, RunDetail } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";
import { isBatchNode, nodeLabel } from "@/lib/graph-nodes";

/** write_brief's number checker logs "validator: dropped …": expected housekeeping, not a failure. */
const isValidatorNote = (line: string): boolean => line.startsWith("validator:");

/**
 * Wall-clock total: analysis batches run in parallel (Send), so together they count as the
 * slowest one, not their sum.
 */
function totalWallMs(timings: readonly NodeTiming[]): number {
  const batches = timings.filter((timing) => isBatchNode(timing.node));
  const others = timings.filter((timing) => !isBatchNode(timing.node));
  return others.reduce((sum, timing) => sum + timing.ms, 0) + Math.max(0, ...batches.map((timing) => timing.ms));
}

function BatchTable({ batches }: { batches: BatchResult[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Batch</TableHead>
          <TableHead className="text-right">Postings</TableHead>
          <TableHead className="text-right">Relevant</TableHead>
          <TableHead className="text-right">Overseas</TableHead>
          <TableHead className="text-right">Not relevant</TableHead>
          <TableHead className="hidden text-right sm:table-cell">Read by model</TableHead>
          <TableHead className="text-right">Time</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {batches.map((batch) => {
          const relevant = batch.postings.filter((item) => item.relevant && !item.overseas).length;
          const overseas = batch.postings.filter((item) => item.overseas).length;
          return (
            <TableRow key={batch.index}>
              <TableCell>
                {batch.index} of {batch.count}
              </TableCell>
              <TableCell className="text-right tabular-nums">{batch.size}</TableCell>
              <TableCell className="text-right tabular-nums">{relevant}</TableCell>
              <TableCell className="text-right tabular-nums">{overseas}</TableCell>
              <TableCell className="text-right tabular-nums">{batch.size - relevant - overseas}</TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">
                {batch.analysed_by_llm === batch.size ? "All" : `${batch.analysed_by_llm} of ${batch.size}`}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatDuration(batch.ms)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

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

function FetchAttemptItem({ attempt }: { attempt: FetchAttempt }) {
  const country = attempt.scope === "country";
  const where = country
    ? `All of ${attempt.country?.toUpperCase() ?? "the country"}`
    : `${attempt.location || "Any location"}${attempt.country ? ` (${attempt.country.toUpperCase()})` : ""}`;
  const funnel = [
    { label: "Fetched", value: attempt.fetched },
    { label: "New unique", value: attempt.new_unique },
    { label: "Dropped by title", value: attempt.dropped_by_title },
    { label: "Kept so far", value: attempt.kept },
  ];
  const available = Object.entries(attempt.available);

  return (
    <li className={country ? "rounded-lg border border-warning/40 bg-warning-soft/40 p-3" : "rounded-lg border p-3"}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Attempt {attempt.attempt}</span>
        {country ? (
          <Badge variant="outline" className="border-warning/30 bg-warning-soft text-warning">
            <Globe aria-hidden="true" />
            Country-wide fallback
          </Badge>
        ) : (
          <Badge variant="outline">
            <MapPin aria-hidden="true" />
            Local
          </Badge>
        )}
        <span className="text-muted-foreground">
          {where}
          {attempt.max_days_old !== null && ` · last ${attempt.max_days_old} days`}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Titles</dt>
        <dd>{attempt.titles.join(", ") || "—"}</dd>
        <dt className="text-muted-foreground">Model searched</dt>
        <dd>
          {attempt.model_calls.length === 0
            ? "—"
            : attempt.model_calls
                .map((call) => `${call.what} (${call.pages} ${call.pages === 1 ? "page" : "pages"})`)
                .join(", ")}
        </dd>
        {attempt.fetched_by_code.length > 0 && (
          <>
            <dt className="text-muted-foreground">Searched by code</dt>
            <dd>{attempt.fetched_by_code.join(", ")}</dd>
          </>
        )}
        {available.length > 0 && (
          <>
            <dt className="text-muted-foreground">Adzuna total</dt>
            <dd>{available.map(([search, count]) => `${search}: ${count}`).join(", ")}</dd>
          </>
        )}
      </dl>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {funnel.map((item) => (
          <div key={item.label} className="flex flex-col-reverse rounded-md bg-muted/60 px-2 py-1.5 text-center">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="font-semibold tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>
      {attempt.errors.length > 0 && (
        <ul className="mt-3 space-y-1">
          {attempt.errors.map((error, index) => (
            <li key={`${index}-${error}`} className="flex gap-2 text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="font-mono text-xs leading-relaxed">{error}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function RunNotesTab({ detail }: { detail: RunDetail }) {
  const { qa_log: qaLog, plan, timings, errors, brief } = detail;
  const totalMs = totalWallMs(timings);
  const hasBatches = timings.some((timing) => isBatchNode(timing.node));
  const problems = errors.filter((error) => !isValidatorNote(error));
  const validatorNotes = errors.filter(isValidatorNote);
  const agentNotes = detail.run_notes.filter((note) => !isValidatorNote(note));
  const slowestMs = Math.max(...timings.map((timing) => timing.ms), 1);
  const assumptions = [...new Set([...detail.assumptions, ...(brief?.run_notes.assumptions ?? [])])];
  const fetchLog = detail.fetch_log;
  const attemptCount = new Set(fetchLog.map((attempt) => attempt.attempt)).size;
  const funnel = detail.stats?.funnel ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <NoteCard
        title="Questions and plan review"
        description="What the agent asked before searching, your answers, and your decision on the search plan."
      >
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
        <dl className="grid grid-cols-3 gap-2 text-center sm:grid-cols-5">
          {[
            { label: "Fetch attempts", value: fetchLog.length > 0 ? attemptCount : brief?.run_notes.fetch_attempts },
            // Counts come from stats.funnel; a run that stopped before the stats falls back to the fetch log.
            {
              label: "Fetched",
              value:
                funnel?.fetched ??
                (fetchLog.length > 0 ? fetchLog.reduce((sum, attempt) => sum + attempt.fetched, 0) : undefined),
            },
            { label: "Relevant", value: funnel?.relevant ?? brief?.run_notes.postings_relevant },
            { label: "Overseas", value: funnel?.excluded_overseas },
            { label: "Not relevant", value: funnel?.excluded_not_relevant },
          ].map((item) => (
            <div key={item.label} className="flex flex-col-reverse rounded-lg bg-muted/60 p-3">
              <dt className="text-xs text-muted-foreground">{item.label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{item.value ?? "—"}</dd>
            </div>
          ))}
        </dl>
        {funnel && <FunnelLine funnel={funnel} className="mt-3" />}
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
        {agentNotes.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium">Agent notes</h3>
            <BulletList items={agentNotes} empty="" />
          </div>
        )}
      </NoteCard>

      <div className="lg:col-span-2">
        <NoteCard
          title="Fetch attempts"
          description="Each search: the first one, then at most two broadened retries. Kept is a running total."
        >
          {fetchLog.length === 0 ? (
            <p className="text-sm text-muted-foreground">No searches ran.</p>
          ) : (
            <ol className="grid gap-3 xl:grid-cols-2">
              {fetchLog.map((attempt, index) => (
                <FetchAttemptItem key={`${attempt.attempt}-${attempt.scope}-${index}`} attempt={attempt} />
              ))}
            </ol>
          )}
        </NoteCard>
      </div>

      {detail.batch_results.length > 0 && (
        <div className="lg:col-span-2">
          <NoteCard
            title="Batch analysis"
            description="Postings split into batches that the model read in parallel: relevance, overseas, seniority level and skills. Overseas and not-relevant postings are left out of every number."
          >
            <BatchTable batches={detail.batch_results} />
          </NoteCard>
        </div>
      )}

      <NoteCard title="Errors" description="Failed fetches and steps. The run carries on where it safely can.">
        {problems.length === 0 ? (
          <p className="text-sm text-muted-foreground">No errors.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {problems.map((error, index) => (
              <li key={`${index}-${error}`} className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="font-mono text-xs leading-relaxed">{error}</span>
              </li>
            ))}
          </ul>
        )}
        {validatorNotes.length > 0 && (
          <div className="mt-4 space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
              <ShieldCheck className="size-4" aria-hidden="true" />
              Number checks
            </h3>
            <p className="text-xs text-muted-foreground">
              The validator removed wording whose numbers it couldn&apos;t match to the computed stats. This is the check
              working, not a failure.
            </p>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              {validatorNotes.map((note, index) => (
                <li key={`${index}-${note}`} className="rounded-md bg-muted/60 px-2.5 py-1.5 font-mono leading-relaxed">
                  {note}
                </li>
              ))}
            </ul>
          </div>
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
                    <TableCell>
                      {nodeLabel(timing.node)}
                      {isBatchNode(timing.node) && <span className="ml-1.5 text-xs text-muted-foreground">(parallel)</span>}
                    </TableCell>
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
                    {hasBatches && (
                      <span className="block text-xs font-normal text-muted-foreground">
                        Parallel batches count once, as the slowest.
                      </span>
                    )}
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
