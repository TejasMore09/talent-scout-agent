# Talent Market Scout: web

The Next.js frontend for the Talent Market Scout agent. You start a run, answer the agent's clarifying questions, watch its progress live, and read the brief with the postings behind it. It talks to the FastAPI backend through the contract in [`../docs/API_CONTRACT.md`](../docs/API_CONTRACT.md). A built-in mock mode lets it run with no backend at all.

## Run it

```bash
cd web
npm install
cp .env.example .env.local   # calls the API at localhost:8000; set NEXT_PUBLIC_USE_MOCKS=true for fixtures
npm run dev                  # http://localhost:3000
```

| Variable | Default | Meaning |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Base URL of the FastAPI backend (production: the Render URL) |
| `NEXT_PUBLIC_USE_MOCKS` | `false` in `.env.example` | `false` = the real API, `true` = in-browser fixtures |

Both are public (inlined at build time), so restart `npm run dev` after changing them. The backend must allow this origin in CORS (`WEB_ORIGIN`, e.g. `http://localhost:3000`).

Against the real API:
- **Waking the server.** The API runs on Render's free tier and sleeps when idle. The new-run page pings `GET /health` on load; with no answer in 2 s it shows "Waking up the server", polls every 3 s and gives up after 90 s (with Retry). Pressing Scout meanwhile waits and sends the run once the server answers; a run whose POST finds no server waits the same way.
- **Stream.** Every SSE event has an id. A dropped connection is left to EventSource, which reconnects with `Last-Event-ID` (the server sends only later events); after 3 failed reconnects the panel shows "Connection lost" and Retry reopens `…/stream?last_event_id=<last id>`. A stream the server ends with no terminal event (204 or an HTTP error) is followed by `GET /runs/{id}`, and the page shows that state. A reloaded page reattaches without a cursor: the server replays the current execution, so the timeline shows only the steps before it from `GET /runs/{id}`.
- **Errors.** 429, 413 and 503 get plain messages; a 422 is shown next to its field (request ≤ 500 characters, answers ≤ 300, at most 3).

Checks: `npm run lint`, `npx tsc --noEmit`, `npm run build`.

## Mock mode

The mock client (`lib/mocks/`) follows the same lifecycle as the API (pending → running → awaiting_input / completed / failed) and emits timed SSE-like events. The request text picks the path:

| Request | What happens |
|---|---|
| A role and a city, e.g. `Data Analyst, Bangalore` | Runs straight through to a brief (~8 s) |
| A lone generic role or no location, e.g. `Engineer, Texas` | Pauses with 2 questions. A blank answer is asked once more, then becomes a stated assumption |
| A seniority word first, e.g. `Fresher Data Analyst, Pune` | Searches the base title only, then ends the brief with the code-written seniority insight ("30% of relevant postings … target junior-level candidates") |
| A niche trade, e.g. `Underwater Welder, Kochi` | Too few postings: broadens twice, then uses country-wide postings as a proxy (limited data, confidence Low, "based on only N postings" pay note). The batch analysis marks 3 postings as overseas (Dubai, Doha, Muscat) and 1 as not relevant |
| A city in Houston, e.g. `Software Engineer, Houston` (or answering `Houston` on the paused run) | One employer (Elastic) posts about a third of the relevant ads, all asking for Elasticsearch: the employer-concentration warning and code-written insight, and Elasticsearch ranked low by employers but high by postings |
| A city in a country Adzuna doesn't cover, e.g. `Nurse, Tokyo` | Completes with 0 postings and the `plan_search` "no job postings for country 'jp'" error: an empty state plus run notes, not an error page |
| Contains `fail` | Fails while fetching, to show the error UI |

Postings are generated from the run id, so they are the same on every load. Each one gets a batch-analysis reading (relevant / not relevant / overseas, seniority level, skills; now and then "read by code" when the model skipped it), split into balanced parallel batches of at most 25 (filling each wave of 4 LLM slots, at least 5 postings a batch). Vague or role-restating skill names ("Communication skills", "Software development") are dropped as the backend's skill filter does, and noted in run notes. Stats are computed from the relevant, non-overseas postings only, with the backend's rules: evidence posting ids, confidence thresholds, outlook points, max points and rating bands, the limited-data guard, pay periods, exclusions and `by_posting`, FX, the postings funnel (the one source for posting counts), top skills ranked by distinct employers, employer concentration (> 20%), the seniority share and the recommendation (normalised title, rounded P25–P75 band, lead skills). The brief's insights cite `evidence_keys`, with confidence and posting counts derived from them, and `brief_markdown` is rendered by a port of the backend's `render_markdown` (`lib/mocks/markdown.ts`). So every number agrees with the Evidence tab. Picking a currency other than the market's converts pay at a mock ECB rate. History lives in `localStorage` (key `scout-mock-runs-v4`) and is seeded with a completed run (with a validator note), a fresher run, a clarified run (Houston, with employer concentration), a paused, a country-fallback, a currency-converted (GBP → EUR), an unsupported-country (Tokyo) and a failed run. Clear that key to reset it.

