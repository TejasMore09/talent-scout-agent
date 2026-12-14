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
 *  - a city in a country Adzuna doesn't cover ("Nurse, Tokyo") → completes with 0 postings
 *  - anything else ("Data Analyst, Bangalore") → runs straight to a brief
 * With review_plan, any of these except "fail" pauses after planning for the user to approve or
 * edit the search plan; an edit changes the titles and location the brief reports.
 * A seniority word in the request ("Fresher Data Analyst, Pune") is recorded, never searched,
 * and the brief ends with the code-written seniority insight.
 */
import type { RunStreamHandlers, ScoutClient } from "@/lib/api/client";
import {
  ApiError,
  type BatchResult,
  type FetchAttempt,
  type NodeTiming,
  type PlanDecision,
  type PlanForReview,
  type RunDetail,
  type RunEvent,
  type RunEventDataMap,
  type RunEventType,
  type RunRecord,
  type SearchPlan,
  type Stats,
} from "@/lib/api/types";
import { titleCase } from "@/lib/format";
import { stepsBeforeCurrentExecution } from "@/lib/graph-nodes";
import { ADZUNA_COUNTRIES } from "@/lib/markets";
import {
  batchErrors,
  batchNote,
  buildBatches,
  buildBrief,
  computeStats,
  filterSkills,
  funnelLine,
  skillsDroppedNote,
  currencyForCountry,
  generatePostings,
  inferCountry,
  levelForWord,
  mergeNote,
  regionFor,
  relevantPostings,
  type FetchOutcome,
  type GeneratedPosting,
  type MarketContext,
} from "@/lib/mocks/fixtures";
import { renderBriefMarkdown } from "@/lib/mocks/markdown";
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
  timingNode?: string; // the name in the run's timings when it differs (analyse_batch_2)
  parallel?: boolean; // finishes alongside the step before it (Send branches)
}

/** One LLM call parses the request and judges whether it is clear enough to search. */
const UNDERSTAND_STEPS: ScriptStep[] = [{ node: "understand_request", label: "Request understood", ms: 3410 }];

/** After the answers, understand_request runs again on the request plus the Q&A so far. */
const AFTER_ANSWERS_STEPS: ScriptStep[] = [
  { node: "clarify", label: "Answers recorded", ms: 12 },
  { node: "understand_request", label: "Request understood", ms: 3120 },
];

const FAILURE_MESSAGE = "fetch: Adzuna HTTP 503 on page 1 after 3 attempts";

/** Real wait between mock events: a fraction of the reported duration, so a run takes ~8 s. */
const waitFor = (step: ScriptStep): number => (step.parallel ? 220 : Math.min(Math.max(step.ms * 0.25, 160), 850));

/** Simulated network latency for the plain HTTP calls. */
const NETWORK_DELAY_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = (): string => new Date().toISOString();

// ---------- Reading the request text ----------

const GENERIC_ROLES = new Set(["engineer", "developer", "manager", "analyst", "designer", "consultant"]);

/** Places in countries Adzuna doesn't cover: the run completes with no postings. */
const UNSUPPORTED_PLACES: Record<string, { code: string; name: string; currency: string }> = {
  tokyo: { code: "jp", name: "Japan", currency: "JPY" },
  osaka: { code: "jp", name: "Japan", currency: "JPY" },
  japan: { code: "jp", name: "Japan", currency: "JPY" },
  seoul: { code: "kr", name: "South Korea", currency: "KRW" },
  "south korea": { code: "kr", name: "South Korea", currency: "KRW" },
};

function unsupportedCountry(location: string | null): (typeof UNSUPPORTED_PLACES)[string] | null {
  const text = (location ?? "").toLowerCase();
  const match = Object.entries(UNSUPPORTED_PLACES).find(([place]) => text.includes(place));
  return match ? match[1] : null;
}

