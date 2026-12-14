/**
 * TypeScript view of docs/API_CONTRACT.md: the single source of truth for every shape
 * the frontend exchanges with the FastAPI backend.
 *
 * Matches the contract as of backend Phase 5. Keep every contract type in this one file
 * so a contract change is a one-file edit.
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
  review_plan: boolean; // the run pauses for the user to approve or edit the search plan
  status: RunStatus;
  questions: string[]; // open clarifying questions when status is awaiting_input
  pending_plan: PlanForReview | null; // the plan waiting for review when status is awaiting_input
  error: string | null; // failure message when status is failed
  created_at: string; // ISO 8601 UTC
  updated_at: string; // ISO 8601 UTC
}

/** Body of POST /runs. */
export interface StartRunRequest {
  request: string;
  country?: string;
  currency?: string;
  review_plan?: boolean; // pause after planning so the user can approve or edit the search (default false)
}

/** The search plan shown at a plan review pause (interrupt `plan`, and RunRecord.pending_plan). */
export interface PlanForReview {
  titles: string[]; // job titles to search
  location: string; // where to search
  country: string; // two-letter Adzuna code; not editable
  max_days_old: number; // only postings from the last N days
  target_postings: number; // how many postings the search aims for
}

/** The user's decision at a plan review pause. Fields left out of an edit keep the plan's value. */
export type PlanDecision =
  | { action: "approve" }
  | { action: "edit"; titles?: string[]; location?: string };

/**
 * Body of POST /runs/{id}/resume: `answers` for clarifying questions (one per question, in order,
 * "" = no answer), or `plan` for a plan review. The wrong one for the pause is 422 invalid_resume.
 */
export type ResumeRunRequest = { answers: string[] } | { plan: PlanDecision };

/** Response of GET /runs. */
export interface RunListResponse {
  runs: RunRecord[];
}

// ---------- Agent data ----------

/** The parsed hiring request (agent's `understand_request` step). */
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
  seniority?: string | null; // what the user asked for; never used as a search term
  work_mode?: string | null;
}

