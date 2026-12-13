/**
 * ScoutClient for mock mode (NEXT_PUBLIC_USE_MOCKS=true). It follows the contract's run
 * lifecycle and emits timed SSE-like events, so the UI behaves as it will against the API.
 *
 * Which path a new run takes depends on its request text:
 *  - contains "fail"                         → fails while fetching (error event)
 *  - a niche trade ("Underwater Welder, Kochi") → too few postings: broadens twice, then
 *    falls back to country-wide postings (limited data, confidence Low)
 *  - a lone generic role, or no location     → pauses with 2 clarifying questions
 *    (e.g. "Engineer, Texas", "Data Analyst")
 *  - anything else ("Data Analyst, Bangalore") → runs straight to a brief
 */
import type { RunStreamHandlers, ScoutClient } from "@/lib/api/client";
import {
  ApiError,
  type FetchAttempt,
  type NodeTiming,
  type RunDetail,
  type RunEvent,
  type RunEventDataMap,
  type RunEventType,
  type RunRecord,
  type RunSummary,
  type SearchPlan,
  type SkillCount,
  type Stats,
} from "@/lib/api/types";
import { titleCase } from "@/lib/format";
import { ADZUNA_COUNTRIES } from "@/lib/markets";
import {
  buildBrief,
  computeSkills,
  computeStats,
  currencyForCountry,
  generatePostings,
  inferCountry,
  regionFor,
  type FetchOutcome,
  type GeneratedPosting,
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
  detail?: string | null; // the step's main run note
}

const INTAKE_STEPS: ScriptStep[] = [
  { node: "intake", label: "Request parsed", ms: 2840 },
  { node: "assess_clarity", label: "Clarity checked", ms: 2310 },
];

