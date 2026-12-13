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
