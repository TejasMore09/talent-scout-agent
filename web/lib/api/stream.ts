/**
 * Reads GET /runs/{id}/stream with the browser's EventSource.
 *
 * The server sends named events (`event: progress`, `event: interrupt`, ...), each with a
 * JSON RunEvent as `data`. The stream ends after interrupt, done or error, and we close the
 * EventSource then, so the browser never auto-reconnects and re-runs the graph.
 *
 * Gotcha: the contract's `error` event shares its name with EventSource's own `error`
 * event (fired on connection problems). A server error arrives as a MessageEvent with
 * string data; a connection problem arrives as a plain Event with no data.
 */
import type { CloseStream, RunStreamHandlers } from "@/lib/api/client";
import type { RunEvent, RunEventType } from "@/lib/api/types";

const EVENT_TYPES: readonly RunEventType[] = ["progress", "interrupt", "brief", "done", "error"];

/** After one of these the server closes the stream. */
export const TERMINAL_EVENT_TYPES: ReadonlySet<RunEventType> = new Set<RunEventType>([
  "interrupt",
  "done",
  "error",
]);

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

export function openRunEventSource(url: string, handlers: RunStreamHandlers): CloseStream {
  const source = new EventSource(url);
  let closed = false;

  const close: CloseStream = () => {
    closed = true;
    source.close();
  };

  const handleMessage = (message: MessageEvent<string>): void => {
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
    handlers.onEvent(event);
  };

  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (event: Event) => {
      if (closed) return;
      if (event instanceof MessageEvent && typeof event.data === "string") {
        handleMessage(event);
      } else {
        // Native EventSource error: the connection dropped before a terminal event.
        close();
        handlers.onConnectionLost();
      }
    });
  }

  return close;
}
