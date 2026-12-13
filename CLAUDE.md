# CLAUDE.md: Talent Market Scout Agent

You are helping build a take-home assessment. The author must understand and explain every line live, so keep code simple, readable and well-named. Prefer clarity over cleverness.

## What we're building
A human-in-the-loop LangGraph agent: hiring request → (clarify if ambiguous) → search plan → fetch real job postings from Adzuna via a tool → analyse demand, pay and skills → structured market brief (JSON + Markdown).
Full design: `docs/PLAN.md`. Requirement checklist: `.private/ASSIGNMENT_SPEC.md` (read it; never copy it into committed files).

## Non-negotiable rules
1. **The LLM reads and writes words; code computes every number.** Counts, recency, top employers, salary normalisation, median/P25/P75, pay-disclosure share, skill counts and confidence tags are computed in Python from postings. The LLM never invents or calculates a number that appears in the brief.
2. Use these exact LangGraph/LangChain pieces (assessment requirements):
   - `StateGraph` with a typed state (TypedDict + Pydantic models)
   - `interrupt()` for the clarifying pause, resumed with `Command(resume=...)`
   - `MemorySaver` checkpointer + `thread_id` (imported as `InMemorySaver`, its current name; same class)
   - conditional edges for: clarify-or-skip, enough-postings-or-broaden (max 2 retries)
   - the jobs API exposed as a LangChain `@tool`, bound to the model with `bind_tools`, executed by `ToolNode`
   - the brief produced with `with_structured_output(MarketBrief)`, never parsed from free text
   - `Send` for parallel batch skill analysis
3. Before writing LangGraph/LangChain code, check current docs via the Context7 MCP (APIs change). Don't rely on memory for import paths.
4. Never crash on bad input or API failures: tools return error dicts, nodes record errors in state, the brief's run notes say what went wrong.
5. Secrets only in `.env` (loaded with python-dotenv / pydantic-settings). Never print or commit keys. Never commit anything from `.private/` or any PDF.
6. Model name and provider come from config (`LLM_MODEL` in .env), not hardcoded.

## Stack
Python 3.11+, uv, langgraph, langchain-core, langchain-google-genai (Gemini), httpx, pydantic v2, python-dotenv, pytest. Streamlit for the optional UI.

## Layout
```
src/scout/  state.py  tools.py  analysis.py  prompts.py  graph.py  nodes/  config.py
cli.py  app.py  tests/  samples/  docs/
```

## Working style
- Work in small steps. After each step: run it, show me the output, then propose a commit message.
- Pure functions in `analysis.py` get unit tests.
- Keep prompts in `prompts.py`, short and explicit, with the output schema doing the heavy lifting.
- When you make a design choice, add one line to `docs/DECISIONS.md` (date, decision, why). This feeds the write-up.
- Ask me before adding any dependency not listed above.
- Every phase starts by checking `.private/SCORECARD.md` and ends by updating it (done, proven, at risk). Prioritise by rubric weight. A working core beats unfinished extras.

## Quality bar
- **Code:** type hints everywhere, small single-purpose functions, structured logging (one line per node with duration), config only from `.env`, no bare excepts, unit tests for pure functions, errors surfaced in run notes and never swallowed.
- **UI (Streamlit, later phase):**
  - Sidebar: new run, past runs, settings (currency, country).
  - Tabs:
    - "Brief": summary, outlook badge, insights with confidence chips, recommendations.
    - "Evidence": sortable table of the actual postings (title, company, location, date, salary, link).
    - "Pay & Skills": salary distribution, top skills with counts.
    - "Run notes": questions, answers, fetch attempts, errors, assumptions, timings.
    - "How it works": graph diagram.
  - Live progress while the graph runs.
  - The clarifying pause appears as a clear question card with an answer box.
- **Latency:** a clear request finishes in under ~60 s.
  - Fetch Adzuna pages concurrently within the page cap.
  - Run skill batches in parallel via `Send`.
  - Use a fast Flash model and short prompts that send only the needed fields per posting.
  - Cache Adzuna responses per (query, location, country, day) for 1 hour.
  - Stream progress, and log per-node and total time.
- **Scope:** no separate frontend framework, auth or database server.
