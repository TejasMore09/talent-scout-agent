# Deploy checklist

Three pieces: **Neon** (Postgres), **Render** (the FastAPI API, from `render.yaml`) and **Vercel** (the Next.js
app in `web/`). All secret values are typed into the dashboards only; nothing secret is in the repo.

Order: Render first (with a temporary `WEB_ORIGIN`), then Vercel (it needs the Render URL), then set
`WEB_ORIGIN` on Render to the Vercel URL.

## 0. Before you start
- [ ] `main` is pushed to GitHub and the **CI** workflow is green (Render deploys only after checks pass).
- [ ] Neon: the project exists and you have its connection string (Neon console → your project →
      **Connect** → copy the connection string). Direct and pooled URLs both work (the API uses no
      prepared statements). The API creates its tables on first start.

## 1. Render (API)
1. [ ] <https://dashboard.render.com> → **New +** → **Blueprint**.
2. [ ] Connect GitHub if asked, then pick the repository **talent-scout-agent** → **Connect**.
3. [ ] Render reads `render.yaml` and shows one web service, **talent-scout-api** (Python, Singapore, Free).
       Give the Blueprint a name (e.g. `talent-scout`).
4. [ ] Fill in the five values it asks for:

   | Key | Value |
   |---|---|
   | `GOOGLE_API_KEY` | your Gemini API key |
   | `ADZUNA_APP_ID` | your Adzuna app id |
   | `ADZUNA_APP_KEY` | your Adzuna app key |
   | `DATABASE_URL` | the Neon connection string |
   | `WEB_ORIGIN` | temporarily `http://localhost:3000` (replaced in step 3 below) |

5. [ ] **Deploy Blueprint** (or **Apply**). Wait for the service to show **Live** (first build ~3–5 min).
6. [ ] Copy the service URL from the top of the service page, e.g. `https://talent-scout-api.onrender.com`.
7. [ ] Open `<render-url>/health` in a browser → `{"status":"ok","persistence":"postgres"}`.
       (The first request after 15 idle minutes can take ~50 s: the free plan sleeps.)

The non-secret settings (`BATCH_SIZE=25`, `MAX_LLM_CONCURRENCY`, rate limit, `TRUSTED_PROXY_HOPS=1`, model
names, …) come from `render.yaml`; you don't type them.

## 2. Vercel (web)
1. [ ] <https://vercel.com/new> (**Add New…** → **Project**) → **Import** the repository **talent-scout-agent**.
2. [ ] **Root Directory** → **Edit** → choose `web` → **Continue**. Framework Preset shows **Next.js**;
       leave the build and output settings at their defaults.
3. [ ] Open **Environment Variables** and add:

   | Key | Value |
   |---|---|
   | `NEXT_PUBLIC_API_URL` | the Render URL from step 1.6, no trailing slash |
   | `NEXT_PUBLIC_USE_MOCKS` | `false` |

4. [ ] **Deploy**. When it finishes, copy the production domain (Project → **Domains**,
       e.g. `https://talent-scout.vercel.app`).

`NEXT_PUBLIC_*` values are baked in at build time: if you change one later, redeploy
(Deployments → latest → **⋯** → **Redeploy**).

## 3. Point the API's CORS at Vercel
1. [ ] Render → **talent-scout-api** → **Environment** → edit `WEB_ORIGIN` → the Vercel production domain,
       exactly as the browser shows it: `https://…vercel.app`, no trailing slash, no path.
2. [ ] **Save, rebuild, and deploy** (or **Save changes**, then **Manual Deploy** → **Deploy latest commit**).
3. [ ] When it's **Live**, open the Vercel URL and start a run.

Only that one origin is allowed. Vercel **preview** deployments (`…-git-branch-….vercel.app`) are a different
origin, so their API calls are blocked by design.

## 4. Smoke test (send the two URLs to Claude, or run these yourself)
```powershell
curl.exe -s https://<render-url>/health
curl.exe -s -D - -o NUL -H "Origin: https://<vercel-domain>" https://<render-url>/health    # has access-control-allow-origin
curl.exe -s -D - -o NUL -H "Origin: https://evil.example" https://<render-url>/health      # has none
```
Then in the browser: a clear request ("Data Analyst, Bangalore") should show progress steps appearing one
by one (live SSE, not all at the end), then the brief, Evidence links and both downloads.

## Notes
- Free Render sleeps after 15 minutes without requests; the web app pings `/health` on load and shows
  "Waking up the server" until it answers.
- One instance only (`numInstances: 1`): each run executes inside the API process. Scaling out would need
  a shared runner (see `docs/DECISIONS.md`).
- New commits on `main` redeploy the API automatically once CI passes (`autoDeployTrigger: checksPass`);
  Vercel redeploys on every push.
- Render's edge (Cloudflare) drops the `X-Accel-Buffering: no` header the API sends, but it does not buffer
  `text/event-stream`: events reach the browser as they happen (checked on 14 Dec 2026, events spread over a
  ~29 s run). `Cache-Control: no-cache` passes through.
- Logs: Render → service → **Logs**. Every line carries `run_id=…`. Keys and the database URL are never logged.
