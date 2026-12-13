"use client";

import { useCallback } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { BarChart3, FileText, ListChecks, Network, Table2 } from "lucide-react";

import { RunHeader } from "@/components/run/run-header";
import { RunLivePanel } from "@/components/run/run-live-panel";
import { BriefTab } from "@/components/run/tabs/brief-tab";
import { EvidenceTab } from "@/components/run/tabs/evidence-tab";
import { HowItWorksTab } from "@/components/run/tabs/how-it-works-tab";
import { PaySkillsTab } from "@/components/run/tabs/pay-skills-tab";
import { RunNotesTab } from "@/components/run/tabs/run-notes-tab";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError, type RunDetail } from "@/lib/api/types";
import { queryKeys, useRun } from "@/lib/queries";

const TABS = [
  { value: "brief", label: "Brief", icon: FileText },
  { value: "evidence", label: "Evidence", icon: Table2 },
  { value: "pay-skills", label: "Pay & Skills", icon: BarChart3 },
  { value: "notes", label: "Run notes", icon: ListChecks },
  { value: "how", label: "How it works", icon: Network },
] as const;

function CompletedRun({ detail }: { detail: RunDetail }) {
  const currency = detail.stats?.pay.currency ?? detail.run.currency ?? "USD";

  return (
    <Tabs defaultValue="brief" className="gap-4">
      {/* The tab bar scrolls sideways on small screens instead of wrapping. */}
      <div className="-mx-4 overflow-x-auto overflow-y-hidden px-4 py-1 sm:mx-0 sm:px-0">
        <TabsList className="h-9">
          {TABS.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value} className="px-3">
              <Icon aria-hidden="true" />
              {label}
              {value === "evidence" && (
                <span className="ml-0.5 text-xs text-muted-foreground tabular-nums">{detail.postings.length}</span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent value="brief">
        <BriefTab brief={detail.brief} />
      </TabsContent>
      <TabsContent value="evidence">
        <EvidenceTab postings={detail.postings} currency={currency} />
      </TabsContent>
      <TabsContent value="pay-skills">
        <PaySkillsTab stats={detail.stats} skills={detail.skills} />
      </TabsContent>
      <TabsContent value="notes">
        <RunNotesTab detail={detail} />
      </TabsContent>
      <TabsContent value="how">
        <HowItWorksTab timings={detail.timings} />
      </TabsContent>
    </Tabs>
  );
}

/** /runs/[id]: loads the run and shows the brief, the live run, or the failure. */
export function RunDetailView({ runId }: { runId: string }) {
  const query = useRun(runId);
  const queryClient = useQueryClient();

  // When a live run finishes here, reload its detail: the page then shows the brief.
  const reload = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) });
  }, [queryClient, runId]);

  if (query.isPending) return <LoadingState label="Loading run…" rows={4} />;

  if (query.isError) {
    if (query.error instanceof ApiError && query.error.code === "run_not_found") {
      return (
        <EmptyState
          title="Run not found"
          description={`There is no run with id ${runId}. It may have been created on another server.`}
          action={
            <Button asChild variant="outline">
              <Link href="/runs">See past runs</Link>
            </Button>
          }
        />
      );
    }
    return <ErrorState title="Couldn't load this run" error={query.error} onRetry={() => void query.refetch()} />;
  }

  const detail = query.data;
  const { run } = detail;

  return (
    <div className="space-y-6">
      <RunHeader detail={detail} />

      {run.status === "completed" && <CompletedRun detail={detail} />}

      {run.status === "failed" && (
        <>
          <ErrorState title="This run failed" error={new Error(run.error ?? "The run failed without a message.")}>
            <Button asChild size="sm" variant="outline">
              <Link href="/">Start a new run</Link>
            </Button>
          </ErrorState>
          <RunNotesTab detail={detail} />
        </>
      )}

      {(run.status === "pending" || run.status === "running" || run.status === "awaiting_input") && (
        <Card>
          <CardHeader>
            <CardTitle>{run.status === "awaiting_input" ? "This run is waiting for your answers" : "This run is in progress"}</CardTitle>
          </CardHeader>
          <CardContent>
            <RunLivePanel
              runId={run.run_id}
              pausedQuestions={run.status === "awaiting_input" ? run.questions : undefined}
              pastSteps={detail.timings}
              onDone={reload}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
