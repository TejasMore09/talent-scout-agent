/**
 * Reads GET /runs/{id}/stream with the browser's EventSource (docs/API_CONTRACT.md, "Stream rules").
 *
 * The server keeps one runner per run, so reopening a stream never runs the graph again. Each
 * event has an SSE id (1, 2, 3 … across pauses); the first carries `retry: 3000`, and a `: ping`
 * comment arrives every 15 s (EventSource ignores comments).
 *
 * - Terminal event (interrupt, done, error): we close the EventSource, the stream is finished.
 * - Dropped connection (readyState CONNECTING): we leave it open. EventSource reconnects by itself
 *   and sends Last-Event-ID, so the server sends only later events. After 3 failed reconnects in a
 *   row we give up and report the connection as lost; the caller retries with ?last_event_id=.
 * - Closed by the browser (readyState CLOSED) with no terminal event: the server answered 204
 *   ("nothing left to send") or an HTTP error. The caller reads GET /runs/{id} to see how it stands.
 *
 * Gotcha: the contract's `error` event shares its name with EventSource's own `error` event (fired
 * on connection problems). A server error is a MessageEvent with string data; a connection problem
 * is a plain Event with no data.
 */
import type { CloseStream, RunStreamHandlers, StreamOptions } from "@/lib/api/client";
import type { RunEvent, RunEventType } from "@/lib/api/types";

const EVENT_TYPES: readonly RunEventType[] = ["progress", "interrupt", "brief", "done", "error"];

/** After one of these the server closes the stream. */
export const TERMINAL_EVENT_TYPES: ReadonlySet<RunEventType> = new Set<RunEventType>([
  "interrupt",
  "done",
  "error",
]);

/** Failed reconnects in a row before we stop and show "Connection lost". */
const MAX_FAILED_RECONNECTS = 3;

/** Parses one SSE `data` payload into a RunEvent, or returns null if it isn't one. */
export function parseRunEvent(raw: string): RunEvent | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { type, data } = value as { type?: unknown; data?: unknown };
    const isKnownType = typeof type === "string" && EVENT_TYPES.includes(type as RunEventType);
    if (!isKnownType || typeof data !== "object" || data === null) return null;
    return value as RunEvent;
  } catch {
    return null;
  }
}

/** The stream URL, with ?last_event_id= when resuming after a known event. */
export function streamUrl(url: string, lastEventId?: string | null): string {
  if (!lastEventId) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}last_event_id=${encodeURIComponent(lastEventId)}`;
}

export function openRunEventSource(
  url: string,
  handlers: RunStreamHandlers,
  { lastEventId }: StreamOptions = {},
): CloseStream {
  const source = new EventSource(streamUrl(url, lastEventId));
  let closed = false;
  let failedAttempts = 0; // connection errors since the last successful open or event

  const close: CloseStream = () => {
    closed = true;
    source.close();
  };

  const handleMessage = (message: MessageEvent<string>): void => {
    failedAttempts = 0;
    const event = parseRunEvent(message.data);
    if (event === null) {
      close();
      handlers.onEvent({
        type: "error",
        run_id: "",
        ts: new Date().toISOString(),
        data: { code: "bad_response", message: "The progress stream sent an unreadable event." },
      });
      return;
    }
    if (TERMINAL_EVENT_TYPES.has(event.type)) close();
    handlers.onEvent(event, message.lastEventId || undefined);
  };

  const handleConnectionError = (): void => {
    if (source.readyState === EventSource.CLOSED) {
      // The browser won't retry: 204 (nothing left to send) or an HTTP error, before any terminal event.
      close();
      handlers.onEnded();
      return;
    }
    // CONNECTING: the browser reconnects on its own, sending Last-Event-ID. The first error is the
    // drop itself; each later one is a reconnect that failed.
    failedAttempts += 1;
    if (failedAttempts > MAX_FAILED_RECONNECTS) {
      close();
      handlers.onConnectionLost();
      return;
    }
    handlers.onReconnecting?.(failedAttempts);
  };

  source.addEventListener("open", () => {
    if (closed) return;
    failedAttempts = 0;
    handlers.onOpen?.();
  });

  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (event: Event) => {
      if (closed) return;
      if (event instanceof MessageEvent && typeof event.data === "string") {
        handleMessage(event);
      } else if (type === "error") {
        handleConnectionError();
      }
    });
  }

  return close;
}
