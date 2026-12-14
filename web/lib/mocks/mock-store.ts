/**
 * Mock-mode persistence: runs live in localStorage so history, page refreshes and
 * direct links work without a backend. Seeded with a few runs on first use.
 */
import type { NodeTiming, PlanDecision, QaPair, RunRecord } from "@/lib/api/types";

/** Which scripted path a mock run follows. */
export type MockScenario = "clear" | "clarify" | "scarce" | "unsupported" | "failure";

/** What a clarifying question asks about, so its answer can be applied. */
export type QuestionKind = "role" | "seniority" | "location";

export interface PendingQuestion {
  kind: QuestionKind;
  text: string;
}

/** Everything the mock backend remembers about one run. */
export interface StoredRun {
  record: RunRecord;
  scenario: MockScenario;
  /** Role, location and seniority as resolved so far (from the request text, then from answers). */
  resolved: { role: string; location: string | null; seniority?: string | null };
  /** Clarifying rounds asked so far (0, 1 or 2). */
  round: number;
  /** Questions waiting for an answer (also mirrored into record.questions). */
  pendingQuestions: PendingQuestion[];
  qaLog: QaPair[];
  assumptions: string[];
  /** Steps completed at the last checkpoint (interrupt, done or error). */
  timings: NodeTiming[];
  /** The user's decision at the plan review pause (review_plan runs), once made. */
  planDecision?: PlanDecision;
  /** Mock-only: number-validator lines to show for this run, as write_brief logs them. */
  validatorErrors?: string[];
}

/** Bump the version when the seed runs change, so browsers reseed. */
const STORAGE_KEY = "scout-mock-runs-v5";

/** Used during server rendering and when localStorage is unavailable. */
let memoryStore: Record<string, StoredRun> | null = null;

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage !== undefined;
  } catch {
    return false;
  }
}

function readAll(): Record<string, StoredRun> {
  if (!canUseLocalStorage()) return (memoryStore ??= seedRuns());
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as Record<string, StoredRun>;
    } catch {
      // Corrupt data: fall through and reseed.
    }
  }
  const seeded = seedRuns();
  writeAll(seeded);
  return seeded;
}

function writeAll(runs: Record<string, StoredRun>): void {
  if (canUseLocalStorage()) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(runs));
  else memoryStore = runs;
}

export function loadRun(runId: string): StoredRun | null {
  return readAll()[runId] ?? null;
}

export function loadAllRuns(): StoredRun[] {
  return Object.values(readAll());
}

export function saveRun(run: StoredRun): void {
  const runs = readAll();
  runs[run.record.run_id] = run;
  writeAll(runs);
}

// ---------- Seed data ----------

const UNDERSTAND_TIMING: NodeTiming = { node: "understand_request", ms: 3410 };

const FULL_TIMINGS: NodeTiming[] = [
  UNDERSTAND_TIMING,
  { node: "plan_search", ms: 1816 },
  { node: "fetch_agent", ms: 1490 },
  { node: "tools", ms: 2168 },
  { node: "collect_postings", ms: 34 },
  // Batch timings are filled in from the run's batches when its detail is built.
  { node: "analyse_batch_1", ms: 7400 },
  { node: "merge_analysis", ms: 8 },
  { node: "compute_stats", ms: 21 },
  { node: "write_brief", ms: 5920 },
  { node: "render", ms: 6 },
];

/** A run that broadened twice before falling back to country-wide postings. */
const SCARCE_TIMINGS: NodeTiming[] = [
  ...FULL_TIMINGS.slice(0, 5),
  { node: "broaden", ms: 3 },
  { node: "fetch_agent", ms: 1380 },
  { node: "tools", ms: 1928 },
  { node: "collect_postings", ms: 34 },
  { node: "broaden", ms: 2 },
  { node: "fetch_agent", ms: 1270 },
  { node: "tools", ms: 1688 },
  { node: "collect_postings", ms: 34 },
  ...FULL_TIMINGS.slice(5),
];

/** Adzuna has no postings for the country: one empty search, no batches, a template brief. */
const UNSUPPORTED_TIMINGS: NodeTiming[] = [...FULL_TIMINGS.slice(0, 5), ...FULL_TIMINGS.slice(6)];

function record(fields: Partial<RunRecord> & Pick<RunRecord, "run_id" | "request_text">): RunRecord {
  return {
    country: null,
    currency: null,
    review_plan: false,
    status: "completed",
    questions: [],
    pending_plan: null,
    error: null,
    created_at: "2026-12-13T10:12:31.000Z",
    updated_at: "2026-12-13T10:12:52.000Z",
    ...fields,
  };
}