/** One search attempt (the first search, then at most 2 broadens). */
export interface FetchAttempt {
  attempt: number; // 1..3; a country-wide fallback reuses its attempt number
  scope: "local" | "country"; // "country" = searched the whole country as a proxy
  titles: string[];
  location: string | null; // "" for a country-scope attempt
  country: string | null;
  max_days_old: number | null;
  model_calls: { what: string; pages: number }[]; // searches the model chose
  fetched_by_code: string[]; // planned titles the model skipped, searched by code instead
  fetched: number;
  new_unique: number;
  dropped_by_title: number;
  kept: number; // running total of kept postings after this attempt
  available: Record<string, number>; // Adzuna's total count per search
  errors: string[];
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

export type OutlookRating = "Favourable" | "Competitive" | "Hard to fill";

/** One bucket of the disclosed-salary histogram (annualised, in `pay.currency`). */
export interface SalaryBucket {
  min: number;
  max: number;
  count: number;
  posting_ids: string[];
}

export type PayPeriod = "hourly" | "daily" | "monthly" | "annual";

/** A dated currency conversion, present when the user asked for a non-local currency. */
export interface FxConversion {
  from_currency: string;
  to_currency: string;
  rate: number; // multiply local amounts by this
  rate_date: string;
  source: string; // e.g. "ECB"
}

export interface PayStats {
  currency: string; // local currency, or the requested one if converted
  period: "annual";
  disclosed_count: number; // employer-disclosed salaries (Adzuna estimates never count)
  predicted_only_count: number; // only Adzuna's estimate: counted, never used
  no_pay_count: number;
  disclosure_share: number; // disclosed / all postings (0..1)
  used_count: number; // disclosed with a plausible amount: feeds median/P25/P75
  excluded_implausible: number; // ambiguous range (max > 8x min) or implausible amount
  periods: Partial<Record<PayPeriod, number>>; // detected period of the used salaries
  median: number | null;
  p25: number | null;
  p75: number | null;
  spread: number | null; // p75 / p25
  distribution: SalaryBucket[]; // 6 equal-width buckets
  fx: FxConversion | null;
  note: string | null; // "based on only N postings" or "no disclosed pay"
  /** Posting id → how its disclosed salary was read. Estimate-only and no-pay postings are absent. */
  by_posting: Record<string, PostingPay>;
}

/** One posting's disclosed salary as the pay stats read it. */
export interface PostingPay {
  period: PayPeriod | null; // null = excluded
  annual: number | null; // annualised midpoint in `pay.currency`; null = excluded
  used: boolean; // false = excluded (ambiguous range or implausible amount)
}

export type ConfidenceKind = "demand" | "pay" | "skills" | "outlook";

export type OutlookSignal = "kept" | "share_7d" | "distinct_employers" | "pay_spread";

/** Demand-side hiring outlook (candidate supply is not measured). */
export interface OutlookAssessment {
  rating: OutlookRating;
  total_points: number; // 0..7
  points: Record<OutlookSignal, number>;
  signals: { kept: number; share_7d: number; distinct_employers: number; pay_spread: number | null };
  limited_data: boolean; // < 10 postings or country fallback: the low-evidence guard applied
  basis: string; // plain-language basis; show verbatim
  max_points: Record<OutlookSignal, number>; // most points each signal can earn (2 / 2 / 2 / 1)
  rating_bands: Record<OutlookRating, [min: number, max: number]>; // total points per rating
}

/** The level a posting targets, as the batch analysis read it. */
export type SeniorityLevel = "intern" | "junior" | "mid" | "senior" | "unknown";

/** Share of relevant postings at the seniority the user asked for. */
export interface SeniorityStats {
  requested: string; // the user's word, e.g. "fresher"
  level: SeniorityLevel; // what it maps to, e.g. "junior"
  counts: Record<SeniorityLevel, number>;
  matched: number; // postings at the requested level
  share_requested: number; // matched / relevant postings (0..1)
}

/** The job-ad recommendation, computed in code; the brief copies it. */
export interface RecommendationStats {
  job_title: string | null; // most common relevant title, seniority words removed
  job_title_count: number; // postings using that title
  salary_band: string | null; // e.g. "INR 14.5–19.5 lakh per year (low confidence: 5 postings)"
  salary_low: number | null; // the rounded band edges
  salary_high: number | null;
  lead_skills: string[]; // top 3-5 skills seen in 2+ postings
}

/** Every number computed in code from the postings (backend compute_stats, Phase 3). */
export interface Stats {
  as_of: string; // "now" used for recency (ISO)
  postings_fetched: number; // raw, across attempts (see fetch_log)
  postings_relevant: number; // postings the stats are computed on
  recency: {
    le_7d: number; // cumulative: le_7d ⊂ le_14d ⊂ le_30d
    le_14d: number;
    le_30d: number;
    older: number;
    unknown_date: number;
    share_7d: number; // le_7d / dated postings (0..1)
  };
  top_employers: { name: string; count: number; posting_ids: string[] }[]; // top 5
  distinct_employers: number;
  unknown_employer: number;
  pay: PayStats;
  confidence: Record<ConfidenceKind, Confidence> & { reasons: Record<ConfidenceKind, string> };
  outlook: OutlookAssessment;
  excluded_overseas: number; // jobs outside the requested country: in no stat
  excluded_not_relevant: number; // another job: in no stat
  funnel: Funnel | null; // fetched → unique → title filter → analysed → relevant
  employer_concentration: EmployerConcentration | null; // top employer > 20% of relevant postings
  skills: SkillCount[]; // top 10, ranked by employers then postings
  postings_with_skills: number; // postings with at least one skill read
  seniority: SeniorityStats | null; // only when the user asked for a seniority
  recommendation: RecommendationStats | null;
  /**
   * Number path → posting ids behind it, e.g. "pay.median", "recency.le_7d", "top_employers.0.count",
   * "skills.0.count", "seniority.share_requested", "excluded_overseas", "pay.by_posting.<id>.annual".
   */
  evidence: Record<string, string[]>;
}

/** One skill: count = relevant postings asking for it; share = count / relevant postings (0..1). */
export interface SkillCount {
  skill: string; // canonical name after the alias merge; concrete tools only
  count: number; // postings asking for it (once per posting)
  employers: number; // distinct employers asking for it: the ranking key
  share: number; // count / relevant postings
  posting_ids: string[];
}

/** The one source for every posting count: relevant + both exclusions = after_title_filter. */
export interface Funnel {
  fetched: number; // raw from Adzuna, all attempts
  unique: number; // after dedupe
  after_title_filter: number; // kept postings (= RunDetail.postings)
  analysed: number; // read by the batch analysis
  relevant: number; // = postings_relevant; every stat uses these
  excluded_overseas: number;
  excluded_not_relevant: number;
}

/** Set when the top employer posted more than 20% of the relevant postings. */
export interface EmployerConcentration {
  name: string;
  count: number; // its relevant postings
  share: number; // count / relevant postings
}

export interface Insight {
  finding: string;
  evidence_keys: string[]; // Stats.evidence paths the finding uses
  confidence: Confidence; // lowest level of its facts
  postings_behind: number; // size of the union of its keys' evidence ids
}

/** The batch analysis's reading of one kept posting. */
export interface PostingAnalysis {
  id: string;
  relevant: boolean; // the requested role, or one of the titles searched
  overseas: boolean; // the job is outside the requested country: excluded from every stat
  seniority_level: SeniorityLevel;
  skills: string[]; // canonical names, each once
  source: "llm" | "code"; // "code" = the LLM gave no answer; filled from the title
}

/** What one parallel analyse_batch branch produced. */
export interface BatchResult {
  index: number; // 1-based
  count: number; // batches in this run
  size: number; // postings in this batch
  ms: number;
  analysed_by_llm: number; // the rest were filled in code
  postings: PostingAnalysis[];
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
  summary: RunSummary; // the same object as the done event's summary
  request: HiringRequest | null;
  plan: SearchPlan | null;
  qa_log: QaPair[];
  assumptions: string[];
  postings: Posting[]; // kept after dedupe and the title filter
  fetch_log: FetchAttempt[];
  stats: Stats | null;
  posting_analysis: PostingAnalysis[]; // one per kept posting
  relevant_ids: string[] | null; // relevant AND not overseas: what every stat uses; null until analysed
  batch_results: BatchResult[];
  brief: MarketBrief | null;
  brief_markdown: string | null; // the brief rendered as Markdown
  run_notes: string[];
  errors: string[]; // fetch errors and step errors, merged
  timings: NodeTiming[];
}

// ---------- SSE events (GET /runs/{id}/stream) ----------

export interface ProgressData {
  node: string; // graph node name; unknown nodes are rendered by label
  label: string; // human-readable text, e.g. "Search planned"
  ms: number; // how long the step took
  detail?: string | null; // the step's main run note, shown under the label
}

/** Clarifying pause. Older events have no `kind`: treat a missing kind as "questions". */
export interface QuestionsInterrupt {
  kind?: "questions";
  questions: string[]; // 1–3
  round: 1 | 2;
}

/** Plan review pause (only for runs started with review_plan). */
export interface PlanReviewInterrupt {
  kind: "plan_review";
  plan: PlanForReview;
}

export type InterruptData = QuestionsInterrupt | PlanReviewInterrupt;

export interface BriefData {
  brief: MarketBrief;
}

export interface RunSummary {
  role: string | null; // the parsed request's role
  location: string | null; // the parsed request's location
  searched_location: string | null; // the place first searched, never with a proxy label
  plan: SearchPlan | null;
  postings: number;
  fetch_attempts: number;
  country_fallback: boolean; // country-wide postings stand in for the local market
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

// ---------- Brief download (GET /runs/{id}/brief.json and /brief.md) ----------

/** brief.json: the brief plus the stats behind it. */
export interface BriefDocument {
  brief: MarketBrief;
  stats: Stats | null;
}

// ---------- Errors ----------

/** Body of every non-2xx response. */
export interface ApiErrorBody {
  error: { code: string; message: string };
}

/** GET /health: the API is up (a 503 database_unavailable error when its database isn't). */
export interface Health {
  status: "ok";
  persistence: "postgres" | "memory";
}

/** Error codes from the contract, plus client-side ones for network/parse failures. */
export type ApiErrorCode =
  | "validation_error"
  | "invalid_run_state"
  | "invalid_resume"
  | "run_not_found"
  | "brief_not_ready"
  | "payload_too_large"
  | "rate_limited"
  | "not_found"
  | "database_unavailable"
  | "internal_error"
  | "network_error"
  | "bad_response"
  | (string & {});

/** Thrown by the API client for any failed request, carrying the contract's error shape. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number; // HTTP status, 0 for network failures
  /** For a validation_error: the field it is about, e.g. "request" or "answers.1". */
  readonly field?: string;

  constructor(code: ApiErrorCode, message: string, status: number, field?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.field = field;
  }
}
