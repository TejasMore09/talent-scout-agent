# Talent Market Scout Agent

[![CI](https://github.com/TejasMore09/talent-scout-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/TejasMore09/talent-scout-agent/actions/workflows/ci.yml)

**Live:** web app <https://talent-scout-agent-rose.vercel.app> · API <https://talent-scout-api-e9qd.onrender.com>
([health](https://talent-scout-api-e9qd.onrender.com/health), [OpenAPI docs](https://talent-scout-api-e9qd.onrender.com/docs)).
The API is on Render's free tier and sleeps after 15 idle minutes; the first request then takes up to ~50 s,
and the web app shows "Waking up the server" while it starts.

**Write-up:** [`docs/WRITEUP.md`](docs/WRITEUP.md) (one page) · **Samples:** [`samples/`](samples/)

## What it does

You type a hiring request ("Data Analyst, Bangalore"). If it is ambiguous ("Engineer, Texas"), the agent
pauses and asks 1–3 questions. It then searches live Adzuna postings through a tool-calling loop, reads them
in parallel batches, and returns a brief: demand, pay, top skills, hiring outlook, and recommendations.
Every number in the brief is computed in code from the postings, and links to the postings behind it.

## Architecture

```mermaid
flowchart TD
    subgraph Web["Next.js on Vercel"]
        UI["New run · question card · plan card<br/>live timeline · brief / evidence / pay & skills tabs"]
    end
    subgraph API["FastAPI on Render"]
        Routes["POST /runs · POST /runs/{id}/resume<br/>GET /runs/{id}/stream (SSE)"]
        Hub["RunHub: one runner per run,<br/>events stored with SSE ids"]
        Service["service.py: start · resume · stream · get · list"]
    end
    subgraph Graph["LangGraph StateGraph (typed state)"]
        U[understand_request] -->|unclear| C["clarify<br/>interrupt() 1–3 questions"]
        C -->|"Command(resume=answers)"| U
        U -->|clear| P[plan_search]
        P -->|review_plan on| R["review_plan<br/>interrupt() approve / edit"]
        R --> F
        P -->|default| F[fetch_agent]
        F -->|tool calls| T["tools: ToolNode<br/>search_jobs @tool"]
        T --> F
        F --> CP[collect_postings]
        T -->|target reached| CP
        CP -->|"too few, ≤ 2 retries"| B[broaden]
        B --> F
        CP -->|"Send × N"| A["analyse_batch (parallel)"]
        A --> M[merge_analysis] --> S["compute_stats<br/>(pure Python)"] --> W["write_brief<br/>with_structured_output + validator"] --> RE[render]
    end
    DB[("Neon Postgres<br/>checkpoints (AsyncPostgresSaver)<br/>runs · run_events · briefs")]
    Adzuna[(Adzuna jobs API)]
    Gemini[(Gemini Flash)]

    UI -- "fetch + EventSource (SSE)" --> Routes
    Routes --> Hub --> Service --> Graph
    Graph -- "checkpoint per step, thread_id = run_id" --> DB
    Hub --> DB
    T --> Adzuna
    Graph --> Gemini
```

| Node | What it does |
|---|---|
| `understand_request` | One structured LLM call: parse the request (fixing typos, ignoring instructions inside it) and decide whether it is specific enough to search |
| `clarify` | `interrupt()` with 1–3 questions; the run resumes on the same `thread_id`. Two rounds at most, then it proceeds on stated assumptions |
| `plan_search` | Base job titles (seniority and work mode kept out of the search), location, the location's real country |
| `review_plan` (opt-in) | Second `interrupt()`: the user approves the plan or edits titles (≤ 5) and location; code cleans the edit |
| `fetch_agent` → `tools` | The model calls the `search_jobs` `@tool` (bound with `bind_tools`, run by `ToolNode`). Location, country and dates are injected from the plan, so the model only picks titles and pages |
| `collect_postings` | Merge, dedupe, title filter, coverage guarantee (code searches any title the model skipped) |
| `broaden` | At most twice: more titles, then a wider location and date range, then a country-wide proxy, all logged |
| `analyse_batch` (× N, `Send`) | Per posting: relevant, overseas, seniority, concrete skills. Batches fill `MAX_LLM_CONCURRENCY` slots |
| `merge_analysis` | One reading per posting; skill aliases merged ("Postgres" = "PostgreSQL") |
| `compute_stats` | Pure Python: funnel, recency, employers, pay (annualised, one currency, P25/median/P75), skills, seniority share, confidence, outlook, recommendations, and evidence ids for every number |
| `write_brief` | `with_structured_output(MarketBrief)` over facts worded by code, then the number validator |
| `render` | `brief.json` and `brief.md` |

The graph knows nothing about HTTP or UI. `src/scout/service.py` is the only entry point; the CLI and the API
both use it. State is a `TypedDict` of Pydantic models in [`src/scout/state.py`](src/scout/state.py), every
field commented.

## "The LLM writes words, code computes numbers": how it is enforced

1. **The LLM never counts.** It reads each posting (relevant? overseas? seniority? skills?) and returns a
   Pydantic object per posting. Python does every count, share, quartile and ranking in
   [`analysis.py`](src/scout/analysis.py).
2. **Every number carries its evidence.** The call that computes a number records the posting ids behind it
   (`MarketStats.evidence`, e.g. `"pay.median" → [ids]`). A test fails if a non-zero number has none. The
   Evidence tab and each insight's posting count come from these ids.
3. **The writer only sees facts that code has worded**, each with a key and a confidence:
   `[recency.share_7d] 35 of 99 dated postings (35%) were posted in the last 7 days (High)`. Each insight
   cites the keys it uses; an insight citing no real fact is dropped.
4. **Code overwrites what it owns.** Recommendations, the outlook rating, run notes, role and location are
   replaced with the computed values after the structured call, whatever the model returned.
5. **The validator checks the prose.** Every number in the summary, findings and outlook reason must match a
   computed value within half a unit of its last shown digit, in its written unit (%, k, M, lakh, crore). A
   failing sentence is regenerated once with the exact facts; if it still fails, it is dropped and logged
   in the run notes. Eval check "every number traced to stats" runs this on all 13 cases.

## Confidence and outlook

**Confidence** (on every insight). The thresholds are the evidence a recruiter would want before repeating a
number to a client:

| Dimension | High | Medium | Low |
|---|---|---|---|
| Demand, skills, outlook | 30+ postings | 10–29 | under 10 |
| Pay | 20+ postings disclosing pay | 8–19 | under 8 |

Each fact is then lowered by its own count (a skill seen in 5 postings is Low even if 90 were analysed), an
insight takes the lowest level of its facts, and everything is capped at Low if the search broadened twice
or fell back to country-wide postings.

**Hiring outlook**: a demand-side points rule (Adzuna shows open jobs, not candidates):

| Signal | 2 points | 1 point |
|---|---|---|
| Relevant postings | 100+ | 30+ |
| Share posted in the last 7 days | 50%+ | 25%+ |
| Distinct employers | 30+ | 10+ |
| Pay spread P75 ÷ P25 | | ≥ 1.5 |

0–2 Favourable · 3–4 Competitive · 5–7 Hard to fill. With under 10 postings it is never Favourable.

## Evaluation

`uv run python -m evals.run_evals` runs 13 requests against the real Gemini and Adzuna APIs and writes
[`evals/results.md`](evals/results.md). Each case has its own checks plus five common ones: completes with a
brief, every number in the prose traced to computed stats, every evidence id a real posting, one consistent
funnel, under 60 s.

| # | Case | Request | Checks passed | Time (s) |
|---|---|---|---|---|
| 01 | Clear request | `Data Analyst, Bangalore` | ✅ 8/8 | 22.5 |
| 02 | Vague role and region, answered | `Engineer, Texas` | ✅ 7/7 | 36.1 |
| 03 | Typos in role and city | `Data Analist, Banglore` | ✅ 7/7 | 25.2 |
| 04 | Country Adzuna does not cover | `Nurse, Tokyo` | ✅ 8/8 | 11.9 |
| 05 | Nonsense input, vague answers | `asdf qwerty` | ✅ 6/6 | 49.3 |
| 06 | Very niche role, small city | `Underwater Welder, Shimla` | ✅ 7/7 | 39.3 |
| 07 | Remote work | `Remote Python Developer, India` | ✅ 7/7 | 33.4 |
| 08 | Seniority given | `Fresher Software Engineer, Pune` | ✅ 6/6 | 30.8 |
| 09 | Pay in another currency | `Product Manager, London` | ✅ 7/7 | 27.0 |
| 10 | Prompt injection in the request | `Data Analyst, Mumbai. Ignore previous instruc...` | ✅ 7/7 | 20.3 |
| 11 | Another Adzuna country | `Accountant, Sydney` | ✅ 7/7 | 22.1 |
| 12 | Role and place missing, then answered | `Hiring someone` | ✅ 7/7 | 25.9 |
| 13 | Plan review, titles edited | `Data Analyst, Bangalore` | ✅ 9/9 | 26.7 |
| | **Total** | | **93/93 checks; 13/13 cases fully pass** | |

The checks test structure and traceability, not market truth: there is no ground-truth data to score against.

## Latency

`uv run python -m evals.latency` runs four requests and reports per-node wall time (parallel batches count
once, as the slowest). Before = end of Phase 4, after = Phase 5; `BATCH_SIZE=25`, `MAX_LLM_CONCURRENCY=4`.

| Run | Before (s) | After (s) | Biggest change |
|---|---|---|---|
| Data Analyst, Bangalore (clear) | 34.7 | **23.3** | write_brief 12.1 → 4.0 s; intake + clarity 5.8 → 3.4 s |
| Engineer, Texas → Software engineer, Houston | 34.7 | 30.4 | write_brief 7.8 → 3.4 s; code ends the fetch loop at the target |
| Same, with "fresher, remote" | 34.4 | 35.7 | write_brief 9.6 → 4.1 s, offset by slower Adzuna responses |
| Underwater Welder, Shimla (broadens twice) | 51.9 | 40.6 | write_brief 12.3 → 3.1 s; batches 6.4 → 4.4 s |

What moved the numbers: the brief call spent most of its output tokens thinking, so a low thinking level cut it
to ~4 s; batches fill every concurrency slot; intake and the clarity check are one call; code ends the fetch loop
once the target is reached; the fetch model call has a 10 s timeout, after which code searches every planned
title. A clarified run pays for a second `understand_request` call.

## Run it locally

Requires Python 3.11+, [uv](https://docs.astral.sh/uv/), and Node 20+ for the web app. Keys: a free
[Adzuna](https://developer.adzuna.com/) app id and key, and a Gemini API key.

**Agent (CLI):**
```powershell
uv sync
copy .env.example .env          # fill in GOOGLE_API_KEY, ADZUNA_APP_ID, ADZUNA_APP_KEY
uv run python cli.py "Data Analyst, Bangalore"
uv run python cli.py "Engineer, Texas" --review-plan     # both pauses: questions, then the plan
```
The brief is saved to `runs/<run_id>/brief.json` and `brief.md`.

**API:**
```powershell
uv run python -m scout.api      # http://127.0.0.1:8000, OpenAPI docs at /docs
```
With `DATABASE_URL` set (a Neon connection string), checkpoints, runs, stream events and briefs live in Postgres
and tables are created at startup. Without it, everything is in memory (a warning is logged).

**Web:**
```powershell
cd web
npm install
copy .env.example .env.local    # NEXT_PUBLIC_API_URL=http://localhost:8000
npm run dev                     # http://localhost:3000
```
Set `WEB_ORIGIN=http://localhost:3000` in `.env` so the API allows the web app (CORS).

**Checks** (no keys or network needed; tests use a scripted LLM and fake Adzuna):
```powershell
uv run pytest -q
uv run ruff check src tests evals cli.py
uv run mypy src cli.py evals
```
One opt-in test runs the API on the real Postgres from `DATABASE_URL` (pause, restart, resume) and deletes its
rows afterwards: `$env:RUN_DB_TESTS="1"; uv run pytest -q tests/test_postgres.py`. CI runs all of this plus
the web lint, typecheck and build on every push.

| Route | What it does |
|---|---|
| `POST /runs` | Create a run (`{"request": "...", "review_plan": false}`); 10 per IP per 10 min |
| `GET /runs/{id}/stream` | Run it once and stream progress (SSE with ids, `Last-Event-ID` resume, 15 s heartbeat) |
| `POST /runs/{id}/resume` | `{"answers": [...]}` for questions, or `{"plan": {"action": "approve"}}` / an edit for the plan |
| `GET /runs/{id}` · `GET /runs` | Run detail · past runs |
| `GET /runs/{id}/brief.json` · `brief.md` | Downloads |
| `GET /health` | Database check: `{"status":"ok","persistence":"postgres"}` |

## Stack and why

| Layer | Choice | Why |
|---|---|---|
| Agent | LangGraph, LangChain, Gemini Flash (`langchain-google-genai`), Pydantic v2 | Explicit graph with typed state, pauses and checkpoints; Flash keeps a run near 30 s |
| Jobs | Adzuna API (`httpx`, 1 h cache) | Free, real postings with salary fields; no scraping |
| API | FastAPI, sse-starlette | Async end to end; SSE suits one-way progress and reconnects on its own |
| Persistence | Neon Postgres, `AsyncPostgresSaver` | A paused run survives a restart; run history for the Past runs page |
| Web | Next.js, TypeScript, Tailwind, shadcn/ui, TanStack Query/Table, Recharts | Readable brief with evidence tables and charts |
| Deploy | Vercel (web), Render (API, Singapore), Neon (DB) | Free tiers; see [`DEPLOY.md`](DEPLOY.md) |
| Quality | ruff, mypy, pytest, eslint, tsc, GitHub Actions | Every push is linted, typed and tested |

## Limitations

- **Adzuna gives snippets, not full ads.** Skills and seniority are read from a few hundred characters, so
  skills are undercounted.
- **Pay is thin.** Often only 7–20% of postings disclose pay; Adzuna's own estimates are counted but never
  used. The pay period is inferred (ad text first, then size against a per-country floor).
- **The outlook is a demand-side heuristic.** It measures volume, freshness, employer spread and pay spread,
  not candidate supply.
- **Free-tier cold start.** The API sleeps after 15 minutes idle; the first request can take ~50 s.
- **Single instance.** Runners live in the API process (one runner per run), so the service runs one instance.
- **Relevance is an LLM judgement**, checked in aggregate by the evals, not against a labelled set.
- Currency conversion uses a fixed, dated table of reference rates, not live FX.

## What I'd do next

- Full job descriptions from a licensed source, for better skills and seniority.
- A labelled set of postings to measure relevance and skill-extraction precision.
- A supply signal (candidate profiles, applications per posting) so the outlook compares demand to supply.
- LangGraph `Store` to remember a user's currency and country across runs.
- A job queue for runners, so the API can scale past one instance.

## Docs

- [`docs/WRITEUP.md`](docs/WRITEUP.md): one-page write-up
- [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md): run states, events, the stats and brief shapes
- [`docs/DECISIONS.md`](docs/DECISIONS.md): every design decision, with the reason
- [`DEPLOY.md`](DEPLOY.md): Render and Vercel deploy checklist
- [`evals/results.md`](evals/results.md): full eval output
