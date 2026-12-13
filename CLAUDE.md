# CLAUDE.md: Talent Market Scout Agent

You are helping build a take-home assessment for Joveo. The author must run it live and explain every line, so keep code clear, typed and well-named. Production quality throughout, not demo quality.

## What we're building
A production-grade, human-in-the-loop talent market agent with a full stack:
- **Agent:** LangGraph graph that turns a hiring request into an evidence-backed market brief (clarify if ambiguous → plan → fetch real postings from Adzuna via a tool → analyse demand, pay, skills → structured brief).
- **Backend:** FastAPI service exposing runs, the clarifying pause/resume, and live progress over SSE.
- **Persistence:** Postgres (Neon) for LangGraph checkpoints and run history.
- **Frontend:** Next.js app where a user starts a run, answers clarifying questions, watches progress live, and reads/navigates the brief and its evidence.

Full design: `docs/PLAN.md`. API contract: `docs/API_CONTRACT.md` (created in Phase 1). Requirement checklist: `.private/ASSIGNMENT_SPEC.md`. Scoring map: `.private/SCORECARD.md`. The Joveo PDF in `.private/` is the source of truth. Never copy anything from `.private/` into committed files, never commit the PDF.

## Non-negotiable rules
1. **The LLM reads and writes words; code computes every number.** Counts, recency, top employers, salary normalisation, median/P25/P75, pay-disclosure share, skill counts and confidence tags are computed in Python from postings. A validator checks every number in LLM prose against computed stats.
2. Assessment-required LangGraph/LangChain pieces:
   - `StateGraph` with a typed state (TypedDict + Pydantic models), every field commented
   - `interrupt()` for the clarifying pause, resumed with `Command(resume=...)`
   - a checkpointer + `thread_id` (`AsyncPostgresSaver` in the API, `InMemorySaver` in tests/CLI; `MemorySaver` in the PDF is the same class as `InMemorySaver`)
   - conditional edges: clarify-or-skip, enough-postings-or-broaden (max 2 retries)
   - the jobs API as a LangChain `@tool`, bound with `bind_tools`, executed by `ToolNode`
   - the brief via `with_structured_output(MarketBrief)`, never parsed from free text
   - `Send` for parallel batch analysis
3. The graph knows nothing about HTTP or UI. `src/scout/service.py` (start_run, resume_run, stream_run, get_run, list_runs) is the only entry point; CLI and API both use it.
4. Check current docs via Context7 before writing LangGraph, LangChain, FastAPI, Next.js or shadcn code. Don't rely on memory for imports.
5. Never crash on bad input or API failures: tools return error dicts, nodes record errors in state, the brief's run notes say what went wrong, the API returns typed errors, the UI shows them clearly.
6. Secrets only in `.env` (backend) and `web/.env.local` (frontend, public vars only). Never print or commit keys. Model names come from config.

## Stack
| Layer | Choice |
|---|---|
| Agent | Python 3.11+, uv, langgraph, langchain-core, langchain-google-genai (Gemini), pydantic v2, httpx |
| Backend | FastAPI (async), uvicorn, SSE (sse-starlette or StreamingResponse), pydantic-settings |
| Persistence | Postgres on Neon; langgraph-checkpoint-postgres (`AsyncPostgresSaver`, psycopg 3 + pool); `runs` table for history; migrations as plain SQL run at startup or a small migrate script |
| Cache | in-process TTL cache for Adzuna responses (1 h, keyed by query/location/country/day) |
| Frontend | Next.js (App Router) + TypeScript + Tailwind + shadcn/ui, TanStack Query, TanStack Table, Recharts, EventSource for SSE |
| Deploy | Vercel (web), Render (API, Docker or native Python), Neon (DB) |
| Quality | ruff, mypy, pytest; web: eslint, tsc, build; GitHub Actions CI |

## Layout
```
src/scout/
  config.py  log_utils.py  state.py  tools.py  analysis.py  prompts.py  graph.py
  nodes/          # one file per node
  service.py      # start/resume/stream/get/list; the only entry point to the graph
  api/            # FastAPI app: main.py, routes.py, schemas.py, db.py
cli.py
tests/
web/              # Next.js frontend
samples/          # two sample runs (committed)
docs/             # PLAN, API_CONTRACT, DECISIONS, WRITEUP
```

## Working style
- Every phase starts by checking `.private/SCORECARD.md` and ends by updating it (done, proven, at risk). Prioritise by rubric weight. A working agent core beats unfinished extras.
- Work in small steps. After each step: run it, show the output, propose a commit message (conventional commits: feat/fix/test/docs/chore).
- Pure functions in `analysis.py` get unit tests. Routers get tests with a fake LLM.
- Prompts live in `prompts.py`, short and explicit; `Field(description=...)` on schemas does the heavy lifting.
- Record each design choice in `docs/DECISIONS.md` (date, decision, why).
- Ask before adding a dependency not listed in Stack.

## Quality bar
- **Code:** type hints everywhere; small single-purpose functions; structured logging (one line per node with duration); config only from env; no bare `except`; errors surfaced in run notes and API responses, never swallowed.
- **API:** typed request/response models; consistent error shape `{error: {code, message}}`; CORS limited to the web origin; health endpoint; OpenAPI docs.
- **Frontend (easy to read and navigate):**
  - New run page: request input, optional settings (country, currency), live progress timeline from SSE ("Planning search… Fetching page 2/6… Analysing batch 3/5…").
  - Clarifying pause: a clear question card with answer inputs; submitting resumes the same run.
  - Run detail with tabs: **Brief** (summary, outlook badge, insights with confidence chips and posting counts, recommendations) · **Evidence** (sortable, filterable table of the actual postings: title, company, location, date, salary, link) · **Pay & Skills** (salary distribution, top skills with counts) · **Run notes** (questions, answers, fetch attempts, errors, assumptions, timings) · **How it works** (graph diagram).
  - Past runs list. Download brief as JSON/Markdown. Loading, empty and error states everywhere. Responsive. Accessible (labels, focus, contrast).
- **Latency:** a clear request finishes in under ~60 s. Concurrent Adzuna page fetches within the cap, parallel `Send` batches with `MAX_LLM_CONCURRENCY`, fast Flash model, short prompts with only needed fields, 1 h Adzuna cache, streamed progress, per-node and total timings logged and shown.
