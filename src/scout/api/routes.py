"""HTTP routes. Each one is a thin call into ScoutService / RunHub; errors are typed (see main.py)."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Header, Query, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse
from sse_starlette import EventSourceResponse, ServerSentEvent

from scout.api.schemas import CreateRunIn, HealthOut, ResumeIn, RunOut, RunsOut, error_body
from scout.config import Settings, get_settings
from scout.service import RunNotFound, StoredEvent

router = APIRouter()

SSE_RETRY_MS = 3000


class RateLimited(Exception):
    def __init__(self, retry_after: int) -> None:
        super().__init__("rate limited")
        self.retry_after = retry_after


def client_ip(request: Request, settings: Settings) -> str:
    """The caller's IP. Behind N trusted proxies, the N-th X-Forwarded-For entry from the right is the
    one the outermost trusted proxy saw; anything left of it is client-written and never trusted."""
    forwarded = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",") if p.strip()]
    hops = settings.trusted_proxy_hops
    if forwarded and hops > 0:
        return forwarded[-hops] if len(forwarded) >= hops else forwarded[0]
    return request.client.host if request.client else "unknown"


def client_key(ip: str) -> str:
    """Stored instead of the IP: enough to count a client's runs, not to identify them."""
    return hashlib.sha256(f"scout-rate-limit:{ip}".encode()).hexdigest()[:32]


@router.post("/runs", status_code=201, response_model=RunOut)
async def create_run(body: CreateRunIn, request: Request) -> RunOut:
    settings, app = get_settings(), request.app.state
    key = client_key(client_ip(request, settings))
    since = datetime.now(UTC) - timedelta(seconds=settings.rate_limit_window_seconds)
    if await app.store.count_recent(key, since) >= settings.rate_limit_runs:
        raise RateLimited(settings.rate_limit_window_seconds)
    record = await app.service.start_run(body.request, body.country, body.currency, client_key=key,
                                         review_plan=body.review_plan)
    return RunOut.of(record)


@router.get("/runs", response_model=RunsOut)
async def list_runs(request: Request, limit: int = Query(50, ge=1, le=200)) -> RunsOut:
    return RunsOut(runs=[RunOut.of(r) for r in await request.app.state.service.list_runs(limit)])


@router.get("/runs/{run_id}")
async def get_run(run_id: str, request: Request) -> JSONResponse:
    """Flat: the run record, the summary, and every state field at the top level."""
    detail = await request.app.state.service.get_run(run_id)
    body = {**detail.state, "run": RunOut.of(detail.run).model_dump(mode="json"), "summary": detail.summary}
    return JSONResponse(body)


@router.post("/runs/{run_id}/resume", response_model=RunOut)
async def resume_run(run_id: str, body: ResumeIn, request: Request) -> RunOut:
    return RunOut.of(await request.app.state.service.resume_run(run_id, body.clipped(), body.plan_decision()))


@router.get("/runs/{run_id}/stream", response_model=None)
async def stream_run(
    run_id: str,
    request: Request,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    cursor: int | None = Query(default=None, alias="last_event_id", ge=0),
) -> EventSourceResponse | Response:
    """Run (once) and stream. 204 when there is nothing left to send: EventSource then stops retrying."""
    app = request.app.state
    if await app.store.get(run_id) is None:
        raise RunNotFound(f"No run with id {run_id}.")
    after = _cursor(last_event_id, cursor)
    await app.hub.ensure_started(run_id)
    events = await app.hub.open_stream(run_id, after)
    if events is None:
        return Response(status_code=204)

    async def sse() -> Any:
        first = True
        async for stored in events:
            yield _sse(stored, retry=SSE_RETRY_MS if first else None)
            first = False

    return EventSourceResponse(sse(), ping=get_settings().sse_ping_seconds,
                               headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/runs/{run_id}/brief.json")
async def brief_json(run_id: str, request: Request) -> JSONResponse:
    export = await request.app.state.service.export_brief(run_id)
    return JSONResponse(export.document, headers=_attachment(f"brief-{run_id}.json"))


@router.get("/runs/{run_id}/brief.md")
async def brief_md(run_id: str, request: Request) -> PlainTextResponse:
    export = await request.app.state.service.export_brief(run_id)
    return PlainTextResponse(export.markdown, media_type="text/markdown; charset=utf-8",
                             headers=_attachment(f"brief-{run_id}.md"))


@router.get("/health", response_model=HealthOut, responses={503: {"description": "Database unavailable"}})
async def health(request: Request) -> HealthOut | JSONResponse:
    app = request.app.state
    if app.ping is not None:
        try:
            await app.ping()
        except Exception as exc:  # noqa: BLE001 - any DB failure means unhealthy; only its type is logged
            request.app.state.logger.error("health_db_failed error=%s", type(exc).__name__)
            return JSONResponse(error_body("database_unavailable", "The database is not reachable."),
                                status_code=503)
    return HealthOut(status="ok", persistence=app.persistence)


def _cursor(header: str | None, query: int | None) -> int | None:
    """Last-Event-ID (sent by EventSource on reconnect) wins over ?last_event_id=; bad values are ignored."""
    if header is not None and header.strip().isdigit():
        return int(header.strip())
    return query


def _sse(stored: StoredEvent, retry: int | None) -> ServerSentEvent:
    event = stored.event
    return ServerSentEvent(data=json.dumps(event.model_dump(mode="json"), ensure_ascii=False),
                           event=event.type, id=str(stored.seq), retry=retry)


def _attachment(filename: str) -> dict[str, str]:
    return {"Content-Disposition": f'attachment; filename="{filename}"'}
