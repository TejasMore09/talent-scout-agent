"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";

import { NewRunForm } from "@/components/run/new-run-form";
import { RunLivePanel } from "@/components/run/run-live-panel";
import { ServerWarmupBanner } from "@/components/run/server-warmup-banner";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { RunRecord } from "@/lib/api/types";
import { useServerWarmup } from "@/lib/hooks/use-server-warmup";

/**
 * The "/" flow: form → POST /runs → live progress (and questions if the agent asks)
 * → on done, open the run's brief.
 */
export function NewRunView() {
  const router = useRouter();
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const warmup = useServerWarmup(); // pings /health on load: the free-tier API may be asleep
  const runId = activeRun?.run_id;

  const openBrief = useCallback(() => {
    if (runId) router.push(`/runs/${runId}`);
  }, [router, runId]);

  if (!activeRun) {
    return (
      <div className="space-y-4">
        <ServerWarmupBanner warmup={warmup} />
        <NewRunForm onStarted={setActiveRun} warmup={warmup} />
      </div>
    );
  }

  const startOver = (
    <Button variant="outline" size="sm" onClick={() => setActiveRun(null)}>
      <Plus aria-hidden="true" />
      New run
    </Button>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">&ldquo;{activeRun.request_text}&rdquo;</CardTitle>
        <CardDescription>
          {[activeRun.country?.toUpperCase(), activeRun.currency].filter(Boolean).join(" · ") ||
            "Market detected from the request"}
          <span className="ml-2 font-mono text-xs">run {activeRun.run_id.slice(0, 8)}</span>
        </CardDescription>
        <CardAction>{startOver}</CardAction>
      </CardHeader>
      <CardContent>
        <RunLivePanel runId={activeRun.run_id} onDone={openBrief} failureActions={startOver} />
      </CardContent>
    </Card>
  );
}
