"""'Doppelte Fotos': the same shot twice in the library as different files - e.g. the camera's
file and a copy saved again by another program, a smaller copy, one rescued from a memory card.
(Immich itself only refuses files that are the same byte for byte.)

Candidates have the same capture time to the second (or whole hours apart with the same camera: a
time zone).  Their previews are then compared: only a picture that is the same all over is a sure
one.  A burst has the same second too, so anything that moved, or files the camera numbered one
after the other, is never sure.
"""
from __future__ import annotations

import asyncio
import io
import json
import logging
import re
import time
from datetime import datetime, timedelta
from pathlib import Path

import cv2
import numpy as np

from . import engine as E
from . import importer as IM

log = logging.getLogger("darkroom.duplicates")
VERSION = 1
SIZE = 1024  # long side of the compared pictures
HEAD = 160 * 1024  # enough for the headers (EXIF with its small picture, quantisation tables)
SAME, MAYBE = "sure", "unsure"
CROWD = 60  # more photos than this with the same second: no real capture time (scans, 1 Jan 1970 …)


# ---------------------------------------------------------------- comparing two pictures
def prepare(data: bytes) -> np.ndarray:
    """a preview as grey picture, long side at most SIZE"""
    g = IM._gray(data)
    k = SIZE / max(g.shape)
    return cv2.resize(g, (max(8, round(g.shape[1] * k)), max(8, round(g.shape[0] * k))), interpolation=cv2.INTER_AREA) if k < 1 else g


def compare(a: np.ndarray, b: np.ndarray) -> dict | None:
    """None: another picture. Else {status, why, diff, block, sim}: 'sure' only when nothing
    differs anywhere beyond what saving again does"""
    sb = IM._sig(b)
    sims = [float((IM._sig(np.rot90(a, k)) * sb).mean()) for k in range(4)]
    k = int(np.argmax([s + (0.02 if i == 0 else 0) for i, s in enumerate(sims)]))
    sim = sims[k]
    if sim < 0.9:
        return None
    out = {"status": MAYBE, "why": None, "sim": round(sim, 4)}
    if k:
        return out | {"why": "turned"}
    ra, rb = a.shape[1] / a.shape[0], b.shape[1] / b.shape[0]
    if abs(ra / rb - 1) > 0.012:
        return out | {"why": "crop"}
    if a.shape != b.shape:  # both a little below the size of the smaller one
        s = min(a.shape, b.shape)
        s = (max(8, round(s[1] * 0.75)), max(8, round(s[0] * 0.75)))
        a, b = (cv2.resize(x, s, interpolation=cv2.INTER_AREA) for x in (a, b))
    fa, fb = (cv2.GaussianBlur(x, (0, 0), 1.0).astype(np.float32) for x in (a, b))
    d = fa - fb
    h, w = (n // 16 * 16 for n in d.shape)
    blocks = np.abs(d[:h, :w]).reshape(h // 16, 16, w // 16, 16).mean((1, 3))
    diff, block = float(np.abs(d).mean()), float(blocks.max())
    win = cv2.createHanningWindow((a.shape[1], a.shape[0]), cv2.CV_32F)
    (dx, dy), _ = cv2.phaseCorrelate(fa - fa.mean(), fb - fb.mean(), win)
    shift = float(np.hypot(dx, dy))
    out |= {"diff": round(diff, 2), "block": round(block, 2), "shift": round(shift, 2)}
    if min(float(a.std()), float(b.std())) < 6 or max(b.shape) < 300 or min(b.shape) < 64:
        return out | {"why": "flat"}  # (almost) nothing to see: cannot tell
    # measured: saved again at quality 50-90 block 0.5-1, half size or noise up to 3.1; the
    # same scene moved by one pixel of a full-size photo 2.4 and shift 0.33, three pixels 11 and more
    # (the measured shift is unreliable between files of different sizes: below 1.5 it does not count)
    if diff <= 2 and block <= 3.5 and (shift <= 0.2 or block <= 1.5):
        return out | {"status": SAME}
    return out | {"why": "differs"}


# ---------------------------------------------------------------- what the file says about itself
def file_facts(head: bytes) -> dict:
    """from the first bytes of a JPEG: does it still carry the camera's own data (maker notes),
    how fine was it compressed (sum of the brightness table: smaller = finer)"""
    if head[:3] != b"\xff\xd8\xff":
        return {}
    from PIL import Image
    try:
        im = Image.open(io.BytesIO(head))
        out = {"maker": 0x927C in im.getexif().get_ifd(0x8769)}
        if im.quantization:
            out["quant"] = int(sum(im.quantization[min(im.quantization)]))
        return out
    except Exception:
        return {}


# ---------------------------------------------------------------- which one stays
_COPY_EXT = {"heic": 2, "heif": 2, "jpg": 1, "jpeg": 1}  # a phone's HEIC is the original, PNG / TIFF … a conversion


def rank(x: dict) -> tuple:
    """the bigger, the better: locked ones (versions, drafts) must stay - not those in a
    stack ("swap"): the better file can take their place there; then resolution, a live
    photo, the original's format, the camera's own data, finer compression, the bigger file"""
    px = (x.get("w") or 0) * (x.get("h") or 0)
    return (bool(x.get("lock")) and not x.get("swap"), round(np.log(px + 1) / 0.03), bool(x.get("live")), 3 if x["raw"] else _COPY_EXT.get(x["ext"], 0),
            bool(x.get("maker")), -(x.get("quant") or 9999), x.get("size") or 0, x["id"])


_NUM = re.compile(r"^(.*?)(\d+)$")


def numbered(a: dict, b: dict) -> bool:
    """IMG_1234 and IMG_1235: the camera took both, a burst"""
    ma, mb = (_NUM.match((x["name"] or "").rsplit(".", 1)[0]) for x in (a, b))
    return bool(ma and mb and ma[1].lower() == mb[1].lower() and len(ma[2]) == len(mb[2]) and 0 < abs(int(ma[2]) - int(mb[2])) <= 30)


def _when(s) -> datetime | None:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "")[:19])
    except ValueError:
        return None


