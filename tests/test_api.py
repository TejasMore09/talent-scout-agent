"""The HTTP API end to end over ASGI (httpx AsyncClient): scripted LLM, fake Adzuna, in-memory
checkpointer and run store. No network, no database."""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import BaseModel

from scout import llm
from scout.api.main import Backend, create_app
from scout.api.runner import RunHub
from scout.config import get_settings
from scout.graph import build_graph, default_checkpointer
from scout.service import InMemoryRunStore, ScoutService
from tests.test_service import CLEAR, UNCLEAR, make_service

WEB = "http://localhost:3000"


class World:
    """One 'database' (checkpointer + run store) that several app instances can share, as after a restart."""

    def __init__(self) -> None:
        self.checkpointer: InMemorySaver = default_checkpointer()
        self.store = InMemoryRunStore()

    def backend(self) -> Callable[[], Any]:
        @asynccontextmanager
        async def factory() -> AsyncIterator[Backend]:
            service = ScoutService(build_graph(self.checkpointer), self.store)
            yield Backend(service, self.store, RunHub(service, self.store), "memory")
        return factory


@asynccontextmanager
async def client_for(world: World) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(world.backend())
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app, client=("203.0.113.7", 50000))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


def run(scenario: Callable[[], Awaitable[None]]) -> None:
    asyncio.run(scenario())


def sse(text: str) -> list[dict[str, Any]]:
    """Parse an SSE body into [{id, event, data}] (pings and retry lines skipped)."""
    events = []
    for block in text.replace("\r\n", "\n").split("\n\n"):
        fields: dict[str, Any] = {}
        for line in block.split("\n"):
            if line.startswith(":") or ":" not in line:
                continue
            name, _, value = line.partition(":")
            fields[name] = value[1:] if value.startswith(" ") else value
        if "data" in fields:
            events.append({"id": int(fields["id"]), "event": fields["event"], "data": json.loads(fields["data"])})
    return events


async def start(client: httpx.AsyncClient, text: str = "Software Engineer, Austin", **headers: str) -> str:
    response = await client.post("/runs", json={"request": text}, headers=headers)
    assert response.status_code == 201, response.text
    return str(response.json()["run_id"])


async def stream(client: httpx.AsyncClient, run_id: str, **headers: str) -> httpx.Response:
    return await client.get(f"/runs/{run_id}/stream", headers=headers)


@pytest.fixture
def clear_run(monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [CLEAR])   # installs the scripted LLM and fake Adzuna


@pytest.fixture
def paused_run(monkeypatch: pytest.MonkeyPatch) -> None:
    make_service(monkeypatch, [UNCLEAR, CLEAR])


# --- Create, stream, detail ------------------------------------------------------------------------


