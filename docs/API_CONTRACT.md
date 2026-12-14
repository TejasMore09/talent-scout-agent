# API contract

The FastAPI backend (Phase 6) implements this contract. The Next.js frontend codes against it from day one, using mock fixtures until the API is live.
Python models backing it: `src/scout/service.py` (`RunRecord`, `RunEvent`, `RunDetail`) and `src/scout/state.py` (`MarketBrief` and the rest).

- Base URL: `NEXT_PUBLIC_API_URL` (local: `http://localhost:8000`)
- Content type: `application/json` (SSE stream: `text/event-stream`)
- CORS: only `WEB_ORIGIN` is allowed (local: `http://localhost:3000`); methods GET and POST; headers `Content-Type` and `Last-Event-ID`; `Retry-After` is exposed so the web app can read it on a 429
- Limits (Phase 6): request bodies ≤ 16 KB (`413 payload_too_large`); `request` ≤ 500 characters; at most 3 answers, each cut to 300 characters; 10 new runs per client IP per 10 minutes (`429 rate_limited`, see Errors)
- Persistence: with `DATABASE_URL`, runs, their events, briefs and LangGraph checkpoints live in Postgres and survive a restart (a paused run can be resumed after one). Without it, everything is in memory.
- Times: ISO 8601 UTC strings, e.g. `"2026-12-14T09:30:12.481Z"`
- IDs: `run_id` is a UUID. It is also the LangGraph `thread_id`, so a paused run resumes on the same thread.

## Run lifecycle

```
POST /runs ──► pending ──GET /stream──► running ──► completed
                                          │    └──► failed
                                          ▼
                                   awaiting_input ──POST /resume──► pending ──GET /stream──► running ...
```

| status | Meaning | What the client does next |
|---|---|---|
| `pending` | Created or answered, not executing yet | Open `GET /runs/{id}/stream` |
| `running` | The graph is executing | Keep reading the stream. If the stream dropped, open it again to continue from the last checkpoint. |
| `awaiting_input` | Paused: on clarifying questions (`questions` is set) or, if the run asked for it, on the search plan (`pending_plan` is set) | Show the question card or the plan card, then `POST /runs/{id}/resume` |
| `completed` | Finished | `GET /runs/{id}` for the full result |
| `failed` | A step failed | Show `run.error` |

## Endpoints

### `POST /runs`: start a run
Request:
```json
{ "request": "Data Analyst, Bangalore", "country": "in", "currency": "INR", "review_plan": false }
```
`country` (two-letter Adzuna code), `currency` (ISO code) and `review_plan` are optional. `review_plan: true`
(default `false`) adds a second pause after planning: the user approves or edits the search plan before
anything is fetched. Without it the flow is unchanged.

Response `201`: a `RunRecord`
```json
{
  "run_id": "385eb9bb-c461-473f-9769-c539bbd750f3",
  "request_text": "Data Analyst, Bangalore",
  "country": "in",
  "currency": "INR",
  "review_plan": false,
  "status": "pending",
  "questions": [],
  "pending_plan": null,
  "error": null,
  "created_at": "2026-12-14T09:30:12.481Z",
  "updated_at": "2026-12-14T09:30:12.481Z"
}
```
Errors: `422 invalid_run_state` if the request is empty, `422 validation_error` for a bad body (e.g. `request` over 500 characters, `country` not two letters), `413 payload_too_large`, `429 rate_limited`.

