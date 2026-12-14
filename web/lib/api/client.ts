/**
 * The one interface every component uses to talk to the backend.
 * `getClient()` returns the real HTTP client or the mock client, chosen by
 * NEXT_PUBLIC_USE_MOCKS, so switching to the live API is a config change only.
 */
import { USE_MOCKS } from "@/lib/config";
import { httpClient } from "@/lib/api/http-client";
import { mockClient } from "@/lib/mocks/mock-client";
import type {
  BriefDocument,
  ResumeRunRequest,
  RunDetail,
  RunEvent,
  RunRecord,
  StartRunRequest,
} from "@/lib/api/types";

/** Callbacks for one open progress stream. */
export interface RunStreamHandlers {
  /** Called for every event the server sends (progress, interrupt, brief, done, error). */
  onEvent: (event: RunEvent) => void;
  /** Called when the connection drops before a terminal event (interrupt, done, error). */
  onConnectionLost: () => void;
}

/** Closes an open stream. Safe to call more than once. */
export type CloseStream = () => void;

export interface ScoutClient {
  /** POST /runs */
  startRun(body: StartRunRequest): Promise<RunRecord>;
  /** POST /runs/{id}/resume */
  resumeRun(runId: string, body: ResumeRunRequest): Promise<RunRecord>;
  /** GET /runs/{id} */
  getRun(runId: string): Promise<RunDetail>;
  /** GET /runs?limit= (newest first) */
  listRuns(limit?: number): Promise<RunRecord[]>;
  /** GET /runs/{id}/brief.json: the brief plus its stats. 409 brief_not_ready until there is a brief. */
  getBriefJson(runId: string): Promise<BriefDocument>;
  /** GET /runs/{id}/brief.md: the brief as Markdown. 409 brief_not_ready until there is a brief. */
  getBriefMarkdown(runId: string): Promise<string>;
  /** GET /runs/{id}/stream (SSE): runs the graph until it pauses, finishes or fails. */
  streamRun(runId: string, handlers: RunStreamHandlers): CloseStream;
}

export function getClient(): ScoutClient {
  return USE_MOCKS ? mockClient : httpClient;
}