const AFTER_ANSWERS_STEPS: ScriptStep[] = [
  { node: "clarify", label: "Answers recorded", ms: 12 },
  { node: "assess_clarity", label: "Clarity checked", ms: 1980 },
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

/** Niche roles with almost no local postings: they show the country-wide fallback. */
const SCARCE_ROLE = /\b(underwater|welder|glassblower|diver)\b/i;

/** "Data Analyst, Bangalore" or "Data Analyst in Bangalore" → role + location. */
function parseRequest(text: string): { role: string; location: string | null } {
  const [rolePart, ...rest] = text.split(/,|\s+in\s+/i);
  const location = rest.join(", ").trim();
  return { role: titleCase(rolePart || text), location: location ? titleCase(location) : null };
}

function pickScenario(text: string, parsed: { role: string; location: string | null }): MockScenario {
  if (/fail/i.test(text)) return "failure";
  if (!parsed.location || GENERIC_ROLES.has(parsed.role.toLowerCase())) return "clarify";
  if (SCARCE_ROLE.test(parsed.role)) return "scarce";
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

// ---------- Simulated research (search plan, fetch attempts, stats) ----------

function marketContext(run: StoredRun): MarketContext {
  const location = run.resolved.location ?? "Bangalore";
  const country = run.record.country ?? inferCountry(location);
  return {
    role: run.resolved.role,
    location,
    country,
    localCurrency: currencyForCountry(country),
    requestedCurrency: run.record.currency,
    asOf: run.record.created_at,
    seed: run.record.run_id,
    scarce: run.scenario === "scarce",
  };
}

function searchPlan(context: MarketContext): SearchPlan {
  const titles = context.scarce
    ? [context.role, `Commercial ${context.role}`, `Offshore ${context.role}`]
    : [context.role, `Senior ${context.role}`, `Lead ${context.role}`, `${context.role} Specialist`];
  return {
    title_variants: titles,
    location: context.location,
    country_code: context.country,
    max_days_old: 30,
    target_postings: 100,
    seniority: null,
    work_mode: null,
  };
}

function countryName(code: string): string {
  return ADZUNA_COUNTRIES.find((country) => country.code === code)?.name ?? code.toUpperCase();
}

/** The run note and assumption the backend writes when country-wide postings stand in. */
function fallbackNote(context: MarketContext): string {
  return (
    `No postings in ${context.location} or ${regionFor(context.location)}; ` +
    `brief uses ${countryName(context.country)}-wide postings as a proxy for this market`
  );
}

interface AttemptCounts {
  fetched: number;
  newUnique: number;
  kept: number; // running total after this attempt
}

/** One FetchAttempt: the model searches the first two titles; code searches the rest. */
function fetchAttempt(
  attempt: number,
  scope: FetchAttempt["scope"],
  titles: string[],
  where: { location: string; country: string; maxDaysOld: number },
  counts: AttemptCounts,
  keptBefore: number,
): FetchAttempt {
  const modelTitles = titles.slice(0, 2);
  return {
    attempt,
    scope,
    titles,
    location: scope === "country" ? "" : where.location,
    country: where.country,
    max_days_old: where.maxDaysOld,
    model_calls: modelTitles.map((title, index) => ({ what: title, pages: counts.fetched > 40 && index === 0 ? 2 : 1 })),
    fetched_by_code: titles.slice(2),
    fetched: counts.fetched,
    new_unique: counts.newUnique,
    dropped_by_title: counts.newUnique - (counts.kept - keptBefore),
    kept: counts.kept,
    available: Object.fromEntries(modelTitles.map((title, index) => [title, Math.round(counts.fetched * (index === 0 ? 2.1 : 0.4))])),
    errors: [],
  };
}

/** Clear runs: one search finds plenty. */
function clearFetchLog(plan: SearchPlan, kept: number): FetchAttempt[] {
  const newUnique = kept + 6 + (kept % 7);
  const where = { location: plan.location, country: plan.country_code, maxDaysOld: plan.max_days_old };
  return [fetchAttempt(1, "local", plan.title_variants, where, { fetched: newUnique + 9, newUnique, kept }, 0)];
}

/** Scarce runs: nothing local after two broadens, so retry 2 also searches country-wide. */
function scarceFetchLog(plan: SearchPlan, context: MarketContext, kept: number): FetchAttempt[] {
  const headNoun = context.role.split(" ").at(-1) ?? context.role;
  const local = { location: plan.location, country: plan.country_code, maxDaysOld: 30 };
  const regional = { location: regionFor(context.location), country: plan.country_code, maxDaysOld: 90 };
  const broadTitles = [headNoun, ...plan.title_variants];
  return [
    fetchAttempt(1, "local", plan.title_variants, local, { fetched: 2, newUnique: 2, kept: 0 }, 0),
    fetchAttempt(2, "local", broadTitles, local, { fetched: 5, newUnique: 4, kept: 0 }, 0),
    fetchAttempt(3, "local", broadTitles, regional, { fetched: 3, newUnique: 1, kept: 0 }, 0),
    fetchAttempt(3, "country", broadTitles, regional, { fetched: 19, newUnique: kept + 8, kept }, 0),
  ];
}

/** Everything a run's research produces, computed from its seeded postings. */
interface Research {
  context: MarketContext;
  plan: SearchPlan;
  generated: GeneratedPosting[];
  fetchLog: FetchAttempt[];
  outcome: FetchOutcome;
  stats: Stats;
  skills: SkillCount[];
}

function simulateResearch(run: StoredRun): Research {
  const context = marketContext(run);
  const plan = searchPlan(context);
  const generated = generatePostings(context);
  const fetchLog = context.scarce
    ? scarceFetchLog(plan, context, generated.length)
    : clearFetchLog(plan, generated.length);
  const outcome: FetchOutcome = {
    fetchAttempts: Math.max(...fetchLog.map((attempt) => attempt.attempt)),
    countryFallback: fetchLog.some((attempt) => attempt.scope === "country"),
    postingsFetched: fetchLog.reduce((sum, attempt) => sum + attempt.fetched, 0),
  };
  const stats = computeStats(generated, context, outcome);
  return { context, plan, generated, fetchLog, outcome, stats, skills: computeSkills(generated) };
}

/** Parallel analysis batches for this many postings (at most 5). */
const batchCount = (postings: number): number => Math.min(5, Math.max(1, Math.ceil(postings / 12)));

/** "Attempt 1: 4 title(s), 101 fetched → 92 unique → 74 kept (18 unrelated titles dropped)" */
function attemptNote(attempt: FetchAttempt): string {
  const scope = attempt.scope === "country" ? " (country-wide)" : "";
  return (
    `Attempt ${attempt.attempt}${scope}: ${attempt.titles.length} title(s), ${attempt.fetched} fetched → ` +
    `${attempt.new_unique} unique → ${attempt.kept} kept (${attempt.dropped_by_title} unrelated titles dropped)`
  );
}

function planNote(plan: SearchPlan): string {
  return `Search plan: ${plan.title_variants.join(", ")} in ${plan.location} (${plan.country_code}), last ${plan.max_days_old} days`;
}

/** Progress steps for one fetch round: the model picks searches, ToolNode runs them, code merges. */
function fetchRoundSteps(attempts: FetchAttempt[], round: number): ScriptStep[] {
  const calls = attempts[0].model_calls;
  const fetched = attempts.reduce((sum, attempt) => sum + attempt.fetched, 0);
  const countryWide = attempts.some((attempt) => attempt.scope === "country") ? "; then the same titles country-wide" : "";
  return [
    {
      node: "fetch_agent",
      label: "Choosing searches",
      ms: 1490 - round * 110,
      detail: `Model chose ${calls.map((call) => `${call.what} (${call.pages} page${call.pages > 1 ? "s" : ""})`).join(", ")}${countryWide}`,
    },
    { node: "tools", label: "Postings fetched", ms: 2168 - round * 240, detail: `${fetched} postings from Adzuna` },
    { node: "collect_postings", label: "Postings merged", ms: 34, detail: attempts.map(attemptNote).join("; ") },
  ];
}

/** Steps from plan_search to render, with the details the backend would attach. */
function researchSteps(research: Research): ScriptStep[] {
  const { plan, fetchLog, stats, context } = research;
  const rounds = [...new Set(fetchLog.map((attempt) => attempt.attempt))];
  const steps: ScriptStep[] = [{ node: "plan_search", label: "Search planned", ms: 1816, detail: planNote(plan) }];
  for (const round of rounds) {
    if (round === 2) {
      steps.push({
        node: "broaden",
        label: "Search broadened",
        ms: 3,
        detail: `Retry 1: only ${fetchLog[0].kept} postings kept; titles widened to ${fetchLog[1].titles[0]}`,
      });
    } else if (round === 3) {
      steps.push({
        node: "broaden",
        label: "Search broadened",
        ms: 2,
        detail: `Retry 2: wider location (${regionFor(context.location)}), last 90 days; country-wide if still too few`,
      });
    }
    steps.push(...fetchRoundSteps(fetchLog.filter((attempt) => attempt.attempt === round), round - 1));
  }
  const batches = batchCount(stats.postings_relevant);
  steps.push(
    {
      node: "compute_stats",
      label: "Market numbers computed",
      ms: 21,
      detail:
        `${stats.postings_relevant} postings, ${stats.pay.used_count} usable salaries; outlook ` +
        `${stats.outlook.rating}${stats.outlook.limited_data ? " (limited data)" : ""}`,
    },
    ...Array.from({ length: batches }, (_, index) => ({
      node: "analyse_batch",
      label: `Batch ${index + 1} of ${batches} analysed`,
      ms: 2200 + index * 95,
    })),
    { node: "merge_analysis", label: "Skills merged", ms: 8 },
    { node: "write_brief", label: "Brief written", ms: 3920 },
    { node: "render", label: "Brief rendered", ms: 6 },
  );
  return steps;
}

/** Steps before the mock failure: the plan, then the model's first search choice. */
function failureSteps(run: StoredRun): ScriptStep[] {
  const plan = searchPlan(marketContext(run));
  return [
    { node: "plan_search", label: "Search planned", ms: 1816, detail: planNote(plan) },
    {
      node: "fetch_agent",
      label: "Choosing searches",
      ms: 1490,
      detail: `Model chose ${plan.title_variants.slice(0, 2).join(", ")} (1 page each)`,
    },
  ];
}

function failureFetchLog(plan: SearchPlan): FetchAttempt[] {
  const where = { location: plan.location, country: plan.country_code, maxDaysOld: plan.max_days_old };
  const attempt = fetchAttempt(1, "local", plan.title_variants, where, { fetched: 0, newUnique: 0, kept: 0 }, 0);
  return [{ ...attempt, available: {}, errors: [FAILURE_MESSAGE] }];
}

// ---------- Building results ----------

/** GET /runs/{id} for a mock run: computes everything from its seeded postings. */
function buildDetail(run: StoredRun): RunDetail {
  const completed = run.record.status === "completed";
  const failed = run.record.status === "failed";
  const research = completed ? simulateResearch(run) : null;
  // The plan exists once the run got past plan_search: completed runs, and our failure path.
  const plan = research?.plan ?? (failed ? searchPlan(marketContext(run)) : null);
  const fetchLog = research?.fetchLog ?? (failed && plan ? failureFetchLog(plan) : []);
  const stats = research?.stats ?? null;
  const errors = run.record.error ? [run.record.error] : [];
  const assumptions =
    research?.outcome.countryFallback ? [...run.assumptions, fallbackNote(research.context)] : run.assumptions;

  const runNotes: string[] = [];
  if (plan) runNotes.push(planNote(plan));
  runNotes.push(...fetchLog.map(attemptNote));
  if (research?.outcome.countryFallback) runNotes.push(fallbackNote(research.context));
  if (stats) {
    runNotes.push(`Analysed ${stats.postings_relevant} postings in ${batchCount(stats.postings_relevant)} parallel batches`);
  }
  if (run.record.status === "awaiting_input") runNotes.push("Paused: waiting for answers to clarifying questions");

  const brief = research
    ? buildBrief(
        research.context,
        research.generated,
        research.stats,
        research.skills,
        {
          questions_asked: run.qaLog.map((pair) => pair.question),
          answers_given: run.qaLog.map((pair) => pair.answer),
          postings_fetched: research.stats.postings_fetched,
          postings_relevant: research.stats.postings_relevant,
          fetch_attempts: research.outcome.fetchAttempts,
          assumptions,
          errors,
          timings_ms: Object.fromEntries(run.timings.map((timing) => [timing.node, timing.ms])),
        },
        research.outcome.countryFallback,
      )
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
    assumptions,
    postings: research?.generated.map((item) => item.posting) ?? [],
    fetch_log: fetchLog,
    stats,
    skills: research?.skills ?? [],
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
    fetch_attempts: Math.max(0, ...detail.fetch_log.map((attempt) => attempt.attempt)),
    country_fallback: detail.fetch_log.some((attempt) => attempt.scope === "country"),
    clarify_rounds: run.round,
    assumptions: detail.assumptions,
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
    return { steps: [...INTAKE_STEPS, ...failureSteps(run)], ending: { kind: "error", message: FAILURE_MESSAGE } };
  }
  const research = (): ScriptStep[] => researchSteps(simulateResearch(run));
  if (run.scenario === "clear" || run.scenario === "scarce") {
    return { steps: [...INTAKE_STEPS, ...research()], ending: { kind: "done" } };
  }

  // Clarify scenario.
  if (run.round === 0) {
    return { steps: INTAKE_STEPS, ending: { kind: "interrupt", questions: firstRoundQuestions(run.resolved) } };
  }
  if (run.pendingQuestions.length > 0 && run.round === 1) {
    // Some round-1 answers were blank: ask those once more.
    return { steps: AFTER_ANSWERS_STEPS, ending: { kind: "interrupt", questions: run.pendingQuestions } };
  }
  return { steps: [...AFTER_ANSWERS_STEPS, ...research()], ending: { kind: "done" } };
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
      emit(makeEvent("progress", runId, { node: step.node, label: step.label, ms: step.ms, detail: step.detail ?? null }));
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
