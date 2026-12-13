"use client";

import Link from "next/link";
import { ChevronRight, Plus } from "lucide-react";

import { RunStatusBadge } from "@/components/run/status-badges";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { useRuns } from "@/lib/queries";

/** /runs: run history, newest first, each linking to its detail page. */
export function RunsList() {
  const runs = useRuns();

  if (runs.isPending) return <LoadingState label="Loading past runs…" rows={4} />;
  if (runs.isError) {
    return <ErrorState title="Couldn't load past runs" error={runs.error} onRetry={() => void runs.refetch()} />;
  }
  if (runs.data.length === 0) {
    return (
      <EmptyState
        title="No runs yet"
        description="Start a run and it will appear here, with its status and brief."
        action={
          <Button asChild>
            <Link href="/">
              <Plus aria-hidden="true" />
              New run
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <Card className="py-0">
      <CardContent className="px-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Request</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="hidden md:table-cell">Market</TableHead>
              <TableHead className="hidden sm:table-cell">Started</TableHead>
              <TableHead className="w-8 pr-4">
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.data.map((run) => (
              // The whole row is clickable via the link's ::after overlay; the link itself is the focus target.
              <TableRow key={run.run_id} className="relative">
                <TableCell className="pl-4 whitespace-normal">
                  <Link
                    href={`/runs/${run.run_id}`}
                    className="font-medium after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:underline focus-visible:outline-none"
                  >
                    {run.request_text}
                  </Link>
                  {run.status === "failed" && run.error && (
                    <p className="mt-0.5 line-clamp-1 text-xs text-destructive">{run.error}</p>
                  )}
                  <p className="mt-0.5 text-xs text-muted-foreground sm:hidden">{formatDateTime(run.created_at)}</p>
                </TableCell>
                <TableCell>
                  <RunStatusBadge status={run.status} />
                </TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">
                  {[run.country?.toUpperCase(), run.currency].filter(Boolean).join(" · ") || "Auto"}
                </TableCell>
                <TableCell className="hidden text-muted-foreground tabular-nums sm:table-cell">
                  {formatDateTime(run.created_at)}
                </TableCell>
                <TableCell className="pr-4">
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