## Pages

- `/`: new run form → live progress timeline → question card when the agent pauses → redirect to the brief on `done`.
- `/runs/[id]`: header (role, location, outlook, status, **Download JSON** / **Download Markdown** from `GET /runs/{id}/brief.json` and `/brief.md`, disabled until there is a brief), a banner when `summary.country_fallback` is set, and tabs:
  - **Brief**: summary, outlook with its basis, demand points (out of `max_points`) and `rating_bands`; insights with a confidence chip and a "N postings" link; the seniority insight marked "Computed in code"; recommendations (title "used in N postings", salary band, lead skills).
  - **Evidence**: sortable, filterable postings with Relevant / Not relevant / Overseas and level badges; a "Relevant only" (default) / "Excluded" / "All" filter; salary as posted plus the annual figure the stats used (`pay.by_posting`, with its period), sortable; "Disclosed, not used" for excluded salaries.
  - **Pay & Skills**: pay figures, which salaries count, distribution, top skills (`stats.skills`, count and share, each linking to its postings; "skills read from N postings"), employers, recency.
  - **Run notes**: questions, assumptions, every fetch attempt, relevant / overseas / not-relevant counts, the batch table, errors (validator notes shown quietly as "Number checks"), timings (parallel batches count once in the total).
  - **How it works**: the graph diagram.
  A paused or running run shows the live panel here, so it can be answered from history. The live timeline groups the parallel batches into one row ("Analysing batches 2/3").
- Evidence links: a number with posting ids behind it (`stats.evidence`), such as a recency bucket, an employer count, a salary range, a skill or an insight (the union of its `evidence_keys`), is a button. It opens the Evidence tab filtered to those postings, with a "Filtered: N postings behind …" chip to clear.
- `/runs`: past runs with status.

## Code map

| Path | What it does |
|---|---|
| `lib/api/types.ts` | Every contract type in one file (backend Phase 5) |
| `lib/api/client.ts` | `ScoutClient` interface; `getClient()` picks the HTTP or mock client |
| `lib/api/http-client.ts` | `fetch` wrappers for every endpoint, including `/health` |
| `lib/api/errors.ts` | Non-2xx `{error:{code,message}}` → `ApiError` with a friendly message and, for a 422, its field |
| `lib/api/limits.ts` | The API's input limits, shared by the inputs |
| `lib/api/stream.ts` | `EventSource` reader: closes on `interrupt`/`done`/`error`, lets the browser reconnect on a drop, gives up after 3 failures, reports a server-ended stream |
| `lib/hooks/use-run-stream.ts` | Reducer from SSE events to UI state (steps, questions, phase); tracks the last event id; `continueAfterAnswers()` and `retry()` |
| `lib/hooks/use-server-warmup.ts` | Pings `/health` until the free-tier API is awake; `whenReady(action)` defers a start |
| `lib/queries.ts` | TanStack Query hooks: `useRuns`, `useRun`, `useStartRun`, `useResumeRun`, `useDownloadBrief` |
| `lib/mocks/` | Fixtures (seeded postings and their analysis, batches, stats and brief computed from them), Markdown renderer, localStorage store, scripted mock client |
| `components/run/` | Form, live panel, timeline, question card, header, badges, runs list |
| `components/run/tabs/` | One file per run-detail tab |
| `components/run/evidence-link.tsx` | Evidence context and `EvidenceLink`: turns a stats number into a filter on the Evidence tab |
| `lib/brief-export.ts` | Saves a downloaded brief file; file name from the run |
| `lib/graph-nodes.ts` | Node names, kinds and descriptions for the diagram; `analyse_batch_N` timings map to `analyse_batch`; unknown nodes fall back to their name |

## Notes

- Next.js 16 with Cache Components: `/runs/[id]` reads `params` inside `<Suspense>`, and the nav (which reads the URL) is in its own Suspense boundary.
- TanStack Table v9: features are opt-in through `tableFeatures()` (sorting and global filtering here).
- The UI never computes a market number itself. It shows what the API computed. The mock fixtures compute numbers only so that mock mode looks real.
