"""RunHub: at most one runner per run_id, shared by every stream that watches it.

A browser can open the same stream twice (React dev mode does), reconnect after a drop, or come back
after a server restart. None of that may run the graph twice. So:

- `ensure_started` starts one background task per run, only for a `pending` run, or a `running` run
  with no live task (the server restarted mid-run: it continues from the checkpoint).
- The task persists every event with a sequence number (the SSE id) and broadcasts it to subscribers.
- `open_stream` replays stored events after the client's cursor, then follows the live task. A client
  that disconnects does not stop the run; its events keep being stored.

One process owns the runners (one API instance). The run_id contextvar makes every log line written
inside the task, node logs included, carry the run's id.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

from scout.log_utils import current_run_id
from scout.service import RunStore, ScoutService, StoredEvent

logger = logging.getLogger("scout.runner")

RUNNABLE = ("pending", "running")


@dataclass
class LiveRun:
    segment: int                                                   # which execution of the run this is
    subscribers: set[asyncio.Queue[StoredEvent | None]] = field(default_factory=set)
    task: asyncio.Task[None] | None = None


class RunHub:
    def __init__(self, service: ScoutService, store: RunStore) -> None:
        self._service = service
        self._store = store
        self._live: dict[str, LiveRun] = {}
        self._lock = asyncio.Lock()

    def is_live(self, run_id: str) -> bool:
        return run_id in self._live

    async def ensure_started(self, run_id: str) -> None:
        """Start the run's single runner if it is runnable and nothing is running it yet."""
        async with self._lock:
            if run_id in self._live:
                return
            record = await self._store.get(run_id)
            if record is None or record.status not in RUNNABLE:
                return
            live = LiveRun(segment=await self._store.last_segment(run_id) + 1)
            self._live[run_id] = live
            live.task = asyncio.create_task(self._run(run_id, live), name=f"run-{run_id}")
            logger.info("runner_started segment=%d status=%s", live.segment, record.status,
                        extra={"run_id": run_id})

    async def _run(self, run_id: str, live: LiveRun) -> None:
        current_run_id.set(run_id)  # this task's context only
        try:
            async for event in self._service.stream_run(run_id):
                seq = await self._store.add_event(run_id, live.segment, event)
                stored = StoredEvent(seq=seq, segment=live.segment, event=event)
                for queue in live.subscribers:
                    queue.put_nowait(stored)
        except asyncio.CancelledError:
            logger.info("runner_cancelled (the run continues from its checkpoint on the next stream)")
            raise
        except Exception as exc:  # noqa: BLE001 - storing an event failed: log it, release the subscribers
            logger.error("runner_failed error=%s", type(exc).__name__)
        finally:
            self._live.pop(run_id, None)
            for queue in live.subscribers:
                queue.put_nowait(None)  # end of stream

    async def open_stream(self, run_id: str, after_seq: int | None) -> AsyncIterator[StoredEvent] | None:
        """Events for one SSE connection, or None if there is nothing to send now or later.

        With a cursor (Last-Event-ID): every event after it. Without: the current or latest segment,
        so a reloaded page shows this execution, not an earlier pause it already answered.
        """
        live = self._live.get(run_id)
        if live is None:
            segment = None if after_seq is not None else await self._store.last_segment(run_id)
            stored = await self._store.events_after(run_id, after_seq or 0, segment)
            return _iterate(stored) if stored else None
        queue: asyncio.Queue[StoredEvent | None] = asyncio.Queue()
        live.subscribers.add(queue)  # subscribe before reading the backlog: no event can fall in between
        segment = None if after_seq is not None else live.segment
        return self._follow(run_id, live, queue, after_seq or 0, segment)

    async def _follow(self, run_id: str, live: LiveRun, queue: asyncio.Queue[StoredEvent | None],
                      after_seq: int, segment: int | None) -> AsyncIterator[StoredEvent]:
        try:
            last = after_seq
            for stored in await self._store.events_after(run_id, after_seq, segment):
                yield stored
                last = stored.seq
            while (item := await queue.get()) is not None:
                if item.seq > last:  # already sent from the backlog otherwise
                    yield item
                    last = item.seq
        finally:
            live.subscribers.discard(queue)

    async def shutdown(self) -> None:
        """Cancel live runners. Their runs stay `running` and continue from the checkpoint later."""
        tasks = [live.task for live in self._live.values() if live.task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _iterate(events: list[StoredEvent]) -> AsyncIterator[StoredEvent]:
    for stored in events:
        yield stored
