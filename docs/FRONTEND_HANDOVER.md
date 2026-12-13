# Frontend hand-over (web/)

Status, 14 Dec 2026: the frontend is built against docs/API_CONTRACT.md and works fully in mock mode. Commits 223c561..821219d on main touch only web/. Nothing has been pushed.

## Switching to the real API (Phase 7)
- In web/.env.local, set `NEXT_PUBLIC_USE_MOCKS=false` and `NEXT_PUBLIC_API_URL=http://localhost:8000`, then restart `npm run dev`.
- The backend must allow `http://localhost:3000` in CORS (`WEB_ORIGIN`), including for the SSE GET.
- No component code changes: every component goes through `getClient()` (web/lib/api/client.ts).

## What the frontend assumes from the backend (worth checking in Phase 6)
1. **SSE event names**: each message uses `event: <type>` (progress | interrupt | brief | done | error), and `data:` holds the full RunEvent JSON. The client registers listeners per name (web/lib/api/stream.ts). Unnamed `message` events are ignored.
2. **The stream ends after interrupt/done/error**: the client closes its EventSource on those events. Without a terminal event, it shows "Connection lost" with a Reconnect button that reopens GET /stream.
3. **Duplicate stream opens**: React dev StrictMode mounts effects twice, so in dev GET /runs/{id}/stream may open, close at once, and open again. Make sure a second connect doesn't run the graph twice: guard on status, or treat an already-running thread as "continue from checkpoint".
4. **GET /stream on an awaiting_input run**: the client never does this (it shows run.questions from GET /runs/{id}), but returning the contract's `invalid_run_state` error event is handled.
5. **RunDetail.timings** is shown as the past steps of a paused or running run opened from history, and drives the "ran in this run" highlights in the graph diagram. Use the PLAN.md node names so the labels resolve. Unknown names still render as-is.
6. **Brief run_notes.fetch_attempts / postings_fetched / postings_relevant** are read in Run notes. If the brief is null, stats are used instead.
7. **Stats/SkillCount are provisional**: both live in web/lib/api/types.ts only. If the shapes change, edit that file and `npx tsc --noEmit` lists every use.

## Repo-level issue (outside web/, not changed by me)
- The root .gitignore has `runs/` (meant for local run output), which also ignores `web/app/runs/` (the Next.js route). I worked around it in web/.gitignore with `!/app/runs/`. A cleaner fix is to anchor the root rule as `/runs/`.

## Checks run
- `npm run lint`, `npx tsc --noEmit` and `npm run build` pass. The build shows / and /runs as static and /runs/[id] as partial prerender.
- In mock mode, browser runs covered: clear run → brief, all 5 tabs, sorting, filter, disclosed toggle, Markdown/JSON export; paused run → round 1 partial answer → round 2 → brief; paused run answered from /runs history; failing run → error; empty-request validation; 375 px mobile.
