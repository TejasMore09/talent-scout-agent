/** TanStack Query hooks: the only way components read or change run data. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getClient } from "@/lib/api/client";
import { downloadFile } from "@/lib/brief-export";
import type { ResumeRunRequest, RunDetail, RunRecord, StartRunRequest } from "@/lib/api/types";

export const queryKeys = {
  runs: ["runs"] as const,
  run: (runId: string) => ["runs", runId] as const,
};

/** GET /runs: history, newest first. */
export function useRuns() {
  return useQuery<RunRecord[]>({
    queryKey: queryKeys.runs,
    queryFn: () => getClient().listRuns(50),
  });
}

/** GET /runs/{id}: full detail for one run. */
export function useRun(runId: string) {
  return useQuery<RunDetail>({
    queryKey: queryKeys.run(runId),
    queryFn: () => getClient().getRun(runId),
  });
}

/** POST /runs */
export function useStartRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartRunRequest) => getClient().startRun(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs }),
  });
}

/** POST /runs/{id}/resume, with answers (clarifying pause) or a plan decision (plan review). */
export function useResumeRun(runId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ResumeRunRequest) => getClient().resumeRun(runId, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs }),
  });
}

/** Which brief file to download. */
export type BriefFormat = "json" | "md";

/**
 * GET /runs/{id}/brief.json or /brief.md, then saves the file. Errors (409 brief_not_ready,
 * network) stay on the mutation for the buttons to show.
 */
export function useDownloadBrief(runId: string, fileStem: string) {
  return useMutation({
    mutationFn: async (format: BriefFormat) => {
      const client = getClient();
      if (format === "json") {
        const document = await client.getBriefJson(runId);
        downloadFile(`${fileStem}.json`, JSON.stringify(document, null, 2), "application/json");
        return;
      }
      const markdown = await client.getBriefMarkdown(runId);
      if (!markdown.trim()) throw new Error("The server sent an empty Markdown brief.");
      downloadFile(`${fileStem}.md`, markdown, "text/markdown");
    },
  });
}
