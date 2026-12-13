# Talent Market Scout Agent: Plan

> Target: submit by Mon 14 Dec, 8 PM IST. Source of truth: the Joveo PDF in `.private/`.

## 1. Design principle

**The LLM reads and writes words; code computes every number.**
- LLM: parse the request, decide if it's clear, ask questions, plan title variants, call the jobs tool, mark posting relevance, extract skills, write summary and insight wording.
- Code: dedupe, title pre-filter, counts, recency, top employers, salary normalisation, median + P25–P75, pay-disclosure share, skill counts, confidence tags, outlook signals, and a validator that checks every number in LLM prose against computed stats.

## 2. System architecture

```
Next.js (Vercel)  ──HTTPS/SSE──►  FastAPI (Render)  ──►  service.py  ──►  LangGraph graph
   new run, Q card,                 /runs, /resume,         start/resume/      nodes + tools
   progress, tabs                   /stream, /runs/{id}     stream/get/list        │
                                          │                                        ├─► Adzuna API (@tool, cached)
                                          └────────► Postgres (Neon) ◄─────────────┤
                                                     checkpoints (AsyncPostgresSaver)└─► Gemini (structured output)
                                                     runs table (history, briefs)
```

- The graph is UI-agnostic; `service.py` is the only entry point. CLI and API both use it.
- Postgres checkpointer: a paused run survives an API restart or redeploy, and any API instance can resume it.

## 3. Graph

```
START
  → intake                  (LLM structured: HiringRequest)
  → assess_clarity          (LLM structured: ClarityCheck, questions ≤ 3)
  ──[route_clarity]──► clarify (interrupt) ──► assess_clarity      (max 2 rounds, then proceed with logged assumptions)
                  └──► plan_search          (LLM structured: SearchPlan; country must be Adzuna-supported)
  → approve_plan            (OPTIONAL 2nd interrupt, config flag)
  → fetch_agent ⇄ tools     (LLM + bind_tools(search_jobs); ToolNode; page cap; concurrent page fetch inside the tool)
  → collect_postings        (code: normalise, dedupe, title pre-filter)
  ──[route_enough]──► broaden (fetch_attempt += 1; widen titles/location/date; log what changed) ──► fetch_agent   (max 2)
                 └──► fan_out_batches ──Send──► analyse_batch   (LLM: relevant: bool + skills per posting)
  → merge_analysis          (code: keep relevant, alias-merge skills, count once per posting)
  → compute_stats           (code: demand, pay, recency, employers, confidence, outlook signals)
  → write_brief             (LLM structured: MarketBrief from stats; validator re-generates a failing sentence once, then drops it)
  → render                  (code: JSON + Markdown, persisted to runs table)
END
```
Router functions are pure and unit-tested.

## 4. State

```python
class HiringRequest(BaseModel):
    raw_text: str; role: str | None; location: str | None
    seniority: str | None; work_mode: str | None; currency: str | None

class ClarityCheck(BaseModel):
    is_clear: bool
    questions: list[str] = Field(max_length=3)
    assumptions: list[str]

class SearchPlan(BaseModel):
    title_variants: list[str]; location: str; country_code: str
    max_days_old: int = 30; target_postings: int = 100

class Posting(BaseModel):
    id: str; title: str; company: str | None; location: str | None
    created: datetime | None; description: str
    salary_min: float | None; salary_max: float | None
    salary_is_predicted: bool; url: str

class AgentState(TypedDict):
    request: HiringRequest
    clarify_rounds: int
    qa_log: Annotated[list[dict], operator.add]
    assumptions: Annotated[list[str], operator.add]
    plan: SearchPlan | None
    messages: Annotated[list, add_messages]
    postings: list[Posting]
    fetch_attempt: int
    fetch_errors: Annotated[list[str], operator.add]
    batch_results: Annotated[list[dict], operator.add]   # from Send
    relevant_ids: list[str]
    skills: list[dict]
    stats: dict | None
    brief: MarketBrief | None
    timings: Annotated[list[dict], operator.add]
    run_notes: Annotated[list[str], operator.add]
```

