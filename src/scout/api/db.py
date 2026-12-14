"""Postgres persistence for the API: the connection pool, LangGraph's checkpointer and the run store.

Rules: DATABASE_URL is never printed or logged (psycopg error texts can include the host, so only
exception types are logged). Prepared statements are off (`prepare_threshold=None`), so a pooled
(PgBouncer) URL works as well as Neon's direct one.
"""

import logging
from datetime import datetime
from importlib import resources
from typing import Any

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from psycopg import AsyncConnection
from psycopg.rows import DictRow, dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool
from pydantic_core import to_jsonable_python

from scout.service import RunEvent, RunRecord, RunResult, StoredEvent, StoredEvents
from scout.state import CHECKPOINT_TYPES

logger = logging.getLogger("scout.db")

POOL_MAX_SIZE = 10

DictPool = AsyncConnectionPool[AsyncConnection[DictRow]]


def make_pool(database_url: str) -> DictPool:
    """An unopened pool. autocommit and dict rows are what AsyncPostgresSaver requires."""
    return AsyncConnectionPool(
        conninfo=database_url,
        connection_class=AsyncConnection[DictRow],
        min_size=1,
        max_size=POOL_MAX_SIZE,
        open=False,
        kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None},
    )


def make_checkpointer(pool: DictPool) -> AsyncPostgresSaver:
    """LangGraph's Postgres checkpointer, loading only our allowlisted models."""
    return AsyncPostgresSaver(pool, serde=JsonPlusSerializer(allowed_msgpack_modules=CHECKPOINT_TYPES))


async def migrate(pool: DictPool) -> None:
    """Create or extend the run tables: every migrations/*.sql file in name order (plain SQL, idempotent)."""
    folder = resources.files("scout.api").joinpath("migrations")
    files = sorted((f for f in folder.iterdir() if f.name.endswith(".sql")), key=lambda f: f.name)
    async with pool.connection() as conn:
        for file in files:
            await conn.execute(file.read_text(encoding="utf-8"))


async def ping(pool: DictPool) -> None:
    """Raise if the database cannot answer a trivial query."""
    async with pool.connection() as conn:
        await conn.execute("SELECT 1")


def _json(value: Any) -> Jsonb | None:
    return None if value is None else Jsonb(to_jsonable_python(value))


class PostgresRunStore:
    """RunStore on Postgres: records, stream events and results survive restarts."""

    def __init__(self, pool: DictPool) -> None:
        self._pool = pool

    async def save(self, record: RunRecord) -> None:
        async with self._pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO runs (run_id, request_text, country, currency, review_plan, status, questions,
                                  pending_plan, pending_answers, error, client_key, created_at, updated_at)
                VALUES (%(run_id)s, %(request_text)s, %(country)s, %(currency)s, %(review_plan)s, %(status)s,
                        %(questions)s, %(pending_plan)s, %(pending_answers)s, %(error)s, %(client_key)s,
                        %(created_at)s, %(updated_at)s)
                ON CONFLICT (run_id) DO UPDATE SET
                    status = EXCLUDED.status, questions = EXCLUDED.questions, pending_plan = EXCLUDED.pending_plan,
                    pending_answers = EXCLUDED.pending_answers, error = EXCLUDED.error,
                    updated_at = EXCLUDED.updated_at
                """,
                {**record.model_dump(), "questions": _json(record.questions),
                 "pending_plan": _json(record.pending_plan), "pending_answers": _json(record.pending_answers)},
            )

    async def get(self, run_id: str) -> RunRecord | None:
        async with self._pool.connection() as conn:
            cur = await conn.execute("SELECT * FROM runs WHERE run_id = %s", (run_id,))
            row = await cur.fetchone()
        return _record(row) if row else None

    async def list(self, limit: int = 50) -> list[RunRecord]:
        async with self._pool.connection() as conn:
            cur = await conn.execute("SELECT * FROM runs ORDER BY created_at DESC LIMIT %s", (limit,))
            rows = await cur.fetchall()
        return [_record(row) for row in rows]

    async def count_recent(self, client_key: str, since: datetime) -> int:
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT count(*) AS n FROM runs WHERE client_key = %s AND created_at >= %s", (client_key, since))
            row = await cur.fetchone()
        return int(row["n"]) if row else 0

    async def add_event(self, run_id: str, segment: int, event: RunEvent) -> int:
        # One runner per run writes its events in order, so max(seq) + 1 cannot race within a run.
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                """
                INSERT INTO run_events (run_id, seq, segment, type, data, ts)
                SELECT %(run_id)s, COALESCE(MAX(seq), 0) + 1, %(segment)s, %(type)s, %(data)s, %(ts)s
                FROM run_events WHERE run_id = %(run_id)s
                RETURNING seq
                """,
                {"run_id": run_id, "segment": segment, "type": event.type, "data": _json(event.data), "ts": event.ts},
            )
            row = await cur.fetchone()
        if row is None:
            raise RuntimeError("event insert returned no row")
        return int(row["seq"])

    async def events_after(self, run_id: str, after_seq: int = 0, segment: int | None = None) -> StoredEvents:
        query = "SELECT * FROM run_events WHERE run_id = %s AND seq > %s"
        params: list[Any] = [run_id, after_seq]
        if segment is not None:
            query += " AND segment = %s"
            params.append(segment)
        async with self._pool.connection() as conn:
            cur = await conn.execute(query + " ORDER BY seq", params)
            rows = await cur.fetchall()
        return [StoredEvent(seq=r["seq"], segment=r["segment"],
                            event=RunEvent(type=r["type"], run_id=r["run_id"], data=r["data"], ts=r["ts"]))
                for r in rows]

    async def last_segment(self, run_id: str) -> int:
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT COALESCE(MAX(segment), 0) AS s FROM run_events WHERE run_id = %s", (run_id,))
            row = await cur.fetchone()
        return int(row["s"]) if row else 0

    async def save_result(self, run_id: str, result: RunResult) -> None:
        async with self._pool.connection() as conn:
            await conn.execute(
                "UPDATE runs SET summary = %s, brief_json = %s, brief_md = %s WHERE run_id = %s",
                (_json(result.summary), _json(result.document), result.markdown, run_id),
            )

    async def get_result(self, run_id: str) -> RunResult | None:
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT summary, brief_json, brief_md FROM runs WHERE run_id = %s AND brief_json IS NOT NULL",
                (run_id,))
            row = await cur.fetchone()
        if row is None:
            return None
        return RunResult(summary=row["summary"] or {}, document=row["brief_json"], markdown=row["brief_md"] or "")


def _record(row: dict[str, Any]) -> RunRecord:
    return RunRecord(
        run_id=row["run_id"], request_text=row["request_text"], country=row["country"],
        currency=row["currency"], review_plan=row["review_plan"], status=row["status"],
        questions=row["questions"] or [], pending_plan=row["pending_plan"], pending_answers=row["pending_answers"],
        error=row["error"], client_key=row["client_key"],
        created_at=row["created_at"], updated_at=row["updated_at"],
    )
