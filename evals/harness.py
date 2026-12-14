"""Run one request end to end through ScoutService, answering any clarifying questions from a script.

Shared by the latency benchmark and the eval set. Time spent waiting for a human is zero here (answers
are scripted), so `seconds` is the agent's own wall-clock time across every pause.
"""

import time
from dataclasses import dataclass, field
from typing import Any

from scout.graph import build_graph, default_checkpointer
from scout.service import InMemoryRunStore, RunEvent, ScoutService, ServiceError


@dataclass
class CaseRun:
    request: str
    status: str = "not_started"                                # completed | failed | awaiting_input | error
    seconds: float = 0.0                                       # agent wall-clock time, pauses excluded
    rounds: list[list[str]] = field(default_factory=list)      # questions asked, per pause
    plan_reviews: list[dict[str, Any]] = field(default_factory=list)  # plans shown at a plan review pause
    events: list[RunEvent] = field(default_factory=list)
    state: dict[str, Any] = field(default_factory=dict)        # final graph state (JSON-ready)
    summary: dict[str, Any] = field(default_factory=dict)      # RunDetail.summary
    markdown: str = ""
    error: str | None = None                                   # service error or crash, if any


async def run_case(request: str, answers: list[list[str]] | None = None, country: str | None = None,
                   currency: str | None = None, service: ScoutService | None = None,
                   review_plan: bool = False, plan_decision: dict[str, Any] | None = None) -> CaseRun:
    """Run `request`; the i-th clarifying pause is answered with answers[i] (or blanks once the script
    runs out). With `review_plan`, the plan pause gets `plan_decision` (default: approve)."""
    service = service or ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())
    scripted = list(answers or [])
    result = CaseRun(request=request)
    try:
        record = await service.start_run(request, country, currency, review_plan=review_plan)
        while True:
            started = time.perf_counter()
            pause: RunEvent | None = None
            async for event in service.stream_run(record.run_id):
                result.events.append(event)
                if event.type == "interrupt":
                    pause = event
            result.seconds += time.perf_counter() - started
            if pause is None:
                break
            if pause.data.get("kind") == "plan_review":
                result.plan_reviews.append(pause.data["plan"])
                await service.resume_run(record.run_id, plan_decision=plan_decision or {"action": "approve"})
                continue
            questions = pause.data["questions"]
            result.rounds.append(questions)
            reply = scripted.pop(0) if scripted else [""] * len(questions)
            await service.resume_run(record.run_id, reply)
        detail = await service.get_run(record.run_id)
        result.status, result.state, result.summary = detail.run.status, detail.state, detail.summary
        if detail.state.get("brief") is not None:
            result.markdown = (await service.export_brief(record.run_id)).markdown
    except ServiceError as exc:
        result.status, result.error = "error", f"{exc.code}: {exc.message}"
    return result


def node_ms(state: dict[str, Any]) -> dict[str, int]:
    """Per-node wall time from state timings. Parallel batches count once, as the slowest batch."""
    out: dict[str, int] = {}
    for entry in state.get("timings", []):
        name = "analyse_batch" if entry["node"].startswith("analyse_batch") else entry["node"]
        out[name] = max(out.get(name, 0), entry["ms"]) if name == "analyse_batch" else out.get(name, 0) + entry["ms"]
    return out
