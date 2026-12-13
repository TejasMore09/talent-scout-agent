# Talent Market Scout Agent: Build Plan

> Drop this into the repo as `docs/PLAN.md` (or paste it to Claude Code as context).
> **Do not commit the Joveo assessment PDF.** Repo must be public. Keys only in `.env`.
> Target: submit by Mon 14 Dec, 8 PM IST.

---

## 1. Design principle (same as Aether, and it's your interview story)

**The LLM reads and writes words; code computes every number.**

- LLM: understand the request, ask clarifying questions, plan title variants, call the jobs tool, extract skills from posting text, write the summary/insight wording.
- Code: dedupe, count postings, recency, top employers, salary normalisation, median + middle 50%, pay-disclosure share, skill counts, confidence tags, and the inputs to the outlook.
- Result: **every number in the brief traces to real postings** (20% of the score is exactly this).

---

## 2. Graph

```
START
  → intake                  (parse request → HiringRequest)
  → assess_clarity          (LLM structured output: is_clear, questions[1-3], assumptions)
  ──[route_clarity]──► clarify (interrupt) ──► assess_clarity   (max 2 rounds, then proceed with stated assumptions)
                  └──► plan_search          (LLM structured output: SearchPlan)
  → approve_plan            (OPTIONAL 2nd interrupt: approve/edit plan)   [good-to-have]
  → fetch_agent ⇄ tools     (LLM bound to search_jobs @tool; ToolNode executes; page cap)
  → collect_postings        (normalise + dedupe + relevance filter, in code)
  ──[route_enough]──► broaden (fetch_attempt += 1, widen titles/location/date) ──► fetch_agent   (max 2 retries)
                 └──► compute_stats        (code: demand, pay, recency, employers)
  → fan_out_batches ──Send──► analyse_batch (LLM: skills per posting, ≤ N postings per batch)   [parallel]
  → merge_skills            (code: alias map Postgres=PostgreSQL, count once per posting)
  → write_brief             (LLM structured output: MarketBrief; numbers passed in, not invented)
  → render                  (code: JSON + Markdown files)
END
```

**Two required routing decisions (conditional edges):**
1. `route_clarity`: `clarify` if `not is_clear and clarify_rounds < 2`, else `plan_search`.
2. `route_enough`: `broaden` if `len(relevant) < MIN_POSTINGS and fetch_attempt < 3`, else `compute_stats`.
   - If we leave with too few, write `"Only 7 postings found after 2 broadened searches"` into run notes and drop confidence.

---

## 3. State (TypedDict + Pydantic models). Be ready to explain every field.

```python
class HiringRequest(BaseModel):
    raw_text: str
    role: str | None
    location: str | None
    seniority: str | None        # junior/mid/senior
    work_mode: str | None        # remote/onsite/hybrid
    currency: str | None         # INR/USD/GBP

class ClarityCheck(BaseModel):    # LLM structured output
    is_clear: bool
    questions: list[str]          # 1-3, only if not clear
    assumptions: list[str]        # what we'll assume if user stays vague

class SearchPlan(BaseModel):      # LLM structured output
    title_variants: list[str]     # e.g. ["Data Analyst", "Business Analyst", "Analytics Analyst"]
    location: str
    country_code: str             # Adzuna: in, us, gb, ...
    max_days_old: int             # 30 by default
    target_postings: int          # e.g. 100

class Posting(BaseModel):
    id: str; title: str; company: str | None; location: str | None
    created: datetime | None; description: str
    salary_min: float | None; salary_max: float | None
    salary_is_predicted: bool     # Adzuna estimate → NOT counted as "disclosed"
    url: str

class AgentState(TypedDict):
    request: HiringRequest
    clarify_rounds: int
    qa_log: list[dict]                         # questions asked + answers given (run notes)
    assumptions: list[str]
    plan: SearchPlan | None
    messages: Annotated[list, add_messages]    # for the tool-calling fetch agent
    postings: list[Posting]                    # deduped
    fetch_attempt: int                         # 1 + up to 2 retries
    fetch_errors: list[str]                    # rate limits / timeouts, surfaced in run notes
    stats: dict | None                         # code-computed demand + pay numbers
    batch_skills: Annotated[list, operator.add]  # reducer: Send results merge here
    skills: list[dict] | None                  # merged, counted once per posting
    brief: MarketBrief | None
```

---

## 4. The jobs tool (Adzuna, free key at developer.adzuna.com)

```python
@tool
def search_jobs(what: str, where: str, country: str = "in",
                max_days_old: int = 30, page: int = 1) -> dict:
    """Search real job postings on Adzuna. Returns up to 50 postings per page."""
```
- Endpoint: `GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}?app_id&app_key&what&where&max_days_old&results_per_page=50`
- Wrap with: timeout (10 s), retry with backoff on 429/5xx (3 tries), and on final failure **return an error dict, don't raise**. The agent and run notes then say what failed.
- Return a compact list (id, title, company, location, created, salary_min/max, salary_is_predicted, description, redirect_url). Keeps tokens low.
- Notes to verify in Adzuna docs when building: the description is a **truncated snippet**, so skill counts come from snippets (state this as a limitation); `salary_is_predicted="1"` means an Adzuna estimate.
- Cap: e.g. max 6 pages per attempt, so a 300-posting role exercises batching without burning quota.

---

## 5. Analysis (code first)

