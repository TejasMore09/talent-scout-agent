# Talent Market Scout Agent: write-up

A CSM types "Data Analyst, Bangalore" and gets a market brief in about 30 seconds from live Adzuna postings,
every number linked to its postings. 13 eval cases on the real APIs pass 93/93 checks.

## Architecture

One LangGraph `StateGraph` with 13 nodes. I made every decision the assignment asks for a conditional edge,
not a prompt: `route_clarity` asks or plans; `route_plan_review` is the optional plan approval; `route_tools`
runs the Adzuna `@tool` loop (`bind_tools` + `ToolNode`); `route_enough` broadens at most twice, or fans out
one `Send` per analysis batch.
The state is a `TypedDict` of Pydantic models, every field commented. Append-only fields use `operator.add`
reducers, so parallel batches never clash.

The rule behind it all: **the LLM reads and writes words, and code computes every number.** The LLM parses the
request, plans titles, picks searches, and reads each posting (relevant, overseas, seniority, skills). Python
computes counts, recency, employers, annualised pay quartiles, skills, confidence and the outlook, and records
the posting ids behind each number. The brief comes from `with_structured_output(MarketBrief)` over facts that
code has already worded. A validator checks every number in the prose: a failing sentence is regenerated
once, then dropped. `service.py` is the only entry point, used by the CLI and by a FastAPI service that streams
progress over SSE to a Next.js app.

## Human-in-the-loop

If `understand_request` judges the request unclear, `clarify` calls `interrupt()` with 1–3 questions and the
checkpoint is saved (`AsyncPostgresSaver` on Neon). `Command(resume=answers)` on the same `thread_id` re-runs
`clarify`; `interrupt()` now returns the answers, which go into `qa_log` for the next clarity check. After two
vague rounds the agent proceeds on stated assumptions.

With `review_plan` on, a second `interrupt()` after planning lets the user approve the plan or edit its titles
and location. Code validates the edit. A paused run survives an API restart; tests cover both pauses in memory
and on Neon.

## Failure modes

- **Adzuna gives snippets, not full ads**, so skills are undercounted.
- **Pay is thin.** 9% and 15% of postings disclose pay in the two samples; the period is inferred.
- **The outlook measures demand, not candidate supply.**
- **Relevance is an LLM judgement**, not checked against labelled postings. Dedupe can merge two real openings.
- **The validator guarantees the numbers, not the style**, and the evals check traceability, not truth.
- **Free-tier hosting** means a ~50 s cold start and a single instance.

## What's next

- Full job descriptions from a licensed source.
- A labelled posting set to measure relevance and skill precision.
- A supply signal, so the outlook can compare demand with supply.
- LangGraph `Store`, to remember a user's currency across runs.
- A job queue, so the API can scale past one instance.
