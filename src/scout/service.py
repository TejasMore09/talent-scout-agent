"""The service layer: the only entry point to the graph. The CLI and the API both use it.

A run's life:   pending -> running -> awaiting_input -> pending -> running -> completed | failed
                start_run   stream_run  (interrupt)    resume_run  stream_run

`stream_run` decides what to feed the graph from the run's status, so nothing but the
RunRecord and the checkpointer needs to be stored between HTTP requests:
- pending, no answers  -> the initial state (a fresh run)
- pending, with answers -> Command(resume=answers) (the clarifying answers, or the plan decision)
- running              -> None: continue from the last checkpoint (the stream had dropped)
"""

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from langchain_core.runnables import RunnableConfig
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Command
from pydantic import BaseModel, Field
from pydantic_core import to_jsonable_python

from scout.config import get_settings
from scout.nodes.brief import searched_location
from scout.nodes.render import brief_document
from scout.state import initial_state

RunStatus = Literal["pending", "running", "awaiting_input", "completed", "failed"]
EventType = Literal["progress", "interrupt", "brief", "error", "done"]

# What each node's completion means, for the live progress timeline.
PROGRESS_LABELS: dict[str, str] = {
    "understand_request": "Request understood",
    "clarify": "Answers recorded",
    "plan_search": "Search planned",
    "review_plan": "Search plan reviewed",
    "fetch_agent": "Choosing searches",
    "tools": "Postings fetched",
    "collect_postings": "Postings merged",
    "broaden": "Search broadened",
    "analyse_batch": "Batch analysed",
    "merge_analysis": "Analysis merged",
    "compute_stats": "Market numbers computed",
    "write_brief": "Brief written",
    "render": "Brief rendered",
}


def _now() -> datetime:
    return datetime.now(UTC)


class RunRecord(BaseModel):
    """What we store about a run outside the graph (history list, status, pending answers)."""

    run_id: str
    request_text: str
    country: str | None = None
    currency: str | None = None
    review_plan: bool = False                            # opt-in: pause after planning for approval/edits
    status: RunStatus = "pending"
    questions: list[str] = Field(default_factory=list)  # open questions while awaiting_input
    pending_plan: dict[str, Any] | None = None           # the plan awaiting review while awaiting_input
    pending_answers: list[str] | dict[str, Any] | None = None  # answers / plan decision to feed the graph
    error: str | None = None
    client_key: str | None = None                        # hashed client IP, for the rate limit (never shown)
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class RunEvent(BaseModel):
    """One item of a run's live stream (sent to the web app as an SSE event)."""

    type: EventType
    run_id: str
    data: dict[str, Any] = Field(default_factory=dict)
    ts: datetime = Field(default_factory=_now)


class RunDetail(BaseModel):
    """A run's record plus the graph's current state (JSON-ready)."""

    run: RunRecord
    summary: dict[str, Any]          # run_summary: role, location, postings, fetch_attempts, country_fallback, ...
    state: dict[str, Any]


class ServiceError(Exception):
    """A typed error the API turns into {"error": {"code", "message"}}."""

    code = "service_error"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class RunNotFound(ServiceError):
    code = "run_not_found"


class InvalidRunState(ServiceError):
    code = "invalid_run_state"


class InvalidResume(ServiceError):
    """The resume body does not match the pause: answers for questions, a plan decision for a plan."""

    code = "invalid_resume"


class BriefNotReady(ServiceError):
    code = "brief_not_ready"


class BriefExport(BaseModel):
    """A finished brief, ready to download."""

    document: dict[str, Any]         # brief.json: {"brief": MarketBrief, "stats": MarketStats}
    markdown: str                    # brief.md


class RunResult(BaseModel):
    """What a completed run leaves behind for history and downloads (kept apart from the checkpoint)."""

    summary: dict[str, Any]          # run_summary at completion
    document: dict[str, Any]         # brief.json
    markdown: str                    # brief.md


class StoredEvent(BaseModel):
    """A stream event as persisted: `seq` is its SSE id; `segment` counts the run's executions
    (1 = up to the first pause, 2 = after the first resume, ...)."""

    seq: int
    segment: int
    event: RunEvent


StoredEvents = list[StoredEvent]  # named here: inside the store classes, `list` is the method's name


