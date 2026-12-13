"""Logging setup and a decorator that logs one line per graph node with its duration."""

import functools
import logging
import time
from collections.abc import Callable
from typing import Any

logger = logging.getLogger("scout")


def setup_logging(level: str = "INFO") -> None:
    """Configure a single, compact key=value log format for the whole app."""
    logging.basicConfig(
        level=level.upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )


def timed_node(name: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Wrap a node function so every call logs `node=<name> duration_ms=<n>`."""

    def decorator(func: Callable[..., Any]) -> Callable[..., Any]:
        @functools.wraps(func)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            start = time.perf_counter()
            try:
                return func(*args, **kwargs)
            finally:
                duration_ms = round((time.perf_counter() - start) * 1000)
                logger.info("node=%s duration_ms=%d", name, duration_ms)

        return wrapper

    return decorator
