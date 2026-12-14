/**
 * Live list of finished graph steps, with a spinner row while the run is working.
 * The parallel analyse_batch steps share one row ("Analysing batches 3/4"), whose time is the
 * slowest batch, since they run at the same time.
 */
import { CheckCircle2, Loader2, PauseCircle } from "lucide-react";

import type { StreamPhase, TimelineStep } from "@/lib/hooks/use-run-stream";
import { formatDuration } from "@/lib/format";
import { isBatchNode } from "@/lib/graph-nodes";
import { cn } from "@/lib/utils";

/** One timeline row: a single step, or the run of parallel batch steps. */
interface TimelineRow {
  id: number;
  node: string;
  label: string;
  details: string[];
  ms: number;
  /** For a batch row: batches finished so far, and how many there are. */
  batches?: { done: number; total: number };
}

/** "Batch 2/4: …" → 4. */
function batchTotal(detail: string | null | undefined): number | null {
  const match = detail ? /^Batch \d+\/(\d+)/.exec(detail) : null;
  return match ? Number(match[1]) : null;
}

function toRows(steps: readonly TimelineStep[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const step of steps) {
    const last = rows.at(-1);
    if (isBatchNode(step.node) && last?.batches) {
      last.batches.done += 1;
      last.batches.total = Math.max(last.batches.total, batchTotal(step.detail) ?? last.batches.done);
      last.ms = Math.max(last.ms, step.ms);
      if (step.detail) last.details.push(step.detail);
      continue;
    }
    rows.push({
      id: step.id,
      node: isBatchNode(step.node) ? "analyse_batch" : step.node,
      label: step.label,
      details: step.detail ? [step.detail] : [],
      ms: step.ms,
      batches: isBatchNode(step.node) ? { done: 1, total: batchTotal(step.detail) ?? 1 } : undefined,
    });
  }
  return rows;
}

function rowLabel(row: TimelineRow): string {
  if (!row.batches) return row.label;
  const { done, total } = row.batches;
  return done < total ? `Analysing batches ${done}/${total}` : `Analysed ${total} ${total === 1 ? "batch" : "batches"} in parallel`;
}

export function ProgressTimeline({ steps, phase }: { steps: TimelineStep[]; phase: StreamPhase }) {
  const rows = toRows(steps);
  const totalMs = rows.reduce((sum, row) => sum + row.ms, 0);
  const working = phase === "streaming";
  const batching = rows.at(-1)?.batches;
  const batchesLeft = batching && batching.done < batching.total;

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <h3 className="font-medium">Progress</h3>
        <p className="text-muted-foreground">
          {rows.length} {rows.length === 1 ? "step" : "steps"} · {formatDuration(totalMs)} agent time
        </p>
      </div>

      {/* aria-live announces each new step to screen readers as it arrives. */}
      <ol aria-live="polite" aria-relevant="additions" className="relative space-y-0.5">
        {rows.map((row) => {
          const inProgress = Boolean(row.batches && row.batches.done < row.batches.total && working);
          return (
            <li key={row.id} className="flex items-start gap-3 rounded-md px-2 py-1.5 text-sm">
              {inProgress ? (
                <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1">
                {rowLabel(row)}
                {row.details.map((detail) => (
                  <span key={detail} className="block text-xs break-words text-muted-foreground">
                    {detail}
                  </span>
                ))}
              </span>
              <code className="mt-0.5 hidden font-mono text-xs text-muted-foreground sm:inline">{row.node}</code>
              <span className="mt-0.5 w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {formatDuration(row.ms)}
              </span>
            </li>
          );
        })}
        {((working && !batchesLeft) || phase === "awaiting_input") && (
          <li
            className={cn(
              "flex items-center gap-3 rounded-md px-2 py-1.5 text-sm",
              working ? "bg-primary/5 text-primary" : "bg-warning-soft text-warning",
            )}
          >
            {working ? (
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <PauseCircle className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="flex-1 font-medium">
              {working
                ? steps.length === 0
                  ? "Starting the agent…"
                  : "Working on the next step…"
                : "Paused: the agent needs your answers"}
            </span>
          </li>
        )}
      </ol>
    </div>
  );
}