| Dimension | How |
|---|---|
| Demand | count relevant postings; recency buckets (≤7d, ≤14d, ≤30d); top 5 employers by count |
| Pay | keep only disclosed (not predicted) salaries; midpoint = (min+max)/2; normalise period (hourly ×2080, monthly ×12, detect by magnitude + text "per hour"); convert to one currency; **median + P25–P75**; share disclosing pay |
| Skills | `Send` batches of ≤50 postings → LLM returns `{posting_id: [skills]}` → code lowercases + alias map (`postgres→postgresql`, `ms excel→excel`, `powerbi→power bi`) → count **once per posting** → top 10 with counts |

**Confidence thresholds (set in code, justify in write-up):**
- High: ≥ 30 postings behind the insight (for pay: ≥ 20 disclosed salaries)
- Medium: 10–29 (pay: 8–19)
- Low: < 10 (pay: < 8), or if the search had to be broadened twice

**Outlook (code computes signals, LLM writes the one-line reason):**
- Signals: postings per title variant, share posted in the last 7 days, number of distinct employers, pay spread.
- Example rule: many recent postings + many distinct employers → Competitive; very few postings for a specialised role → Hard to fill; steady volume + wide pay spread + mostly one employer → Favourable. Write the rule in the README and say it's a heuristic.

---

## 6. Brief schema (Pydantic, via `llm.with_structured_output(MarketBrief)`)

```python
class Insight(BaseModel):
    finding: str
    confidence: Literal["High","Medium","Low"]
    postings_behind: int
class Recommendations(BaseModel):
    job_title: str; salary_band: str; lead_skills: list[str]
class Outlook(BaseModel):
    rating: Literal["Favourable","Competitive","Hard to fill"]; reason: str
class RunNotes(BaseModel):
    questions_asked: list[str]; answers_given: list[str]
    postings_analysed: int; fetch_attempts: int; assumptions: list[str]; errors: list[str]
class MarketBrief(BaseModel):
    role: str; location: str; summary: str
    insights: list[Insight]; recommendations: Recommendations
    hiring_outlook: Outlook; run_notes: RunNotes
```
- Pass `stats` + `skills` into the prompt and instruct: "use only these numbers". Then **check in code** that each `postings_behind` ≤ the total and that confidence matches the thresholds (overwrite if not). Run notes are filled by code, not the LLM.
- Malformed output: retry once, then fall back to a second model (good-to-have).

---

## 7. Human-in-the-loop

```python
from langgraph.types import interrupt, Command
def clarify(state):
    answers = interrupt({"questions": state["...questions"]})   # pauses here
    return {"qa_log": [...], "clarify_rounds": state["clarify_rounds"] + 1, ...}

graph = builder.compile(checkpointer=MemorySaver())
cfg = {"configurable": {"thread_id": "run-1"}}
graph.invoke({"request": ...}, cfg)                  # stops at interrupt
graph.invoke(Command(resume="Software engineer, Austin only"), cfg)  # resumes same thread
```
- Vague answer ("any") → second round once, then proceed with explicit assumptions logged in run notes.

---

## 8. Repo layout

```
talent-scout-agent/
  src/scout/
    state.py        # models + AgentState
    tools.py        # search_jobs @tool + retry
    nodes/          # intake, clarity, plan, fetch, collect, broaden, stats, batch, merge, brief, render
    analysis.py     # pure functions: salary normalise, percentiles, skill aliases (unit-test these)
    graph.py        # builder, edges, compile(checkpointer)
    prompts.py
  app.py            # Streamlit UI (handles the interrupt)   [good-to-have]
  cli.py            # python cli.py "Data Analyst, Bangalore"
  samples/clear_data_analyst_bangalore/{brief.json, brief.md, questions.txt}
  samples/ambiguous_engineer_texas/{brief.json, brief.md, questions.txt}
  tests/            # analysis.py unit tests + graph routing tests with a fake LLM
  docs/WRITEUP.md   # 1 page
  README.md  .env.example  pyproject.toml
```

---

## 9. Timeline

See the phase table in README_FIRST.md / PROMPTS.md. Target: submit Mon 14 Dec by 8 PM IST.

**Cut order if short on time:** Store memory → deploy → plan-approval pause → Streamlit UI. Never cut: interrupt + checkpointer, two conditional edges, @tool, Pydantic brief, two samples, README, write-up, demo.

---

## 10. Write-up skeleton (1 page)

- **Architecture:** graph above; why numbers are computed in code; why Send for batches.
- **Human-in-the-loop:** where it pauses (clarity, optional plan approval), MemorySaver + thread_id, Command(resume).
- **Failure modes (be honest):** Adzuna descriptions are snippets so skills are under-counted; salary period detection is heuristic; predicted salaries excluded so disclosure share can look low; outlook is a heuristic, not a model; relevance filtering by title can miss oddly-titled jobs.
- **What's next:** LangGraph Store for preferences (currency), second jobs source, embeddings-based title relevance, caching repeat queries, eval set of 20 requests with expected outcomes.

---

## 11. Kickoff prompt for Claude Code (plan mode first)

> Read docs/PLAN.md. Build the Talent Market Scout Agent exactly as specified, using LangGraph (StateGraph, interrupt, Command, MemorySaver, Send, ToolNode), LangChain (@tool, bind_tools, with_structured_output) and Gemini via langchain-google-genai. Start with Day 1 only: state.py, tools.py (Adzuna with timeout + retry, returns error dicts), and a graph covering intake → assess_clarity → clarify (interrupt) → plan_search → one fetch, plus cli.py that handles the interrupt by prompting in the terminal. Rule: every number in the final brief must be computed in code from postings, never by the LLM. Small commits with clear messages. Show me the plan before writing code.
