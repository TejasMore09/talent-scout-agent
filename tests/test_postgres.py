"""Opt-in: the API on the real Postgres (DATABASE_URL), with the scripted LLM and fake Adzuna.

    $env:RUN_DB_TESTS="1"; uv run pytest -q tests/test_postgres.py

Pauses a run, throws the app away (a restart), resumes it on a new app instance from the Postgres
checkpoint, and checks the stored events and downloads. Its rows are deleted afterwards.
"""

import asyncio
import os
from collections.abc import Awaitable, Callable

import httpx
import pytest

from scout.api.db import make_pool
from scout.api.main import create_app, default_backend
from scout.config import get_settings
from tests.test_api import sse
from tests.test_service import CLEAR, UNCLEAR, make_service

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="set RUN_DB_TESTS=1 to use DATABASE_URL")


def run_on_selector_loop(scenario: Callable[[], Awaitable[None]]) -> None:
    """psycopg's async driver needs a selector event loop (Windows defaults to Proactor)."""
    asyncio.run(scenario(), loop_factory=asyncio.SelectorEventLoop)


@pytest.fixture
def real_database(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)   # conftest pins nothing here: .env provides it
    get_settings.cache_clear()
    if get_settings().database_url is None:
        pytest.skip("DATABASE_URL is not set")


async def delete_run(run_id: str) -> None:
    url = get_settings().database_url
    assert url is not None
    pool = make_pool(url.get_secret_value())
    await pool.open(wait=True, timeout=30)
    try:
        async with pool.connection() as conn:
            await conn.execute("DELETE FROM runs WHERE run_id = %s", (run_id,))
            for table in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
                await conn.execute(f"DELETE FROM {table} WHERE thread_id = %s", (run_id,))
    finally:
        await pool.close()


def test_pause_restart_resume_on_postgres(real_database: None, monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [UNCLEAR, CLEAR])
    run_id = ""

    async def scenario() -> None:
        nonlocal run_id
        try:
            first_app = create_app(default_backend)
            async with (first_app.router.lifespan_context(first_app),
                        httpx.AsyncClient(transport=httpx.ASGITransport(app=first_app),
                                          base_url="http://test") as client):
                assert (await client.get("/health")).json() == {"status": "ok", "persistence": "postgres"}
                run_id = (await client.post("/runs", json={"request": "Engineer, Texas"})).json()["run_id"]
                paused = sse((await client.get(f"/runs/{run_id}/stream")).text)
                assert paused[-1]["event"] == "interrupt"

            second_app = create_app(default_backend)   # the restart
            async with (second_app.router.lifespan_context(second_app),
                        httpx.AsyncClient(transport=httpx.ASGITransport(app=second_app),
                                          base_url="http://test") as client):
                answers = {"answers": ["Software engineer", "Austin"]}
                assert (await client.post(f"/runs/{run_id}/resume", json=answers)).status_code == 200
                done = sse((await client.get(f"/runs/{run_id}/stream")).text)
                assert done[0]["id"] == paused[-1]["id"] + 1 and done[-1]["event"] == "done"
                replay = sse((await client.get(f"/runs/{run_id}/stream", headers={"Last-Event-ID": "0"})).text)
                assert [e["id"] for e in replay] == [e["id"] for e in paused + done]
                markdown = await client.get(f"/runs/{run_id}/brief.md")
                assert markdown.status_code == 200 and markdown.text.startswith("# Talent market brief")
        finally:
            if run_id:
                await delete_run(run_id)

    run_on_selector_loop(scenario)


def test_plan_review_survives_a_restart_on_postgres(real_database: None, monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [CLEAR])
    run_id = ""

    async def scenario() -> None:
        nonlocal run_id
        try:
            first_app = create_app(default_backend)
            async with (first_app.router.lifespan_context(first_app),
                        httpx.AsyncClient(transport=httpx.ASGITransport(app=first_app),
                                          base_url="http://test") as client):
                body = {"request": "Software Engineer, Austin", "review_plan": True}
                run_id = (await client.post("/runs", json=body)).json()["run_id"]
                paused = sse((await client.get(f"/runs/{run_id}/stream")).text)
                assert paused[-1]["data"]["data"]["kind"] == "plan_review"

            second_app = create_app(default_backend)   # the restart
            async with (second_app.router.lifespan_context(second_app),
                        httpx.AsyncClient(transport=httpx.ASGITransport(app=second_app),
                                          base_url="http://test") as client):
                record = (await client.get(f"/runs/{run_id}")).json()["run"]
                assert record["review_plan"] is True and record["pending_plan"]["location"] == "Austin"
                decision = {"plan": {"action": "edit", "titles": ["Backend Engineer"]}}
                assert (await client.post(f"/runs/{run_id}/resume", json=decision)).status_code == 200
                done = sse((await client.get(f"/runs/{run_id}/stream")).text)
                assert done[0]["data"]["data"]["node"] == "review_plan" and done[-1]["event"] == "done"
                assert (await client.get(f"/runs/{run_id}")).json()["plan"]["title_variants"] == ["Backend Engineer"]
        finally:
            if run_id:
                await delete_run(run_id)

    run_on_selector_loop(scenario)
