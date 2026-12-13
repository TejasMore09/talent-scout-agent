/**
 * Follows one run's progress stream (GET /runs/{id}/stream) and turns its events into
 * UI state: the completed steps, the open questions, and how the stream ended.
 */
"use client";

import { useCallback, useEffect, useReducer } from "react";

import { getClient } from "@/lib/api/client";
import type { MarketBrief, NodeTiming, RunEvent, RunSummary, StreamErrorData } from "@/lib/api/types";
import { nodeLabel } from "@/lib/graph-nodes";

/**
 * streaming       the graph is running and events are arriving
 * awaiting_input  paused on clarifying questions; resume, then reconnect
 * done            the run completed
 * failed          the server sent an error event
 * disconnected    the connection dropped before the run paused or finished
 */
export type StreamPhase = "streaming" | "awaiting_input" | "done" | "failed" | "disconnected";

/** One finished step, as shown in the timeline. */
export interface TimelineStep {
  id: number; // position in the timeline (node names repeat, e.g. analyse_batch)
  node: string;
  label: string;
  ms: number;
  detail?: string | null; // the step's main run note, when the backend sends one
}

export interface RunStreamState {
  phase: StreamPhase;
  steps: TimelineStep[]; // kept across pause/resume, so the timeline reads as one run
  questions: string[];
  round: 1 | 2 | null;
  brief: MarketBrief | null;
  summary: RunSummary | null;
  error: StreamErrorData | null;
}

type Action = { type: "connect" } | { type: "event"; event: RunEvent } | { type: "connection_lost" };

function reducer(state: RunStreamState, action: Action): RunStreamState {
  switch (action.type) {
    case "connect":
      return { ...state, phase: "streaming", questions: [], error: null };
    case "connection_lost":
      return { ...state, phase: "disconnected" };
    case "event":
      return applyEvent(state, action.event);
  }
}

function applyEvent(state: RunStreamState, event: RunEvent): RunStreamState {
  switch (event.type) {
    case "progress":
      return {
        ...state,
        steps: [...state.steps, { id: state.steps.length, ...event.data }],
      };
    case "interrupt":
      return { ...state, phase: "awaiting_input", questions: event.data.questions, round: event.data.round };
    case "brief":
      return { ...state, brief: event.data.brief };
    case "done":
      return { ...state, phase: "done", summary: event.data.summary };
    case "error":
      return { ...state, phase: "failed", error: event.data };
  }
}

interface Options {
  /** Questions of a run that is already paused: show them instead of opening the stream. */
  pausedQuestions?: string[];
  /** Steps the run already finished (from GET /runs/{id}), shown before new events. */
  pastSteps?: NodeTiming[];
}

export function useRunStream(runId: string, { pausedQuestions, pastSteps = [] }: Options = {}) {
  const startPaused = pausedQuestions !== undefined && pausedQuestions.length > 0;

  const [state, dispatch] = useReducer(reducer, {
    phase: startPaused ? "awaiting_input" : "streaming",
    steps: pastSteps.map((timing, index) => ({
      id: index,
      node: timing.node,
      label: nodeLabel(timing.node),
      ms: timing.ms,
    })),
    questions: startPaused ? pausedQuestions : [],
    round: null,
    brief: null,
    summary: null,
    error: null,
  });

  // Bumped to open the stream again (after answering, or after a dropped connection).
  const [connection, bumpConnection] = useReducer((count: number) => count + 1, startPaused ? 0 : 1);

  useEffect(() => {
    if (connection === 0) return; // paused run: wait for the answers first
    return getClient().streamRun(runId, {
      onEvent: (event) => dispatch({ type: "event", event }),
      onConnectionLost: () => dispatch({ type: "connection_lost" }),
    });
  }, [runId, connection]);

  /** Opens the stream again: the server continues the same run from its last checkpoint. */
  const reconnect = useCallback(() => {
    dispatch({ type: "connect" });
    bumpConnection();
  }, []);

  return { ...state, reconnect };
}
