"""Shared test setup: tests never depend on the developer's .env.

pydantic-settings reads .env, so a local BATCH_SIZE or MIN_POSTINGS would change what the
graph does under test. Every knob the tests rely on is pinned here (env vars win over .env),
and the cached settings and Adzuna caches are reset around each test.
"""

from collections.abc import Iterator

import pytest

from scout import tools
from scout.config import get_settings

PINNED = {
    "BATCH_SIZE": "50",
    "MAX_LLM_CONCURRENCY": "4",
    "MIN_POSTINGS": "20",
    "MAX_FETCH_RETRIES": "2",
    "MAX_PAGES_PER_FETCH": "6",
    "MAX_TOOL_ROUNDS": "3",
    "LLM_MODEL": "test-model",
    "LLM_FALLBACK_MODEL": "",
    "LLM_FAST_THINKING_LEVEL": "low",
    "ADZUNA_CACHE_DIR": "none",   # disk cache off unless a test turns it on
}


@pytest.fixture(autouse=True)
def pinned_settings(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for key, value in PINNED.items():
        monkeypatch.setenv(key, value)
    get_settings.cache_clear()
    tools.clear_cache()
    yield
    get_settings.cache_clear()
    tools.clear_cache()
