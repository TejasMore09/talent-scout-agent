/**
 * ScoutClient for mock mode (NEXT_PUBLIC_USE_MOCKS=true). It follows the contract's run
 * lifecycle and emits timed SSE-like events, so the UI behaves as it will against the API.
 *
 * Which path a new run takes depends on its request text:
 *  - contains "fail"                       → fails while fetching (error event)
 *  - a lone generic role, or no location   → pauses with 2 clarifying questions
 *    (e.g. "Engineer, Texas", "Data Analyst")
 *  - anything else ("Data Analyst, Bangalore") → runs straight to a brief
 */
import type { RunStreamHandlers, ScoutClient } from "@/lib/api/client";
import {
  ApiError,
  type NodeTiming,
  type RunDetail,
  type RunEvent,
  type RunEventDataMap,
  type RunEventType,
  type RunRecord,
  type RunSummary,
  type SearchPlan,
} from "@/lib/api/types";
import { titleCase } from "@/lib/format";
import {
  buildBrief,
  computeSkills,
  computeStats,
  currencyForCountry,
  generatePostings,
  inferCountry,
  type MarketContext,
} from "@/lib/mocks/fixtures";
import {
  loadAllRuns,
  loadRun,
  saveRun,
  type MockScenario,
  type PendingQuestion,
  type StoredRun,
} from "@/lib/mocks/mock-store";

// ---------- Scripted steps ----------

interface ScriptStep {
  node: string;
  label: string;
  ms: number; // the duration reported in the progress event
}

const INTAKE_STEPS: ScriptStep[] = [
  { node: "intake", label: "Request parsed", ms: 2840 },
  { node: "assess_clarity", label: "Clarity checked", ms: 2310 },
];

const AFTER_ANSWERS_STEPS: ScriptStep[] = [
  { node: "clarify", label: "Answers recorded", ms: 12 },
  { node: "assess_clarity", label: "Clarity checked", ms: 1980 },
];

const FETCH_STEPS: ScriptStep[] = [
  { node: "plan_search", label: "Search planned", ms: 1816 },
  { node: "fetch_agent", label: "Search tool called", ms: 1490 },
];

const BATCH_COUNT = 5;

const ANALYSIS_STEPS: ScriptStep[] = [
  { node: "tools", label: "Postings fetched (3 pages)", ms: 2168 },
  { node: "collect_postings", label: "Postings cleaned and de-duplicated", ms: 34 },
  ...Array.from({ length: BATCH_COUNT }, (_, index) => ({
    node: "analyse_batch",
    label: `Batch ${index + 1} of ${BATCH_COUNT} analysed`,
    ms: 2200 + index * 95,
  })),
  { node: "merge_analysis", label: "Skills merged", ms: 8 },
  { node: "compute_stats", label: "Stats computed", ms: 21 },
  { node: "write_brief", label: "Brief written", ms: 3920 },
  { node: "render", label: "Brief rendered", ms: 6 },
];

const FAILURE_MESSAGE = "fetch: Adzuna HTTP 503 on page 1 after 3 attempts";

/** Real wait between mock events: a fraction of the reported duration, so a run takes ~8 s. */
const waitFor = (step: ScriptStep): number => Math.min(Math.max(step.ms * 0.25, 160), 850);

/** Simulated network latency for the plain HTTP calls. */
const NETWORK_DELAY_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = (): string => new Date().toISOString();

// ---------- Reading the request text ----------

const GENERIC_ROLES = new Set(["engineer", "developer", "manager", "analyst", "designer", "consultant"]);

/** "Data Analyst, Bangalore" or "Data Analyst in Bangalore" → role + location. */
function parseRequest(text: string): { role: string; location: string | null } {
  const [rolePart, ...rest] = text.split(/,|\s+in\s+/i);
  const location = rest.join(", ").trim();
  return { role: titleCase(rolePart || text), location: location ? titleCase(location) : null };
}

