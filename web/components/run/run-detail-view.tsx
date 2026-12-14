"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { BarChart3, FileText, Globe, ListChecks, Network, Table2 } from "lucide-react";

import { EvidenceProvider, type EvidenceFilter } from "@/components/run/evidence-link";

import { RunHeader } from "@/components/run/run-header";
import { RunLivePanel } from "@/components/run/run-live-panel";
import { stepsBeforeCurrentExecution } from "@/lib/graph-nodes";
import { BriefTab } from "@/components/run/tabs/brief-tab";
import { EvidenceTab } from "@/components/run/tabs/evidence-tab";
import { HowItWorksTab } from "@/components/run/tabs/how-it-works-tab";
import { PaySkillsTab } from "@/components/run/tabs/pay-skills-tab";
import { RunNotesTab } from "@/components/run/tabs/run-notes-tab";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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

type TabValue = (typeof TABS)[number]["value"];

const EMPTY_PAY = {};

function CountryFallbackBanner() {
  return (
    <Alert role="status" className="border-warning/40 bg-warning-soft text-warning">
      <Globe aria-hidden="true" />
      <AlertTitle>Country-wide postings used as a proxy for this market; confidence capped at Low</AlertTitle>
      <AlertDescription className="text-warning/90">
        Too few postings matched the requested location, even after broadening the search twice. Run notes show each
        search attempt.
      </AlertDescription>
    </Alert>
  );
}

/** plan_search's error when Adzuna has no postings for the planned country: "… for country 'jp' …". */
const UNSUPPORTED_COUNTRY = /no job postings for country '([a-z]{2})'/i;

/**
 * A run that completed with no postings at all (an unsupported country, or nothing found): a clear
 * empty state instead of a brief full of zeros, then the run notes that say what happened.
 */
function NoPostingsRun({ detail }: { detail: RunDetail }) {
  const unsupported = detail.errors.map((error) => UNSUPPORTED_COUNTRY.exec(error)).find(Boolean);
  const place = [detail.summary.role, detail.summary.searched_location].filter(Boolean).join(" in ");
  const country = (unsupported?.[1] ?? detail.plan?.country_code ?? "").toUpperCase();
  return (
    <div className="space-y-6">
      <EmptyState
        title={unsupported ? `Adzuna has no job postings for this country (${country})` : "No job postings found"}
        description={
          unsupported
            ? `There's no market data for ${place || "this request"}: the job board this agent reads doesn't cover ${country}. Try a city in a supported country, such as the UK, the US, India, Australia or Germany.`
            : `No postings matched ${place || "this request"}, even after broadening the search. Run notes show each search attempt.`
        }
        action={
          <Button asChild size="sm">
            <Link href="/">Start a new run</Link>
          </Button>
        }
      />
      <RunNotesTab detail={detail} />
    </div>
  );
}

function CompletedRun({ detail }: { detail: RunDetail }) {
  const [tab, setTab] = useState<TabValue>("brief");
  const [evidenceFilter, setEvidenceFilter] = useState<EvidenceFilter | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  // Salaries are shown as posted, in the local currency (before any conversion), and annualised
  // in the stats' currency (after it).
  const statsCurrency = detail.stats?.pay.currency ?? detail.run.currency ?? "USD";
  const postedCurrency = detail.stats?.pay.fx?.from_currency ?? statsCurrency;
  const evidence = detail.stats?.evidence;

  const showEvidence = useCallback((filter: EvidenceFilter) => {
    setEvidenceFilter(filter);
    setTab("evidence");
    tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  return (
    <EvidenceProvider evidence={evidence ?? {}} showEvidence={showEvidence}>
      <Tabs
        ref={tabsRef}
        value={tab}
        onValueChange={(value) => setTab(value as TabValue)}
        className="scroll-mt-4 gap-4"
      >
        {/* The tab bar scrolls sideways on small screens instead of wrapping. */}
        <div className="-mx-4 overflow-x-auto overflow-y-hidden px-4 py-1 sm:mx-0 sm:px-0">
          <TabsList className="h-9">
            {TABS.map(({ value, label, icon: Icon }) => (
              <TabsTrigger key={value} value={value} className="px-3">
                <Icon aria-hidden="true" />
                {label}
                {value === "evidence" && (
                  <span className="ml-0.5 text-xs text-muted-foreground tabular-nums">
                    {detail.stats?.funnel?.relevant ?? detail.relevant_ids?.length ?? detail.postings.length}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="brief">
          <BriefTab brief={detail.brief} stats={detail.stats} />
        </TabsContent>
        <TabsContent value="evidence">
          <EvidenceTab
            postings={detail.postings}
            analysis={detail.posting_analysis}
            byPosting={detail.stats?.pay.by_posting ?? EMPTY_PAY}
            postedCurrency={postedCurrency}
            statsCurrency={statsCurrency}
            filter={evidenceFilter}
            onClearFilter={() => setEvidenceFilter(null)}
          />
        </TabsContent>
        <TabsContent value="pay-skills">
          <PaySkillsTab stats={detail.stats} />
        </TabsContent>
        <TabsContent value="notes">
          <RunNotesTab detail={detail} />
        </TabsContent>
        <TabsContent value="how">
          <HowItWorksTab timings={detail.timings} />
        </TabsContent>
      </Tabs>
    </EvidenceProvider>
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

      {detail.summary.country_fallback && <CountryFallbackBanner />}

      {run.status === "completed" &&
        (detail.postings.length === 0 ? <NoPostingsRun detail={detail} /> : <CompletedRun detail={detail} />)}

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
            <CardTitle>
              {run.status !== "awaiting_input"
                ? "This run is in progress"
                : run.pending_plan
                  ? "This run is waiting for you to review its search plan"
                  : "This run is waiting for your answers"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <RunLivePanel
              runId={run.run_id}
              pausedQuestions={run.status === "awaiting_input" ? run.questions : undefined}
              pausedPlan={run.status === "awaiting_input" ? run.pending_plan : undefined}
              // A running run's stream replays its current execution: show only the steps before it.
              pastSteps={run.status === "running" ? stepsBeforeCurrentExecution(detail.timings) : detail.timings}
              onDone={reload}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
