/** Live list of finished graph steps, with a spinner row while the run is working. */
import { CheckCircle2, Loader2, PauseCircle } from "lucide-react";

import type { StreamPhase, TimelineStep } from "@/lib/hooks/use-run-stream";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

export function ProgressTimeline({ steps, phase }: { steps: TimelineStep[]; phase: StreamPhase }) {
  const totalMs = steps.reduce((sum, step) => sum + step.ms, 0);
  const working = phase === "streaming";

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <h3 className="font-medium">Progress</h3>
        <p className="text-muted-foreground">
          {steps.length} {steps.length === 1 ? "step" : "steps"} · {formatDuration(totalMs)} agent time
        </p>
      </div>

      {/* aria-live announces each new step to screen readers as it arrives. */}
      <ol aria-live="polite" aria-relevant="additions" className="relative space-y-0.5">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-3 rounded-md px-2 py-1.5 text-sm">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {step.label}
              {step.detail && <span className="block text-xs break-words text-muted-foreground">{step.detail}</span>}
            </span>
            <code className="mt-0.5 hidden font-mono text-xs text-muted-foreground sm:inline">{step.node}</code>
            <span className="mt-0.5 w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
              {formatDuration(step.ms)}
            </span>
          </li>
        ))}
        {(working || phase === "awaiting_input") && (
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