function pickScenario(text: string, parsed: { role: string; location: string | null }): MockScenario {
  if (/fail/i.test(text)) return "failure";
  if (!parsed.location || GENERIC_ROLES.has(parsed.role.toLowerCase())) return "clarify";
  return "clear";
}

function firstRoundQuestions(resolved: StoredRun["resolved"]): PendingQuestion[] {
  const role = resolved.role.toLowerCase();
  const first: PendingQuestion = GENERIC_ROLES.has(role)
    ? { kind: "role", text: `What kind of ${role} are you hiring for (e.g. software, data, mechanical)?` }
    : { kind: "seniority", text: "What seniority are you hiring for (e.g. junior, mid-level, senior)?" };
  const second: PendingQuestion = resolved.location
    ? {
        kind: "location",
        text: `All of ${resolved.location}, or a specific city (e.g. Austin, Dallas, Houston)?`,
      }
    : { kind: "location", text: "Which city or region should I search (e.g. Bangalore, London, Austin)?" };
  return [first, second];
}

/** Applies one non-empty answer to the resolved role/location. */
function applyAnswer(run: StoredRun, question: PendingQuestion, answer: string): void {
  const role = run.resolved.role;
  if (question.kind === "location") {
    run.resolved.location = titleCase(answer);
  } else if (question.kind === "seniority") {
    run.resolved.role = `${titleCase(answer)} ${role}`;
  } else {
    const mentionsRole = answer.toLowerCase().includes(role.toLowerCase());
    run.resolved.role = mentionsRole ? titleCase(answer) : `${titleCase(answer)} ${role}`;
  }
}

/** The assumption the agent states when a question is left unanswered twice. */
function assumptionFor(run: StoredRun, question: PendingQuestion): string {
  if (question.kind === "location") {
    return `No city given: searched all of ${run.resolved.location ?? "the default market"}.`;
  }
  if (question.kind === "seniority") return "No seniority given: included all levels.";
  return `No discipline given: searched all ${run.resolved.role} roles.`;
}

// ---------- Building results ----------

function marketContext(run: StoredRun): MarketContext {
  const location = run.resolved.location ?? "Bangalore";
  const country = run.record.country ?? inferCountry(location);
  return {
    role: run.resolved.role,
    location,
    country,
    currency: run.record.currency ?? currencyForCountry(country),
    asOf: run.record.created_at,
    seed: run.record.run_id,
  };
}

function searchPlan(context: MarketContext): SearchPlan {
  return {
    title_variants: [context.role, `Senior ${context.role}`, `Lead ${context.role}`],
    location: context.location,
    country_code: context.country,
    max_days_old: 30,
    target_postings: 100,
  };
}

