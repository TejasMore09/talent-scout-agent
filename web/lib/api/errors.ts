/**
 * Turns the API's error responses ({error: {code, message}}) into ApiErrors with messages a
 * person can act on. Codes and statuses: docs/API_CONTRACT.md, "Errors".
 */
import { API_URL } from "@/lib/config";
import { ApiError, type ApiErrorBody } from "@/lib/api/types";

/** The rate-limit window: used when Retry-After can't be read (see retryAfterSeconds). */
const RATE_LIMIT_WINDOW_SECONDS = 600;

export function isApiErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const error = (body as { error: unknown }).error;
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

/**
 * Seconds from the Retry-After header. A cross-origin page can read it only if the API lists it
 * in Access-Control-Expose-Headers; otherwise we fall back to the full 10-minute window.
 */
function retryAfterSeconds(headers: Headers): number {
  const seconds = Number(headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : RATE_LIMIT_WINDOW_SECONDS;
}

/**
 * The field a 422 validation_error is about: the server writes "request: String should have at
 * most 500 characters" or "answers.0: …", i.e. the field path, a colon, then the reason.
 */
function fieldOf(message: string): string | undefined {
  const match = /^([a-z_][\w.]*): /i.exec(message);
  return match?.[1];
}

/** The friendly message for a code, or the server's own message. */
function messageFor(code: string, serverMessage: string, headers: Headers): string {
  switch (code) {
    case "rate_limited": {
      const minutes = Math.ceil(retryAfterSeconds(headers) / 60);
      return `You've started 10 runs in 10 minutes. Try again in about ${minutes} min.`;
    }
    case "payload_too_large":
      return "That request is too long.";
    case "database_unavailable":
      return "The server can't reach its database right now. Try again shortly.";
    case "validation_error": {
      // Keep the reason, drop the field path: the form shows it next to that field.
      const field = fieldOf(serverMessage);
      return field ? serverMessage.slice(field.length + 2) : serverMessage;
    }
    default:
      return serverMessage;
  }
}

/** An ApiError for a non-2xx response. */
export function errorFromResponse(body: unknown, response: Response): ApiError {
  const { status, headers } = response;
  if (!isApiErrorBody(body)) {
    const code = status >= 500 ? "internal_error" : "bad_response";
    return new ApiError(code, `The API answered with HTTP ${status}.`, status);
  }
  const { code, message } = body.error;
  const field = code === "validation_error" ? fieldOf(message) : undefined;
  return new ApiError(code, messageFor(code, message, headers), status, field);
}

/** fetch threw: no answer at all. On Render's free tier that usually means the server is asleep. */
export function networkError(): ApiError {
  return new ApiError(
    "network_error",
    `Can't reach the server at ${API_URL}. If it was idle it may be waking up (up to ~50 s); try again shortly.`,
    0,
  );
}

/** True for a validation error about `field` or one of its items (e.g. "answers" covers "answers.1"). */
export function isFieldError(error: unknown, field: string): error is ApiError {
  return (
    error instanceof ApiError &&
    error.field !== undefined &&
    (error.field === field || error.field.startsWith(`${field}.`))
  );
}