def test_create_stream_and_read_a_run(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            created = await client.post("/runs", json={"request": "Software Engineer, Austin", "country": "us"})
            assert created.status_code == 201
            body = created.json()
            assert body["status"] == "pending" and "client_key" not in body and "pending_answers" not in body

            response = await stream(client, body["run_id"])
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            assert "retry: 3000" in response.text
            events = sse(response.text)
            assert [e["id"] for e in events] == list(range(1, len(events) + 1))      # ids 1, 2, 3, ...
            assert events[0]["data"]["data"]["node"] == "understand_request"
            assert [e["event"] for e in events][-2:] == ["brief", "done"]           # ends on a final event

            detail = (await client.get(f"/runs/{body['run_id']}")).json()
            assert detail["run"]["status"] == "completed" and detail["summary"]["postings"] == 50
            assert detail["brief"]["role"] and detail["stats"]["funnel"]["relevant"] == 50   # flat state
            runs = (await client.get("/runs")).json()["runs"]
            assert [r["run_id"] for r in runs] == [body["run_id"]]

    run(scenario)


def test_pause_then_resume_over_http(paused_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client, "Engineer, Texas")
            first = sse((await stream(client, run_id)).text)
            assert first[-1]["event"] == "interrupt"
            assert first[-1]["data"]["data"]["round"] == 1
            assert (await client.get(f"/runs/{run_id}")).json()["run"]["status"] == "awaiting_input"

            not_yet = await client.get(f"/runs/{run_id}/brief.json")
            assert not_yet.status_code == 409 and not_yet.json()["error"]["code"] == "brief_not_ready"

            resumed = await client.post(f"/runs/{run_id}/resume", json={"answers": ["Software engineer", "Austin"]})
            assert resumed.status_code == 200 and resumed.json()["status"] == "pending"
            second = sse((await stream(client, run_id)).text)
            assert second[0]["id"] == first[-1]["id"] + 1                   # ids continue across the pause
            assert second[0]["data"]["data"]["node"] == "clarify"
            assert second[-1]["event"] == "done"

            again = await client.post(f"/runs/{run_id}/resume", json={"answers": ["x"]})
            assert again.status_code == 409 and again.json()["error"]["code"] == "invalid_run_state"

    run(scenario)


def test_resume_after_a_server_restart(paused_run: None) -> None:
    world = World()

    async def scenario() -> None:
        async with client_for(world) as before:
            run_id = await start(before, "Engineer, Texas")
            assert sse((await stream(before, run_id)).text)[-1]["event"] == "interrupt"
        # A new app instance: new service, new runner hub; same checkpoints and run store (as with Postgres).
        async with client_for(world) as after:
            assert (await after.post(f"/runs/{run_id}/resume", json={"answers": ["Software engineer", "Austin"]})
                    ).status_code == 200
            events = sse((await stream(after, run_id)).text)
            assert events[-1]["event"] == "done"
            assert (await after.get(f"/runs/{run_id}")).json()["brief"]["role"] == "Software Engineer"

    run(scenario)


# --- One runner per run ---------------------------------------------------------------------------


def test_two_streams_share_one_runner(clear_run: None, monkeypatch: pytest.MonkeyPatch) -> None:
    scripted = llm.structured_call
    understood: list[str] = []

    async def counting(schema: type[BaseModel], system: str, user: str, fast: bool = False) -> BaseModel | None:
        if schema.__name__ == "RequestUnderstanding":
            understood.append(user)
            await asyncio.sleep(0.05)       # keep the run going while the second stream connects
        return await scripted(schema, system, user, fast)

    monkeypatch.setattr(llm, "structured_call", counting)

    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client)
            one, two = await asyncio.gather(stream(client, run_id), stream(client, run_id))
            assert len(understood) == 1                                       # the graph ran once
            first, second = sse(one.text), sse(two.text)
            assert [e["id"] for e in first] == [e["id"] for e in second]
            assert first[-1]["event"] == second[-1]["event"] == "done"

    run(scenario)


def test_stream_is_not_buffered_or_compressed(clear_run: None) -> None:
    """Render's proxy must pass events through as they happen, not hold them until the stream ends."""
    async def scenario() -> None:
        async with client_for(World()) as client:
            response = await stream(client, await start(client), **{"Accept-Encoding": "gzip"})
            assert response.headers["x-accel-buffering"] == "no"
            assert "no-cache" in response.headers["cache-control"]
            assert "content-encoding" not in response.headers

    run(scenario)


def test_replay_and_last_event_id(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client)
            live = sse((await stream(client, run_id)).text)

            replay = sse((await stream(client, run_id)).text)                 # a reload: the stored events
            assert [e["id"] for e in replay] == [e["id"] for e in live]

            tail = sse((await stream(client, run_id, **{"Last-Event-ID": "3"})).text)
            assert [e["id"] for e in tail] == [e["id"] for e in live if e["id"] > 3]

            by_query = sse((await client.get(f"/runs/{run_id}/stream?last_event_id=3")).text)
            assert [e["id"] for e in by_query] == [e["id"] for e in tail]

            finished = await stream(client, run_id, **{"Last-Event-ID": str(live[-1]["id"])})
            assert finished.status_code == 204                               # EventSource stops reconnecting

    run(scenario)


def test_reload_after_resume_replays_only_the_latest_segment(paused_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client, "Engineer, Texas")
            await stream(client, run_id)
            await client.post(f"/runs/{run_id}/resume", json={"answers": ["Software engineer", "Austin"]})
            await stream(client, run_id)
            reload = sse((await stream(client, run_id)).text)
            assert "interrupt" not in [e["event"] for e in reload]            # the answered pause is not replayed
            assert reload[-1]["event"] == "done"

    run(scenario)


# --- Protection -----------------------------------------------------------------------------------