/** GET /runs/{id} for a mock run: computes everything from its seeded postings. */
function buildDetail(run: StoredRun): RunDetail {
  const context = marketContext(run);
  const completed = run.record.status === "completed";
  // The plan exists once the run got past plan_search: completed runs, and our failure path.
  const plan = completed || run.record.status === "failed" ? searchPlan(context) : null;
  const generated = completed ? generatePostings(context) : [];
  const droppedAsIrrelevant = 6;
  const stats = completed ? computeStats(generated, droppedAsIrrelevant, context.currency, context.asOf) : null;
  const skills = completed ? computeSkills(generated) : [];
  const errors = run.record.error ? [run.record.error] : [];
  const fetchAttempts = run.scenario === "failure" ? 1 : completed ? 1 : 0;

  const runNotes: string[] = [];
  if (plan) {
    runNotes.push(
      `Search plan: ${plan.title_variants.join(", ")} in ${plan.location} (${plan.country_code}), last ${plan.max_days_old} days`,
    );
  }
  if (stats) {
    runNotes.push(
      `Fetched ${stats.postings_fetched} postings over 3 pages; ${droppedAsIrrelevant} dropped as not relevant to the role`,
      `Analysed ${stats.postings_relevant} postings in ${BATCH_COUNT} parallel batches`,
    );
  }
  if (run.record.status === "awaiting_input") runNotes.push("Paused: waiting for answers to clarifying questions");

  const brief =
    completed && stats
      ? buildBrief(context, generated, stats, skills, {
          questions_asked: run.qaLog.map((pair) => pair.question),
          answers_given: run.qaLog.map((pair) => pair.answer),
          postings_fetched: stats.postings_fetched,
          postings_relevant: stats.postings_relevant,
          fetch_attempts: fetchAttempts,
          assumptions: run.assumptions,
          errors,
          timings_ms: Object.fromEntries(run.timings.map((timing) => [timing.node, timing.ms])),
        })
      : null;

  return {
    run: run.record,
    request: {
      raw_text: run.record.request_text,
      role: run.resolved.role,
      location: run.resolved.location,
      seniority: null,
      work_mode: null,
      currency: run.record.currency,
      country: run.record.country,
    },
    plan,
    qa_log: run.qaLog,
    assumptions: run.assumptions,
    postings: generated.map((item) => item.posting),
    stats,
    skills,
    brief,
    run_notes: runNotes,
    errors,
    timings: run.timings,
  };
}

function summaryFor(run: StoredRun): RunSummary {
  const detail = buildDetail(run);
  return {
    role: detail.brief?.role ?? run.resolved.role,
    location: detail.brief?.location ?? run.resolved.location ?? "",
    plan: detail.plan,
    postings: detail.stats?.postings_relevant ?? 0,
    clarify_rounds: run.round,
    assumptions: run.assumptions,
    errors: detail.errors,
  };
}

// ---------- The stream ----------

/** How a stream segment ends. */
type Ending =
  | { kind: "interrupt"; questions: PendingQuestion[] }
  | { kind: "done" }
  | { kind: "error"; message: string };

/** Works out the steps to emit from the run's current checkpoint, and how the segment ends. */
function planSegment(run: StoredRun): { steps: ScriptStep[]; ending: Ending } {
  if (run.scenario === "failure") {
    return { steps: [...INTAKE_STEPS, ...FETCH_STEPS], ending: { kind: "error", message: FAILURE_MESSAGE } };
  }
  const research = [...FETCH_STEPS, ...ANALYSIS_STEPS];
  if (run.scenario === "clear") return { steps: [...INTAKE_STEPS, ...research], ending: { kind: "done" } };

  // Clarify scenario.
  if (run.round === 0) {
    return { steps: INTAKE_STEPS, ending: { kind: "interrupt", questions: firstRoundQuestions(run.resolved) } };
  }
  if (run.pendingQuestions.length > 0 && run.round === 1) {
    // Some round-1 answers were blank: ask those once more.
    return { steps: AFTER_ANSWERS_STEPS, ending: { kind: "interrupt", questions: run.pendingQuestions } };
  }
  return { steps: [...AFTER_ANSWERS_STEPS, ...research], ending: { kind: "done" } };
}

function makeEvent<K extends RunEventType>(type: K, runId: string, data: RunEventDataMap[K]): RunEvent {
  return { type, run_id: runId, data, ts: nowIso() } as RunEvent;
}

function updateRecord(run: StoredRun, fields: Partial<RunRecord>): void {
  run.record = { ...run.record, ...fields, updated_at: nowIso() };
}