/** As plan_search logs it when the planned country has no Adzuna postings. */
function unsupportedCountryError(code: string): string {
  const supported = ADZUNA_COUNTRIES.map((country) => country.code).join(", ");
  return (
    `plan_search: Adzuna has no job postings for country '${code}', so no market data could be ` +
    `fetched. Supported countries: ${supported}`
  );
}

/** Niche roles with almost no local postings: they show the country-wide fallback. */
const SCARCE_ROLE = /\b(underwater|welder|glassblower|diver)\b/i;

/**
 * "Data Analyst, Bangalore" or "Data Analyst in Bangalore" → role + location. A leading
 * seniority word ("Fresher Data Analyst") is split off: it is recorded, never searched.
 */
function parseRequest(text: string): StoredRun["resolved"] {
  const [rolePart, ...rest] = text.split(/,|\s+in\s+/i);
  const location = rest.join(", ").trim();
  const words = (rolePart || text).trim().split(/\s+/);
  const seniority = words.length > 1 && levelForWord(words[0]) ? words[0].toLowerCase() : null;
  const role = titleCase(seniority ? words.slice(1).join(" ") : words.join(" "));
  return { role, location: location ? titleCase(location) : null, seniority };
}

function pickScenario(text: string, parsed: StoredRun["resolved"]): MockScenario {
  if (/fail/i.test(text)) return "failure";
  if (!parsed.location || GENERIC_ROLES.has(parsed.role.toLowerCase())) return "clarify";
  if (unsupportedCountry(parsed.location)) return "unsupported";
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
    run.resolved.seniority = answer.toLowerCase(); // recorded for the seniority share, never searched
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
  const unsupported = unsupportedCountry(location);
  const country = unsupported?.code ?? run.record.country ?? inferCountry(location);
  return {
    role: run.resolved.role,
    location,
    country,
    localCurrency: unsupported?.currency ?? currencyForCountry(country),
    requestedCurrency: run.record.currency,
    requestedSeniority: run.resolved.seniority ?? null,
    asOf: run.record.created_at,
    seed: run.record.run_id,
    scarce: run.scenario === "scarce",
    unsupported: unsupported !== null,
  };
}

function searchPlan(context: MarketContext): SearchPlan {
  const titles = context.scarce
    ? [context.role, `Commercial ${context.role}`, `Offshore ${context.role}`]
    : [context.role, `Lead ${context.role}`, `${context.role} Specialist`];
  return {
    title_variants: titles,
    location: context.location,
    country_code: context.country,
    max_days_old: 30,
    target_postings: 100,
    seniority: context.requestedSeniority,
    work_mode: null,
  };
}

/** The plan after the user's review: an edit replaces the titles and/or the location. */
function withPlanEdit(plan: SearchPlan, decision: PlanDecision | undefined): SearchPlan {
  if (decision?.action !== "edit") return plan;
  return {
    ...plan,
    title_variants: decision.titles?.length ? decision.titles : plan.title_variants,
    location: decision.location || plan.location,
  };
}

/** The part of the plan shown at a plan review pause. */
function planForReview(plan: SearchPlan): PlanForReview {
  return {
    titles: plan.title_variants,
    location: plan.location,
    country: plan.country_code,
    max_days_old: plan.max_days_old,
    target_postings: plan.target_postings,
  };
}

/** How the run notes record the decision: "Approved as planned" or "Edited: …". */
function planDecisionNote(decision: PlanDecision): string {
  if (decision.action === "approve") return "Approved as planned";
  const changes = [
    ...(decision.titles?.length ? [`titles ${decision.titles.join(", ")}`] : []),
    ...(decision.location ? [`location ${decision.location}`] : []),
  ];
  return `Edited: ${changes.join("; ")}`;
}

const PLAN_REVIEW_QUESTION = "Review the search plan before fetching";

/** The assumption the backend states when a seniority was asked for. */
function seniorityAssumption(seniority: string): string {
  return (
    `Seniority '${seniority}' is not used as a search term: the search uses base titles, ` +
    "and the brief reports the share of postings at that level."
  );
}