function seedRuns(): Record<string, StoredRun> {
  const runs: StoredRun[] = [
    {
      record: record({
        run_id: "6f1c2a9e-3b7d-4e8a-9c41-0d5b7e2f8a13",
        request_text: "Data Analyst, Bangalore",
        country: "in",
        currency: "INR",
      }),
      scenario: "clear",
      resolved: { role: "Data Analyst", location: "Bangalore" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS,
      validatorErrors: [
        "validator: dropped a sentence with unsupported numbers (42%): 'Around 42% of roles offer hybrid work.'",
      ],
    },
    {
      record: record({
        run_id: "c3f08a6d-2b91-4e57-a4c8-6e1d7b3f9a20",
        request_text: "Fresher Data Analyst, Pune",
        created_at: "2026-12-14T06:48:20.000Z",
        updated_at: "2026-12-14T06:49:02.000Z",
      }),
      scenario: "clear",
      resolved: { role: "Data Analyst", location: "Pune", seniority: "fresher" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS,
    },
    {
      // Started with review_plan: paused after planning, waiting for the user to approve or edit.
      record: record({
        run_id: "a7c2e9f4-5d18-4b63-9e07-2f8b6d1c4a95",
        request_text: "Backend Developer, Hyderabad",
        review_plan: true,
        status: "awaiting_input",
        pending_plan: {
          titles: ["Backend Developer", "Lead Backend Developer", "Backend Developer Specialist"],
          location: "Hyderabad",
          country: "in",
          max_days_old: 30,
          target_postings: 100,
        },
        created_at: "2026-12-14T08:20:11.000Z",
        updated_at: "2026-12-14T08:20:17.000Z",
      }),
      scenario: "clear",
      resolved: { role: "Backend Developer", location: "Hyderabad" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS.slice(0, 2),
    },
    {
      record: record({
        run_id: "b2e47d10-8c5f-4a3e-b6d9-71f0c3a2e985",
        request_text: "Engineer, Texas",
        created_at: "2026-12-13T15:40:02.000Z",
        updated_at: "2026-12-13T15:41:30.000Z",
      }),
      scenario: "clarify",
      resolved: { role: "Software Engineer", location: "Houston" },
      round: 1,
      pendingQuestions: [],
      qaLog: [
        {
          question: "What kind of engineer are you hiring for (e.g. software, data, mechanical)?",
          answer: "Software engineer",
        },
        { question: "All of Texas, or a specific city (e.g. Austin, Dallas, Houston)?", answer: "Houston" },
      ],
      assumptions: [],
      // understand_request runs again after the answers.
      timings: [UNDERSTAND_TIMING, { node: "clarify", ms: 12 }, ...FULL_TIMINGS],
    },
    {
      record: record({
        run_id: "d8a3f5c2-1e9b-4f7a-8d26-5c0e4b9a7f31",
        request_text: "Engineer, Texas",
        status: "awaiting_input",
        questions: [
          "What kind of engineer are you hiring for (e.g. software, data, mechanical)?",
          "All of Texas, or a specific city (e.g. Austin, Dallas, Houston)?",
        ],
        created_at: "2026-12-14T08:05:44.000Z",
        updated_at: "2026-12-14T08:05:50.000Z",
      }),
      scenario: "clarify",
      resolved: { role: "Engineer", location: "Texas" },
      round: 1,
      pendingQuestions: [
        { kind: "role", text: "What kind of engineer are you hiring for (e.g. software, data, mechanical)?" },
        { kind: "location", text: "All of Texas, or a specific city (e.g. Austin, Dallas, Houston)?" },
      ],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS.slice(0, 1),
    },
    {
      record: record({
        run_id: "e5b81c3f-7d24-4a9e-9f60-3c8d1a2b4e57",
        request_text: "Underwater Welder, Kochi",
        created_at: "2026-12-13T18:03:12.000Z",
        updated_at: "2026-12-13T18:03:49.000Z",
      }),
      scenario: "scarce",
      resolved: { role: "Underwater Welder", location: "Kochi" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: SCARCE_TIMINGS,
    },
    {
      record: record({
        run_id: "a7d2e9f4-5c18-4b6a-8e3d-9f0b2c4a6e18",
        request_text: "Product Manager, London",
        country: "gb",
        currency: "EUR",
        created_at: "2026-12-12T09:31:40.000Z",
        updated_at: "2026-12-12T09:32:05.000Z",
      }),
      scenario: "clear",
      resolved: { role: "Product Manager", location: "London" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS,
    },
    {
      record: record({
        run_id: "4c9e7b21-6a0d-4b3f-a8e5-2f1d9c6b0e74",
        request_text: "Marine Biologist, Reykjavik",
        status: "failed",
        error: "fetch: Adzuna HTTP 503 on page 1 after 3 attempts",
        created_at: "2026-12-12T17:22:10.000Z",
        updated_at: "2026-12-12T17:22:31.000Z",
      }),
      scenario: "failure",
      resolved: { role: "Marine Biologist", location: "Reykjavik" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: FULL_TIMINGS.slice(0, 3),
    },
    {
      record: record({
        run_id: "9b6e2d47-0f3a-4c81-b5d2-7a4e1c8f3b60",
        request_text: "Nurse, Tokyo",
        created_at: "2026-12-14T09:12:30.000Z",
        updated_at: "2026-12-14T09:12:48.000Z",
      }),
      scenario: "unsupported",
      resolved: { role: "Nurse", location: "Tokyo" },
      round: 0,
      pendingQuestions: [],
      qaLog: [],
      assumptions: [],
      timings: UNSUPPORTED_TIMINGS,
    },
  ];
  return Object.fromEntries(runs.map((run) => [run.record.run_id, run]));
}
