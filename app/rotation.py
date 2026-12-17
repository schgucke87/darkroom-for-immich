"""Find photos that are not the right way up (tool "Falsch gedreht").

Typical: cameras without an orientation sensor (older compacts) store portrait shots
lying on their side; scans; photos turned wrongly by hand.  For every photo, the
small preview Immich shows is turned four ways (0, 90, 180, 270 degrees clockwise)
and each turn is shown to Immich's CLIP model (the one behind Smart Search, as for the
KI-Automatik).  A photo the right way up looks more like an ordinary photo of
something ("a photo of a city street", ...) and less like "a photo lying on its side":
the turn that does so best wins.  Faces Immich found in the photo as it is count for
'already upright' (its face detection hardly finds faces lying on their side).

Results are cached per photo (DATA/rotation.json); a scan only asks for new photos.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path

import cv2
import numpy as np

from . import scene as SC

log = logging.getLogger("darkroom.rotation")

VERSION = 1
UP = [p for _, _, ps in SC.SCENES for p in ps] + ["a photo", "a picture of something", "a snapshot"]
TURNED = ["a photo rotated by 90 degrees, lying on its side", "an upside down photo", "a sideways photo",
          "a rotated image, turned the wrong way"]
SCALE = 100.0         # CLIP's logit scale
MIN_P = 0.5           # suggested when the best turn has at least this share ...
MIN_GAIN = 0.2        # ... and that much more than 'as it is'
SURE_P = 0.8
LABEL = {1: "90° im Uhrzeigersinn", 2: "180°", 3: "90° gegen den Uhrzeigersinn"}


def turn_scores(embs: list[np.ndarray], text: dict[str, np.ndarray]) -> list[float]:
    """for the 4 turns: how much it looks like an upright photo (higher = more)"""
    up = np.stack([text[p] for p in UP])
    tu = np.stack([text[p] for p in TURNED])
    out = []
    for e in embs:
        s_up = np.sort(up @ e)[-5:].mean()   # its best descriptions of something
        s_tu = float((tu @ e).max())
        out.append(float(s_up - 0.5 * s_tu))
    return out


def decide(scores: list[float], faces: int = 0) -> dict:
    s = np.asarray(scores, np.float64) * SCALE
    if faces:  # faces found as it is: that is upright (unless CLIP is very sure)
        s[0] += 2.0 + min(faces, 3)
    p = np.exp(s - s.max())
    p /= p.sum()
    best = int(p.argmax())
    out = {"p": [round(float(x), 4) for x in p], "rot": 0, "status": "ok"}
    if best and p[best] >= MIN_P and p[best] - p[0] >= MIN_GAIN:
        out.update(rot=best, status="sure" if p[best] >= SURE_P else "unsure")
    return out


def turns(img_bytes: bytes, size: int = 256) -> list[bytes]:
    """the preview turned 0/90/180/270 degrees clockwise, as JPEGs for the model"""
    a = cv2.imdecode(np.frombuffer(img_bytes, np.uint8), cv2.IMREAD_COLOR)
    if a is None:
        raise ValueError("Vorschau nicht lesbar")
    h, w = a.shape[:2]
    k = size / max(h, w)
    if k < 1:
        a = cv2.resize(a, (max(1, round(w * k)), max(1, round(h * k))), interpolation=cv2.INTER_AREA)
    out = []
    for r in range(4):
        t = np.rot90(a, k=-r) if r else a  # np.rot90 turns counter-clockwise for k > 0
        ok, b = cv2.imencode(".jpg", np.ascontiguousarray(t), [cv2.IMWRITE_JPEG_QUALITY, 90])
        out.append(b.tobytes())
    return out


class RotationScan:
    def __init__(self, data_dir: Path):
        self.path = Path(data_dir) / "rotation.json"
        self.cache: dict[str, dict] = {}
        try:
            c = json.loads(self.path.read_text())
            if c.get("v") == VERSION:
                self.cache = c.get("items") or {}
        except Exception:
            pass
        self.state: dict = {"running": False, "done": 0, "total": 0, "phase": None, "error": None, "items": [], "scannedAt": None,
                            "album": None, "stop": False}
        self._dirty = 0

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"v": VERSION, "items": self.cache}))
        tmp.replace(self.path)
        self._dirty = 0

    def drop(self, ids):
        ids = set(ids)
        self.state["items"] = [it for it in self.state["items"] if it["id"] not in ids]
        for i in ids:
            self.cache.pop(i, None)
        self.save()

    def mark(self, asset_id: str, rot: int):
        """the user says: this turn is right (0 = leave it) - remembered, not asked again"""
        c = self.cache.get(asset_id)
        if c:
            c["user"] = rot
        if rot == 0:  # stays as it is: out of the list
            self.state["items"] = [it for it in self.state["items"] if it["id"] != asset_id]
        for it in self.state["items"]:
            if it["id"] == asset_id:
                it["user"] = rot
        self.save()

    def start(self, assets_fn, ml_url: str, immich, album: str | None = None):
        if self.state["running"]:
            return self.state
        if not ml_url:
            raise ValueError("Die Immich-KI ist nicht eingerichtet – unter Einstellungen → KI die Adresse eintragen.")
        self.state.update(running=True, done=0, total=0, phase="Fotos lesen", error=None, album=album, stop=False)
        asyncio.create_task(self._run(assets_fn, ml_url, immich, album))
        return self.state

    async def _run(self, assets_fn, ml_url, immich, album):
        st = self.state
        t0 = time.time()
        try:
            assets = await assets_fn(album)
            model = await SC.model_name(immich)
            text = await SC._text_embeddings(ml_url, model, extra=UP + TURNED)
            todo = [a for a in assets if (self.cache.get(a["id"]) or {}).get("model") != model]
            st.update(phase="Erkennen", total=len(todo), done=0)
            sem = asyncio.Semaphore(4)

            async def one(a):
                async with sem:
                    if st["stop"]:
                        return
                    try:
                        r = await immich.stream_thumbnail(a["id"], "thumbnail")
                        try:
                            if r.status_code >= 400:
                                raise RuntimeError(f"Vorschau {r.status_code}")
                            data = await r.aread()
                        finally:
                            await r.aclose()
                        jpgs = await asyncio.to_thread(turns, data)
                        embs = []
                        for j in jpgs:
                            res = await SC._predict(ml_url, {"clip": {"visual": {"modelName": model}}}, image=j)
                            embs.append(SC._vec(res["clip"]))
                        sc = turn_scores(embs, text)
                        res = {"model": model, "scores": [round(x, 5) for x in sc]}
                        d = decide(sc)
                        if d["rot"]:  # suggested: do the faces Immich found say it is upright?
                            try:
                                faces = await immich._req("GET", "/faces", params={"id": a["id"]})
                                res["faces"] = len(faces or [])
                            except Exception:
                                res["faces"] = 0
                        self.cache[a["id"]] = res
                    except Exception as e:
                        log.info("rotation %s: %s", a["id"], e)
                        self.cache[a["id"]] = {"model": model, "error": str(e)[:200]}
                    st["done"] += 1
                    self._dirty += 1
                    if self._dirty >= 50:
                        self.save()

            await asyncio.gather(*(one(a) for a in todo))
            self.save()
            st["items"] = self.results(assets)
            st.update(scannedAt=time.time(), seconds=round(time.time() - t0, 1), photos=len(assets))
            log.info("rotation scan: %d photos (%d new), %d suggestions (%.1fs)", len(assets), len(todo), len(st["items"]), time.time() - t0)
        except Exception as e:
            log.exception("rotation scan")
            st["error"] = str(e)[:300]
        finally:
            st.update(running=False, phase=None)

    def results(self, assets: list[dict]) -> list[dict]:
        out = []
        for a in assets:
            c = self.cache.get(a["id"])
            if not c or "scores" not in c:
                continue
            d = decide(c["scores"], c.get("faces", 0))
            if not d["rot"] or c.get("user") == 0:
                continue
            name = a.get("originalFileName") or ""
            out.append({"id": a["id"], "name": name, "rot": d["rot"], "label": LABEL[d["rot"]], "status": d["status"], "p": d["p"],
                        "faces": c.get("faces", 0), "time": a.get("localDateTime") or a.get("fileCreatedAt"),
                        "ext": name.rsplit(".", 1)[-1].lower() if "." in name else "", "user": c.get("user")})
        out.sort(key=lambda x: (x["status"] != "sure", -max(x["p"])))
        return out