function countryName(code: string): string {
  const unsupported = Object.values(UNSUPPORTED_PLACES).find((place) => place.code === code);
  return ADZUNA_COUNTRIES.find((country) => country.code === code)?.name ?? unsupported?.name ?? code.toUpperCase();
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

/** Unsupported country: the model's search returns nothing, and nothing is broadened. */
function unsupportedFetchLog(plan: SearchPlan): FetchAttempt[] {
  const where = { location: plan.location, country: plan.country_code, maxDaysOld: plan.max_days_old };
  const attempt = fetchAttempt(1, "local", plan.title_variants, where, { fetched: 0, newUnique: 0, kept: 0 }, 0);
  return [{ ...attempt, available: {}, errors: [`Adzuna does not cover country '${plan.country_code}'`] }];
}

/** Everything a run's research produces, computed from its seeded postings. */
interface Research {
  context: MarketContext;
  plan: SearchPlan;
  generated: GeneratedPosting[];
  fetchLog: FetchAttempt[];
  outcome: FetchOutcome;
  batches: BatchResult[];
  /** Skill names the filter dropped (vague or restating the role), most common first. */
  droppedSkills: string[];
  stats: Stats;
}

function simulateResearch(run: StoredRun): Research {
  const context = marketContext(run);
  const plan = withPlanEdit(searchPlan(context), run.planDecision);
  const generated = generatePostings(context);
  const droppedSkills = filterSkills(generated, plan.title_variants);
  const fetchLog = context.unsupported
    ? unsupportedFetchLog(plan)
    : context.scarce
      ? scarceFetchLog(plan, context, generated.length)
      : clearFetchLog(plan, generated.length);
  const outcome: FetchOutcome = {
    fetchAttempts: Math.max(...fetchLog.map((attempt) => attempt.attempt)),
    countryFallback: fetchLog.some((attempt) => attempt.scope === "country"),
    postingsFetched: fetchLog.reduce((sum, attempt) => sum + attempt.fetched, 0),
    postingsUnique: fetchLog.reduce((sum, attempt) => sum + attempt.new_unique, 0),
  };
  const stats = computeStats(generated, context, outcome);
  const batches = buildBatches(generated, context.seed);
  return { context, plan, generated, fetchLog, outcome, batches, droppedSkills, stats };
}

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
  // The batches run in parallel (Send): they finish close together, shortest first.
  const byFinish = [...research.batches].sort((a, b) => a.ms - b.ms);
  steps.push(
    ...byFinish.map((batch, order) => ({
      node: "analyse_batch",
      label: "Batch analysed",
      ms: batch.ms,
      detail: batchNote(batch),
      timingNode: `analyse_batch_${batch.index}`,
      parallel: order > 0,
    })),
    { node: "merge_analysis", label: "Analysis merged", ms: 8, detail: mergeNote(research.generated) },
    {
      node: "compute_stats",
      label: "Market numbers computed",
      ms: 21,
      detail: stats.funnel ? `Funnel: ${funnelLine(stats.funnel)}` : null,
    },
    { node: "write_brief", label: "Brief written", ms: 5920, detail: writeBriefNote(research) },
    { node: "render", label: "Brief rendered", ms: 6 },
  );
  return steps;
}

