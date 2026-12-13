/** TanStack Query hooks: the only way components read or change run data. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getClient } from "@/lib/api/client";
import type { RunDetail, RunRecord, StartRunRequest } from "@/lib/api/types";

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

/** POST /runs/{id}/resume */
export function useResumeRun(runId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (answers: string[]) => getClient().resumeRun(runId, { answers }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs }),
  });
}