class RunStore(Protocol):
    """Where runs live outside the graph: records, their stream events and their results.
    In memory for the CLI and tests (InMemoryRunStore); Postgres in the API (api/db.py)."""

    async def save(self, record: RunRecord) -> None: ...
    async def get(self, run_id: str) -> RunRecord | None: ...
    async def list(self, limit: int = 50) -> list[RunRecord]: ...
    async def count_recent(self, client_key: str, since: datetime) -> int: ...
    async def add_event(self, run_id: str, segment: int, event: RunEvent) -> int: ...
    async def events_after(self, run_id: str, after_seq: int = 0, segment: int | None = None
                           ) -> StoredEvents: ...
    async def last_segment(self, run_id: str) -> int: ...
    async def save_result(self, run_id: str, result: RunResult) -> None: ...
    async def get_result(self, run_id: str) -> RunResult | None: ...


class InMemoryRunStore:
    def __init__(self) -> None:
        self._records: dict[str, RunRecord] = {}
        self._events: dict[str, list[StoredEvent]] = {}
        self._results: dict[str, RunResult] = {}

    async def save(self, record: RunRecord) -> None:
        self._records[record.run_id] = record

    async def get(self, run_id: str) -> RunRecord | None:
        return self._records.get(run_id)

    async def list(self, limit: int = 50) -> list[RunRecord]:
        records = sorted(self._records.values(), key=lambda r: r.created_at, reverse=True)
        return records[:limit]

    async def count_recent(self, client_key: str, since: datetime) -> int:
        return sum(1 for r in self._records.values() if r.client_key == client_key and r.created_at >= since)

    async def add_event(self, run_id: str, segment: int, event: RunEvent) -> int:
        events = self._events.setdefault(run_id, [])
        seq = len(events) + 1
        events.append(StoredEvent(seq=seq, segment=segment, event=event))
        return seq

    async def events_after(self, run_id: str, after_seq: int = 0, segment: int | None = None
                           ) -> StoredEvents:
        return [e for e in self._events.get(run_id, [])
                if e.seq > after_seq and (segment is None or e.segment == segment)]

    async def last_segment(self, run_id: str) -> int:
        events = self._events.get(run_id, [])
        return events[-1].segment if events else 0

    async def save_result(self, run_id: str, result: RunResult) -> None:
        self._results[run_id] = result

    async def get_result(self, run_id: str) -> RunResult | None:
        return self._results.get(run_id)


