"use client";

import { useEffect, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, RefreshCw, WifiOff } from "lucide-react";

import { ProgressTimeline } from "@/components/run/progress-timeline";
import { QuestionCard } from "@/components/run/question-card";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { NodeTiming } from "@/lib/api/types";
import { useRunStream } from "@/lib/hooks/use-run-stream";
import { useResumeRun } from "@/lib/queries";

interface RunLivePanelProps {
  runId: string;
  /** Questions of a run that is already paused (opened from history). */
  pausedQuestions?: string[];
  /** Steps the run finished before this page opened. */
  pastSteps?: NodeTiming[];
  /** Called once when the run completes. */
  onDone: () => void;
  /** Extra actions shown when the run fails (e.g. "Start a new run"). */
  failureActions?: ReactNode;
}

/**
 * Owns one run's live view: the progress timeline, the clarifying question card and
 * any stream error. Answering resumes the same run and reopens its stream.
 */
export function RunLivePanel({ runId, pausedQuestions, pastSteps, onDone, failureActions }: RunLivePanelProps) {
  const stream = useRunStream(runId, { pausedQuestions, pastSteps });
  const resume = useResumeRun(runId);
  const { phase } = stream;

  useEffect(() => {
    if (phase === "done") onDone();
  }, [phase, onDone]);

  const submitAnswers = (answers: string[]): void => {
    resume.mutate(answers, { onSuccess: () => stream.reconnect() });
  };

  return (
    <div className="space-y-6">
      <ProgressTimeline steps={stream.steps} phase={phase} />

      {phase === "awaiting_input" && (
        <QuestionCard
          // A new round of questions gets a fresh card (empty inputs, focus on the first).
          key={stream.questions.join("|")}
          questions={stream.questions}
          round={stream.round}
          submitting={resume.isPending}
          onSubmit={submitAnswers}
        />
      )}

      {resume.isError && (
        <ErrorState title="Couldn't send your answers" error={resume.error} onRetry={() => resume.reset()} />
      )}

      {phase === "failed" && stream.error && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The run failed</AlertTitle>
          <AlertDescription>
            <p>
              {stream.error.message}
              <span className="ml-1 font-mono text-xs">({stream.error.code})</span>
            </p>
            {failureActions && <div className="mt-3 flex flex-wrap gap-2">{failureActions}</div>}
          </AlertDescription>
        </Alert>
      )}

      {phase === "disconnected" && (
        <Alert>
          <WifiOff aria-hidden="true" />
          <AlertTitle>Connection lost</AlertTitle>
          <AlertDescription>
            <p>The progress stream dropped. Reconnecting continues the same run from its last checkpoint.</p>
            <Button size="sm" variant="outline" className="mt-3" onClick={stream.reconnect}>
              <RefreshCw aria-hidden="true" />
              Reconnect
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {phase === "done" && (
        <p role="status" className="flex items-center gap-2 text-sm font-medium text-success">
          <CheckCircle2 className="size-4" aria-hidden="true" />
          Brief ready. Opening it…
        </p>
      )}
    </div>
  );
}
