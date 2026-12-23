"""'Nicht im Album': the photos before and after are in an album, the one in between is not.

The timeline (one photo per stack) is walked through once per album: between two photos of the
album that follow each other closely lies a short run of photos that are not in it.  How sure that
is depends on what is around: nearly everything there in the album, the same camera, not already
sorted into another album.  Nothing is changed by itself - left out on purpose looks just the same.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

log = logging.getLogger("darkroom.albumgaps")
RUN, RUN_SURE = 10, 3  # so many photos in a row are looked at / still likely forgotten
SPAN, SPAN_SURE = 24 * 3600, 3 * 3600  # seconds between the album's photos before and after
AROUND = 5  # photos looked at on each side
SMALL = 4  # albums with fewer photos say nothing


def stamp(s) -> float | None:
    try:
        return (datetime.fromisoformat(str(s).replace("Z", "")[:19]) - datetime(1970, 1, 1)).total_seconds()
    except ValueError:
        return None


def _stem(name: str) -> str:
    return re.sub(r"( ?\(\d+\)|[ _-](edited|bearbeitet|kopie|copy|edit\d*))+$", "", (name or "").rsplit(".", 1)[0].lower())


def find(photos: list[dict], albums: list[dict], ignored=frozenset()) -> list[dict]:
    """photos: {id, t, name, camera}, sorted by time; albums: {id, name, ids: set, look: False = only to
    know what is sorted already}"""
    pos = {p["id"]: i for i, p in enumerate(photos)}
    names = {a["id"]: a["name"] for a in albums}
    member: dict[str, set[str]] = {}
    for a in albums:
        for i in a["ids"]:
            member.setdefault(i, set()).add(a["id"])
    out = []
    for al in albums:
        idx = sorted(pos[i] for i in al["ids"] if i in pos)
        if len(idx) < SMALL or not al.get("look", True):
            continue
        inside = set(idx)

        def side(i: int, step: int) -> tuple[int, int]:
            """from the album's photo i outwards: photos within half a day, how many of them in the album"""
            n = hit = 0
            for j in range(i, i + step * AROUND, step):
                if not 0 <= j < len(photos) or abs(photos[j]["t"] - photos[i]["t"]) > SPAN / 2:
                    break
                n += 1
                hit += j in inside
            return n, hit

        for a, b in zip(idx, idx[1:]):
            run = b - a - 1
            span = photos[b]["t"] - photos[a]["t"]
            if not 1 <= run <= RUN or span > SPAN:
                continue
            sides = side(a, -1), side(b, 1)
            if any(hit < 2 or hit / n < 0.5 for n, hit in sides):
                continue  # the album is only a selection here
            dense = all(hit >= 3 and hit / n >= 0.8 for n, hit in sides)
            near = [photos[j] for j in range(max(0, a - AROUND + 1), min(len(photos), b + AROUND)) if j in inside]
            cams, stems = {p["camera"] for p in near}, {_stem(p["name"]) for p in near}
            around = member.get(photos[a]["id"], set()) & member.get(photos[b]["id"], set())
            missing = []
            for p in photos[a + 1:b]:
                if f"{al['id']}|{p['id']}" in ignored:
                    continue
                other = member.get(p["id"], set()) - around
                why = ("album" if other else "twin" if _stem(p["name"]) in stems else "nocam" if not p["camera"] and None not in cams
                       else "camera" if p["camera"] not in cams else "long" if run > RUN_SURE else "time" if span > SPAN_SURE else None if dense else "sparse")
                missing.append(p | {"why": why, "albums": sorted(names[i] or "" for i in other)})
            if missing:
                out.append({"album": al["id"], "name": al["name"], "status": "unsure" if any(p["why"] for p in missing) else "sure", "span": int(span),
                            "photos": missing, "before": [photos[j] for j in (a - 1, a) if j in inside], "after": [photos[j] for j in (b, b + 1) if j in inside]})
    out.sort(key=lambda g: g["photos"][0]["t"], reverse=True)
    return out


class Scan:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "albumgaps.json"
        self.ignored: set[str] = set()  # "album|photo"
        self.state: dict = {"running": False, "done": 0, "total": 0, "phase": None, "error": None, "items": [], "scannedAt": None, "photos": 0, "albums": 0,
                            "skip": {}, "stop": False}  # skip: album id -> name, not looked at
        self.undo: tuple[dict, list] | None = None  # what the last adding did, the list before
        try:
            d = json.loads(self.path.read_text())
            self.ignored = set(d.get("ignored") or [])
            self.state |= {k: d[k] for k in ("items", "scannedAt", "photos", "albums", "skip") if k in d}
        except Exception:
            pass

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"ignored": sorted(self.ignored), **{k: self.state[k] for k in ("items", "scannedAt", "photos", "albums", "skip")}}))
        tmp.replace(self.path)

    def known(self, album: str) -> set[str]:
        return {p["id"] for g in self.state["items"] if g["album"] == album for p in g["photos"]}

    def drop(self, album: str, ids):
        ids, left = set(ids), []
        for g in self.state["items"]:
            if g["album"] == album:
                g = g | {"photos": [p for p in g["photos"] if p["id"] not in ids]}
            if g["photos"]:
                left.append(g)
        self.state["items"] = left
        self.save()

    def ignore(self, album: str, ids):
        """left out on purpose: not suggested again"""
        self.ignored |= {f"{album}|{i}" for i in ids}
        self.undo = None
        self.drop(album, ids)

    def skip(self, album: str, name: str | None, on: bool):
        if on:
            self.state["skip"][album] = name or ""
            self.state["items"] = [g for g in self.state["items"] if g["album"] != album]
            self.undo = None
        else:
            self.state["skip"].pop(album, None)
        self.save()

    def start(self, photos_fn, albums_fn, ids_fn):
        """photos_fn() -> (photos, {id of any photo of a stack -> the one on top}); albums_fn() -> [{id, name, look}]; ids_fn(album) -> ids"""
        if not self.state["running"]:
            self.state.update(running=True, done=0, total=0, phase="Fotos lesen", error=None, stop=False)
            self.task = asyncio.create_task(self._run(photos_fn, albums_fn, ids_fn))
        return self.state

    async def _run(self, photos_fn, albums_fn, ids_fn):
        st, t0 = self.state, time.time()
        try:
            photos, top = await photos_fn()
            albums = [a for a in await albums_fn() if a["id"] not in st["skip"]]
            st.update(phase="Alben lesen", total=len(albums), done=0)
            sem = asyncio.Semaphore(4)

            async def read(a):
                async with sem:
                    if not st["stop"]:
                        a["ids"] = {top.get(i, i) for i in await ids_fn(a["id"])}
                        st["done"] += 1

            await asyncio.gather(*(read(a) for a in albums))
            albums = [a for a in albums if "ids" in a]
            st.update(phase="Vergleichen", total=0, done=0)
            items = await asyncio.to_thread(find, photos, albums, frozenset(self.ignored))
            items = [g for g in items if g["album"] not in st["skip"]]
            st.update(items=items, photos=len(photos), albums=sum(a.get("look", True) for a in albums), scannedAt=time.time())
            self.undo = None
            log.info("album gaps: %d photos, %d albums, %d gaps (%.1fs) %s", len(photos), len(albums), len(items), time.time() - t0, dict(Counter(g["status"] for g in items)))
        except Exception as e:
            log.exception("album gaps")
            st["error"] = str(getattr(e, "detail", e))[:300]
        finally:
            st.update(running=False, phase=None)
            self.save()
