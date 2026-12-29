"""Thumbnails of Darkroom's own DNGs, from the preview inside the file.

Immich 4 develops a DNG itself and brightens dark photos while doing so (up to 16 times), unless "Eingebettete
Vorschau bevorzugen" is on: a denoised night photo then looks totally overexposed.  Every DNG Darkroom writes has
the photo in it as a JPEG in full size; only that part of the file is fetched (byte range)."""
from __future__ import annotations

import asyncio
import io
import logging
import re
import struct
import time
from pathlib import Path

from starlette.concurrency import run_in_threadpool

from . import dngsize as DS

log = logging.getLogger("darkroom.dngview")
NAME = re.compile(r"-(Enhanced-NR|HDR|Pano)\.dng$", re.I)  # what Darkroom names its DNGs
SIZES = {"thumbnail": (400, 82), "preview": (1440, 88)}
KEEP = 4000  # files
MAX_JPEG = 120 * 2**20


class NoPreview(Exception):
    pass


def preview_at(head: bytes, base: int = 0) -> tuple[int, int] | int:
    """the first bytes of one of our DNGs -> (offset, length) of the JPEG; an int: read the directory there first
    (then again with head = the bytes from there on and base = that offset)"""
    e = {b"II": "<", b"MM": ">"}.get(head[:2]) if not base else "<"
    if not e:
        raise NoPreview("kein TIFF")

    def ifd(at):
        out = {}
        for k in range(struct.unpack_from(e + "H", head, at)[0]):
            t, typ, n = struct.unpack_from(e + "HHI", head, at + 2 + 12 * k)
            out[t] = (n, struct.unpack_from(e + ("H" if typ == 3 else "I"), head, at + 10 + 12 * k)[0])
        return out

    try:
        at = 0
        if not base:
            sub = ifd(struct.unpack_from(e + "I", head, 4)[0]).get(330)
            if not sub or sub[0] != 1:
                raise NoPreview("ohne Vorschau")
            at = sub[1]
            if at + 2000 > len(head):
                return at
        d = ifd(at)
        (n, off), (_, size) = d[273], d[279]
        if n != 1 or d[259][1] != 7 or not 100 < size < MAX_JPEG:
            raise NoPreview("unbekannter Aufbau")
        return off, size
    except (KeyError, struct.error) as x:
        raise NoPreview(f"nicht lesbar: {x}")


class Views:
    def __init__(self, data_dir: Path):
        self.dir = data_dir / "dngviews"
        self.ours: set[str] = set()  # ids of DNGs with one of our names
        self.none: set[str] = set()  # … whose file has no preview (older ones)
        self._sem = asyncio.Semaphore(3)
        self._locks: dict[str, asyncio.Lock] = {}
        self._listed = 0.0
        self._listing: asyncio.Task | None = None

    def note(self, asset_id: str, name: str | None):
        if name and NAME.search(name):
            self.ours.add(asset_id)

    async def _list(self, photos):
        try:
            for a in await photos():
                self.note(a["id"], a.get("originalFileName"))
            self._listed = float("inf")
        except Exception as x:
            self._listed = time.monotonic() + 60  # try again later
            log.info("DNGs not listed: %s", x)

    async def known(self, asset_id: str, photos) -> bool:
        """after a start the library may not have been asked for yet: list the DNGs once"""
        if asset_id not in self.ours and time.monotonic() > self._listed:
            if not self._listing or self._listing.done():
                self._listing = asyncio.create_task(self._list(photos))
            try:
                await asyncio.wait_for(asyncio.shield(self._listing), 5)
            except asyncio.TimeoutError:
                pass
        return asset_id in self.ours

    async def _jpeg(self, asset_id: str, read) -> bytes:
        head = await read(asset_id, 0, DS.HEAD)
        if DS.packing(head)[1] is False:
            raise NoPreview("nicht von Darkroom")
        at = preview_at(head)
        if isinstance(at, int):
            at = preview_at(await read(asset_id, at, 4096), at)
        off, size = at
        jpg = head[off:off + size] if off + size <= len(head) else await read(asset_id, off, size)
        if len(jpg) != size or jpg[:2] != b"\xff\xd8":
            raise NoPreview("kein JPEG")
        return jpg

    def _small(self, asset_id: str, jpg: bytes):
        from PIL import Image

        self.dir.mkdir(parents=True, exist_ok=True)
        old = sorted(self.dir.glob("*.jpg"), key=lambda f: f.stat().st_mtime)
        for f in old[:max(0, len(old) - KEEP)]:
            f.unlink(missing_ok=True)
        with Image.open(io.BytesIO(jpg)) as im:
            im.draft("RGB", (2880, 2880))
            im = im.convert("RGB")
            for kind, (px, q) in SIZES.items():  # (Immich: the short side of the small one)
                s = min(1.0, px / (min(im.size) if kind == "thumbnail" else max(im.size)))
                v = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS, reducing_gap=2.0)
                tmp = self.dir / f"{asset_id}-{kind}.part"
                v.save(tmp, "JPEG", quality=q)
                tmp.replace(self.dir / f"{asset_id}-{kind}.jpg")

    async def get(self, asset_id: str, size: str, read) -> Path | bytes | None:
        """the picture as a file (thumbnail, preview) or as it is in the DNG (fullsize); None: take Immich's"""
        if asset_id in self.none:
            return None
        f = self.dir / f"{asset_id}-{size}.jpg"
        if size in SIZES and f.exists():
            return f
        lock = self._locks.setdefault(asset_id, asyncio.Lock())
        try:
            async with lock:
                if size in SIZES and f.exists():
                    return f
                async with self._sem:
                    jpg = await self._jpeg(asset_id, read)
                    if size not in SIZES:
                        return jpg
                    await run_in_threadpool(self._small, asset_id, jpg)
                    return f
        except NoPreview as x:
            self.none.add(asset_id)
            log.info("DNG %s: %s", asset_id, x)
        except Exception as x:  # (Immich busy, disk full …: its own picture, next time again)
            log.warning("DNG view %s: %s", asset_id, x)
        finally:
            self._locks.pop(asset_id, None)
        return None
