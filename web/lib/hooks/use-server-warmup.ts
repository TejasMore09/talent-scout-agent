/**
 * Wakes the API before the user needs it. The API runs on Render's free tier, which sleeps after
 * 15 minutes idle and takes up to ~50 s to start again. The new-run page pings GET /health on load:
 * an answer within 2 s shows nothing; otherwise a calm "waking up" banner shows while we poll every
 * 3 s, until the server answers or 90 s pass.
 */
"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { getClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { USE_MOCKS } from "@/lib/config";

/**
 * checking  the first ping is out (under 2 s): no banner yet
 * ready     the server answered
 * waking    no answer yet: the server is probably starting
 * database  the server answered 503 database_unavailable: still polling
 * asleep    no answer within 90 s: we stopped polling
 */
export type WarmupStatus = "checking" | "ready" | "waking" | "database" | "asleep";

const BANNER_AFTER_MS = 2_000;
const POLL_EVERY_MS = 3_000;
const PING_TIMEOUT_MS = 10_000; // one ping; a cold start can hold a request until the server is up
const GIVE_UP_AFTER_MS = 90_000;

export interface ServerWarmup {
  status: WarmupStatus;
  /** Runs `action` now if the server is up, else as soon as it answers (one action waits at most). */
  whenReady: (action: () => void) => void;
  /** Starts checking again: after giving up, or when a request found the server unreachable. */
  recheck: () => void;
}

export function useServerWarmup(): ServerWarmup {
  const [status, setStatus] = useState<WarmupStatus>(USE_MOCKS ? "ready" : "checking");
  const statusRef = useRef(status); // the latest status, for callbacks
  const waiting = useRef<(() => void) | null>(null); // the action to run once the server answers
  const [round, nextRound] = useReducer((count: number) => count + 1, 0); // bumped by recheck

  const update = useCallback((next: WarmupStatus) => {
    statusRef.current = next;
    setStatus(next);
    if (next === "ready") {
      const action = waiting.current;
      waiting.current = null;
      action?.();
    }
  }, []);

  useEffect(() => {
    if (USE_MOCKS) return;
    let stopped = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const bannerTimer = setTimeout(() => {
      if (!stopped && statusRef.current === "checking") update("waking");
    }, BANNER_AFTER_MS);

    const ping = async (): Promise<void> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
      try {
        await getClient().health(controller.signal);
        if (!stopped) update("ready");
        return;
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status !== 0 && error.code !== "database_unavailable") {
          update("ready"); // the server answered, just not with ok: its real requests will say what's wrong
          return;
        }
        if (error instanceof ApiError && error.code === "database_unavailable") update("database");
      } finally {
        clearTimeout(timeout);
      }
      if (Date.now() - startedAt >= GIVE_UP_AFTER_MS) {
        update("asleep");
        return;
      }
      pollTimer = setTimeout(() => void ping(), POLL_EVERY_MS);
    };

    void ping();
    return () => {
      stopped = true;
      clearTimeout(bannerTimer);
      clearTimeout(pollTimer);
    };
  }, [round, update]);

  const recheck = useCallback(() => {
    if (USE_MOCKS) return;
    const current = statusRef.current;
    if (current === "checking" || current === "waking" || current === "database") return; // already polling
    update("checking");
    nextRound();
  }, [update]);

  const whenReady = useCallback(
    (action: () => void) => {
      if (statusRef.current === "ready") {
        action();
        return;
      }
      waiting.current = action;
      if (statusRef.current === "asleep") recheck();
    },
    [recheck],
  );

  return { status, whenReady, recheck };
}