def pair_key(a: str, b: str) -> str:
    return "|".join(sorted((a, b)))


class Scan:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "duplicates.json"
        self.pairs: dict[str, dict] = {}  # compared pairs: another run only looks at new photos
        self.facts: dict[str, dict] = {}  # file_facts of files already read
        self.ignored: set[str] = set()
        self.state: dict = {"running": False, "done": 0, "total": 0, "phase": None, "error": None, "items": [], "scannedAt": None, "photos": 0, "crowd": 0, "stop": False}
        try:
            d = json.loads(self.path.read_text())
            self.ignored = set(d.get("ignored") or [])
            self.state |= {k: d[k] for k in ("items", "scannedAt", "photos", "crowd") if k in d}
            if d.get("v") == VERSION:
                self.pairs = d.get("pairs") or {}
                self.facts = d.get("facts") or {}
            for it in self.state["items"]:
                self._upgrade(it)
        except Exception:
            pass

    @staticmethod
    def _upgrade(it: dict):
        """results from before files in a stack could be exchanged: the better file stays"""
        for x in it["assets"]:
            if (x.get("lock") or "").startswith("liegt in einem Stapel"):
                x["swap"] = True
        k = next(x for x in it["assets"] if x["id"] == it["keep"])
        best = max(it["assets"], key=rank)
        if k.get("swap") and not k.get("cmp") and best is not k and not best.get("stackId") and (best.get("cmp") or {}).get("why") == "better":
            k["cmp"] = best.pop("cmp") | {"why": "swap"}
            for x in it["assets"]:
                if (x.get("cmp") or {}).get("why") == "better":
                    x["cmp"]["why"] = None
            it["keep"] = best["id"]
            it["assets"] = [best] + [x for x in it["assets"] if x is not best]

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"v": VERSION, "pairs": self.pairs, "facts": self.facts, "ignored": sorted(self.ignored),
                                   **{k: self.state[k] for k in ("items", "scannedAt", "photos", "crowd")}}))
        tmp.replace(self.path)

    def ignore(self, ids: list[str]):
        """the user says: these are not the same - remembered"""
        self.ignored |= {pair_key(a, b) for i, a in enumerate(ids) for b in ids[i + 1:]}
        gone = set(ids)
        self.state["items"] = [it for it in self.state["items"] if {x["id"] for x in it["assets"]} != gone]
        self.save()

    def drop(self, ids):
        """these files are gone: out of their groups"""
        gone, left = set(ids), []
        for it in self.state["items"]:
            it["assets"] = [x for x in it["assets"] if x["id"] not in gone]
            if len(it["assets"]) > 1:
                if it["keep"] in gone:
                    it["keep"] = max(it["assets"], key=rank)["id"]
                left.append(it)
        self.state["items"] = left
        self.pairs = {k: v for k, v in self.pairs.items() if not gone & set(k.split("|"))}
        self.save()

    @staticmethod
    def candidates(photos: list[dict]) -> tuple[list[tuple[dict, dict, int]], int]:
        """(a, b, hours apart): the same second, or whole hours apart with the same camera;
        and how many photos were left out (CROWD)"""
        by: dict[datetime, list[dict]] = {}
        for x in photos:
            if t := _when(x["time"]):
                by.setdefault(t, []).append(x)
        crowd = sum(len(xs) for xs in by.values() if len(xs) > CROWD)
        by = {t: xs for t, xs in by.items() if len(xs) <= CROWD}
        out = []
        for t, xs in by.items():
            for i, a in enumerate(xs):
                out += [(a, b, 0) for b in xs[i + 1:] if a["raw"] == b["raw"]]
                if a.get("camera"):
                    for h in range(1, 15):
                        out += [(a, b, h) for b in by.get(t + timedelta(hours=h)) or [] if b.get("camera") == a["camera"] and a["raw"] == b["raw"]]
        return out, crowd

    def start(self, photos_fn, preview, details):
        """photos_fn() -> photos as `item`; preview(id) -> bytes; details(item): fills in file facts, lock, …"""
        if not self.state["running"]:
            self.state.update(running=True, done=0, total=0, phase="Fotos lesen", error=None, stop=False)
            self.task = asyncio.create_task(self._run(photos_fn, preview, details))
        return self.state

    async def _run(self, photos_fn, preview, details):
        st, t0 = self.state, time.time()
        try:
            photos = await photos_fn()
            found, crowd = self.candidates(photos)
            cand = [c for c in found if pair_key(c[0]["id"], c[1]["id"]) not in self.ignored]
            todo = [c for c in cand if pair_key(c[0]["id"], c[1]["id"]) not in self.pairs]
            st.update(phase="Paare vergleichen", total=len(todo), done=0, photos=len(photos), crowd=crowd, compared=len(todo))
            # one group of photos after the other: each preview is read once and then let go
            by_time: dict[str, list] = {}
            for c in todo:
                by_time.setdefault((c[0]["time"] or "")[:19], []).append(c)
            sem = asyncio.Semaphore(4)

            async def one(chunk):
                async with sem:
                    pics: dict[str, np.ndarray | None] = {}
                    for a, b, _ in chunk:
                        if st["stop"]:
                            return
                        for i in (a["id"], b["id"]):
                            if i not in pics:
                                try:
                                    pics[i] = await asyncio.to_thread(prepare, await preview(i))
                                except Exception as e:
                                    log.info("preview %s: %s", i, e)
                                    pics[i] = None
                        if pics[a["id"]] is not None and pics[b["id"]] is not None:
                            r = await asyncio.to_thread(compare, pics[a["id"]], pics[b["id"]])
                            self.pairs[pair_key(a["id"], b["id"])] = r or {"status": None}
                        st["done"] += 1
                        if st["done"] % 1000 == 0:
                            self.save()  # a restart in between does not lose it all

            await asyncio.gather(*(one(c) for c in by_time.values()))
            self.save()
            # stopped while comparing: what was found so far is still finished (stopping again ends that too)
            st.update(phase="Dateien prüfen", total=0, done=0, stop=False)
            links: dict[str, dict[str, dict]] = {}
            byid = {}
            for a, b, h in cand:
                r = self.pairs.get(pair_key(a["id"], b["id"]))
                if not r or not r["status"]:
                    continue
                r = dict(r)
                if numbered(a, b):
                    r |= {"status": MAYBE, "why": "burst"}
                elif h and r["status"] == SAME:
                    r |= {"status": MAYBE, "why": "time", "hours": h}
                links.setdefault(a["id"], {})[b["id"]] = r
                links.setdefault(b["id"], {})[a["id"]] = r
                byid[a["id"]], byid[b["id"]] = a, b
            sem = asyncio.Semaphore(8)

            async def look(x):
                async with sem:
                    if st["stop"]:
                        x["skip"] = True
                        return
                    try:
                        await details(x)
                    except Exception as e:
                        log.info("details %s: %s", x["id"], e)
                        x["lock"] = "nicht lesbar"
                    st["done"] += 1

            st["total"] = len(byid)
            await asyncio.gather(*(look(x) for x in byid.values()))
            byid = {i: x for i, x in byid.items() if not x.get("skip")}
            items, left = [], sorted(byid.values(), key=rank, reverse=True)
            for status in (SAME, MAYBE):  # the sure ones first; of those only the best is looked at again
                rest = []
                while left:  # the best one with everything that equals it, then the next
                    k = left.pop(0)
                    part = [x | {"cmp": links[k["id"]][x["id"]]} for x in left if links[k["id"]].get(x["id"], {}).get("status") == status
                            and not (x.get("stackId") and x.get("stackId") == k.get("stackId"))]
                    if status == SAME and k.get("lock") and not k.get("swap") and any(rank(x)[1:] > rank(k)[1:] for x in part):
                        # the worse file stays only because it must: nothing to tick beforehand
                        for x in part:
                            if rank(x)[1:] > rank(k)[1:]:
                                x["cmp"] = x["cmp"] | {"why": "better"}
                        items.append({"status": MAYBE, "keep": k["id"], "time": k["time"], "assets": [k, *part]})
                    elif status == SAME and not k.get("stackId") and any(x.get("swap") for x in part):
                        # the better one takes the place of the other in its stack: shown to the user first
                        for x in part:
                            if x.get("swap"):
                                x["cmp"] = x["cmp"] | {"why": "swap"}
                        items.append({"status": MAYBE, "keep": k["id"], "time": k["time"], "assets": [k, *part]})
                    elif part:
                        items.append({"status": status, "keep": k["id"], "time": k["time"], "assets": [k, *part]})
                    used = {x["id"] for x in part}
                    left = [x for x in left if x["id"] not in used]
                    rest.append(k)
                left = rest
            items.sort(key=lambda i: i["time"] or "", reverse=True)
            st.update(items=items, crowd=crowd, photos=len(photos), scannedAt=time.time())
            log.info("duplicates: %d photos, %d candidates, %d groups (%.1fs)", len(photos), len(cand), len(items), time.time() - t0)
        except Exception as e:
            log.exception("duplicates scan")
            st["error"] = str(getattr(e, "detail", e))[:300]
        finally:
            st.update(running=False, phase=None)
            self.save()
