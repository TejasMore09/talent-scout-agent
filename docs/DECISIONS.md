# Design decisions

One line per decision: date, decision, why. This feeds the write-up.

| Date | Decision | Why |
|---|---|---|
| 2026-12-13 | uv + `src/scout` package layout, Python ≥3.11 | Reproducible installs from `uv.lock`; the src layout stops tests importing files by accident. |
| 2026-12-13 | Gemini via `langchain-google-genai`, model name from `LLM_MODEL` in `.env` | Swap models without code changes; a fast Flash model keeps runs under ~60 s. |
| 2026-12-13 | `InMemorySaver` checkpointer, keyed by `thread_id` | The current LangGraph name for `MemorySaver`. Enough for a paused run to resume in the same process; no database server needed. |
| 2026-12-13 | Settings via pydantic-settings; API keys optional at load | One typed place for config. Tests and the graph run without keys; nodes that need a key report its absence in run notes instead of crashing. |
| 2026-12-13 | Code computes every number; the LLM only reads and writes words | Every number in the brief must trace back to real postings. |
| 2026-12-13 | `timed_node` decorator logs one line per node with its duration | Uniform timing for the latency budget without repeating code in every node. |
| 2026-12-13 | Pay and demand stats come only from individual postings; no Adzuna `/histogram` or `/history` endpoints | The assessment forbids using an off-the-shelf salary product as the core. |
| 2026-12-13 | Relevance: cheap title filter in code first, then the batch LLM marks relevance; drops logged at each step | Cheap, explainable filtering. The LLM judges only the ambiguous cases, and counts stay in code. |
| 2026-12-13 | Pay in the search country's local currency, annualised; convert only on explicit request using a dated FX table | One currency and period, as the brief requires, without an FX API dependency. |
| 2026-12-13 | Switch to a full stack: FastAPI + Postgres (Neon, `AsyncPostgresSaver`) + Next.js | Production-grade delivery: a paused run survives restarts, and the CSM-facing UI is a real web app. |
| 2026-12-13 | `env_ignore_empty=True` in settings; Adzuna country allowlist and cache TTL in config | `KEY=` in .env means "use the default". Config is the single source for the supported countries and cache lifetime. |
| 2026-12-14 | Async graph and nodes end to end | FastAPI and the concurrent Adzuna page fetch are async; one execution model for CLI, tests and API. |
| 2026-12-14 | State additions to PLAN §4: `clarity`, `errors`, `HiringRequest.country` | The router needs the latest clarity verdict; LLM/node failures need a home separate from `fetch_errors`; the API's country setting must reach the plan. |
| 2026-12-14 | `llm.structured_call` is the only path to structured LLM output; returns None instead of raising | One seam for test fakes and for Phase 4's retry/fallback model. Each node has a code fallback, so an LLM outage degrades the run instead of crashing it. |
| 2026-12-14 | Gemini `max_retries=2`, 30 s timeout (SDK default is 6 retries) | Keeps a clear request well under the 60 s latency budget even on a bad call. |
| 2026-12-14 | Third-party loggers at WARNING; only `scout.*` logs at LOG_LEVEL | httpx logs full request URLs at INFO, and Adzuna's carries `app_key`. Also keeps logs readable. |
| 2026-12-14 | Checkpointer passed into `build_graph`; serde allowlist for our Pydantic models | In-memory for CLI/tests, `AsyncPostgresSaver` for the API, with the same graph. The allowlist loads only known types from checkpoints. |
| 2026-12-14 | Clarify loops back to `assess_clarity`; clarity and plan prompts read `request` + `qa_log` | Answers refine the search without re-parsing the request. The parsed request stays as the user typed it. |
| 2026-12-14 | When proceeding unclear, the clarity assumptions are added to state AND to the plan prompt | Found live: the notes said "assume software engineer" while the search used "Engineer". The search must match what the brief says it assumed. |
| 2026-12-14 | Route to `clarify` only if there are questions to ask | "Unclear but nothing to ask" would pause on an empty question card. |
| 2026-12-14 | `service.py` drives the graph from `RunRecord.status`; execution is tied to the open stream | Stateless between HTTP calls (only the record and checkpoints are stored). A dropped stream stops at the last checkpoint and reopening continues it; background tasks can come in P6 if needed. |
| 2026-12-14 | `run_id` == LangGraph `thread_id` | One id for the user, the API and the checkpointer. |
