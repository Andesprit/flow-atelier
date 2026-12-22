"""Keep a Mac awake while Atelier has a reason to."""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import sys
from collections.abc import Callable

logger = logging.getLogger(__name__)

LOOK_SECONDS = 15


def can_stay_awake() -> bool:
    """Whether this computer can be kept awake from here."""
    return sys.platform == "darwin" and shutil.which("caffeinate") is not None


async def stay_awake(how: Callable[[], str | None]) -> None:
    """Hold a ``caffeinate`` with the option that ``how`` names, or none, until stopped.

    :param how: ``-i`` keeps the computer awake, ``-s`` only on mains power, ``None`` lets it sleep.
    """
    have: str | None = None
    holder: asyncio.subprocess.Process | None = None

    def let_go() -> None:
        if holder:
            with contextlib.suppress(ProcessLookupError):  # Somebody else ended it.
                holder.terminate()

    try:
        while True:
            if holder and holder.returncode is not None:
                have = holder = None
            if have != (want := how()):
                try:
                    now = await asyncio.create_subprocess_exec(
                        "caffeinate", want, "-w", str(os.getpid())) if want else None
                except OSError as exc:
                    logger.warning("could not keep this computer awake: %s", exc)
                else:
                    let_go()
                    have, holder = want, now
            await asyncio.sleep(LOOK_SECONDS)
    finally:
        let_go()