The response never includes the client key (a hash of the caller's IP used for the rate limit) or pending answers.

### `GET /runs/{run_id}/stream`: run and stream progress (SSE)
This executes the graph until it finishes or pauses. Each SSE message carries one `RunEvent`:
```
event: progress
data: {"type":"progress","run_id":"…","data":{"node":"plan_search","label":"Search planned","ms":1816},"ts":"…"}

```
The stream closes after an `interrupt`, a `done` or an `error` event.

Stream rules (Phase 6):
- **One runner per run.** Opening the stream starts the run only if it is `pending` (or `running` with nothing executing it, e.g. after a server restart: it continues from the last checkpoint). Any other connection, such as a second tab or React dev mode's double effect, attaches to the live run or replays stored events. The graph never runs twice for one run. Closing the stream does not stop the run; its events keep being stored.
- **Event ids.** Every event has `id:` = its sequence number in the run (1, 2, 3, …), continuing across pauses: the events after a resume start at the next number.
- **Reconnect.** EventSource sends `Last-Event-ID` on reconnect and gets only the events after that id. The `?last_event_id=N` query does the same for manual use. Without either, a new connection gets the current execution's events from its start: a reloaded page during or after the resumed part does not see the already-answered `interrupt` again.
- **Heartbeat.** A comment line `: ping` every 15 s keeps proxies from closing a quiet stream. The first event carries `retry: 3000`.
- **Nothing left: `204`.** If every event has already been sent (e.g. `Last-Event-ID` is the final event's id), the response is `204 No Content`, which makes EventSource stop reconnecting. Unknown run: `404 run_not_found`.

```
id: 8
event: progress
data: {"type":"progress","run_id":"…","data":{"ms":5898,"node":"analyse_batch","label":"Batch analysed","detail":"Batch 1/4: 21 postings → 21 relevant, 0 overseas (5.9 s)"},"ts":"…"}
retry: 3000

: ping

```

| `type` | `data` | When |
|---|---|---|
| `progress` | `{ "node": string, "label": string, "ms": number, "detail": string \| null }` | After each step finishes. `detail` is the step's main run note, e.g. "Attempt 1: 4 title(s), 101 fetched → 92 unique → 74 kept (18 unrelated titles dropped)" |
| `interrupt` | Clarifying pause: `{ "kind": "questions", "questions": string[] (1–3), "round": 1 \| 2 }`. Plan review (only with `review_plan`): `{ "kind": "plan_review", "plan": PlanForReview }` | The agent needs input; the status is now `awaiting_input` |
| `brief` | `{ "brief": MarketBrief }` | The brief is ready (from Phase 4), just before `done` |
| `done` | `{ "summary": RunSummary }` | The run completed |
| `error` | `{ "code": string, "message": string }` | The run failed, or can't be streamed in its current state |

Progress `node` values, in the usual order (`label` is the human-readable text):

| node | label | Phase |
|---|---|---|
| `understand_request` | Request understood (one LLM call parses the request and judges clarity; runs again after each round of answers) | 5 |
| `clarify` | Answers recorded | 1 |
| `plan_search` | Search planned | 1 |
| `review_plan` | Search plan reviewed (only with `review_plan`; the first event after the plan is approved or edited) | 8 |
| `fetch_agent` | Choosing searches (the model picks titles and pages; runs again after each tool round) | 2 |
| `tools` | Postings fetched (ToolNode runs the searches concurrently) | 2 |
| `collect_postings` | Postings merged (dedupe, title filter, pay counts) | 2 |
| `broaden` | Search broadened (only when too few postings were kept; at most twice) | 2 |
| `compute_stats` | Market numbers computed (demand, pay, confidence, outlook; no LLM) | 3 |
| `analyse_batch` (×N, in parallel) | Batch analysed; `detail`: "Batch 2/4: 21 postings → 17 relevant, 0 overseas (7.6 s)" | 4 |
| `merge_analysis` | Analysis merged; `detail`: "Relevance: 82 analysed → 59 relevant. Excluded 0 overseas postings and 23 not relevant to the role." | 4 |
| `write_brief` | Brief written (LLM words, code numbers, validated) | 4 |
| `render` | Brief rendered (Markdown); then the `brief` event | 4 |

New nodes appear as the graph grows. The client must render any unknown `node` using its `label`.

`RunSummary`:
```json
{
  "role": "Data Analyst",
  "location": "Bangalore",
  "plan": { "title_variants": ["Data Analyst", "Business Data Analyst", "BI Analyst"], "location": "Bangalore",
            "country_code": "in", "max_days_old": 30, "target_postings": 100, "seniority": null, "work_mode": null },
  "postings": 74,
  "fetch_attempts": 1,
  "country_fallback": false,
  "clarify_rounds": 0,
  "assumptions": [],
  "errors": []
}
```

Example stream for an ambiguous request ("Engineer, Texas"):
```
event: progress   data: {"type":"progress","data":{"node":"understand_request","label":"Request understood","ms":3410},…}
event: interrupt  data: {"type":"interrupt","data":{"round":1,"questions":[
                    "What engineering discipline are you hiring for (e.g., Software, Mechanical, Civil)?",
                    "All of Texas, or a specific city (e.g., Austin, Dallas, Houston)?"]},…}
```

`PlanForReview` (the `plan` of a plan review pause, also in the run record's `pending_plan` while waiting):
```json
{ "titles": ["Data Analyst", "Business Analyst"], "location": "Bangalore", "country": "in",
  "max_days_old": 30, "target_postings": 100 }
```

### `POST /runs/{run_id}/resume`: answer the clarifying questions, or decide on the plan
Request: one answer per question, in order. An empty string means "no answer"; the agent then asks once more, or proceeds with stated assumptions.
```json
{ "answers": ["Software engineer", "Austin"] }
```
Response `200`: a `RunRecord` with `status: "pending"`. Then open `GET /runs/{run_id}/stream` again; it is the same run on the same thread, fed `Command(resume=answers)`. This works after a server restart too: the checkpoint and the run record are in Postgres.
At a plan review pause, send `plan` instead of `answers`:
```json
{ "plan": { "action": "approve" } }
{ "plan": { "action": "edit", "titles": ["Backend Engineer", "Platform Engineer"], "location": "Dallas" } }
```
`titles` (at most 5, each at most 80 characters) and `location` (at most 100) are optional on an edit; whichever
is left out or empty keeps the plan's value. The country is not editable. Code cleans the edit again (trims,
drops empty and duplicate titles) and records the decision in the run notes and `qa_log`.

Errors: `404 run_not_found`; `409 invalid_run_state` if the run is not `awaiting_input`; `422 invalid_resume` if
the body does not fit the pause (`answers` sent to a plan review, or `plan` to clarifying questions);
`422 validation_error` for more than 3 answers, more than 5 titles, or a title or location that is too long.

### `GET /runs/{run_id}`: run detail
Response `200`:
```json
{
  "run": { "...": "RunRecord" },
  "summary": { "...": "the same object as the done event's summary: role, location, searched_location, plan, postings, fetch_attempts, country_fallback, clarify_rounds, assumptions, errors" },
  "request": { "raw_text": "Engineer, Texas", "role": "Engineer", "location": "Texas", "seniority": null,
               "work_mode": null, "currency": null, "country": null },
  "plan": { "title_variants": ["Software Engineer", "Software Developer"], "location": "Austin, TX",
            "country_code": "us", "max_days_old": 30, "target_postings": 100,
            "seniority": "fresher", "work_mode": "remote" },
  "qa_log": [ { "question": "What engineering discipline…?", "answer": "Software engineer" } ],
  "assumptions": [],
  "postings": [ "Posting", "…" ],
  "fetch_log": [ "FetchAttempt", "…" ],
  "stats": "Stats | null",
  "posting_analysis": [ "PostingAnalysis", "…" ],
  "relevant_ids": [ "5969568911", "…" ],
  "batch_results": [ { "index": 1, "count": 4, "size": 21, "ms": 7408, "analysed_by_llm": 21, "postings": [ "PostingAnalysis" ] } ],
  "brief": "MarketBrief | null",
  "brief_markdown": "# Talent market brief: … | null",
  "run_notes": [ "Search plan: Software Engineer, … in Austin, TX (us), last 30 days" ],
  "errors": [ "fetch: Adzuna HTTP 503 on page 2 after 3 attempts" ],
  "timings": [ { "node": "understand_request", "ms": 3410 }, { "node": "tools", "ms": 2168 } ]
}
```
The API returns this flat: `service.RunDetail` is `{run, summary, state}` and the route spreads `state` into the top level. `summary` is the `done` event's summary, so the run page can read `summary.country_fallback` directly; `summary.searched_location` is the place first searched with no proxy label (`brief.location` adds " (<Country>-wide postings used as a proxy)" after the country fallback). Errors from `/brief.md` and `/brief.json` use the same `{error: {code, message}}` JSON shape as every other route. `postings` holds only the postings kept after dedupe and the title filter. `posting_analysis` has one entry per kept posting (the LLM's reading; `source: "code"` where the LLM gave no answer). `relevant_ids` are the postings every stat is computed on: relevant AND not overseas (`null` until the batches have run). `errors` merges fetch errors and step errors. Errors: `404 run_not_found`.

```ts
interface PostingAnalysis {
  id: string;
  relevant: boolean;          // the requested role, or one of the titles searched (incl. broadened ones)
  overseas: boolean;          // the job is outside the requested country: excluded from every stat
  seniority_level: "intern" | "junior" | "mid" | "senior" | "unknown";
  skills: string[];           // canonical names after the alias merge, each once
  source: "llm" | "code";
}
```

`plan.seniority` / `plan.work_mode` record what the user asked for; they are never used as search terms (the search uses base titles), and an assumption says so.

`FetchAttempt` (one per fetch attempt; at most 3: the first search plus 2 broadens):
```json
{
  "attempt": 1,
  "scope": "local",
  "titles": ["Data Analyst", "Business Intelligence Analyst", "BI Analyst", "Data Analytics Specialist"],
  "location": "Bangalore", "country": "in", "max_days_old": 30,
  "model_calls": [ { "what": "Data Analyst", "pages": 1 }, { "what": "BI Analyst", "pages": 1 } ],
  "fetched_by_code": ["Business Intelligence Analyst"],
  "fetched": 101, "new_unique": 92, "dropped_by_title": 18, "kept": 74,
  "available": { "Data Analyst": 197, "BI Analyst": 28 },
  "errors": []
}
```
`fetched_by_code` lists planned titles the model did not search, which code searched instead. `kept` is the running total of kept postings after this attempt.

Country fallback: if retry 2 (wider location + 90 days) still keeps fewer than `MIN_POSTINGS`, the same retry also searches every title country-wide. That adds a second entry with the same `attempt`, `"scope": "country"` and `"location": ""`. The summary then has `country_fallback: true`, run notes and assumptions say "No postings in <city> or <region>; brief uses <country>-wide postings as a proxy for this market", and every insight's confidence is `Low`.

### `GET /runs?limit=50`: past runs
Response `200`: `{ "runs": RunRecord[] }`, newest first.

### `GET /health`
Checks the database with `SELECT 1`.
Response `200`: `{ "status": "ok", "persistence": "postgres" }` (`"memory"` when `DATABASE_URL` is unset).
Response `503`: `{ "error": { "code": "database_unavailable", "message": "The database is not reachable." } }`

## Shared types (TypeScript view)

```ts
type RunStatus = "pending" | "running" | "awaiting_input" | "completed" | "failed";

interface RunRecord {
  run_id: string; request_text: string; country: string | null; currency: string | null;
  status: RunStatus; questions: string[]; error: string | null;
  created_at: string; updated_at: string;
}

interface RunEvent {
  type: "progress" | "interrupt" | "brief" | "error" | "done";
  run_id: string; data: Record<string, unknown>; ts: string;
}

interface Posting {
  id: string; title: string; company: string | null; location: string | null;
  created: string | null;            // ISO date of the ad
  description: string;               // a snippet, not the full ad
  salary_min: number | null; salary_max: number | null;
  salary_is_predicted: boolean;      // true = Adzuna's estimate; never counted as disclosed pay
  contract_time: string | null; url: string;
}

interface FetchAttempt {
  attempt: number; scope: "local" | "country"; titles: string[]; location: string | null; country: string | null; max_days_old: number | null;
  model_calls: { what: string; pages: number }[]; fetched_by_code: string[];
  fetched: number; new_unique: number; dropped_by_title: number; kept: number;
  available: Record<string, number>; errors: string[];
}

// Computed in code by compute_stats (Phase 3). Phase 1 field names are unchanged; the rest was added.
interface Stats {
  as_of: string;                                   // "now" used for recency (ISO)
  postings_fetched: number;                        // raw, across attempts (see fetch_log)
  postings_relevant: number;                       // postings the stats are computed on
  recency: { le_7d: number; le_14d: number; le_30d: number;     // cumulative: le_7d ⊂ le_14d ⊂ le_30d
             older: number; unknown_date: number; share_7d: number };   // share_7d = le_7d / dated (0..1)
  top_employers: { name: string; count: number; posting_ids: string[] }[];   // top 5
  distinct_employers: number; unknown_employer: number;
  pay: {
    currency: string; period: "annual";            // local currency, or the requested one if converted
    disclosed_count: number; predicted_only_count: number; no_pay_count: number;
    disclosure_share: number;                      // disclosed / all (0..1); Adzuna estimates never count
    used_count: number;                            // disclosed with a usable amount: feeds median/P25/P75
    excluded_implausible: number;                  // ambiguous range (max > 8x min) or implausible amount
    periods: Partial<Record<"hourly" | "daily" | "monthly" | "annual", number>>;   // detected, before annualising
    median: number | null; p25: number | null; p75: number | null; spread: number | null;  // spread = p75/p25
    distribution: { min: number; max: number; count: number; posting_ids: string[] }[];   // 6 equal-width buckets
    fx: { from_currency: string; to_currency: string; rate: number; rate_date: string; source: string } | null;
    note: string | null;                           // "based on only N postings" (< 8) or "no disclosed pay"
    by_posting: Record<string, {                   // posting id -> how its disclosed salary was read
      period: "hourly" | "daily" | "monthly" | "annual" | null;   // null = excluded
      annual: number | null;                       // annualised midpoint in `currency`; null = excluded
      used: boolean;                               // false = excluded (ambiguous range or implausible)
    }>;                                            // estimates-only and no-pay postings are absent
  };
  confidence: { demand: Confidence; pay: Confidence; skills: Confidence; outlook: Confidence;
                reasons: Record<"demand" | "pay" | "skills" | "outlook", string> };
  outlook: {
    rating: "Favourable" | "Competitive" | "Hard to fill";   // demand-side heuristic; supply not measured
    total_points: number;                          // 0..7
    points: Record<"kept" | "share_7d" | "distinct_employers" | "pay_spread", number>;
    signals: { kept: number; share_7d: number; distinct_employers: number; pay_spread: number | null };
    limited_data: boolean;                         // < 10 postings or country fallback: guard applied
    basis: string;                                 // e.g. "Only 7 postings even after broadening; rating based on limited data"
    max_points: Record<"kept" | "share_7d" | "distinct_employers" | "pay_spread", number>;  // 2 / 2 / 2 / 1
    rating_bands: Record<"Favourable" | "Competitive" | "Hard to fill", [number, number]>;  // [min, max] total points
  };
  excluded_overseas: number;                       // jobs outside the country (Phase 4), not in any stat
  excluded_not_relevant: number;                   // another job (Phase 4), not in any stat
  funnel: {                                        // Phase 5: the ONE source for every posting count shown
    fetched: number;                               // raw from Adzuna, all attempts
    unique: number;                                // after dedupe
    after_title_filter: number;                    // kept postings (= state.postings)
    analysed: number;                              // read by the batch analysis
    relevant: number;                              // = postings_relevant; every stat uses these
    excluded_overseas: number; excluded_not_relevant: number;   // relevant + both = after_title_filter
  } | null;
  employer_concentration: { name: string; count: number; share: number } | null;  // top employer > 20% of relevant
  skills: SkillCount[];                            // top 10, concrete skills only, ranked by employers then postings
  postings_with_skills: number;                    // postings with at least one skill read
  seniority: {                                     // only when the user asked for a seniority
    requested: string; level: "intern" | "junior" | "mid" | "senior" | "unknown";
    counts: Record<"intern" | "junior" | "mid" | "senior" | "unknown", number>;
    matched: number; share_requested: number;      // 0..1 of relevant postings
  } | null;
  recommendation: {                                // computed in code; the brief copies it
    job_title: string | null; job_title_count: number;
    salary_band: string | null;                    // e.g. "INR 14.5–19.5 lakh per year (low confidence: 5 postings)"
    salary_low: number | null; salary_high: number | null;   // the rounded band edges
    lead_skills: string[];                         // top 3-5 skills seen in 2+ postings
  } | null;
  evidence: Record<string, string[]>;              // number path -> posting ids, e.g. "pay.median", "recency.le_7d",
                                                   // "top_employers.0.count", "pay.distribution.2.count",
                                                   // "skills.0.count", "skills.0.employers", "seniority.share_requested",
                                                   // "excluded_overseas", "funnel.relevant", "employer_concentration.share"
}
interface SkillCount {
  skill: string;
  count: number;                                   // postings asking for it (once per posting)
  employers: number;                               // distinct employers asking for it: the ranking key (Phase 5)
  share: number;                                   // count / relevant postings
  posting_ids: string[];
}
// Show both, e.g. "Elasticsearch: 11 postings from 1 employer". Skill confidence comes from `employers`.

type Confidence = "High" | "Medium" | "Low";

interface MarketBrief {
  role: string; location: string;
  summary: string;                                   // 2–3 sentences
  insights: {
    finding: string;
    evidence_keys: string[];       // Stats.evidence paths, e.g. ["pay.median"]: link the insight to its postings
    confidence: Confidence;        // lowest of its facts' levels (each capped by its own posting count)
    postings_behind: number;       // union of the evidence ids of its keys
  }[];
  recommendations: { job_title: string; salary_band: string; lead_skills: string[] };
  hiring_outlook: { rating: "Favourable" | "Competitive" | "Hard to fill"; reason: string };
  run_notes: {
    questions_asked: string[]; answers_given: string[];
    postings_fetched: number; postings_relevant: number; fetch_attempts: number;
    assumptions: string[]; errors: string[]; timings_ms: Record<string, number>;
  };
}
```
Every number in `MarketBrief` and `Stats` is computed in code from the postings; the LLM only writes the wording. `Stats.evidence` names the postings behind each number, so the Evidence tab can filter to them and the brief's number validator can trace them. Every number except `postings_fetched` (traced via `fetch_log`) has an entry when it is non-zero.

Brief rules (Phase 4): the LLM writes only `summary`, each insight's `finding` + `evidence_keys`, and `hiring_outlook.reason`. Code sets everything else. A number validator checks every number in the summary, findings and reason against `Stats`; a failing sentence is regenerated once with the exact facts, else dropped and listed in `run_notes.errors` ("validator: dropped …"). With `outlook.limited_data`, the reason is `outlook.basis` verbatim. Phase 5: insights are one plain finding each, with no "evidence is limited" filler (code strips it; the confidence chip carries that). Pay spread reads "P75 is 1.24x P25". If one employer posts more than 20% of relevant postings, a code-written insight says so: "Elastic posted 12 of 40 relevant postings (30%), so counts lean on one employer" (key `employer_concentration.share`). When the user asked for a seniority, the last insight is code-written: "Only 7% of relevant postings (7 of 97) target junior-level candidates ('fresher' requested)", key `seniority.share_requested`. If the LLM gives no brief, a plain template brief is built from the same facts and an error says so.

### `GET /runs/{run_id}/brief.json` and `GET /runs/{run_id}/brief.md`: downloads
`brief.json` is `{ "brief": MarketBrief, "stats": Stats }`; `brief.md` (`text/markdown`) has the summary, outlook + basis, insights with confidence and posting counts, recommendations, key numbers, top skills, top employers, an evidence sample of 5 links and run notes. Both are sent with `Content-Disposition: attachment; filename="brief-<run_id>.json|md"` and are saved in Postgres when the run completes, so they survive a restart.
Errors (JSON error shape): `404 run_not_found`; `409 brief_not_ready` until the run has a brief.

## Errors

Every non-2xx response has this shape:
```json
{ "error": { "code": "run_not_found", "message": "No run with id 1234." } }
```

| code | HTTP | Meaning |
|---|---|---|
| `validation_error` | 422 | The request body doesn't match the schema |
| `invalid_run_state` | 409 (422 for an empty request) | The action isn't allowed in the run's current status |
| `run_not_found` | 404 | Unknown `run_id` |
| `invalid_resume` | 422 | The resume body does not match the pause (answers vs plan decision) |
| `brief_not_ready` | 409 | The run has no brief yet (still running, paused or failed) |
| `payload_too_large` | 413 | The request body is over 16 KB |
| `rate_limited` | 429 | Over 10 new runs from this IP in 10 minutes. Header `Retry-After: 600` (seconds) |
| `not_found` | 404 | No such route |
| `database_unavailable` | 503 | `/health` only: the database does not answer |
| `internal_error` | 500 | Unexpected server error (logged) |

The rate limit counts `POST /runs` only (reading, streaming, resuming and downloads are not limited). Behind Render's proxy the client IP is the right-most `X-Forwarded-For` entry (`TRUSTED_PROXY_HOPS=1`); entries a client writes further left are ignored.

Inside an SSE stream, failures arrive as an `error` event (`code`: `run_failed` or `invalid_run_state`), never as a broken connection.

## Appendix: `MarketBrief` JSON Schema
Generated with `MarketBrief.model_json_schema()` (`src/scout/state.py`). Regenerate it if the model changes:
`uv run python -c "import json; from scout.state import MarketBrief; print(json.dumps(MarketBrief.model_json_schema(), indent=2))"`

```json
{
  "$defs": {
    "Insight": {
      "properties": {
        "finding": {
          "description": "One specific finding in one sentence, using only numbers from the facts, written exactly as they appear there.",
          "title": "Finding",
          "type": "string"
        },
        "evidence_keys": {
          "description": "The [keys] of the facts this finding uses, e.g. ['pay.median']. At least one.",
          "items": {
            "type": "string"
          },
          "title": "Evidence Keys",
          "type": "array"
        },
        "confidence": {
          "default": "Low",
          "description": "Set in code; leave the default.",
          "enum": [
            "High",
            "Medium",
            "Low"
          ],
          "title": "Confidence",
          "type": "string"
        },
        "postings_behind": {
          "default": 0,
          "description": "Set in code; leave the default.",
          "minimum": 0,
          "title": "Postings Behind",
          "type": "integer"
        }
      },
      "required": [
        "finding"
      ],
      "title": "Insight",
      "type": "object"
    },
    "Outlook": {
      "properties": {
        "rating": {
          "description": "Copy the rating given.",
          "enum": [
            "Favourable",
            "Competitive",
            "Hard to fill"
          ],
          "title": "Rating",
          "type": "string"
        },
        "reason": {
          "description": "One line explaining the rating from its basis, with its numbers.",
          "title": "Reason",
          "type": "string"
        }
      },
      "required": [
        "rating",
        "reason"
      ],
      "title": "Outlook",
      "type": "object"
    },
    "Recommendations": {
      "properties": {
        "job_title": {
          "description": "Copy the job title given.",
          "title": "Job Title",
          "type": "string"
        },
        "salary_band": {
          "description": "Copy the salary band given.",
          "title": "Salary Band",
          "type": "string"
        },
        "lead_skills": {
          "description": "Copy the lead skills given.",
          "items": {
            "type": "string"
          },
          "title": "Lead Skills",
          "type": "array"
        }
      },
      "required": [
        "job_title",
        "salary_band",
        "lead_skills"
      ],
      "title": "Recommendations",
      "type": "object"
    },
    "RunNotes": {
      "properties": {
        "questions_asked": {
          "items": {
            "type": "string"
          },
          "title": "Questions Asked",
          "type": "array"
        },
        "answers_given": {
          "items": {
            "type": "string"
          },
          "title": "Answers Given",
          "type": "array"
        },
        "postings_fetched": {
          "default": 0,
          "title": "Postings Fetched",
          "type": "integer"
        },
        "postings_relevant": {
          "default": 0,
          "title": "Postings Relevant",
          "type": "integer"
        },
        "fetch_attempts": {
          "default": 0,
          "title": "Fetch Attempts",
          "type": "integer"
        },
        "assumptions": {
          "items": {
            "type": "string"
          },
          "title": "Assumptions",
          "type": "array"
        },
        "errors": {
          "items": {
            "type": "string"
          },
          "title": "Errors",
          "type": "array"
        },
        "timings_ms": {
          "additionalProperties": {
            "type": "integer"
          },
          "title": "Timings Ms",
          "type": "object"
        }
      },
      "title": "RunNotes",
      "type": "object"
    }
  },
  "properties": {
    "role": {
      "default": "",
      "description": "Filled in code; leave empty.",
      "title": "Role",
      "type": "string"
    },
    "location": {
      "default": "",
      "description": "Filled in code; leave empty.",
      "title": "Location",
      "type": "string"
    },
    "summary": {
      "description": "2-3 sentences on the market for this role and location, using only numbers from the facts.",
      "title": "Summary",
      "type": "string"
    },
    "insights": {
      "description": "3-5 insights, each citing the fact keys it uses.",
      "items": {
        "$ref": "#/$defs/Insight"
      },
      "title": "Insights",
      "type": "array"
    },
    "recommendations": {
      "$ref": "#/$defs/Recommendations"
    },
    "hiring_outlook": {
      "$ref": "#/$defs/Outlook"
    },
    "run_notes": {
      "$ref": "#/$defs/RunNotes",
      "description": "Filled in code; leave empty."
    }
  },
  "required": [
    "summary",
    "insights",
    "recommendations",
    "hiring_outlook"
  ],
  "title": "MarketBrief",
  "type": "object"
}
```
