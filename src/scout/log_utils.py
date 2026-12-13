"""Logging setup and a decorator that times every graph node."""

import functools
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger("scout")

NodeFn = Callable[..., Awaitable[dict[str, Any]]]


def setup_logging(level: str = "INFO") -> None:
    """Configure a single, compact key=value log format for the whole app."""
    # Third-party libraries log only warnings. This matters for safety, not just noise:
    # httpx logs every request URL at INFO, and Adzuna's URL carries app_key.
    logging.basicConfig(
        level=logging.WARNING,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )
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