def test_rate_limit_per_client(clear_run: None, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_RUNS", "3")
    get_settings.cache_clear()

    async def scenario() -> None:
        async with client_for(World()) as client:
            proxy = {"X-Forwarded-For": "198.51.100.9"}               # what Render's proxy appends
            for _ in range(3):
                await start(client, **proxy)
            blocked = await client.post("/runs", json={"request": "Data Analyst, Pune"}, headers=proxy)
            assert blocked.status_code == 429
            assert blocked.json()["error"]["code"] == "rate_limited"
            assert blocked.headers["Retry-After"] == "600"
            cross_origin = await client.post("/runs", json={"request": "x"}, headers={**proxy, "Origin": WEB})
            assert cross_origin.status_code == 429
            assert "retry-after" in cross_origin.headers["access-control-expose-headers"].lower()

            spoofed = {"X-Forwarded-For": "1.2.3.4, 198.51.100.9"}    # client-written entries on the left
            assert (await client.post("/runs", json={"request": "x"}, headers=spoofed)).status_code == 429
            other = {"X-Forwarded-For": "198.51.100.10"}
            assert (await client.post("/runs", json={"request": "x"}, headers=other)).status_code == 201

    run(scenario)


def test_size_limits_and_validation(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            huge = await client.post("/runs", content=b'{"request": "' + b"a" * 20_000 + b'"}',
                                     headers={"Content-Type": "application/json"})
            assert huge.status_code == 413 and huge.json()["error"]["code"] == "payload_too_large"

            long_text = await client.post("/runs", json={"request": "a" * 501})
            assert long_text.status_code == 422 and long_text.json()["error"]["code"] == "validation_error"
            empty = await client.post("/runs", json={"request": "   "})
            assert empty.status_code == 422 and empty.json()["error"]["code"] == "invalid_run_state"
            bad_country = await client.post("/runs", json={"request": "x", "country": "india"})
            assert bad_country.status_code == 422

            run_id = await start(client)
            too_many = await client.post(f"/runs/{run_id}/resume", json={"answers": ["a", "b", "c", "d"]})
            assert too_many.status_code == 422

    run(scenario)


def test_cors_allows_only_the_web_origin(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            allowed = await client.get("/health", headers={"Origin": WEB})
            assert allowed.headers.get("access-control-allow-origin") == WEB
            other = await client.get("/health", headers={"Origin": "https://evil.example"})
            assert "access-control-allow-origin" not in other.headers
            preflight = await client.options("/runs", headers={"Origin": WEB, "Access-Control-Request-Method": "POST"})
            assert preflight.status_code == 200

    run(scenario)


# --- Downloads, 404s, health -------------------------------------------------------------------------


def test_downloads(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            run_id = await start(client)
            await stream(client, run_id)
            as_json = await client.get(f"/runs/{run_id}/brief.json")
            assert as_json.status_code == 200 and set(as_json.json()) == {"brief", "stats"}
            assert f'filename="brief-{run_id}.json"' in as_json.headers["content-disposition"]
            as_md = await client.get(f"/runs/{run_id}/brief.md")
            assert as_md.status_code == 200 and as_md.headers["content-type"].startswith("text/markdown")
            assert as_md.text.startswith("# Talent market brief: Software Engineer")

    run(scenario)


def test_unknown_runs_are_404_everywhere(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            calls = [client.get("/runs/nope"), client.get("/runs/nope/stream"), client.get("/runs/nope/brief.json"),
                     client.get("/runs/nope/brief.md"), client.post("/runs/nope/resume", json={"answers": []})]
            for response in await asyncio.gather(*calls):
                assert response.status_code == 404
                assert response.json()["error"]["code"] == "run_not_found"
            missing_route = await client.get("/nothing-here")
            assert missing_route.status_code == 404 and missing_route.json()["error"]["code"] == "not_found"

    run(scenario)


def test_health_in_memory_mode(clear_run: None) -> None:
    async def scenario() -> None:
        async with client_for(World()) as client:
            response = await client.get("/health")
            assert response.json() == {"status": "ok", "persistence": "memory"}

    run(scenario)


def test_health_reports_a_database_outage(clear_run: None) -> None:
    world = World()

    @asynccontextmanager
    async def broken_db() -> AsyncIterator[Backend]:
        async def ping() -> None:
            raise ConnectionError("db down")
        service = ScoutService(build_graph(world.checkpointer), world.store)
        yield Backend(service, world.store, RunHub(service, world.store), "postgres", ping=ping)

    async def scenario() -> None:
        app = create_app(broken_db)
        async with (app.router.lifespan_context(app),
                    httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client):
            response = await client.get("/health")
            assert response.status_code == 503
            assert response.json()["error"]["code"] == "database_unavailable"

    run(scenario)
