"""Test doubles: a scripted LLM and a fake Adzuna search. No network, no API keys."""

from typing import Any

from pydantic import BaseModel

from scout.state import ClarityCheck, HiringRequest, SearchPlan


class ScriptedLLM:
    """Stands in for scout.llm.structured_call. Returns queued answers per schema."""

    def __init__(self, clarity: list[ClarityCheck], plan: SearchPlan, request: HiringRequest) -> None:
        self.clarity = list(clarity)   # one verdict per assess_clarity call; the last one repeats
        self.plan = plan
        self.request = request
        self.calls: list[str] = []

    async def __call__(self, schema: type[BaseModel], system: str, user: str) -> BaseModel | None:
        self.calls.append(schema.__name__)
        if schema is HiringRequest:
            return self.request
        if schema is ClarityCheck:
            return self.clarity.pop(0) if len(self.clarity) > 1 else self.clarity[0]
        if schema is SearchPlan:
            return self.plan
        return None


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


async def fake_search_jobs_impl(
    what: str, where: str, country: str, max_days_old: int = 30, pages: int = 1, **_: Any
) -> dict[str, Any]:
    return {
        "ok": True,
        "total_available": 120,
        "postings": [fake_posting(i) for i in range(3)],
        "pages_fetched": 1,
        "errors": [],
    }
