/**
 * Follows one run's progress stream (GET /runs/{id}/stream) and turns its events into
 * UI state: the completed steps, the open questions, and how the stream ended.
 */
"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";

import { getClient } from "@/lib/api/client";
import type {
  MarketBrief,
  NodeTiming,
  PlanForReview,
  RunEvent,
  RunRecord,
  RunSummary,
  StreamErrorData,
} from "@/lib/api/types";
import { nodeLabel } from "@/lib/graph-nodes";

/**
 * streaming       the graph is running and events are arriving
 * awaiting_input  paused on clarifying questions or on the search plan; resume, then reconnect
 * done            the run completed
 * failed          the run failed (an error event, or GET /runs/{id} says so)
 * disconnected    the connection is lost (reconnects failed); the user can retry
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
  /** Steps before the current execution: a stream opened without a cursor replays the rest. */
  executionStart: number;
  /** The browser's current reconnect attempt (1-3), or 0 when connected. */
  reconnectAttempt: number;
  questions: string[]; // open clarifying questions (a clarifying pause)
  round: 1 | 2 | null;
  plan: PlanForReview | null; // the search plan to approve or edit (a plan review pause)
  brief: MarketBrief | null;
  summary: RunSummary | null;
  error: StreamErrorData | null;
}

type Action =
  /** Open the stream again. With a cursor only later events come; without one, the execution replays. */
  | { type: "connect"; withCursor: boolean; newExecution: boolean }
  | { type: "event"; event: RunEvent }
  | { type: "reconnecting"; attempt: number }
  | { type: "open" }
  | { type: "connection_lost" }
  /** The stream ended without a terminal event; GET /runs/{id} answered with the run's state. */
  | { type: "synced"; run: RunRecord };

function reducer(state: RunStreamState, action: Action): RunStreamState {
  switch (action.type) {
    case "connect": {
      const executionStart = action.newExecution ? state.steps.length : state.executionStart;
      return {
        ...state,
        phase: "streaming",
        // A stream without a cursor sends the current execution from its start: drop what it resends.
        steps: action.withCursor ? state.steps : state.steps.slice(0, executionStart),
        executionStart,
        reconnectAttempt: 0,
        questions: [],
        plan: null,
        error: null,
      };
    }
    case "reconnecting":
      return { ...state, reconnectAttempt: action.attempt };
    case "open":
      return { ...state, reconnectAttempt: 0 };
    case "connection_lost":
      return { ...state, phase: "disconnected", reconnectAttempt: 0 };
    case "synced":
      return applyRunState(state, action.run);
    case "event":
      return applyEvent({ ...state, reconnectAttempt: 0 }, action.event);
  }
}

/** Shows what GET /runs/{id} says when the stream can't: completed, paused, failed or still going. */
function applyRunState(state: RunStreamState, run: RunRecord): RunStreamState {
  switch (run.status) {
    case "completed":
      return { ...state, phase: "done" };
    case "awaiting_input":
      return { ...state, phase: "awaiting_input", questions: run.questions, plan: run.pending_plan ?? null };
    case "failed":
      return {
        ...state,
        phase: "failed",
        error: { code: "run_failed", message: run.error ?? "The run failed." },
      };
    default:
      // pending or running, but the server sent nothing: let the user retry.
      return { ...state, phase: "disconnected", reconnectAttempt: 0 };
  }
}

function applyEvent(state: RunStreamState, event: RunEvent): RunStreamState {
  switch (event.type) {
    case "progress":
      return {
        ...state,
        steps: [...state.steps, { id: state.steps.length, ...event.data }],
      };
    case "interrupt": {
      const pause = event.data;
      if (pause.kind === "plan_review") return { ...state, phase: "awaiting_input", questions: [], plan: pause.plan };
      // A clarifying pause (a missing kind means questions too).
      return { ...state, phase: "awaiting_input", questions: pause.questions, round: pause.round, plan: null };
    }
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
  /** The plan of a run already paused for plan review: show it instead of opening the stream. */
  pausedPlan?: PlanForReview | null;
  /**
   * Steps finished before the stream opens (from GET /runs/{id}). For a running run, pass only those
   * before its current execution (stepsBeforeCurrentExecution): the stream replays the rest.
   */
  pastSteps?: NodeTiming[];
}

export function useRunStream(runId: string, { pausedQuestions, pausedPlan, pastSteps = [] }: Options = {}) {
  const startPaused = Boolean(pausedPlan) || (pausedQuestions !== undefined && pausedQuestions.length > 0);

  const [state, dispatch] = useReducer(reducer, {
    phase: startPaused ? "awaiting_input" : "streaming",
    steps: pastSteps.map((timing, index) => ({
      id: index,
      node: timing.node,
      label: nodeLabel(timing.node),
      ms: timing.ms,
    })),
    executionStart: pastSteps.length,
    reconnectAttempt: 0,
    questions: !pausedPlan && pausedQuestions ? pausedQuestions : [],
    round: null,
    plan: pausedPlan ?? null,
    brief: null,
    summary: null,
    error: null,
  });

  // The SSE id of the last event received: the cursor for a retry or the stream after a resume.
  const lastEventId = useRef<string | null>(null);
  // Bumped to open the stream again (after answering, or to retry a lost connection).
  const [connection, bumpConnection] = useReducer((count: number) => count + 1, startPaused ? 0 : 1);

  useEffect(() => {
    if (connection === 0) return; // paused run: wait for the answers first
    let active = true;
    const close = getClient().streamRun(
      runId,
      {
        onEvent: (event, eventId) => {
          if (eventId) lastEventId.current = eventId;
          dispatch({ type: "event", event });
        },
        onReconnecting: (attempt) => dispatch({ type: "reconnecting", attempt }),
        onOpen: () => dispatch({ type: "open" }),
        onConnectionLost: () => dispatch({ type: "connection_lost" }),
        onEnded: () => {
          getClient()
            .getRun(runId)
            .then((detail) => active && dispatch({ type: "synced", run: detail.run }))
            .catch(() => active && dispatch({ type: "connection_lost" }));
        },
      },
      { lastEventId: lastEventId.current },
    );
    return () => {
      active = false;
      close();
    };
  }, [runId, connection]);

  const open = useCallback((newExecution: boolean) => {
    dispatch({ type: "connect", withCursor: lastEventId.current !== null, newExecution });
    bumpConnection();
  }, []);

  /** After the answers or the plan decision are accepted: stream the resumed execution of the same run. */
  const continueAfterAnswers = useCallback(() => open(true), [open]);
  /** After a lost connection: open the stream again from the last event received. */
  const retry = useCallback(() => open(false), [open]);

  return { ...state, continueAfterAnswers, retry };
}
