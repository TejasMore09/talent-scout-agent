"""The FastAPI app: lifespan (persistence), middleware, typed errors and routes.

    uv run python -m scout.api                  # local (also sets the event loop psycopg needs on Windows)
    uvicorn scout.api.main:app --host 0.0.0.0   # Render / Linux

With DATABASE_URL: Postgres checkpoints (AsyncPostgresSaver) and a Postgres run store, both set up at
startup. Without it: in-memory, with a warning (tests and quick local runs).
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from scout.api.db import PostgresRunStore, make_checkpointer, make_pool, migrate, ping
from scout.api.middleware import AccessLog, BodySizeLimit
from scout.api.routes import RateLimited, router
from scout.api.runner import RunHub
from scout.api.schemas import error_body
from scout.config import get_settings
from scout.graph import build_graph, default_checkpointer
from scout.log_utils import setup_logging
from scout.service import InMemoryRunStore, RunStore, ScoutService, ServiceError

logger = logging.getLogger("scout.api")

# HTTP status for each typed service error (the code itself goes in the body).
STATUS_FOR_CODE = {"run_not_found": 404, "invalid_run_state": 409, "brief_not_ready": 409, "invalid_resume": 422}


@dataclass
class Backend:
    """Everything the routes use, built once per process by the lifespan."""

    service: ScoutService
    store: RunStore
    hub: RunHub
    persistence: str                                     # "postgres" | "memory"
    ping: Callable[[], Awaitable[None]] | None = None    # database health check, if there is a database


BackendFactory = Callable[[], AbstractAsyncContextManager[Backend]]


@asynccontextmanager
async def default_backend() -> AsyncIterator[Backend]:
    settings = get_settings()
    if settings.database_url is None:
        logger.warning("DATABASE_URL is not set: checkpoints and runs are kept in memory and lost on restart")
        store = InMemoryRunStore()
        service = ScoutService(build_graph(default_checkpointer()), store)
        yield Backend(service, store, RunHub(service, store), "memory")
        return

    pool = make_pool(settings.database_url.get_secret_value())
    await pool.open(wait=True, timeout=30)
    try:
        await migrate(pool)
        checkpointer = make_checkpointer(pool)
        await checkpointer.setup()
        pg_store = PostgresRunStore(pool)
        service = ScoutService(build_graph(checkpointer), pg_store)
        logger.info("persistence=postgres ready")
        yield Backend(service, pg_store, RunHub(service, pg_store), "postgres", ping=lambda: ping(pool))
    finally:
        await pool.close()


def create_app(backend: BackendFactory = default_backend) -> FastAPI:
    settings = get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        setup_logging(settings.log_level)
        async with backend() as ready:
            app.state.service, app.state.store, app.state.hub = ready.service, ready.store, ready.hub
            app.state.persistence, app.state.ping, app.state.logger = ready.persistence, ready.ping, logger
            try:
                yield
            finally:
                await ready.hub.shutdown()

    app = FastAPI(title="Talent Market Scout API", version="1.0.0", lifespan=lifespan)
    app.include_router(router)

    # Order: the last added runs first. Access log outermost, then the size limit, then CORS.
    app.add_middleware(CORSMiddleware, allow_origins=[settings.web_origin], allow_methods=["GET", "POST"],
                       allow_headers=["Content-Type", "Last-Event-ID"],
                       expose_headers=["Retry-After"],  # lets the web app read the 429 wait time
                       max_age=600)
    app.add_middleware(BodySizeLimit, max_bytes=settings.max_body_bytes)
    app.add_middleware(AccessLog)

    @app.exception_handler(ServiceError)
    async def service_error(_: Request, exc: ServiceError) -> JSONResponse:
        status = STATUS_FOR_CODE.get(exc.code, 400)
        if exc.code == "invalid_run_state" and "empty" in exc.message:
            status = 422  # an empty request is a bad body, not a bad state (contract)
        return JSONResponse(error_body(exc.code, exc.message), status_code=status)

    @app.exception_handler(RateLimited)
    async def rate_limited(_: Request, exc: RateLimited) -> JSONResponse:
        minutes = max(1, exc.retry_after // 60)
        return JSONResponse(
            error_body("rate_limited", f"Too many new runs from this address. Try again in about {minutes} min."),
            status_code=429, headers={"Retry-After": str(exc.retry_after)})

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", []) if p != "body")
        message = f"{where}: {first.get('msg', 'invalid')}" if where else str(first.get("msg", "invalid body"))
        return JSONResponse(error_body("validation_error", message), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = "not_found" if exc.status_code == 404 else "http_error"
        return JSONResponse(error_body(code, str(exc.detail)), status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def internal_error(_: Request, exc: Exception) -> JSONResponse:
        logger.error("internal_error error=%s", type(exc).__name__)
        return JSONResponse(error_body("internal_error", "Unexpected server error (logged)."), status_code=500)

    return app


app = create_app()
