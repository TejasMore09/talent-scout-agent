"""Test doubles: a scripted LLM, a scripted tool-calling model and fake Adzuna searches.
No network, no API keys."""

import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from pydantic import BaseModel

from scout.state import (
    BatchAnalysis,
    BroadenTitles,
    ClarityCheck,
    HiringRequest,
    MarketBrief,
    PostingAnalysis,
    RequestUnderstanding,
    SearchPlan,
    SentenceFix,
    WiderLocation,
)

BatchFn = Callable[[str], BatchAnalysis | None]


def batch_ids(user: str) -> list[str]:
    """The posting ids in an analysis batch prompt ("[id] title | company | location" lines)."""
    return re.findall(r"^\[(.+?)\] ", user, flags=re.MULTILINE)


def analyse_all(user: str) -> BatchAnalysis:
    """Default batch answer: every posting relevant, in-country, mid level, asks for SQL and Python."""
    return BatchAnalysis(postings=[
        PostingAnalysis(id=pid, relevant=True, overseas=False, seniority_level="mid", skills=["SQL", "python"])
        for pid in batch_ids(user)
    ])


class ScriptedLLM:
    """Stands in for scout.llm.structured_call. Returns queued answers per schema."""

    def __init__(
        self,
        clarity: list[ClarityCheck],
        plan: SearchPlan,
        request: HiringRequest,
        broaden_titles: BroadenTitles | None = None,
        wider: WiderLocation | None = None,
        batch: BatchFn = analyse_all,
        brief: MarketBrief | None = None,
        fixes: list[str] | None = None,
    ) -> None:
        self.clarity = list(clarity)   # one verdict per understand_request call; the last one repeats
        self.plan = plan
        self.request = request
        self.broaden_titles = broaden_titles
        self.wider = wider
        self.batch = batch            # answers BatchAnalysis from the prompt (sees the posting ids)
        self.brief = brief            # None = the LLM gives no brief (code writes the template)
        self.fixes = list(fixes or [])  # SentenceFix answers, in order
        self.calls: list[str] = []
        self.prompts: dict[str, list[str]] = {}

    async def __call__(self, schema: type[BaseModel], system: str, user: str, fast: bool = False
                       ) -> BaseModel | None:
        self.calls.append(schema.__name__)
        self.prompts.setdefault(schema.__name__, []).append(user)
        if schema is BatchAnalysis:
            return self.batch(user)
        if schema is MarketBrief:
            return self.brief
        if schema is SentenceFix:
            return SentenceFix(sentence=self.fixes.pop(0)) if self.fixes else None
        answers: dict[type[BaseModel], BaseModel | None] = {
            HiringRequest: self.request,
            SearchPlan: self.plan,
            BroadenTitles: self.broaden_titles,
            WiderLocation: self.wider,
        }
        if schema is RequestUnderstanding:
            clarity = self.clarity.pop(0) if len(self.clarity) > 1 else self.clarity[0]
            return RequestUnderstanding(request=self.request, clarity=clarity)
        return answers.get(schema)


ToolCallFn = Callable[[str, Sequence[BaseMessage], Sequence[Any]], Awaitable[AIMessage | None]]


def briefed_titles(messages: Sequence[BaseMessage]) -> list[str]:
    """The titles listed in the fetch agent's opening message ("- Title" lines)."""
    opening = next(m for m in messages if isinstance(m, HumanMessage))
    return re.findall(r"^- (.+)$", str(opening.content), flags=re.MULTILINE)


def scripted_tool_llm(
    skip: Sequence[str] = (), more_pages: dict[str, int] | None = None
) -> ToolCallFn:
    """Stands in for scout.llm.tool_call.

    Round 1: search every briefed title (except `skip`) with pages=1.
    Round 2: if `more_pages` is given, search those titles again with that many pages.
    Then reply "done" (no tool calls).
    """

    async def tool_call(system: str, messages: Sequence[BaseMessage], tools: Sequence[Any]) -> AIMessage:
        rounds_done = sum(1 for m in messages if isinstance(m, AIMessage) and m.tool_calls)
        if rounds_done == 0:
            wanted = [(t, 1) for t in briefed_titles(messages) if t not in skip]
        elif rounds_done == 1 and more_pages:
            wanted = list(more_pages.items())
        else:
            return AIMessage(content="done")
        calls = [
            {"name": "search_jobs", "args": {"what": what, "pages": pages}, "id": f"call-{rounds_done}-{i}",
             "type": "tool_call"}
            for i, (what, pages) in enumerate(wanted)
        ]
        return AIMessage(content="", tool_calls=calls)

    return tool_call


def fake_posting(index: int, **overrides: Any) -> dict[str, Any]:
    posting = {
        "id": f"job-{index}",
        "title": "Data Analyst",
        "company": f"Company {index}",
        "location": "Bangalore",
        "created": "2026-12-10T09:00:00Z",
        "description": "SQL, Python, Power BI",
        "salary_min": 600000.0,
        "salary_max": 900000.0,
        "salary_is_predicted": False,
        "contract_time": "full_time",
        "url": f"https://www.adzuna.in/jobs/land/ad/{index}",
    }
    posting.update(overrides)
    return posting


SearchFn = Callable[..., Awaitable[dict[str, Any]]]


def fake_search(per_page: int = 25, total_available: int = 500, title_for: Callable[[str, int], str] | None = None,
                calls: list[dict[str, Any]] | None = None) -> SearchFn:
    """A fake search_jobs_impl: `per_page` distinct postings per page, titled like the query.

    `title_for(what, index)` overrides the posting title (e.g. to inject unrelated titles).
    Every call is appended to `calls` so tests can check what was searched.
    """

    async def search(what: str, where: str, country: str, max_days_old: int = 30, pages: int = 1,
                     **_: Any) -> dict[str, Any]:
        query = {"what": what, "where": where, "country": country, "max_days_old": max_days_old, "pages": pages}
        if calls is not None:
            calls.append(query)
        slug = re.sub(r"\W+", "-", f"{what}-{where}-{max_days_old}".lower())
        postings = [
            fake_posting(
                i, id=f"{slug}-{i}", title=title_for(what, i) if title_for else what,
                company=f"{what} Co {i}", location=where or "Anywhere",
                salary_is_predicted=i % 3 == 1, salary_min=None if i % 3 == 2 else 500000.0,
                salary_max=None if i % 3 == 2 else 800000.0,
            )
            for i in range(per_page * pages)
        ]
        return {"ok": True, "total_available": total_available, "postings": postings,
                "pages_fetched": pages, "errors": [], "query": query}

    return search
