"use client";

import Link from "next/link";
import { ChevronLeft, FileDown, FileJson } from "lucide-react";

import { LimitedDataBadge, OutlookBadge, RunStatusBadge } from "@/components/run/status-badges";
import { Button } from "@/components/ui/button";
import type { RunDetail } from "@/lib/api/types";
import { briefToMarkdown, downloadFile, exportFileStem } from "@/lib/brief-export";
import { formatDateTime } from "@/lib/format";

/** Role, location, outlook and status of a run, with brief downloads. */
export function RunHeader({ detail }: { detail: RunDetail }) {
  const { run, brief, request, stats } = detail;
  // The rating is computed in code (stats.outlook); the brief repeats it.
  const outlook = stats?.outlook.rating ?? brief?.hiring_outlook.rating ?? null;
  const role = brief?.role ?? request?.role ?? run.request_text;
  const location = brief?.location ?? request?.location ?? null;
  const market = [run.country?.toUpperCase(), run.currency].filter(Boolean).join(" · ");

  const downloadJson = (): void => {
    // The brief itself when there is one; otherwise the whole run detail, so nothing is lost.
    const content = JSON.stringify(brief ?? detail, null, 2);
    downloadFile(`${exportFileStem(detail)}.json`, content, "application/json");
  };
  const downloadMarkdown = (): void => {
    downloadFile(`${exportFileStem(detail)}.md`, briefToMarkdown(detail), "text/markdown");
  };

  return (
    <header className="space-y-4">
      <Link
        href="/runs"
        className="inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Past runs
      </Link>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {role}
            {location && <span className="text-muted-foreground">, {location}</span>}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {outlook && <OutlookBadge rating={outlook} />}
            {stats?.outlook.limited_data && <LimitedDataBadge />}
            <RunStatusBadge status={run.status} />
            <span>&ldquo;{run.request_text}&rdquo;</span>
            {market && <span>· {market}</span>}
            <span>· {formatDateTime(run.created_at)}</span>
          </div>
        </div>
        {/* Downloads once the run has finished: the brief, or the failed run's detail for debugging. */}
        {(run.status === "completed" || run.status === "failed") && (
          <div className="flex shrink-0 gap-2" role="group" aria-label="Download brief">
            <Button variant="outline" size="sm" onClick={downloadMarkdown}>
              <FileDown aria-hidden="true" />
              Markdown
            </Button>
            <Button variant="outline" size="sm" onClick={downloadJson}>
              <FileJson aria-hidden="true" />
              JSON
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}
