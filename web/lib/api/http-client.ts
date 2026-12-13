/**
 * ScoutClient over HTTP: thin typed wrappers around fetch for each endpoint in
 * docs/API_CONTRACT.md. Every failure becomes an ApiError with the contract's code.
 */
import { API_URL } from "@/lib/config";
import type { ScoutClient } from "@/lib/api/client";
import { openRunEventSource } from "@/lib/api/stream";
import {
  ApiError,
  type ApiErrorBody,
  type RunDetail,
  type RunListResponse,
  type RunRecord,
} from "@/lib/api/types";

function isApiErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const error = (body as { error: unknown }).error;
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

function toApiError(body: unknown, status: number): ApiError {
  if (isApiErrorBody(body)) return new ApiError(body.error.code, body.error.message, status);
  const code = status >= 500 ? "internal_error" : "bad_response";
  return new ApiError(code, `The API answered with HTTP ${status}.`, status);
}

/** Sends one JSON request and returns the parsed body, or throws an ApiError. */
async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
    });
  } catch {
    throw new ApiError(
      "network_error",
      `Can't reach the API at ${API_URL}. Check that the backend is running.`,
      0,
    );
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(body, response.status);
  if (body === null) {
    throw new ApiError("bad_response", "The API sent an empty or invalid response.", response.status);
  }
  return body as T;
}

const runPath = (runId: string): string => `/runs/${encodeURIComponent(runId)}`;

export const httpClient: ScoutClient = {
  startRun: (body) =>
    requestJson<RunRecord>("/runs", { method: "POST", body: JSON.stringify(body) }),

  resumeRun: (runId, body) =>
    requestJson<RunRecord>(`${runPath(runId)}/resume`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getRun: (runId) => requestJson<RunDetail>(runPath(runId)),

  listRuns: async (limit = 50) => {
    const response = await requestJson<RunListResponse>(`/runs?limit=${limit}`);
    return response.runs;
  },

  streamRun: (runId, handlers) => openRunEventSource(`${API_URL}${runPath(runId)}/stream`, handlers),
};
