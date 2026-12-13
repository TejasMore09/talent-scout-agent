/**
 * TypeScript view of docs/API_CONTRACT.md: the single source of truth for every shape
 * the frontend exchanges with the FastAPI backend.
 *
 * `Stats` and `SkillCount` are provisional until backend Phases 3–4. Keep every
 * contract type in this one file so a contract change is a one-file edit.
 */

// ---------- Runs ----------

/** Where a run is in its lifecycle (see "Run lifecycle" in the contract). */
export type RunStatus = "pending" | "running" | "awaiting_input" | "completed" | "failed";

/** One row of run history; returned by POST /runs, POST /resume and GET /runs. */
export interface RunRecord {
  run_id: string; // UUID, also the LangGraph thread_id
  request_text: string; // what the user typed
  country: string | null; // two-letter Adzuna code, e.g. "in"
  currency: string | null; // ISO currency code, e.g. "INR"
  status: RunStatus;
  questions: string[]; // open clarifying questions when status is awaiting_input
  error: string | null; // failure message when status is failed
  created_at: string; // ISO 8601 UTC
  updated_at: string; // ISO 8601 UTC
}

/** Body of POST /runs. */
export interface StartRunRequest {
  request: string;
  country?: string;
  currency?: string;
}

/** Body of POST /runs/{id}/resume: one answer per question, in order ("" = no answer). */
export interface ResumeRunRequest {
  answers: string[];
}

/** Response of GET /runs. */
export interface RunListResponse {
  runs: RunRecord[];
}

// ---------- Agent data ----------

/** The parsed hiring request (agent's `intake` step). */
export interface HiringRequest {
  raw_text: string;
  role: string | null;
  location: string | null;
  seniority: string | null;
  work_mode: string | null;
  currency: string | null;
  country: string | null;
}

/** The search plan the agent chose (agent's `plan_search` step). */
export interface SearchPlan {
  title_variants: string[];
  location: string;
  country_code: string;
  max_days_old: number;
  target_postings: number;
}

/** One clarifying question and the answer the user gave ("" = skipped). */
export interface QaPair {
  question: string;
  answer: string;
}

/** Wall-clock duration of one graph step. */
export interface NodeTiming {
  node: string;
  ms: number;
}

/** One job ad from Adzuna. */
export interface Posting {
  id: string;
  title: string;
  company: string | null;
  location: string | null;
  created: string | null; // ISO date of the ad
  description: string; // a snippet, not the full ad
  salary_min: number | null;
  salary_max: number | null;
  salary_is_predicted: boolean; // true = Adzuna's estimate; never counted as disclosed pay
  contract_time: string | null;
  url: string;
}

export type Confidence = "High" | "Medium" | "Low";

/** One bucket of the disclosed-salary histogram. */
export interface SalaryBucket {
  min: number;
  max: number;
  count: number;
}

/**
 * Numbers computed in code from the postings. PROVISIONAL until backend Phases 3–4:
 * field names are kept, more fields may be added.
 */
export interface Stats {
  postings_fetched: number;
  postings_relevant: number;
  recency: { le_7d: number; le_14d: number; le_30d: number };
  top_employers: { name: string; count: number }[];
  pay: {
    currency: string;
    period: "annual";
    disclosed_count: number;
    disclosure_share: number; // 0..1
    median: number | null;
    p25: number | null;
    p75: number | null;
    distribution: SalaryBucket[];
  };
  confidence: { demand: Confidence; pay: Confidence; skills: Confidence };
}

/** PROVISIONAL. count = postings mentioning the skill; share = count / relevant postings (0..1). */
export interface SkillCount {
  skill: string;
  count: number;
  share: number;
}

export type OutlookRating = "Favourable" | "Competitive" | "Hard to fill";

export interface Insight {
  finding: string;
  confidence: Confidence;
  postings_behind: number;
}

export interface BriefRunNotes {
  questions_asked: string[];
  answers_given: string[];
  postings_fetched: number;
  postings_relevant: number;
  fetch_attempts: number;
  assumptions: string[];
  errors: string[];
  timings_ms: Record<string, number>;
}

/** The final brief. The LLM writes the words; every number is computed in code. */
export interface MarketBrief {
  role: string;
  location: string;
  summary: string; // 2–3 sentences
  insights: Insight[];
  recommendations: { job_title: string; salary_band: string; lead_skills: string[] };
  hiring_outlook: { rating: OutlookRating; reason: string };
  run_notes: BriefRunNotes;
}

/** Response of GET /runs/{id}. */
export interface RunDetail {
  run: RunRecord;
  request: HiringRequest | null;
  plan: SearchPlan | null;
  qa_log: QaPair[];
  assumptions: string[];
  postings: Posting[];
  stats: Stats | null;
  skills: SkillCount[];
  brief: MarketBrief | null;
  run_notes: string[];
  errors: string[]; // fetch errors and step errors, merged
  timings: NodeTiming[];
}

// ---------- SSE events (GET /runs/{id}/stream) ----------

export interface ProgressData {
  node: string; // graph node name; unknown nodes are rendered by label
  label: string; // human-readable text, e.g. "Search planned"
  ms: number; // how long the step took
}

export interface InterruptData {
  questions: string[]; // 1–3
  round: 1 | 2;
}

export interface BriefData {
  brief: MarketBrief;
}

export interface RunSummary {
  role: string;
  location: string;
  plan: SearchPlan | null;
  postings: number;
  clarify_rounds: number;
  assumptions: string[];
  errors: string[];
}

export interface DoneData {
  summary: RunSummary;
}

export interface StreamErrorData {
  code: string; // "run_failed" | "invalid_run_state" | …
  message: string;
}

/** Maps each SSE event type to the shape of its `data` field. */
export interface RunEventDataMap {
  progress: ProgressData;
  interrupt: InterruptData;
  brief: BriefData;
  done: DoneData;
  error: StreamErrorData;
}

export type RunEventType = keyof RunEventDataMap;

/** One SSE message. A discriminated union, so `event.type` narrows `event.data`. */
export type RunEvent = {
  [K in RunEventType]: { type: K; run_id: string; data: RunEventDataMap[K]; ts: string };
}[RunEventType];

// ---------- Errors ----------

/** Body of every non-2xx response. */
export interface ApiErrorBody {
  error: { code: string; message: string };
}

/** Error codes from the contract, plus client-side ones for network/parse failures. */
export type ApiErrorCode =
  | "validation_error"
  | "invalid_run_state"
  | "run_not_found"
  | "internal_error"
  | "network_error"
  | "bad_response"
  | (string & {});

/** Thrown by the API client for any failed request, carrying the contract's error shape. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number; // HTTP status, 0 for network failures

  constructor(code: ApiErrorCode, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}
