"""Keep a Mac awake while Atelier has a reason to."""
from __future__ import annotations

import asyncio
import os
import shutil
import sys
from collections.abc import Callable

LOOK_SECONDS = 15


def can_stay_awake() -> bool:
    """Whether this computer can be kept awake from here."""
    return sys.platform == "darwin" and shutil.which("caffeinate") is not None


async def stay_awake(how: Callable[[], str | None]) -> None:
    """Hold a ``caffeinate`` with the option that ``how`` names, or none, until stopped.

    :param how: ``-i`` keeps the computer awake, ``-s`` only on mains power, ``None`` lets it sleep.
    """
    have, holder = None, None
    try:
        while True:
            if have != (want := how()):
                now = await asyncio.create_subprocess_exec(
                    "caffeinate", want, "-w", str(os.getpid())) if want else None
                if holder:
                    holder.terminate()
                have, holder = want, now
            await asyncio.sleep(LOOK_SECONDS)
    finally:
        if holder:
            holder.terminate()
