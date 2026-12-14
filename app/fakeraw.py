"""'Falsche RAWs': files with a RAW name (.CR3, .NEF, ...) that hold a JPEG,
PNG or HEIC.  iCloud / Apple Photos exports edited RAW photos like that: the
rendered JPEG under the camera file's name.

The file name alone decides nothing here: the first bytes of the file do
("magic numbers").  Results are kept in DATA/filekinds.json (asset id -> kind),
so lists and the editor know them without asking Immich again.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path

from . import engine as E

log = logging.getLogger("darkroom.fakeraw")

HEAD = 64  # bytes needed to tell the formats apart
FAKE = {"jpeg", "png", "heic", "avif", "webp"}
EXT = {"jpeg": ("jpg", "image/jpeg"), "png": ("png", "image/png"), "heic": ("heic", "image/heic"),
       "avif": ("avif", "image/avif"), "webp": ("webp", "image/webp")}
LABEL = {"jpeg": "JPEG", "png": "PNG", "heic": "HEIC", "avif": "AVIF", "webp": "WebP"}
_HEIC_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"}


def classify(head: bytes) -> str:
    """'raw' (a camera file or anything unknown), or the real format of the file"""
    b = bytes(head[:HEAD])
    if b[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp"
    if b[4:8] == b"ftyp":
        brand = b[8:12]
        if brand in (b"avif", b"avis"):
            return "avif"
        if brand in _HEIC_BRANDS:
            return "heic"
        return "raw"  # 'crx ' = Canon CR3
    return "raw"  # TIFF based (CR2, NEF, ARW, DNG ...), ORF, RW2, RAF, unknown


class FileKinds:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "filekinds.json"
        self.kinds: dict[str, str] = {}
        try:
            self.kinds = json.loads(self.path.read_text())
        except Exception:
            pass
        self._dirty = False

    def get(self, asset_id: str) -> str | None:
        return self.kinds.get(asset_id)

    def put(self, asset_id: str, kind: str, save: bool = True):
        if self.kinds.get(asset_id) != kind:
            self.kinds[asset_id] = kind
            self._dirty = True
        if save:
            self.save()

    def forget(self, asset_id: str):
        if self.kinds.pop(asset_id, None) is not None:
            self.save(force=True)

    def save(self, force: bool = False):
        if self._dirty or force:
            tmp = self.path.with_suffix(".part")
            tmp.write_text(json.dumps(self.kinds))
            tmp.replace(self.path)
            self._dirty = False

    def fake(self, asset: dict) -> str | None:
        """the real format of a RAW-named file that is none (known ones only)"""
        k = self.kinds.get(asset.get("id") or "")
        return k if k in FAKE and E.is_raw_name(asset.get("originalFileName") or "") else None

    def is_raw(self, asset: dict) -> bool:
        return E.is_raw_name(asset.get("originalFileName") or "") and self.kinds.get(asset.get("id") or "") not in FAKE


KINDS: FileKinds | None = None  # set by main at start


def init(data_dir: Path) -> FileKinds:
    global KINDS
    KINDS = FileKinds(data_dir)
    return KINDS


def is_raw(asset: dict) -> bool:
    return KINDS.is_raw(asset) if KINDS else E.is_raw_name(asset.get("originalFileName") or "")


class Scan:
    """Every RAW-named photo in Immich, sorted into real and fake ones."""

    def __init__(self, immich_getter, kinds: FileKinds, data_dir: Path):
        self._immich = immich_getter
        self.kinds = kinds
        self.path = data_dir / "fakeraw.json"
        self.state: dict = {"running": False, "done": 0, "total": 0, "items": [], "scannedAt": None, "raws": 0}
        try:
            self.state |= json.loads(self.path.read_text()) | {"running": False}
        except Exception:
            pass
        self.task: asyncio.Task | None = None

    @property
    def immich(self):
        return self._immich()

    async def _raw_named(self) -> list[dict]:
        """Immich searches file names by substring: one search per extension"""
        found: dict[str, dict] = {}
        for ext in sorted(E.RAW_EXTENSIONS):
            page = 1
            while True:
                res = await self.immich.search_metadata(
                    {"originalFileName": f".{ext}", "type": "IMAGE", "withExif": True, "page": page, "size": 1000})
                items = res["assets"]["items"]
                for a in items:
                    if E.is_raw_name(a.get("originalFileName") or "") and not a.get("isTrashed"):
                        found[a["id"]] = a
                if not res["assets"].get("nextPage") or not items:
                    break
                page += 1
        return list(found.values())

    @staticmethod
    def item(a: dict, kind: str) -> dict:
        x = a.get("exifInfo") or {}
        return {"id": a["id"], "name": a.get("originalFileName"), "kind": kind, "label": LABEL.get(kind, kind),
                "date": a.get("localDateTime") or a.get("fileCreatedAt"), "size": x.get("fileSizeInByte"),
                "live": bool(a.get("livePhotoVideoId")), "external": bool(a.get("libraryId")),
                "camera": " ".join(v for v in (x.get("make"), x.get("model")) if v) or None}

    def start(self, head_bytes) -> dict:
        if not self.state["running"]:
            self.state |= {"running": True, "done": 0, "total": 0, "error": None}
            self.task = asyncio.create_task(self._run(head_bytes))
        return self.state

    async def _run(self, head_bytes):
        st = self.state
        t0 = time.time()
        try:
            assets = await self._raw_named()
            st["total"] = len(assets)
            sem = asyncio.Semaphore(8)
            fakes = []

            async def one(a):
                async with sem:
                    kind = self.kinds.get(a["id"])
                    if kind is None:
                        try:
                            kind = classify(await head_bytes(a))
                            self.kinds.put(a["id"], kind, save=False)
                        except Exception as e:  # unreadable: counts as real
                            log.warning("head %s: %s", a["id"], e)
                            kind = "raw"
                    if kind in FAKE:
                        fakes.append(self.item(a, kind))
                    st["done"] += 1
                    if st["done"] % 200 == 0:
                        self.kinds.save()

            await asyncio.gather(*(one(a) for a in assets))
            self.kinds.save()
            fakes.sort(key=lambda x: x["date"] or "", reverse=True)
            st |= {"items": fakes, "raws": len(assets), "scannedAt": time.time(), "seconds": round(time.time() - t0, 1)}
            log.info("fake raw scan: %d RAW names, %d fake (%.1fs)", len(assets), len(fakes), time.time() - t0)
        except Exception as e:
            log.exception("fake raw scan")
            st["error"] = str(getattr(e, "detail", e))[:300]
        finally:
            st["running"] = False
            self.save()

    def drop(self, ids):
        ids = set(ids)
        self.state["items"] = [it for it in self.state["items"] if it["id"] not in ids]
        self.save()

    def save(self):
        keep = {k: self.state.get(k) for k in ("items", "scannedAt", "raws", "seconds")}
        self.path.write_text(json.dumps(keep))
