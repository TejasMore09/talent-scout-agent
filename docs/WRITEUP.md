# Write-up: Talent Market Scout Agent

## Problem

A customer success manager gets "Data Analyst, Bangalore" from a client and has to say how many jobs are open,
what they pay, which skills to lead with, and how hard the role is to fill. Doing it by hand takes hours, and
the answer is rarely backed by evidence. My agent answers in about 30 seconds from live Adzuna postings, and
every number in its brief links to the postings behind it.

## Architecture: graph and state

One LangGraph `StateGraph` with 13 nodes (diagram in the README). I shaped it so that each decision the
assessment asks for is a visible conditional edge, not hidden inside a prompt:

- `route_clarity`: ask, or plan.
- `route_plan_review`: an optional approval of the plan.
- `route_tools` / `route_after_tools`: the tool loop. The model calls the Adzuna `@tool` via `bind_tools` +
  `ToolNode`.
- `route_enough`: broaden (at most twice), or fan out with `Send` to parallel analysis batches.

The state is a `TypedDict` of Pydantic models, every field commented. Append-only fields (`qa_log`,
`fetch_log`, `errors`, `batch_results`, `run_notes`) use `operator.add` reducers, so parallel batches and
repeated rounds never overwrite each other.

The rule I built everything around: **the LLM reads and writes words; code computes every number.**
- **The LLM** parses the request, plans titles, picks searches, and reads each posting (relevant, overseas,
  seniority, skills). It never counts.
- **Python** computes the counts, recency, employers, annualised pay quartiles, disclosure share, skills,
  confidence and outlook, each recorded with the posting ids behind it.
- **The brief** comes from `with_structured_output(MarketBrief)` over facts worded by code. Code then
  overwrites every field the LLM does not own. A validator checks each number in the prose against the
  computed values: a failing sentence is regenerated once, then dropped and logged.

The graph knows nothing about HTTP. `service.py` is the only entry point, shared by the CLI and a FastAPI
service. The API keeps checkpoints (`AsyncPostgresSaver`), runs and stream events in Neon Postgres, and
streams progress over SSE to a Next.js app.

## Human-in-the-loop

1. `understand_request` makes one structured LLM call that parses the request and judges whether it is
   specific enough.
2. If it isn't, `clarify` calls `interrupt()` with 1–3 questions. The checkpoint is saved, and the run waits
   as `awaiting_input`.
3. `Command(resume=answers)` on the same `thread_id` re-runs `clarify` from the top. `interrupt()` now
   returns the answers, which go into `qa_log` for the next clarity check.
4. After two vague rounds the agent stops asking. It proceeds on stated assumptions, which shape both the
   search and the run notes.

An opt-in second `interrupt()` after planning shows the titles, location, date window and target. The user
approves them, or edits the titles and location, and code validates the edit. Because checkpoints are in
Postgres, a paused run survives an API restart. Tests cover both pauses, in memory and on real Neon.

## Key decisions and trade-offs

- **Recall first.** If the model skips a planned title or its turn times out (10 s), code searches that
  title itself.
- **Two-stage relevance.** A strict title filter in code, then the batch LLM judges only what passed.
  Every drop is counted in one funnel.
- **One currency and period.** Pay is shown in local currency, annualised. The period comes from the ad
  text, or from its size against a per-country floor. Ranges that mix periods are excluded and counted.
- **The outlook is an explicit points rule** (volume, freshness, employer spread, pay spread). It is
  labelled demand-side, because Adzuna shows only open jobs.
- **Production plumbing over analysis depth.** I spent time on one runner per run, resumable SSE, rate
  limits and typed errors, so that someone other than me can use the app.

## Results

- **Evals:** 13 cases on the real APIs pass 93/93 checks. They cover a clear request, vague requests and
  answers, typos, an unsupported country, a niche role that broadens twice, prompt injection, another
  currency, and plan review.
- **Latency:** a clear request takes 22–27 s, a clarified one 30–36 s.
- **Tests:** 204 tests run offline with fakes.
- **Live:** the app is deployed, and CI is green.

## Failure modes (honest)

- **Snippets only.** Adzuna gives a few hundred characters per ad, so skills are undercounted. Top skills
  lean toward what ads mention first.
- **Thin pay.** Often only 5–20% of postings disclose pay. The Bangalore sample rests on 5 postings; the
  confidence tag says so, but the band is fragile. Period inference can misread an odd ad.
- **Demand, not supply.** "Hard to fill" means many fresh postings from many employers. It is not a count
  of candidates.
- **Relevance is an LLM judgement**, checked in aggregate by evals, not against labelled postings.
  Deduping by title + company + location can merge two genuine openings.
- **Prose varies between runs.** The validator guarantees the numbers, not the style; one sample run
  produced a clumsy summary sentence, and I reran it.
- **The evals test structure and traceability, not truth.** I have no ground-truth market data.
- **Free tier.** A cold start takes up to ~50 s, and the service runs a single instance.

## What's next

- Full job descriptions from a licensed source.
- A labelled posting set to measure relevance and skill precision.
- A supply signal, so the outlook compares demand with supply.
- LangGraph `Store` for a user's currency and country across runs.
- A job queue for runners, so the API can scale out.
