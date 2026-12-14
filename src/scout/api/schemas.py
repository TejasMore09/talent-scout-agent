"""Request and response bodies of the HTTP API (see docs/API_CONTRACT.md)."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints

from scout.service import RunRecord, RunStatus

MAX_REQUEST_CHARS = 500
MAX_ANSWER_CHARS = 300
MAX_PLAN_TITLES = 5


class CreateRunIn(BaseModel):
    request: str = Field(max_length=MAX_REQUEST_CHARS,
                         description="The hiring request, e.g. 'Data Analyst, Bangalore'.")
    country: str | None = Field(default=None, pattern=r"^[A-Za-z]{2}$", description="Two-letter Adzuna country code.")
    currency: str | None = Field(default=None, pattern=r"^[A-Za-z]{3}$", description="ISO currency code for pay.")
    review_plan: bool = Field(default=False, description="Pause after planning so the user can approve or edit "
                                                         "the search plan before fetching.")


class PlanDecisionIn(BaseModel):
    """The reply to a plan review: approve it, or edit its titles and/or location (cleaned again in code)."""

    action: Literal["approve", "edit"]
    titles: list[Annotated[str, StringConstraints(max_length=80)]] = Field(
        default_factory=list, max_length=MAX_PLAN_TITLES, description="Edited job titles (edit only), at most 5.")
    location: str | None = Field(default=None, max_length=100, description="Edited location (edit only).")


class ResumeIn(BaseModel):
    """Send `answers` to a clarifying pause, or `plan` to a plan review."""

    answers: list[str] | None = Field(default=None, max_length=3,
                                      description="One answer per question, in order; '' means no answer.")
    plan: PlanDecisionIn | None = Field(default=None, description="The decision on the search plan.")

    def clipped(self) -> list[str] | None:
        return None if self.answers is None else [a[:MAX_ANSWER_CHARS] for a in self.answers]

    def plan_decision(self) -> dict[str, Any] | None:
        return None if self.plan is None else self.plan.model_dump()


class RunOut(BaseModel):
    """A RunRecord as clients see it: no pending answers, no client key."""

    run_id: str
    request_text: str
    country: str | None
    currency: str | None
    review_plan: bool
    status: RunStatus
    questions: list[str]
    pending_plan: dict[str, Any] | None
    error: str | None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, record: RunRecord) -> "RunOut":
        return cls.model_validate(record.model_dump())


class RunsOut(BaseModel):
    runs: list[RunOut]


class HealthOut(BaseModel):
    status: str                       # "ok"
    persistence: str                  # "postgres" | "memory"


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorOut(BaseModel):
    error: ErrorDetail


def error_body(code: str, message: str) -> dict[str, Any]:
    return ErrorOut(error=ErrorDetail(code=code, message=message)).model_dump()
