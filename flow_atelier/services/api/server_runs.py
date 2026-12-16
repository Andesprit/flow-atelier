"""Runs that belong to the server instead of the page that started them."""
from __future__ import annotations

import asyncio
from collections.abc import Coroutine
from typing import Any


class ServerRuns:
    """Every run this server started for a page, a phone or an editor.

    Plain asyncio tasks rather than an anyio task group: a cancelled group
    cancels again at every await, which cuts short the engine's own cleanup
    and leaves a stopped run saved as still running.
    """

    def __init__(self) -> None:
        self._tasks: set[asyncio.Task[Any]] = set()

    def start(self, work: Coroutine[Any, Any, None]) -> asyncio.Task[None]:
        """Run ``work`` until it ends or the server stops.

        :param work: drives one run; it must handle its own errors.
        :returns: the task, so the run can be cancelled on its own.
        """
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def stop(self) -> None:
        """Cancel every run and wait until each has cleaned up after itself."""
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
