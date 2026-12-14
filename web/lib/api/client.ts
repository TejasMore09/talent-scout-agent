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
  Health,
  ResumeRunRequest,
  RunDetail,
  RunEvent,
  RunRecord,
  StartRunRequest,
} from "@/lib/api/types";

/** Callbacks for one open progress stream. */
export interface RunStreamHandlers {
  /** Every event the server sends (progress, interrupt, brief, done, error), with its SSE id. */
  onEvent: (event: RunEvent, eventId?: string) => void;
  /** The connection dropped; the browser is reconnecting by itself (attempt 1, 2 or 3). */
  onReconnecting?: (attempt: number) => void;
  /** The connection (re)opened. */
  onOpen?: () => void;
  /** Gave up: the reconnects failed several times in a row. */
  onConnectionLost: () => void;
  /**
   * The server closed the stream with no terminal event: 204 ("nothing left to send") or an HTTP
   * error. The stream can't say how the run stands, so the caller reads GET /runs/{id}.
   */
  onEnded: () => void;
}

export interface StreamOptions {
  /** Resume after this SSE id (sent as ?last_event_id=); without it the server replays the current execution. */
  lastEventId?: string | null;
}

/** Closes an open stream. Safe to call more than once. */
export type CloseStream = () => void;

export interface ScoutClient {
  /** GET /health. Rejects with network_error while the server is asleep, database_unavailable (503) without its DB. */
  health(signal?: AbortSignal): Promise<Health>;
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
  /**
   * GET /runs/{id}/stream (SSE): starts the run if it is pending (the server keeps one runner per
   * run), then streams its events until it pauses, finishes or fails.
   */
  streamRun(runId: string, handlers: RunStreamHandlers, options?: StreamOptions): CloseStream;
}

export function getClient(): ScoutClient {
  return USE_MOCKS ? mockClient : httpClient;
}
