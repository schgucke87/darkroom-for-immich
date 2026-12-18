"""Find photos that are not the right way up (tool "Falsch gedreht").

Typical: cameras without an orientation sensor (older compacts) store portrait shots
lying on their side; scans; photos turned wrongly by hand.  For every photo, the
small preview Immich shows is turned four ways (0, 90, 180, 270 degrees clockwise)
and each turn is shown to Immich's CLIP model (the one behind Smart Search, as for the
KI-Automatik).  A photo the right way up looks more like an ordinary photo of
something ("a photo of a city street", ...) and less like "a photo lying on its side":
the turn that does so best is a candidate.  CLIP alone is a weak judge of which way is
up (dim party photos, crowds), so a candidate is then checked with Immich's face
detection on all four turns of a bigger preview: faces are found (and their eyes sit
above the mouth) only the right way up.  Faces decide; without faces only a very clear
CLIP answer is suggested.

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
FACES_V = 1           # face check of the candidates (cache key "fdet")
UP = [p for _, _, ps in SC.SCENES for p in ps] + ["a photo", "a picture of something", "a snapshot"]
TURNED = ["a photo rotated by 90 degrees, lying on its side", "an upside down photo", "a sideways photo",
          "a rotated image, turned the wrong way"]
SCALE = 100.0         # CLIP's logit scale
CAND_P, CAND_GAIN = 0.5, 0.2   # CLIP candidate: checked with the face detection
MIN_P = 0.75          # without faces: suggested when the best turn has at least this share ...
MIN_GAIN = 0.5        # ... and that much more than 'as it is'
SURE_P = 0.92
AS_IS = 1.0           # CLIP logits: a small head start for 'as it is' (most photos are right)
FACE_MIN = 0.6        # a face counts from this detection score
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


def _probs(scores: list[float], head: float = 0.0) -> np.ndarray:
    s = np.asarray(scores, np.float64) * SCALE
    s[0] += head
    p = np.exp(s - s.max())
    return p / p.sum()


def candidate(scores: list[float]) -> int:
    """the turn CLIP would suggest at all (0 = none): worth a face check"""
    p = _probs(scores)
    best = int(p.argmax())
    return best if best and p[best] >= CAND_P and p[best] - p[0] >= CAND_GAIN else 0


def decide(scores: list[float], faces: int = 0, fdet: list[float] | None = None) -> dict:
    """faces: Immich's face count of the photo as it is; fdet: face evidence per turn
    (sum of the scores of upright faces found in each of the 4 turns)"""
    if fdet and max(fdet) >= FACE_MIN:
        f = np.asarray(fdet, np.float64)
        best = int(f.argmax())
        p = f / f.sum()
        out = {"p": [round(float(x), 4) for x in p], "rot": 0, "status": "ok", "by": "faces"}
        if best and f[best] >= f[0] + FACE_MIN:
            # sure: no upright face as it is, and several faces or CLIP agrees
            out.update(rot=best, status="sure" if f[0] < 0.3 and (f[best] >= 1.2 or candidate(scores) == best) else "unsure")
        return out
    head = AS_IS
    if faces:  # faces found as it is: that is upright (unless CLIP is very sure)
        head += 2.0 + min(faces, 3)
    p = _probs(scores, head)
    best = int(p.argmax())
    out = {"p": [round(float(x), 4) for x in p], "rot": 0, "status": "ok", "by": "clip"}
    if best and p[best] >= MIN_P and p[best] - p[0] >= MIN_GAIN:
        out.update(rot=best, status="sure" if p[best] >= SURE_P else "unsure")
    return out


def face_evidence(res: dict) -> float:
    """sum of the scores of faces that are upright in this picture (Immich ML answer
    of a face detection: {boxes, scores, landmarks} or, with recognition, a list)"""
    fr = res.get("facial-recognition")
    if isinstance(fr, list):  # recognition output: no landmarks
        return float(sum(f.get("score", 0) for f in fr if f.get("score", 0) >= FACE_MIN))
    if not isinstance(fr, dict):
        return 0.0
    total = 0.0
    lms = fr.get("landmarks") or []
    for i, sc in enumerate(fr.get("scores") or []):
        if sc < FACE_MIN:
            continue
        lm = lms[i] if i < len(lms) else None
        if lm is not None and len(lm) >= 5:
            # eyes, nose, mouth corners: upright when the eyes are above the mouth
            # (and more above than beside it)
            ey = (lm[0][1] + lm[1][1]) / 2
            my = (lm[3][1] + lm[4][1]) / 2
            ex = (lm[0][0] + lm[1][0]) / 2
            mx = (lm[3][0] + lm[4][0]) / 2
            if not (my - ey > abs(mx - ex)):
                continue
        total += float(sc)
    return total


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

    async def _faces(self, immich, ml_url: str, face_model: str, asset_id: str) -> list[float]:
        """face evidence for the 4 turns of a bigger preview"""
        r = await immich.stream_thumbnail(asset_id, "preview")
        try:
            if r.status_code >= 400:
                raise RuntimeError(f"Vorschau {r.status_code}")
            data = await r.aread()
        finally:
            await r.aclose()
        jpgs = await asyncio.to_thread(turns, data, 640)
        out = []
        for j in jpgs:
            res = await SC._predict(ml_url, {"facial-recognition": {"detection": {"modelName": face_model, "options": {"minScore": 0.5}}}}, image=j)
            out.append(round(face_evidence(res), 4))
        return out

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
            face_model = await face_model_name(immich)

            def needs(a):
                c = self.cache.get(a["id"]) or {}
                if c.get("model") != model:
                    return True
                # found before the face check existed: only that is missing
                return "scores" in c and c.get("fv") != FACES_V and candidate(c["scores"]) and c.get("user") is None

            todo = [a for a in assets if needs(a)]
            st.update(phase="Erkennen", total=len(todo), done=0)
            sem = asyncio.Semaphore(4)

            async def one(a):
                async with sem:
                    if st["stop"]:
                        return
                    try:
                        c = self.cache.get(a["id"]) or {}
                        if c.get("model") == model and "scores" in c:  # only the face check
                            await self._face_check(immich, ml_url, face_model, a["id"], c)
                            st["done"] += 1
                            self._dirty += 1
                            return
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
                        if candidate(sc):  # suggested: what do the faces say?
                            await self._face_check(immich, ml_url, face_model, a["id"], res)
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

    async def _face_check(self, immich, ml_url, face_model, asset_id: str, res: dict):
        try:
            faces = await immich._req("GET", "/faces", params={"id": asset_id})
            res["faces"] = len(faces or [])
        except Exception:
            res["faces"] = 0
        try:
            res["fdet"] = await self._faces(immich, ml_url, face_model, asset_id)
        except Exception as e:  # no face model / old ML service: CLIP alone (strict)
            log.info("rotation faces %s: %s", asset_id, e)
            res.pop("fdet", None)
        res["fv"] = FACES_V

    def results(self, assets: list[dict]) -> list[dict]:
        out = []
        for a in assets:
            c = self.cache.get(a["id"])
            if not c or "scores" not in c:
                continue
            d = decide(c["scores"], c.get("faces", 0), c.get("fdet"))
            if not d["rot"] or c.get("user") == 0:
                continue
            name = a.get("originalFileName") or ""
            out.append({"id": a["id"], "name": name, "rot": d["rot"], "label": LABEL[d["rot"]], "status": d["status"], "p": d["p"],
                        "faces": c.get("faces", 0), "by": d["by"], "fdet": c.get("fdet"), "time": a.get("localDateTime") or a.get("fileCreatedAt"),
                        "ext": name.rsplit(".", 1)[-1].lower() if "." in name else "", "user": c.get("user")})
        out.sort(key=lambda x: (x["status"] != "sure", -max(x["p"])))
        return out


_face_model: str | None = None


async def face_model_name(immich) -> str:
    """the face model Immich uses (admin key: from its settings), else buffalo_l"""
    global _face_model
    if _face_model:
        return _face_model
    try:
        cfg = await immich._req("GET", "/system-config")
        m = (((cfg or {}).get("machineLearning") or {}).get("facialRecognition") or {}).get("modelName")
    except Exception:
        m = None
    _face_model = m or "buffalo_l"
    return _face_model
