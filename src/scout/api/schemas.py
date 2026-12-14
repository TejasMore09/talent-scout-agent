"""Request and response bodies of the HTTP API (see docs/API_CONTRACT.md)."""

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from scout.service import RunRecord, RunStatus

MAX_REQUEST_CHARS = 500
MAX_ANSWER_CHARS = 300


class CreateRunIn(BaseModel):
    request: str = Field(max_length=MAX_REQUEST_CHARS,
                         description="The hiring request, e.g. 'Data Analyst, Bangalore'.")
    country: str | None = Field(default=None, pattern=r"^[A-Za-z]{2}$", description="Two-letter Adzuna country code.")
    currency: str | None = Field(default=None, pattern=r"^[A-Za-z]{3}$", description="ISO currency code for pay.")


class ResumeIn(BaseModel):
    answers: list[str] = Field(max_length=3, description="One answer per question, in order; '' means no answer.")

    def clipped(self) -> list[str]:
        return [a[:MAX_ANSWER_CHARS] for a in self.answers]


class RunOut(BaseModel):
    """A RunRecord as clients see it: no pending answers, no client key."""

    run_id: str
    request_text: str
    country: str | None
    currency: str | None
    status: RunStatus
    questions: list[str]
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