function streamRun(runId: string, handlers: RunStreamHandlers): () => void {
  let cancelled = false;
  const emit = (event: RunEvent): void => {
    if (!cancelled) handlers.onEvent(event);
  };

  const play = async (): Promise<void> => {
    await sleep(NETWORK_DELAY_MS);
    const run = loadRun(runId);
    if (cancelled) return;
    if (!run) {
      emit(makeEvent("error", runId, { code: "run_not_found", message: `No run with id ${runId}.` }));
      return;
    }
    if (run.record.status !== "pending" && run.record.status !== "running") {
      emit(
        makeEvent("error", runId, {
          code: "invalid_run_state",
          message: `Run is ${run.record.status}; only pending or running runs can be streamed.`,
        }),
      );
      return;
    }

    updateRecord(run, { status: "running" });
    saveRun(run);
    const { steps, ending } = planSegment(run);
    const completedSteps: NodeTiming[] = [];

    for (const step of steps) {
      await sleep(waitFor(step));
      if (cancelled) return; // like a dropped connection: the run stays "running"
      completedSteps.push({ node: step.node, ms: step.ms });
      emit(makeEvent("progress", runId, { node: step.node, label: step.label, ms: step.ms }));
    }
    await sleep(200);
    if (cancelled) return;

    run.timings = [...run.timings, ...completedSteps];
    if (ending.kind === "interrupt") {
      run.round += 1;
      run.pendingQuestions = ending.questions;
      updateRecord(run, { status: "awaiting_input", questions: ending.questions.map((q) => q.text) });
      saveRun(run);
      emit(
        makeEvent("interrupt", runId, {
          questions: ending.questions.map((q) => q.text),
          round: run.round === 1 ? 1 : 2,
        }),
      );
    } else if (ending.kind === "error") {
      updateRecord(run, { status: "failed", error: ending.message });
      saveRun(run);
      emit(makeEvent("error", runId, { code: "run_failed", message: ending.message }));
    } else {
      updateRecord(run, { status: "completed", questions: [] });
      saveRun(run);
      const detail = buildDetail(run);
      if (detail.brief) emit(makeEvent("brief", runId, { brief: detail.brief }));
      emit(makeEvent("done", runId, { summary: summaryFor(run) }));
    }
  };

  void play();
  return () => {
    cancelled = true;
  };
}

// ---------- The client ----------

export const mockClient: ScoutClient = {
  async startRun(body) {
    await sleep(NETWORK_DELAY_MS);
    const requestText = body.request.trim();
    if (!requestText) throw new ApiError("invalid_run_state", "The request is empty.", 422);

    const parsed = parseRequest(requestText);
    const createdAt = nowIso();
    const run: StoredRun = {
      record: {
        run_id: crypto.randomUUID(),
        request_text: requestText,
        country: body.country ?? null,
        currency: body.currency ?? null,
        status: "pending",
        questions: [],
        error: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      scenario: pickScenario(requestText, parsed),
      resolved: parsed,
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: [],
    };
    saveRun(run);
    return run.record;
  },

  async resumeRun(runId, body) {
    await sleep(NETWORK_DELAY_MS);
    const run = loadRun(runId);
    if (!run) throw new ApiError("run_not_found", `No run with id ${runId}.`, 404);
    if (run.record.status !== "awaiting_input") {
      throw new ApiError("invalid_run_state", `Run is ${run.record.status}, not awaiting_input.`, 409);
    }

    const stillOpen: PendingQuestion[] = [];
    run.pendingQuestions.forEach((question, index) => {
      const answer = (body.answers[index] ?? "").trim();
      run.qaLog.push({ question: question.text, answer });
      if (answer) applyAnswer(run, question, answer);
      else if (run.round >= 2) run.assumptions.push(assumptionFor(run, question));
      else stillOpen.push(question);
    });
    run.pendingQuestions = stillOpen;
    updateRecord(run, { status: "pending", questions: [] });
    saveRun(run);
    return run.record;
  },

  async getRun(runId) {
    await sleep(NETWORK_DELAY_MS);
    const run = loadRun(runId);
    if (!run) throw new ApiError("run_not_found", `No run with id ${runId}.`, 404);
    return buildDetail(run);
  },

  async listRuns(limit = 50) {
    await sleep(NETWORK_DELAY_MS);
    return loadAllRuns()
      .map((run) => run.record)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  },

  streamRun,
};
