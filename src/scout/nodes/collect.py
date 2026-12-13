"""collect_postings: code merges one fetch attempt into the kept postings.

1. Read the postings from this attempt's tool results (ToolMessage artifacts).
2. Coverage guarantee: search any planned title the model skipped.
3. Dedupe (Adzuna id, then title + company + location).
4. Title pre-filter: drop postings whose title is clearly another job.
5. Log the attempt (fetch_log + run notes), including the pay-disclosure counts.

`state["postings"]` only ever holds KEPT postings, so route_enough counts kept, not raw fetched.
"""

import asyncio
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, RemoveMessage, ToolMessage
from langgraph.graph.message import REMOVE_ALL_MESSAGES
from pydantic import ValidationError

from scout import tools
from scout.analysis import dedupe_postings, needs_broaden, pay_disclosure_counts, pay_note, title_matches
from scout.config import get_settings
from scout.log_utils import timed_node
from scout.state import AgentState, Posting


def to_postings(raw_postings: list[dict[str, Any]]) -> tuple[list[Posting], int]:
    """Validate tool output into Posting models; count (and skip) malformed ones."""
    postings: list[Posting] = []
    skipped = 0
    for raw in raw_postings:
        try:
            postings.append(Posting.model_validate(raw))
        except ValidationError:
            skipped += 1
    return postings, skipped


def tool_results(messages: list[BaseMessage]) -> tuple[list[dict[str, Any]], list[str]]:
    """Search results (artifacts) from ToolMessages, plus the error text of tool calls that failed."""
    results: list[dict[str, Any]] = []
    failures: list[str] = []
    for message in messages:
        if not isinstance(message, ToolMessage):
            continue
        if isinstance(message.artifact, dict) and "postings" in message.artifact:
            results.append(message.artifact)
        else:  # e.g. the model sent bad arguments; ToolNode turned the exception into a message
            failures.append(f"tool call failed: {str(message.content)[:200]}")
    return results, failures


def model_calls(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """The searches the model asked for, for the fetch log."""
    return [
        {"what": call["args"].get("what"), "pages": call["args"].get("pages", 1)}
        for message in messages if isinstance(message, AIMessage)
        for call in message.tool_calls
    ]


def titles_tried(fetch_log: list[dict[str, Any]], current: list[str]) -> list[str]:
    """Every title searched in earlier attempts plus this one, in order, without repeats."""
    seen: dict[str, str] = {}
    for title in [*(t for entry in fetch_log for t in entry["titles"]), *current]:
        seen.setdefault(title.lower(), title)
    return list(seen.values())


def quoted(items: list[str]) -> str:
    return ", ".join(f"'{item}'" for item in items)


@timed_node("collect_postings")
async def collect_postings(state: AgentState) -> dict[str, Any]:
    settings = get_settings()
    plan = state["plan"]
    attempt = state["fetch_attempt"]
    titles = state["search_titles"]
    results, failures = tool_results(state["messages"])
    notes: list[str] = []

    # Coverage guarantee: every planned title is searched, even if the model skipped it or failed.
    searched = {r["query"]["what"].lower() for r in results}
    skipped = [t for t in titles if t.lower() not in searched]
    if skipped and plan is not None:
        results += await asyncio.gather(*(
            tools.search_jobs_impl(t, plan.location, plan.country_code, plan.max_days_old, 1) for t in skipped
        ))
        notes.append(f"The model did not search {quoted(skipped)}; fetched by code")

    fetched, malformed = to_postings([p for r in results for p in r["postings"]])
    previous = state["postings"]
    merged = dedupe_postings([*previous, *fetched])
    filter_titles = titles_tried(state["fetch_log"], titles)
    kept = [p for p in merged if title_matches(p.title, filter_titles)]
    new_unique = len(merged) - len(previous)
    dropped = len(merged) - len(kept)

    unique_text = f"{new_unique} unique" if attempt == 1 else f"{new_unique} new unique"
    kept_text = f"{len(kept)} kept" if attempt == 1 else f"{len(kept)} kept in total"
    line = f"Attempt {attempt}: {len(titles)} title(s), {len(fetched)} fetched → {unique_text} → {kept_text}"
    if dropped:
        line += f" ({dropped} unrelated titles dropped)"

    assumptions: list[str] = []
    if needs_broaden(len(kept), attempt, settings.min_postings, settings.max_fetch_retries):
        line += f"; {len(kept)} kept < {settings.min_postings} needed, broadening"
    elif len(kept) < settings.min_postings:
        line += f"; {len(kept)} kept < {settings.min_postings} needed, no broadening left"
        assumptions.append(
            f"Only {len(kept)} relevant postings found (fewer than {settings.min_postings}); findings are less certain."
        )
    notes.insert(0, line)
    if malformed:
        notes.append(f"Skipped {malformed} malformed postings")
    notes.append(pay_note(pay_disclosure_counts(kept)))

    errors = [*(e for r in results for e in r["errors"]), *failures]
    entry = {
        "attempt": attempt,
        "titles": titles,
        "location": plan.location if plan else None,
        "country": plan.country_code if plan else None,
        "max_days_old": plan.max_days_old if plan else None,
        "model_calls": model_calls(state["messages"]),
        "fetched_by_code": skipped,
        "fetched": len(fetched),
        "new_unique": new_unique,
        "dropped_by_title": dropped,
        "kept": len(kept),
        "available": {r["query"]["what"]: r["total_available"] for r in results},
        "errors": errors,
    }
    return {
        "postings": kept,
        "fetch_log": [entry],
        "fetch_errors": [f"fetch: {e}" for e in errors],
        "assumptions": assumptions,
        "run_notes": notes,
        # The tool conversation has been read; clear it so the checkpoint and the next attempt stay small.
        "messages": [RemoveMessage(id=REMOVE_ALL_MESSAGES)],
    }
