"""Tool "Entrauschte DNGs": the DNGs of the KI-Entrauschen in Immich and how their pixels are packed
(merge.DNG_MODES; before December 2026 always uncompressed).  The conversion itself is in main.py."""
from __future__ import annotations

import asyncio
import json
import logging
import struct
import time
from pathlib import Path

from . import merge as MG

log = logging.getLogger("darkroom.dngsize")

RANK = {"none": 0, "lossless": 1, "compact": 2, "small": 3}  # only downwards: the other way a file grows and wins nothing
HEAD = 256 * 1024
_SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 10: 8}


def packing(head: bytes) -> tuple[str | None, bool | None, bool]:
    """the first bytes of a DNG -> (how it is packed, written by Darkroom; None: not to be seen here, has a preview)"""
    try:
        e = {b"II": "<", b"MM": ">"}[head[:2]]
        at = struct.unpack_from(e + "I", head, 4)[0]
        tags = {}
        for k in range(struct.unpack_from(e + "H", head, at)[0]):
            t, typ, n = struct.unpack_from(e + "HHI", head, at + 2 + 12 * k)
            p = at + 10 + 12 * k
            if _SIZE.get(typ, 1) * n > 4:
                p = struct.unpack_from(e + "I", head, p)[0]
            tags[t] = (typ, n, p)
        typ, _, p = tags[259]
        comp = struct.unpack_from(e + ("H" if typ == 3 else "I"), head, p)[0]
    except (KeyError, struct.error):
        return None, None, False
    mode = {1: "none", 34892: "small", 7: "compact" if 50712 in tags else "lossless"}.get(comp)
    if 50708 not in tags:
        return mode, False, 330 in tags
    _, n, p = tags[50708]
    if p + n > len(head):
        return mode, None, 330 in tags
    return mode, head[p:p + n].rstrip(b"\0").decode("latin1") in MG.CAMERA_MODELS, 330 in tags


class Scan:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "dngsize.json"
        self.state: dict = {"running": False, "done": 0, "total": 0, "items": [], "scannedAt": None, "error": None}
        try:
            old = json.loads(self.path.read_text())
            if all("preview" in it for it in old["items"]):  # (else from before previews: search again)
                self.state |= old
        except Exception:
            pass
        self.task: asyncio.Task | None = None

    def start(self, photos, head_bytes, is_ours):
        if not self.state["running"]:
            self.state |= {"running": True, "done": 0, "total": 0, "error": None}
            self.task = asyncio.create_task(self._run(photos, head_bytes, is_ours))

    async def _run(self, photos, head_bytes, is_ours):
        st, items = self.state, []
        try:
            assets = await photos()
            st["total"] = len(assets)
            known = {it["id"]: (it["mode"], it["preview"]) for it in st["items"]}  # (a file never changes under its id)
            sem = asyncio.Semaphore(6)

            async def one(a):
                async with sem:
                    mode, preview = known.get(a["id"], (None, False))
                    if not mode:
                        try:
                            mode, ours, preview = packing(await head_bytes(a["id"], HEAD))
                            if ours is None:
                                ours = await is_ours(a["id"])
                            if not ours:
                                mode = None
                        except Exception as e:
                            log.warning("head %s: %s", a["id"], e)
                    if mode:
                        x = a.get("exifInfo") or {}
                        items.append({"id": a["id"], "name": a.get("originalFileName"), "mode": mode, "preview": preview, "size": x.get("fileSizeInByte"),
                                      "date": a.get("localDateTime") or a.get("fileCreatedAt"), "external": bool(a.get("libraryId")),
                                      "px": (a.get("width") or x.get("exifImageWidth") or 0) * (a.get("height") or x.get("exifImageHeight") or 0)})
                    st["done"] += 1

            await asyncio.gather(*(one(a) for a in assets))
            items.sort(key=lambda x: x["date"] or "", reverse=True)
            st |= {"items": items, "scannedAt": time.time()}
        except Exception as e:
            log.exception("dng scan")
            st["error"] = str(getattr(e, "detail", e))[:300]
        finally:
            st["running"] = False
            self.save()

    def replaced(self, old: str, new: dict):
        self.state["items"] = [{**it, **new} if it["id"] == old else it for it in self.state["items"]]
        self.save()

    def save(self):
        self.path.write_text(json.dumps({k: self.state[k] for k in ("items", "scannedAt")}))