## 5. Jobs tool (Adzuna)

- `@tool search_jobs(what, where, country, max_days_old, pages)`. Fetch pages concurrently with httpx async, 10 s timeout, backoff on 429/5xx, error dict on final failure (never raise).
- `GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}?app_id&app_key&what&where&max_days_old&results_per_page=50`
- Supported-country allowlist in config; unsupported → clear error + brief explains why.
- Never use Adzuna `/histogram` or `/history` (no off-the-shelf salary products).
- Descriptions are snippets → note as a limitation. `salary_is_predicted` → excluded from "disclosed".
- 1 h TTL cache keyed by (what, where, country, max_days_old, page, date).

## 6. Analysis (code)

| Dimension | Computation |
|---|---|
| Demand | relevant count; recency ≤7d/≤14d/≤30d; top 5 employers |
| Pay | disclosed only; midpoint; period detection (hourly ×2080, monthly ×12); local currency annualised; convert only if asked (dated FX table, logged); median, P25–P75; disclosure share |
| Skills | lowercase + alias map; count once per posting; top 10 with counts |

**Confidence:** High ≥ 30 postings (pay ≥ 20 disclosed) · Medium 10–29 (pay 8–19) · Low < 10 (pay < 8) or broadened twice.
**Outlook (demand-side heuristic):** signals = relevant count, share posted ≤7d, distinct employers, pay spread. Rule documented in README; LLM writes the one-line reason.

## 7. Brief schema

```python
class Insight(BaseModel): finding: str; confidence: Literal["High","Medium","Low"]; postings_behind: int
class Recommendations(BaseModel): job_title: str; salary_band: str; lead_skills: list[str]
class Outlook(BaseModel): rating: Literal["Favourable","Competitive","Hard to fill"]; reason: str
class RunNotes(BaseModel):
    questions_asked: list[str]; answers_given: list[str]; postings_fetched: int; postings_relevant: int
    fetch_attempts: int; assumptions: list[str]; errors: list[str]; timings_ms: dict[str, int]
class MarketBrief(BaseModel):
    role: str; location: str; summary: str; insights: list[Insight]
    recommendations: Recommendations; hiring_outlook: Outlook; run_notes: RunNotes
```
Run notes and confidence are filled/overwritten in code. Malformed output → retry once → fallback model.

## 8. API (details in docs/API_CONTRACT.md)

| Method | Path | Purpose |
|---|---|---|
| POST | /runs | start a run `{request, country?, currency?}` → `{run_id, status}` |
| GET | /runs/{id}/stream | SSE events: `progress`, `interrupt`, `brief`, `error`, `done` |
| POST | /runs/{id}/resume | answer clarifying questions `{answers}` |
| GET | /runs/{id} | run detail: status, brief, postings, stats, run notes |
| GET | /runs | past runs |
| GET | /health | liveness |

## 9. Frontend (web/)

Next.js App Router + TS + Tailwind + shadcn/ui + TanStack Query/Table + Recharts.
- `/` new run: input, settings, live progress timeline (SSE), question card on pause.
- `/runs/[id]`: tabs Brief · Evidence · Pay & Skills · Run notes · How it works; download JSON/MD.
- `/runs`: history.
- Loading/empty/error states, responsive, accessible.

## 10. Repo layout
See CLAUDE.md → Layout.

## 11. Priorities and cut order
Core first (Phases 1–6). Frontend runs in a parallel session from Phase 1's API contract.
**Cut order if late:** Store memory → plan-approval pause → deploy (run locally in the demo) → charts polish.
**Never cut:** interrupt + checkpointer, two conditional edges, @tool, Pydantic brief, number validator, two samples, README, write-up, Loom, working API + frontend locally.

## 12. Write-up (1 page)
Architecture (graph, state, service layer, why numbers in code) · HITL (where it pauses, Postgres checkpointer, Command(resume)) · Failure modes (snippets under-count skills, salary period heuristic, demand-side outlook, title filter misses odd titles, Adzuna country coverage) · What's next (Store memory, second jobs source, embedding-based relevance, eval set).
