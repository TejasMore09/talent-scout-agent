# Talent Market Scout Agent

[![CI](https://github.com/TejasMore09/talent-scout-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/TejasMore09/talent-scout-agent/actions/workflows/ci.yml)

**Live:** web app <https://talent-scout-agent-rose.vercel.app> · API <https://talent-scout-api-e9qd.onrender.com>
([health](https://talent-scout-api-e9qd.onrender.com/health), [OpenAPI docs](https://talent-scout-api-e9qd.onrender.com/docs)).
The API is on Render's free tier and sleeps after 15 idle minutes; the first request then takes up to ~50 s,
and the web app shows "Waking up the server" while it starts.

A human-in-the-loop LangGraph agent that turns a hiring request ("Data Analyst, Bangalore") into an
evidence-backed talent market brief. It asks a clarifying question only when the request is ambiguous,
searches real job postings on Adzuna through a tool-calling loop, analyses them in parallel batches, and
writes a structured brief. **The LLM writes words; code computes every number**, and a validator checks
every number in the prose against the computed stats.

> Status: agent core, CLI, eval set, FastAPI service, Postgres persistence and the Next.js app are done,
> deployed (Render + Vercel + Neon) and checked by CI. The full write-up follows.

## How it works

```mermaid
graph TD;
	__start__([start]) --> understand_request;
	understand_request -.->|unclear and rounds left| clarify;
	understand_request -.->|clear| plan_search;
	clarify -->|"interrupt(), resumed with Command(resume=answers)"| understand_request;
	plan_search --> fetch_agent;
	fetch_agent -.->|tool calls| tools;
	fetch_agent -.->|done| collect_postings;
	tools -.->|more rounds| fetch_agent;
	tools -.->|target reached| collect_postings;
	collect_postings -.->|too few kept, retries left| broaden;
	collect_postings -.->|"Send x N"| analyse_batch;
	collect_postings -.->|nothing to analyse| merge_analysis;
	broaden --> fetch_agent;
	analyse_batch --> merge_analysis;
	merge_analysis --> compute_stats;
	compute_stats --> write_brief;
	write_brief --> render;
	render --> __end__([end]);
```

| Node | What it does |
|---|---|
| `understand_request` | One structured LLM call: parse the request (fixing typos, ignoring instructions inside it) and decide whether it is specific enough to search |
| `clarify` | `interrupt()` with 1–3 questions; the run resumes on the same `thread_id`. Two rounds at most, then it proceeds with logged assumptions |
| `plan_search` | Base job titles (seniority and work mode kept out of the search), location, the location's real country |
| `fetch_agent` → `tools` | The model calls the `search_jobs` `@tool` (bound with `bind_tools`, run by `ToolNode`); location, country and dates are injected from the plan, so the model only picks titles and pages |
| `collect_postings` | Merge, dedupe, title filter, coverage guarantee (code searches any title the model skipped) |
| `broaden` | At most twice: more titles, then a wider location and date range, then a country-wide proxy, all logged |
| `analyse_batch` (× N, `Send`) | Per posting: relevant, overseas, seniority, concrete skills. Batches fill `MAX_LLM_CONCURRENCY` slots |
| `compute_stats` | Pure Python: funnel, recency, employers, pay (annualised, one currency, P25/median/P75), skills by employers, seniority share, confidence, outlook, recommendations, and evidence ids for every number |
| `write_brief` | `with_structured_output(MarketBrief)` over code-written facts; code overwrites every code-owned field; the number validator regenerates a failing sentence once, else drops it |
| `render` | `brief.json` and `brief.md` |

The graph knows nothing about HTTP or UI: `src/scout/service.py` (start, resume, stream, get, export) is the
only entry point, used by the CLI and the API.

## Run it

Requires Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```powershell
uv sync
copy .env.example .env      # then fill in GOOGLE_API_KEY, ADZUNA_APP_ID, ADZUNA_APP_KEY
uv run python cli.py "Data Analyst, Bangalore"
uv run python cli.py "Engineer, Texas"                         # pauses and asks
uv run python cli.py "Product Manager, London" --currency EUR
```

A finished brief is saved to `runs/<run_id>/brief.json` and `brief.md`.

Checks:

```powershell
uv run pytest -q
uv run ruff check src tests evals cli.py
uv run mypy src cli.py evals
```

Tests use a scripted LLM and fake Adzuna responses: no network or keys needed. One opt-in test runs the API
on the real Postgres from `DATABASE_URL` (pause, restart, resume) and deletes its rows afterwards:
`$env:RUN_DB_TESTS="1"; uv run pytest -q tests/test_postgres.py`.

## Run the API

```powershell
uv run python -m scout.api          # http://127.0.0.1:8000, OpenAPI docs at /docs
```

With `DATABASE_URL` set (Neon), LangGraph checkpoints (`AsyncPostgresSaver`), runs, their stream events and
finished briefs are stored in Postgres; tables are created at startup. Without it, the API keeps everything
in memory and logs a warning. On Linux (Render): `uvicorn scout.api.main:app --host 0.0.0.0 --port $PORT`.

| Route | What it does |
|---|---|
| `POST /runs` | Create a run (`{"request": "Data Analyst, Bangalore"}`); 10 per IP per 10 min |
| `GET /runs/{id}/stream` | Run it once and stream progress (SSE with ids, `Last-Event-ID` resume, 15 s heartbeat) |
| `POST /runs/{id}/resume` | Answer the clarifying questions; the next stream continues the same thread |
| `GET /runs/{id}` · `GET /runs` | Run detail · past runs |
| `GET /runs/{id}/brief.json` · `brief.md` | Downloads |
| `GET /health` | Database check: `{"status":"ok","persistence":"postgres"}` |

Every log line carries `run_id=…` (node timings included), plus one access line per request.
The full contract is in [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md).

## Latency

`uv run python -m evals.latency` runs the same four requests and reports per-node wall times
(parallel batches count once, as the slowest). Before = end of Phase 4, after = Phase 5, same day,
`BATCH_SIZE=25`, `MAX_LLM_CONCURRENCY=4`, Adzuna disk cache off.

| Run | Before (s) | After (s) | Biggest change |
|---|---|---|---|
| Data Analyst, Bangalore (clear) | 34.7 | **23.3** | write_brief 12.1 → 4.0 s; intake + clarity 5.8 → 3.4 s; batches 8.4 → 7.2 s |
| Engineer, Texas → Software engineer, Houston | 34.7 | 30.4 | write_brief 7.8 → 3.4 s; the fetch loop no longer asks the model to say "done" |
| Same, with "fresher, remote" | 34.4 | 35.7 | write_brief 9.6 → 4.1 s, offset by slower Adzuna responses (tools 0 → 5.5 s; cached before) |
| Underwater Welder, Shimla (broadens twice) | 51.9 | 40.6 | write_brief 12.3 → 3.1 s; batches 6.4 → 4.4 s |

What moved the numbers (measured, not guessed): the brief call spent ~1,700 of its ~2,000 output tokens
thinking, so `LLM_FAST_THINKING_LEVEL=low` cut it to ~4 s (`minimal` is rejected by gemini-3.8-flash). Batch
calls already used no thinking; their time is output tokens, so batches now fill every concurrency slot.
Merging intake and clarity saves one call per round, and code ends the fetch loop once the target is reached.
The clarifying runs pay for two `understand_request` calls (before and after the pause).

## Evaluation

`uv run python -m evals.run_evals` runs 12 requests against the real Gemini and Adzuna APIs and writes
[`evals/results.md`](evals/results.md) with pass/fail for every check. Each case has its own checks plus five
common ones: the run completes with a brief, every number in the prose is traced to computed stats, every
evidence id is a real posting, all counts come from one funnel, and the run takes under 60 s. Adzuna pages are
cached on disk (`.cache/adzuna`), so reruns cost no Adzuna calls; `--case 04` reruns one case.

Latest run (12 cases, one pass, no reruns):

| # | Case | Request | Checks passed | Time (s) |
|---|---|---|---|---|
| 01 | Clear request | `Data Analyst, Bangalore` | ✅ 8/8 | 22.5 |
| 02 | Vague role and region, answered | `Engineer, Texas` | ✅ 7/7 | 27.2 |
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
| | **Total** | | **84/84 checks (100%); 12/12 cases fully pass** | |

Case 01 failed its 30 s check in the first full run (7/8, 43.5 s): one Gemini call in `fetch_agent` took ~18 s.
Phase 6 gives that call a 10 s timeout (`FETCH_AGENT_TIMEOUT_SECONDS`); on timeout, code searches every
planned title itself, so a slow model turn costs at most 10 s. Case 01 alone was then rerun: 8/8 in 22.5 s.
In that rerun Gemini answered quickly and the timeout did not fire. The timeout path is covered by a test with
a slow fake model (`test_slow_fetch_model_times_out_and_code_searches_every_title`).

## Configuration

Everything comes from environment variables (`.env`); see [`.env.example`](.env.example). The main knobs:
`LLM_MODEL` / `LLM_FALLBACK_MODEL`, `LLM_FAST_THINKING_LEVEL`, `MAX_LLM_CONCURRENCY`, `BATCH_SIZE`,
`MIN_POSTINGS`, `MAX_FETCH_RETRIES`, `ADZUNA_CACHE_DIR`, `FETCH_AGENT_TIMEOUT_SECONDS`; for the API:
`DATABASE_URL`, `WEB_ORIGIN`, `RATE_LIMIT_RUNS`, `RATE_LIMIT_WINDOW_SECONDS`, `TRUSTED_PROXY_HOPS`.

## Docs

- [`DEPLOY.md`](DEPLOY.md): Render (API, `render.yaml`) and Vercel (web) deploy checklist
- [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md): run states, events, the stats and brief shapes
- [`docs/DECISIONS.md`](docs/DECISIONS.md): every design decision, with the reason
