import type { Metadata } from "next";
import { Suspense } from "react";

import { RunDetailView } from "@/components/run/run-detail-view";
import { LoadingState } from "@/components/states";

export const metadata: Metadata = { title: "Run" };

/**
 * With Cache Components, a dynamic `params` is request-time data: the page stays a
 * static shell and the run id is read inside Suspense (see Next's caching guide).
 */
export default function RunPage({ params }: PageProps<"/runs/[id]">) {
  return (
    <Suspense fallback={<LoadingState label="Loading run…" rows={4} />}>
      {params.then(({ id }) => (
        <RunDetailView runId={id} />
      ))}
    </Suspense>
  );
}