/** write_brief's note: "Brief: 5 insights, outlook Competitive". */
function writeBriefNote(research: Research): string {
  const { context, stats } = research;
  const emptyNotes = {
    questions_asked: [], answers_given: [], postings_fetched: 0, postings_relevant: 0,
    fetch_attempts: research.outcome.fetchAttempts, assumptions: [], errors: [], timings_ms: {},
  };
  const insights = buildBrief(context, stats, emptyNotes, countryName(context.country)).insights.length;
  return `Brief: ${insights} insights, outlook ${stats.outlook.rating}`;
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

/** The run's timings, with the batch entries taken from its batches (they run in parallel). */
function timingsWithBatches(run: StoredRun, batches: readonly BatchResult[]): NodeTiming[] {
  const isBatch = (timing: NodeTiming): boolean => /^analyse_batch(_\d+)?$/.test(timing.node);
  const at = run.timings.findIndex(isBatch);
  if (at === -1) return run.timings;
  const rest = run.timings.filter((timing) => !isBatch(timing));
  const batchTimings = batches.map((batch) => ({ node: `analyse_batch_${batch.index}`, ms: batch.ms }));
  return [...rest.slice(0, at), ...batchTimings, ...rest.slice(at)];
}

/** GET /runs/{id} for a mock run: computes everything from its seeded postings. */
function buildDetail(run: StoredRun): RunDetail {
  const completed = run.record.status === "completed";
  const failed = run.record.status === "failed";
  const research = completed ? simulateResearch(run) : null;
  // The plan exists once the run got past plan_search: completed runs, and our failure path.
  const plan = research?.plan ?? (failed ? searchPlan(marketContext(run)) : null);
  const fetchLog = research?.fetchLog ?? (failed && plan ? failureFetchLog(plan) : []);
  const stats = research?.stats ?? null;
  const countryFallback = research?.outcome.countryFallback ?? false;
  const timings = research ? timingsWithBatches(run, research.batches) : run.timings;
  const validatorErrors = research ? (run.validatorErrors ?? []) : [];
  const errors = [
    ...(research?.context.unsupported ? [unsupportedCountryError(research.context.country)] : []),
    ...fetchLog.flatMap((attempt) => (run.record.error ? [] : attempt.errors.map((error) => `fetch: ${error}`))),
    ...(run.record.error ? [run.record.error] : []),
    ...(research?.batches.flatMap(batchErrors) ?? []),
    ...validatorErrors,
  ];

  const assumptions = [...run.assumptions];
  if (plan?.seniority) assumptions.push(seniorityAssumption(plan.seniority));
  if (research && countryFallback) assumptions.push(fallbackNote(research.context));

  const runNotes: string[] = [];
  if (plan) runNotes.push(planNote(plan));
  runNotes.push(...fetchLog.map(attemptNote));
  if (research && countryFallback) runNotes.push(fallbackNote(research.context));
  if (research) {
    const { stats: researched } = research;
    const dropped = skillsDroppedNote(research.droppedSkills);
    const concentration = researched.employer_concentration;
    runNotes.push(...research.batches.map(batchNote), mergeNote(research.generated));
    if (dropped) runNotes.push(dropped);
    if (researched.funnel) runNotes.push(`Funnel: ${funnelLine(researched.funnel)}`);
    if (concentration) {
      runNotes.push(
        `Employer concentration: ${concentration.name} posted ${concentration.count} of ` +
          `${researched.postings_relevant} relevant postings (${Math.round(concentration.share * 100)}%); ` +
          "counts lean on one employer",
      );
    }
    runNotes.push(writeBriefNote(research));
    runNotes.push(...validatorErrors);
  }
  if (run.record.status === "awaiting_input") runNotes.push("Paused: waiting for answers to clarifying questions");

  let brief = null;
  let briefMarkdown = null;
  if (research) {
    const { context } = research;
    const country = countryName(context.country);
    brief = buildBrief(
      context,
      research.stats,
      {
        questions_asked: run.qaLog.map((pair) => pair.question),
        answers_given: run.qaLog.map((pair) => pair.answer),
        postings_fetched: research.stats.postings_fetched,
        postings_relevant: research.stats.postings_relevant,
        fetch_attempts: research.outcome.fetchAttempts,
        assumptions,
        errors,
        timings_ms: timings.reduce<Record<string, number>>(
          (sums, timing) => ({ ...sums, [timing.node]: (sums[timing.node] ?? 0) + timing.ms }),
          {},
        ),
      },
      country,
    );
    // As the backend labels it: the first location searched, and the proxy when it stood in.
    if (countryFallback) brief.location = `${context.location} (${country}-wide postings used as a proxy)`;
    const postings = research.generated.map((item) => item.posting);
    briefMarkdown = renderBriefMarkdown(brief, research.stats, postings, relevantIds(research.generated));
  }

  return {
    run: run.record,
    summary: {
      // As run_summary: the parsed request, plus the place first searched (never a proxy label).
      role: run.resolved.role,
      location: run.resolved.location,
      searched_location: fetchLog[0]?.location || plan?.location || run.resolved.location,
      plan,
      postings: stats?.postings_relevant ?? 0,
      fetch_attempts: Math.max(0, ...fetchLog.map((attempt) => attempt.attempt)),
      country_fallback: countryFallback,
      clarify_rounds: run.round,
      assumptions,
      errors,
    },
    request: {
      raw_text: run.record.request_text,
      role: run.resolved.role,
      location: run.resolved.location,
      seniority: run.resolved.seniority ?? null,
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
    posting_analysis: research?.generated.map((item) => item.analysis) ?? [],
    relevant_ids: research ? relevantIds(research.generated) : null,
    batch_results: research?.batches ?? [],
    brief,
    brief_markdown: briefMarkdown,
    run_notes: runNotes,
    errors,
    timings,
  };
}

function relevantIds(generated: readonly GeneratedPosting[]): string[] {
  return relevantPostings(generated).map((item) => item.posting.id);
}

/** The brief, or the contract's 404 / 409 errors (GET /runs/{id}/brief.json and /brief.md). */
function briefOf(runId: string): RunDetail & { brief: NonNullable<RunDetail["brief"]> } {
  const run = loadRun(runId);
  if (!run) throw new ApiError("run_not_found", `No run with id ${runId}.`, 404);
  const detail = buildDetail(run);
  if (!detail.brief) {
    throw new ApiError("brief_not_ready", `Run ${runId} has no brief yet (status: ${run.record.status}).`, 409);
  }
  return { ...detail, brief: detail.brief };
}

// ---------- The stream ----------

/** How a stream segment ends. */
type Ending =
  | { kind: "interrupt"; questions: PendingQuestion[] }
  | { kind: "plan_review"; plan: PlanForReview }
  | { kind: "done" }
  | { kind: "error"; message: string };

/** Works out the steps to emit from the run's current checkpoint, and how the segment ends. */
function planSegment(run: StoredRun): { steps: ScriptStep[]; ending: Ending } {
  if (run.scenario === "failure") {
    return { steps: [...UNDERSTAND_STEPS, ...failureSteps(run)], ending: { kind: "error", message: FAILURE_MESSAGE } };
  }
  const research = (before: ScriptStep[]): { steps: ScriptStep[]; ending: Ending } => {
    const steps = researchSteps(simulateResearch(run)); // starts with plan_search
    if (!run.record.review_plan) return { steps: [...before, ...steps], ending: { kind: "done" } };
    if (!run.planDecision) {
      // Pause right after planning: nothing is fetched until the user decides.
      const plan = planForReview(withPlanEdit(searchPlan(marketContext(run)), undefined));
      return { steps: [...before, steps[0]], ending: { kind: "plan_review", plan } };
    }
    // The resumed execution starts by recording the decision.
    const reviewed: ScriptStep = {
      node: "review_plan",
      label: "Search plan reviewed",
      ms: 9,
      detail: planDecisionNote(run.planDecision),
    };
    return { steps: [reviewed, ...steps.slice(1)], ending: { kind: "done" } };
  };
  if (run.scenario !== "clarify") return research(UNDERSTAND_STEPS);

  // Clarify scenario.
  if (run.round === 0) {
    return { steps: UNDERSTAND_STEPS, ending: { kind: "interrupt", questions: firstRoundQuestions(run.resolved) } };
  }
  if (run.pendingQuestions.length > 0 && run.round === 1) {
    // Some round-1 answers were blank: ask those once more.
    return { steps: AFTER_ANSWERS_STEPS, ending: { kind: "interrupt", questions: run.pendingQuestions } };
  }
  return research(AFTER_ANSWERS_STEPS);
}

function makeEvent<K extends RunEventType>(type: K, runId: string, data: RunEventDataMap[K]): RunEvent {
  return { type, run_id: runId, data, ts: nowIso() } as RunEvent;
}

function updateRecord(run: StoredRun, fields: Partial<RunRecord>): void {
  run.record = { ...run.record, ...fields, updated_at: nowIso() };
}

/**
 * Like the server: one scripted execution per stream. Timings are saved step by step (as checkpoints
 * are), and reopening a running run replays its current execution from the start. Events carry
 * ids, but a cursor isn't honoured: the mock never drops a connection.
 */
function streamRun(runId: string, handlers: RunStreamHandlers): () => void {
  let cancelled = false;
  let eventId = 0;
  const emit = (event: RunEvent): void => {
    eventId += 1;
    if (!cancelled) handlers.onEvent(event, String(eventId));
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

    // A reopened stream replays the current execution: forget the steps it had already saved.
    if (run.record.status === "running") run.timings = stepsBeforeCurrentExecution(run.timings);
    updateRecord(run, { status: "running" });
    saveRun(run);
    const { steps, ending } = planSegment(run);

    for (const step of steps) {
      await sleep(waitFor(step));
      if (cancelled) return; // like a dropped connection: the run stays "running"
      run.timings = [...run.timings, { node: step.timingNode ?? step.node, ms: step.ms }];
      saveRun(run);
      emit(makeEvent("progress", runId, { node: step.node, label: step.label, ms: step.ms, detail: step.detail ?? null }));
    }
    await sleep(200);
    if (cancelled) return;

    if (ending.kind === "interrupt") {
      run.round += 1;
      run.pendingQuestions = ending.questions;
      updateRecord(run, { status: "awaiting_input", questions: ending.questions.map((q) => q.text) });
      saveRun(run);
      emit(
        makeEvent("interrupt", runId, {
          kind: "questions",
          questions: ending.questions.map((q) => q.text),
          round: run.round === 1 ? 1 : 2,
        }),
      );
    } else if (ending.kind === "plan_review") {
      updateRecord(run, { status: "awaiting_input", questions: [], pending_plan: ending.plan });
      saveRun(run);
      emit(makeEvent("interrupt", runId, { kind: "plan_review", plan: ending.plan }));
    } else if (ending.kind === "error") {
      updateRecord(run, { status: "failed", error: ending.message });
      saveRun(run);
      emit(makeEvent("error", runId, { code: "run_failed", message: ending.message }));
    } else {
      updateRecord(run, { status: "completed", questions: [] });
      saveRun(run);
      const detail = buildDetail(run);
      if (detail.brief) emit(makeEvent("brief", runId, { brief: detail.brief }));
      emit(makeEvent("done", runId, { summary: detail.summary }));
    }
  };

  void play();
  return () => {
    cancelled = true;
  };
}

// ---------- The client ----------

export const mockClient: ScoutClient = {
  async health() {
    return { status: "ok", persistence: "memory" };
  },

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
        review_plan: body.review_plan ?? false,
        status: "pending",
        questions: [],
        pending_plan: null,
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

    if (run.record.pending_plan) {
      if (!("plan" in body)) {
        throw new ApiError("invalid_resume", "This run is waiting for a plan decision, not answers.", 422);
      }
      run.planDecision = body.plan;
      run.qaLog.push({ question: PLAN_REVIEW_QUESTION, answer: planDecisionNote(body.plan) });
      updateRecord(run, { status: "pending", pending_plan: null });
      saveRun(run);
      return run.record;
    }
    if (!("answers" in body)) {
      throw new ApiError("invalid_resume", "This run is waiting for answers, not a plan decision.", 422);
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

  async getBriefJson(runId) {
    await sleep(NETWORK_DELAY_MS);
    const detail = briefOf(runId);
    return { brief: detail.brief, stats: detail.stats };
  },

  async getBriefMarkdown(runId) {
    await sleep(NETWORK_DELAY_MS);
    const detail = briefOf(runId);
    return detail.brief_markdown ?? "";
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
