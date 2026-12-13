# Talent Market Scout: web

The Next.js frontend for the Talent Market Scout agent. You start a run, answer the agent's clarifying questions, watch its progress live, and read the brief with the postings behind it. It talks to the FastAPI backend through the contract in [`../docs/API_CONTRACT.md`](../docs/API_CONTRACT.md). A built-in mock mode lets it run with no backend at all.

## Run it

```bash
cd web
npm install
cp .env.example .env.local   # mock mode is on by default
npm run dev                  # http://localhost:3000
```

| Variable | Default | Meaning |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Base URL of the FastAPI backend |
| `NEXT_PUBLIC_USE_MOCKS` | `true` in `.env.example` | `true` = in-browser fixtures, `false` = the real API |

Both are public (inlined at build time), so restart `npm run dev` after changing them. To use the live API, set `NEXT_PUBLIC_USE_MOCKS=false`. The backend must allow this origin in CORS (`WEB_ORIGIN`, e.g. `http://localhost:3000`).

Checks: `npm run lint`, `npx tsc --noEmit`, `npm run build`.

## Mock mode

The mock client (`lib/mocks/`) follows the same lifecycle as the API (pending → running → awaiting_input / completed / failed) and emits timed SSE-like events. The request text picks the path:

| Request | What happens |
|---|---|
| A role and a city, e.g. `Data Analyst, Bangalore` | Runs straight through to a brief (~8 s) |
| A lone generic role or no location, e.g. `Engineer, Texas` | Pauses with 2 questions. A blank answer is asked once more, then becomes a stated assumption |
| A niche trade, e.g. `Underwater Welder, Kochi` | Too few postings: broadens twice, then uses country-wide postings as a proxy (limited data, confidence Low, "based on only N postings" pay note) |
| Contains `fail` | Fails while fetching, to show the error UI |

Postings are generated from the run id, so they are the same on every load. Stats (with their `evidence` posting ids), skills and the brief are computed from those postings with the backend's rules (confidence thresholds, outlook points and limited-data guard, pay periods and exclusions, FX), so every number agrees with the Evidence tab. Picking a currency other than the market's converts pay at a mock ECB rate. History lives in `localStorage` (key `scout-mock-runs-v2`) and is seeded with a completed, a clarified, a paused, a country-fallback, a currency-converted (GBP → EUR) and a failed run. Clear that key to reset it.

## Pages

- `/`: new run form → live progress timeline → question card when the agent pauses → redirect to the brief on `done`.
- `/runs/[id]`: header (role, location, outlook, status, downloads), a banner when country-wide postings stood in for the market, and tabs: **Brief** (summary, outlook with its basis and demand points, insights, recommendations), **Evidence** (sortable, filterable postings; disclosed vs estimated pay), **Pay & Skills** (pay figures, which salaries count, distribution, skills, employers, recency), **Run notes** (questions, assumptions, every fetch attempt, errors, timings), **How it works** (graph diagram). A paused or running run shows the live panel here, so it can be answered from history.
- Evidence links: a number with posting ids behind it (`stats.evidence`), such as a recency bucket, an employer count, a salary range or the median, is a button. It opens the Evidence tab filtered to those postings, with a "Filtered: N postings behind …" chip to clear.
- `/runs`: past runs with status.

## Code map

| Path | What it does |
|---|---|
| `lib/api/types.ts` | Every contract type in one file. `SkillCount` is provisional until Phase 4 |
| `lib/api/client.ts` | `ScoutClient` interface; `getClient()` picks the HTTP or mock client |
| `lib/api/http-client.ts` | `fetch` wrappers; non-2xx `{error:{code,message}}` → `ApiError` |
| `lib/api/stream.ts` | `EventSource` reader; closes on `interrupt`/`done`/`error` so it never auto-reconnects |
| `lib/hooks/use-run-stream.ts` | Reducer from SSE events to UI state (steps, questions, phase); `reconnect()` after resume |
| `lib/queries.ts` | TanStack Query hooks: `useRuns`, `useRun`, `useStartRun`, `useResumeRun` |
| `lib/mocks/` | Fixtures (seeded postings, stats computed from them), localStorage store, scripted mock client |
| `components/run/` | Form, live panel, timeline, question card, header, badges, runs list |
| `components/run/tabs/` | One file per run-detail tab |
| `components/run/evidence-link.tsx` | Evidence context and `EvidenceLink`: turns a stats number into a filter on the Evidence tab |
| `lib/brief-export.ts` | Brief → Markdown, file download |
| `lib/graph-nodes.ts` | Node names, kinds and descriptions for the diagram; unknown nodes fall back to their name |

## Notes

- Next.js 16 with Cache Components: `/runs/[id]` reads `params` inside `<Suspense>`, and the nav (which reads the URL) is in its own Suspense boundary.
- TanStack Table v9: features are opt-in through `tableFeatures()` (sorting and global filtering here).
- The UI never computes a market number itself. It shows what the API computed. The mock fixtures compute numbers only so that mock mode looks real.
