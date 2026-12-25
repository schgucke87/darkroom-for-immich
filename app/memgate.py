"""Room in memory for big work in the background: a full-size RAW takes about 1 GB while it is
developed, KI-Entrauschen more than 2 GB. Several of them at once only as long as memory is free,
else one after the other. What the user opens in the editor never waits here.
"""
from __future__ import annotations

import asyncio
import contextlib
import contextvars
import logging
import time
from pathlib import Path

log = logging.getLogger("darkroom.memory")
SPARE = 1024  # MB left free for everything else
background = contextvars.ContextVar("background", default=False)  # set in jobs over many photos
_CG = Path("/sys/fs/cgroup")
_held: list[int] = []
_rss0 = 0
_queue = asyncio.Lock()


def _fields(path) -> dict[str, int]:
    out = {}
    try:
        for line in Path(path).read_text().splitlines():
            k, v = line.replace(":", " ").split()[:2]
            if v.isdigit():
                out[k] = int(v)
    except (OSError, ValueError):
        pass
    return out


def free_mb() -> int | None:
    """what can still be used: of the machine and, if set, of the container's limit"""
    m = _fields("/proc/meminfo").get("MemAvailable")
    free = None if m is None else m // 1024
    try:
        limit, used = (_CG / "memory.max").read_text().strip(), int((_CG / "memory.current").read_text())
        if limit.isdigit():
            left = (int(limit) - used + _fields(_CG / "memory.stat").get("inactive_file", 0)) >> 20
            free = left if free is None else min(free, left)
    except (OSError, ValueError):
        pass
    return free


def _rss() -> int:
    return _fields("/proc/self/status").get("VmRSS", 0) // 1024


def _fits(mb: int) -> bool:
    if not _held:
        return True  # alone: nothing to wait for
    free = free_mb()
    if free is None:
        return False
    still = max(0, sum(_held) - max(0, _rss() - _rss0))  # reserved by the others, not taken yet
    return free - still - SPARE >= mb


@contextlib.asynccontextmanager
async def room(mb: float, what: str = ""):
    """first come, first served"""
    global _rss0
    mb, t = int(mb), time.monotonic()
    async with _queue:
        while not _fits(mb):
            await asyncio.sleep(0.25)
        if not _held:
            _rss0 = _rss()
        _held.append(mb)
    if (w := time.monotonic() - t) > 1:
        log.info("%s: waited %.0fs for memory (%d MB needed, %s MB free)", what, w, mb, free_mb())
    try:
        yield
    finally:
        _held.remove(mb)


@contextlib.asynccontextmanager
async def room_bg(mb: float, what: str = ""):
    """only for background jobs"""
    if not background.get():
        yield
        return
    async with room(mb, what):
        yield


def pixels(asset: dict) -> float:
    """number of pixels of an Immich asset (unknown: 45 MP)"""
    x = asset.get("exifInfo") or {}
    try:
        return float(x.get("exifImageWidth") or asset["width"]) * float(x.get("exifImageHeight") or asset["height"]) or 45e6
    except (KeyError, TypeError, ValueError):
        return 45e6