class ScoutService:
    def __init__(self, graph: CompiledStateGraph, store: RunStore) -> None:
        self._graph = graph
        self._store = store

    # --- commands -----------------------------------------------------------------

    async def start_run(self, request_text: str, country: str | None = None, currency: str | None = None,
                        client_key: str | None = None, review_plan: bool = False) -> RunRecord:
        """Register a new run. Nothing executes until stream_run is called."""
        text = request_text.strip()
        if not text:
            raise InvalidRunState("The hiring request is empty.")
        record = RunRecord(
            run_id=str(uuid.uuid4()),
            request_text=text,
            country=country.lower().strip() if country else None,
            currency=currency.upper().strip() if currency else None,
            client_key=client_key,
            review_plan=review_plan,
        )
        await self._store.save(record)
        return record

    async def resume_run(self, run_id: str, answers: list[str] | None = None,
                         plan_decision: dict[str, Any] | None = None) -> RunRecord:
        """Store the user's reply to the open pause; the next stream_run feeds it to the graph.
        A clarifying pause takes `answers`; a plan review takes `plan_decision` (approve or edit)."""
        record = await self._require(run_id)
        if record.status != "awaiting_input":
            raise InvalidRunState(f"Run {run_id} is '{record.status}', not waiting for answers.")
        reply: list[str] | dict[str, Any]
        if record.pending_plan is not None:
            if plan_decision is None:
                raise InvalidResume("This run is waiting for the search plan to be approved or edited.")
            reply = plan_decision
        else:
            if answers is None:
                raise InvalidResume("This run is waiting for answers to its questions.")
            reply = answers
        return await self._update(record, status="pending", pending_answers=reply, questions=[], pending_plan=None)

    # --- queries ------------------------------------------------------------------

    async def get_run(self, run_id: str) -> RunDetail:
        record = await self._require(run_id)
        snapshot = await self._graph.aget_state(self._config(run_id))
        return RunDetail(run=record, summary=run_summary(snapshot.values),
                         state=to_jsonable_python(snapshot.values, fallback=str))

    async def list_runs(self, limit: int = 50) -> list[RunRecord]:
        return await self._store.list(limit)

    async def export_brief(self, run_id: str) -> BriefExport:
        """The finished brief as brief.json (brief + stats) and brief.md: from the stored result,
        else from the checkpoint."""
        await self._require(run_id)
        stored = await self._store.get_result(run_id)
        if stored is not None:
            return BriefExport(document=stored.document, markdown=stored.markdown)
        values = (await self._graph.aget_state(self._config(run_id))).values
        if values.get("brief") is None:
            raise BriefNotReady(f"Run {run_id} has no brief yet.")
        return BriefExport(document=brief_document(values["brief"], values.get("stats")),
                           markdown=values.get("brief_markdown") or "")

    # --- execution ----------------------------------------------------------------

    async def stream_run(self, run_id: str) -> AsyncIterator[RunEvent]:
        """Run the graph until it finishes or pauses, yielding progress events as nodes complete."""
        record = await self._require(run_id)
        graph_input = self._next_input(record)
        if graph_input is _NOT_RUNNABLE:
            yield self._event(run_id, "error", code=InvalidRunState.code,
                              message=f"Run is '{record.status}' and cannot be streamed.")
            return

        record = await self._update(record, status="running", pending_answers=None)
        config = self._config(run_id)
        try:
            async for chunk in self._graph.astream(graph_input, config, stream_mode="updates"):
                for node, update in chunk.items():
                    if node == "__interrupt__":
                        payload = update[0].value
                        await self._update(record, status="awaiting_input", questions=payload.get("questions", []),
                                           pending_plan=payload.get("plan"))
                        yield self._event(run_id, "interrupt", **payload)
                        return
                    yield self._progress(run_id, node, update)
        except Exception as exc:  # noqa: BLE001 - a node crashed: report it as a typed event, never a 500 mid-stream
            await self._update(record, status="failed", error=f"{type(exc).__name__}: {exc}")
            yield self._event(run_id, "error", code="run_failed", message=f"{type(exc).__name__}: {exc}")
            return

        values = (await self._graph.aget_state(config)).values
        summary = run_summary(values)
        if values.get("brief") is not None:
            await self._store.save_result(run_id, RunResult(
                summary=summary, document=brief_document(values["brief"], values.get("stats")),
                markdown=values.get("brief_markdown") or ""))
        await self._update(record, status="completed")
        if values.get("brief") is not None:
            yield self._event(run_id, "brief", brief=to_jsonable_python(values["brief"]))
        yield self._event(run_id, "done", summary=summary)

    # --- helpers ------------------------------------------------------------------

    def _next_input(self, record: RunRecord) -> Any:
        if record.status == "pending" and record.pending_answers is None:
            return initial_state(record.request_text, record.country, record.currency, record.review_plan)
        if record.status == "pending":
            return Command(resume=record.pending_answers)
        if record.status == "running":
            return None  # continue from the last checkpoint
        return _NOT_RUNNABLE

    async def _require(self, run_id: str) -> RunRecord:
        record = await self._store.get(run_id)
        if record is None:
            raise RunNotFound(f"No run with id {run_id}.")
        return record

    async def _update(self, record: RunRecord, **changes: Any) -> RunRecord:
        updated = record.model_copy(update={**changes, "updated_at": _now()})
        await self._store.save(updated)
        return updated

    @staticmethod
    def _config(run_id: str) -> RunnableConfig:
        # max_concurrency caps parallel tasks in a step, i.e. the Send batches calling the LLM at once.
        return {"configurable": {"thread_id": run_id}, "max_concurrency": get_settings().max_llm_concurrency}

    @staticmethod
    def _event(run_id: str, event_type: EventType, **data: Any) -> RunEvent:
        return RunEvent(type=event_type, run_id=run_id, data=to_jsonable_python(data, fallback=str))

    def _progress(self, run_id: str, node: str, update: dict[str, Any] | None) -> RunEvent:
        update = update or {}
        timings = update.get("timings") or [{}]
        notes = update.get("run_notes") or []
        return self._event(
            run_id, "progress",
            node=node, label=PROGRESS_LABELS.get(node, node), ms=timings[-1].get("ms"),
            detail=notes[0] if notes else None,  # e.g. "Attempt 1: 186 fetched → 151 unique → 140 kept"
        )


_NOT_RUNNABLE = object()


def run_summary(values: dict[str, Any]) -> dict[str, Any]:
    """Small, JSON-ready summary for the 'done' event."""
    request = values.get("request")
    plan = values.get("plan")
    return to_jsonable_python(
        {
            "role": request.role if request else None,
            "location": request.location if request else None,
            "searched_location": searched_location(values),   # first place searched, no proxy label
            "plan": plan,
            "postings": len(values.get("postings", [])),   # kept postings (deduped, title-filtered)
            "fetch_attempts": values.get("fetch_attempt", 0),
            "country_fallback": values.get("country_fallback", False),  # country-wide postings used as a proxy
            "clarify_rounds": values.get("clarify_rounds", 0),
            "assumptions": values.get("assumptions", []),
            "errors": [*values.get("fetch_errors", []), *values.get("errors", [])],
        },
        fallback=str,
    )
