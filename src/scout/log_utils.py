"""Logging setup and a decorator that times every graph node."""

import contextvars
import functools
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger("scout")

# The run a log line belongs to. Set by the API's runner task; LangGraph runs nodes inside that task's
# context, so every node log line carries it too.
current_run_id: contextvars.ContextVar[str] = contextvars.ContextVar("run_id", default="-")


class RunIdFilter(logging.Filter):
    """Adds `run_id` to every record so the format can print it."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "run_id"):  # a call may pass its own via extra={"run_id": ...}
            record.run_id = current_run_id.get()
        return True

NodeFn = Callable[..., Awaitable[dict[str, Any]]]


def setup_logging(level: str = "INFO") -> None:
    """Configure a single, compact key=value log format for the whole app."""
    # Third-party libraries log only warnings. This matters for safety, not just noise:
    # httpx logs every request URL at INFO, and Adzuna's URL carries app_key.
    logging.basicConfig(
        level=logging.WARNING,
        format="%(asctime)s %(levelname)s %(name)s run_id=%(run_id)s %(message)s",
        datefmt="%H:%M:%S",
        force=True,
    )
    for handler in logging.getLogger().handlers:
        handler.addFilter(RunIdFilter())
    logging.getLogger("scout").setLevel(level.upper())


def timed_node(name: str) -> Callable[[NodeFn], NodeFn]:
    """Wrap an async node: log `node=<name> duration_ms=<n>` and add a timings entry to its update."""

    def decorator(func: NodeFn) -> NodeFn:
        @functools.wraps(func)
        async def wrapper(*args: Any, **kwargs: Any) -> dict[str, Any]:
            start = time.perf_counter()
            try:
                update = await func(*args, **kwargs)
            finally:
                # Runs even when the node pauses: interrupt() works by raising inside the node.
                duration_ms = round((time.perf_counter() - start) * 1000)
                logger.info("node=%s duration_ms=%d", name, duration_ms)
            return {**update, "timings": [{"node": name, "ms": duration_ms}]}

        return wrapper

    return decorator
