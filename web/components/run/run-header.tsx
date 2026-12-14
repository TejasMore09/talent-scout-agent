"use client";

import Link from "next/link";
import { ChevronLeft, FileDown, FileJson, Globe, Loader2 } from "lucide-react";

import { LimitedDataBadge, OutlookBadge, RunStatusBadge } from "@/components/run/status-badges";
import { Button } from "@/components/ui/button";
import type { RunDetail } from "@/lib/api/types";
import { exportFileStem } from "@/lib/brief-export";
import { formatDateTime } from "@/lib/format";
import { useDownloadBrief, type BriefFormat } from "@/lib/queries";

const DOWNLOADS: readonly { format: BriefFormat; label: string; icon: typeof FileJson }[] = [
  { format: "json", label: "Download JSON", icon: FileJson },
  { format: "md", label: "Download Markdown", icon: FileDown },
];

/**
 * brief.json ({brief, stats}) and brief.md from the API. Disabled until the run has a brief
 * (the API would answer 409 brief_not_ready); shows a spinner while fetching and any error below.
 */
function BriefDownloads({ detail }: { detail: RunDetail }) {
  const download = useDownloadBrief(detail.run.run_id, exportFileStem(detail));
  const ready = detail.brief !== null;
  const busy = download.isPending ? download.variables : null;

  return (
    <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
      <div className="flex gap-2" role="group" aria-label="Download the brief">
        {DOWNLOADS.map(({ format, label, icon: Icon }) => (
          <Button
            key={format}
            variant="outline"
            size="sm"
            disabled={!ready || download.isPending}
            aria-busy={busy === format}
            onClick={() => download.mutate(format)}
          >
            {busy === format ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}
            {label}
          </Button>
        ))}
      </div>
      {!ready && <p className="text-xs text-muted-foreground">No brief to download: the run ended before one was written.</p>}
      {download.isError && (
        <p role="alert" className="text-xs text-destructive">
          Download failed: {download.error.message}
        </p>
      )}
    </div>
  );
}

/** Role, location, outlook and status of a run, with brief downloads. */
export function RunHeader({ detail }: { detail: RunDetail }) {
  const { run, brief, request, stats, summary } = detail;
  const hasPostings = detail.postings.length > 0;
  // The rating is computed in code (stats.outlook); the brief repeats it.
  const outlook = stats?.outlook.rating ?? brief?.hiring_outlook.rating ?? null;
  const role = brief?.role ?? summary.role ?? request?.role ?? run.request_text;
  // The place first searched, never with a proxy label (brief.location carries one after the fallback).
  const location = summary.searched_location ?? summary.location ?? request?.location ?? null;
  const market = [run.country?.toUpperCase(), run.currency].filter(Boolean).join(" · ");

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
            {/* With no postings at all (an unsupported country), an outlook rating would mean nothing. */}
            {outlook && hasPostings && <OutlookBadge rating={outlook} />}
            {stats?.outlook.limited_data && hasPostings && <LimitedDataBadge />}
            {summary.country_fallback && (
              <span className="inline-flex items-center gap-1 text-warning">
                <Globe className="size-3.5" aria-hidden="true" />
                Country-wide proxy
              </span>
            )}
            <RunStatusBadge status={run.status} />
            <span>&ldquo;{run.request_text}&rdquo;</span>
            {market && <span>· {market}</span>}
            <span>· {formatDateTime(run.created_at)}</span>
          </div>
        </div>
        {/* Downloads once the run has finished; a failed run shows them disabled, with the reason. */}
        {(run.status === "completed" || run.status === "failed") && <BriefDownloads detail={detail} />}
      </div>
    </header>
  );
}
