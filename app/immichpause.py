"""Immich's job queues (machine learning, videos …) paused while Darkroom needs the graphics card
or the memory itself; afterwards they go on. Off unless switched on in the settings.

Only what Darkroom paused is resumed: a queue the user paused stays that way. What is paused is
written down before it happens, so that it goes on again after a crash too, and resuming is
repeated until Immich has taken it.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from pathlib import Path

log = logging.getLogger("darkroom.pause")
QUEUES = {"smartSearch": "Smart Search (KI)", "faceDetection": "Gesichter erkennen (KI)", "ocr": "Texterkennung (KI)", "videoConversion": "Videos umwandeln",
          "facialRecognition": "Gesichter zuordnen", "duplicateDetection": "Duplikate suchen", "thumbnailGeneration": "Miniaturen"}
DEFAULT = {"on": False, "when": "denoise", "queues": ["smartSearch", "faceDetection", "ocr", "videoConversion"]}
WHEN = ("denoise", "all")
LINGER = 30  # s after the last work before Immich goes on (the next photo may need it again)
RETRY = 30


def clean(v) -> dict:
    """a valid setting from whatever is stored or sent; ValueError: not usable"""
    if not isinstance(v, dict) or not isinstance(v.get("on"), bool) or v.get("when") not in WHEN or not isinstance(v.get("queues"), list):
        raise ValueError("pause")
    return {"on": v["on"], "when": v["when"], "queues": [q for q in QUEUES if q in v["queues"]]}


class Pauser:
    def __init__(self, path: Path, cfg):
        self.path, self.cfg = path, cfg
        self.held = {"denoise": 0, "all": 0}
        self.error: str | None = None
        self.on_change = lambda: None
        self._lock = asyncio.Lock()
        self._later: asyncio.Task | None = None
        self._lingers = self._closed = False
        try:
            self.ours = [q for q in json.loads(path.read_text()) if q in QUEUES]
        except (OSError, ValueError, TypeError):
            self.ours = []
        self.immich = None

    def _save(self):
        if self.ours:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(self.ours))
        else:
            self.path.unlink(missing_ok=True)

    def _active(self) -> bool:
        c = self.cfg()
        return c["on"] and not self._closed and (self._lingers or self.held["denoise"] > 0 or (c["when"] == "all" and self.held["all"] > 0))

    async def _put(self, name: str, paused: bool | None) -> bool:
        """changes the queue (None: nothing) -> is it paused?"""
        r = await asyncio.wait_for(self.immich.queue_update(name, {} if paused is None else {"isPaused": paused}), 8)
        return bool((r or {}).get("isPaused"))

    def _reason(self, e: Exception) -> str:
        st = getattr(e, "status", None)
        if st in (401, 403):
            return "Der API-Key darf Immichs Aufgaben nicht anhalten: Er muss einem Admin gehören und die Berechtigung „queue.update“ haben."
        if st in (404, 405):
            return "Diese Immich-Version kann das nicht (ab 2.4)."
        return f"Immich: {e or type(e).__name__}"[:300]

    async def check(self) -> str | None:
        """may the API key do it? (an update without a change) -> what is wrong"""
        try:
            await self._put("smartSearch", None)
            self.error = None
        except Exception as e:  # noqa: BLE001
            self.error = self._reason(e)
        return self.error

    async def sync(self):
        """brings Immich to what is wanted now; errors never stop Darkroom's own work"""
        async with self._lock:
            want = self.cfg()["queues"] if self._active() else []
            for q in [q for q in self.ours if q not in want]:
                try:
                    await self._put(q, False)
                except Exception as e:  # noqa: BLE001
                    self.error = self._reason(e)
                    log.warning("Immich queue %s not resumed (%s), trying again", q, e)
                    if not self._closed:
                        self._plan(RETRY)
                    continue
                self.ours.remove(q)
                self._save()
                log.info("Immich queue %s goes on", q)
            for q in [q for q in want if q not in self.ours]:
                try:
                    if await self._put(q, None):
                        continue  # paused by the user
                    self.ours.append(q)
                    self._save()
                    await self._put(q, True)
                    self.error = None
                    log.info("Immich queue %s paused", q)
                except Exception as e:  # noqa: BLE001
                    if getattr(e, "status", None) == 400:
                        continue  # not known to this Immich version
                    self.error = self._reason(e)
                    log.warning("Immich queue %s not paused: %s", q, e)
                    break
            self.on_change()

    def _plan(self, s: float):
        async def later():
            await asyncio.sleep(s)
            self._later = None
            self._lingers = False
            await self.sync()

        if self._later is None:
            self._later = asyncio.create_task(later())

    @contextlib.asynccontextmanager
    async def hold(self, kind: str):
        """kind: "denoise", or "all" for the other big jobs"""
        self.held[kind] += 1
        try:
            if self._active():
                await self.sync()
            yield
        finally:
            was = self._active()
            self.held[kind] -= 1
            if was and not self._active():
                self._lingers = True
                if self._later:
                    self._later.cancel()
                    self._later = None
                self._plan(LINGER)

    def start(self, immich):
        """left paused by a crash: goes on, unless a job taken up again needs it"""
        self.immich = immich
        if self.ours:
            self._plan(LINGER)

    async def close(self):
        """Darkroom ends (perhaps for good): nothing stays paused"""
        self._closed = True
        if self._later:
            self._later.cancel()
        if self.ours:
            await self.sync()

    def public(self) -> dict:
        return {"paused": [QUEUES[q] for q in self.ours], "error": self.error}
