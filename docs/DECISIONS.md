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
| 2026-12-14 | `search_jobs` takes `what` + `pages` from the model; the plan is injected with `InjectedState("plan")` | The model chooses titles and depth; it cannot change location, country or date range. Injected args are hidden from the tool schema. |
| 2026-12-14 | Tool returns `content_and_artifact`: a one-line summary for the model, postings as the artifact | Hundreds of postings never pass through the LLM: shorter prompts, faster turns, lower cost. |
| 2026-12-14 | `ToolNode` wrapped in a timed node (`run_tools`) | Same per-node timing and logging as every other step; state injection and concurrent calls verified to still work. |
| 2026-12-14 | Coverage guarantee: code searches any planned title the model skipped | Found live in P1 (Houston got 2 postings from one title). A lazy or failed model can never shrink the search. |
| 2026-12-14 | `MAX_TOOL_ROUNDS=3` per attempt; tool messages cleared after each attempt (`RemoveMessage(REMOVE_ALL_MESSAGES)` in `collect_postings`) | Bounds latency; keeps checkpoints and the next attempt's prompt small. |
| 2026-12-14 | Title filter: a posting needs ALL distinguishing words of at least one title variant; generic role nouns (engineer, analyst, manager…) don't count unless a variant has nothing else | "Shares any word" let Civil Engineer pass for Software Engineer. Known looseness: "Data Engineer" passes for "Data Analyst"; the P4 relevance step judges those. |
| 2026-12-14 | `state["postings"]` holds only kept postings; `route_enough` counts them | The broaden decision must reflect usable evidence, not raw fetched volume. |
| 2026-12-14 | Broaden order packed into 2 retries: (1) more titles, the role's head noun first; (2) wider location + 90 days | The PDF caps retries at 2. Found live: the LLM's suggestions were as niche as the original ("Subsea Welder"), so the head noun ("Welder") is always tried. |
| 2026-12-14 | Seniority / work mode never in search titles; stripped in code and kept as plan fields + an assumption | "Fresher remote software engineer" hides most of the market. Seniority becomes an analysis signal in P4; we never add it back to titles. |
| 2026-12-14 | Retry 2 is hybrid: wider region first; if still under `MIN_POSTINGS`, code also searches the whole country in the same retry, labelled "brief uses <country>-wide postings as a proxy", with `country_fallback=True` capping every insight's confidence at Low | Keeps the brief local when the region has data, avoids an empty brief when it doesn't (live: Welder = 0 in Himachal Pradesh, 105 in India), and stays within the 2-retry rule. `cap_confidence` is applied by Phase 4's confidence tagging. |
| 2026-12-14 | Pay note counts Adzuna estimates but never uses them | Recruiters should see how thin disclosed pay is; estimates are Adzuna's model, not employer data. |
