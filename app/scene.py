"""What a photo shows, for the "KI-Automatik" auto profile.

Two sources, both optional:
- Immich's machine learning service (the CLIP model behind Smart Search): the
  photo's preview is compared with short descriptions of scenes ("a photo of a
  sunset", ...).  Nothing new is downloaded: the model Immich uses is asked for,
  and the service only has to be reachable (IMMICH_ML_URL or the settings page).
- What Immich already knows: the faces it found (count, size) and the EXIF data.

The result per photo is cached in DATA/scenes/.  Which adjustments follow from
a scene is decided in the browser (static/js/app.js, smartProfile).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path

import httpx
import numpy as np

log = logging.getLogger("darkroom.scene")

VERSION = 1  # bump when the scenes or prompts change (cached results are redone)

# key, German label, English descriptions (CLIP was trained on English captions)
SCENES = [
    ("portrait", "Porträt", ["a portrait photo of a person", "a close-up photo of a person's face", "a headshot of a woman", "a headshot of a man"]),
    ("group", "Personengruppe", ["a group photo of several people", "a photo of friends together", "a family photo"]),
    ("landscape", "Landschaft", ["a landscape photo of mountains", "a scenic photo of nature", "a photo of a lake and hills", "a wide landscape with a sky"]),
    ("sunset", "Sonnenuntergang", ["a photo of a sunset", "a photo of a sunrise", "a golden hour photo with a colorful sky"]),
    ("night", "Nacht", ["a photo taken at night", "a city at night with lights", "a dark night sky with stars"]),
    ("city", "Stadt & Architektur", ["a photo of a city street", "a photo of a building", "a photo of architecture"]),
    ("interior", "Innenraum", ["a photo of an indoor room", "the interior of a church", "a photo inside a house"]),
    ("food", "Essen", ["a photo of food on a plate", "a photo of a meal", "a photo of a dessert"]),
    ("animal", "Tier", ["a photo of an animal", "a photo of a dog", "a photo of a cat", "a photo of a bird"]),
    ("macro", "Nahaufnahme", ["a macro photo of a flower", "a close-up photo of an insect", "a macro photo of a small object"]),
    ("snow", "Schnee", ["a photo of snow", "a winter landscape covered in snow"]),
    ("beach", "Strand & Meer", ["a photo of a beach", "a photo of the sea and the coast"]),
    ("fog", "Nebel", ["a foggy photo", "a misty landscape in fog"]),
    ("stage", "Bühne & Konzert", ["a photo of a concert on stage", "a photo of a stage with spotlights"]),
    ("document", "Dokument", ["a photo of a document with text", "a screenshot", "a photo of a sign with text"]),
]
LABELS = {k: lbl for k, lbl, _ in SCENES}

ML_DEFAULT = os.environ.get("IMMICH_ML_URL", "").strip()
MODEL_ENV = os.environ.get("IMMICH_ML_MODEL", "").strip()
MODEL_DEFAULT = "ViT-B-32__openai"  # Immich's default CLIP model

_data: Path | None = None
_text: dict[str, dict[str, list[float]]] = {}  # model -> prompt -> embedding
_model: str | None = None
_model_from = ""
_lock = asyncio.Lock()
_status: dict = {}


def configure(data_dir: Path):
    global _data, _text
    _data = Path(data_dir)
    (_data / "scenes").mkdir(parents=True, exist_ok=True)
    try:
        _text = json.loads((_data / "scene_text.json").read_text())
    except Exception:
        _text = {}


def _vec(s) -> np.ndarray:
    """Immich ML answers with the embedding as a JSON text"""
    v = np.asarray(json.loads(s) if isinstance(s, str) else s, np.float32).ravel()
    return v / max(float(np.linalg.norm(v)), 1e-8)


async def _predict(url: str, entries: dict, image: bytes | None = None, text: str | None = None, timeout=30.0):
    files = {"entries": (None, json.dumps(entries))}
    if image is not None:
        files["image"] = ("image.jpg", image, "image/jpeg")
    if text is not None:
        files["text"] = (None, text)
    async with httpx.AsyncClient(timeout=timeout) as c:
        r = await c.post(url.rstrip("/") + "/predict", files=files)
    if r.status_code >= 400:
        raise RuntimeError(f"Immich-ML {r.status_code}: {r.text[:200]}")
    return r.json()


async def ping(url: str) -> tuple[bool, str]:
    if not url:
        return False, "Keine Adresse eingetragen"
    try:
        async with httpx.AsyncClient(timeout=4.0) as c:
            r = await c.get(url.rstrip("/") + "/ping")
        if r.status_code == 200 and "pong" in r.text:
            return True, "Erreichbar"
        return False, f"Antwort {r.status_code}"
    except Exception as e:
        return False, f"Nicht erreichbar ({type(e).__name__})"


async def model_name(immich) -> str:
    """the CLIP model Immich uses (admin key: from its settings), else IMMICH_ML_MODEL / the default"""
    global _model, _model_from
    if _model:
        return _model
    if MODEL_ENV:
        _model, _model_from = MODEL_ENV, "IMMICH_ML_MODEL"
        return _model
    try:
        cfg = await immich._req("GET", "/system-config")
        m = (((cfg or {}).get("machineLearning") or {}).get("clip") or {}).get("modelName")
        if m:
            _model, _model_from = m, "Immich-Einstellungen"
            return _model
    except Exception as e:
        log.info("CLIP model name from Immich not readable (%s) - using %s", e, MODEL_DEFAULT)
    _model, _model_from = MODEL_DEFAULT, "Standard"
    return _model


async def _text_embeddings(url: str, model: str, extra: list[str] | None = None) -> dict[str, np.ndarray]:
    async with _lock:
        cache = _text.setdefault(model, {})
        changed = False
        for prompts in [ps for _, _, ps in SCENES] + [extra or []]:
            for p in prompts:
                if p not in cache:
                    res = await _predict(url, {"clip": {"textual": {"modelName": model, "options": {"language": "en"}}}}, text=p)
                    cache[p] = _vec(res["clip"]).tolist()
                    changed = True
        if changed and _data:
            tmp = _data / "scene_text.tmp"
            tmp.write_text(json.dumps(_text))
            tmp.replace(_data / "scene_text.json")
    return {p: np.asarray(v, np.float32) for p, v in cache.items()}


def classify(img: np.ndarray, text: dict[str, np.ndarray]) -> list[dict]:
    """probabilities over the scenes: best prompt per scene, softmax with CLIP's scale (100)"""
    sims = []
    for k, _, prompts in SCENES:
        sims.append(max(float(img @ text[p]) for p in prompts))
    s = np.asarray(sims) * 100.0
    e = np.exp(s - s.max())
    pr = e / e.sum()
    out = [{"key": k, "label": lbl, "p": round(float(p), 4)} for (k, lbl, _), p in zip(SCENES, pr)]
    return sorted(out, key=lambda x: -x["p"])


def _faces(faces: list, asset: dict) -> dict:
    """count and size of the faces Immich found (share of the picture area)"""
    areas = []
    for f in faces or []:
        try:
            w, h = float(f["imageWidth"]), float(f["imageHeight"])
            a = (f["boundingBoxX2"] - f["boundingBoxX1"]) * (f["boundingBoxY2"] - f["boundingBoxY1"]) / max(w * h, 1)
            if a > 0:
                areas.append(a)
        except Exception:
            continue
    return {"count": len(areas), "maxArea": round(max(areas), 4) if areas else 0.0, "sumArea": round(sum(areas), 4)}


def _exif(asset: dict) -> dict:
    x = asset.get("exifInfo") or {}
    out = {}
    for k in ("iso", "fNumber", "focalLength", "exposureTime", "city", "country"):
        if x.get(k) not in (None, ""):
            out[k] = x[k]
    et = out.get("exposureTime")
    if isinstance(et, str) and "/" in et:
        try:
            a, b = et.split("/", 1)
            out["exposureSeconds"] = float(a) / float(b)
        except Exception:
            pass
    elif et is not None:
        try:
            out["exposureSeconds"] = float(et)
        except Exception:
            pass
    return out


def _cache_path(asset_id: str) -> Path | None:
    if not _data or not asset_id.replace("-", "").isalnum():
        return None
    return _data / "scenes" / f"{asset_id}.json"


async def _ml_scenes(immich, asset_id: str, ml_url: str) -> dict:
    """the recognition through Immich ML (cached per photo: it does not change)"""
    cp = _cache_path(asset_id)
    if cp and cp.exists():
        try:
            c = json.loads(cp.read_text())
            if c.get("v") == VERSION:
                return c
        except Exception:
            pass
    t0 = time.time()
    model = await model_name(immich)
    text = await _text_embeddings(ml_url, model)
    r = await immich.stream_thumbnail(asset_id, "preview")
    try:
        if r.status_code >= 400:
            raise RuntimeError(f"Vorschau {r.status_code}")
        jpg = await r.aread()
    finally:
        await r.aclose()
    res = await _predict(ml_url, {"clip": {"visual": {"modelName": model}}}, image=jpg)
    c = {"v": VERSION, "scenes": classify(_vec(res["clip"]), text), "model": model}
    _status.update(ok=True, error=None, model=model, t=time.time())
    log.info("scene %s: %s (%.0f ms)", asset_id, ", ".join(f"{s['key']} {s['p']:.2f}" for s in c["scenes"][:3]),
             (time.time() - t0) * 1000)
    if cp:
        tmp = cp.with_suffix(".tmp")
        tmp.write_text(json.dumps(c))
        tmp.replace(cp)
    return c


async def analyse(immich, asset_id: str, ml_url: str) -> dict:
    """scene (Immich ML, if reachable; cached), faces and EXIF (fresh: Immich may find faces later)"""
    # asset, faces and the recognition at the same time (the recognition is the slow part)
    ml = asyncio.ensure_future(_ml_scenes(immich, asset_id, ml_url)) if ml_url else None
    asset, faces = await asyncio.gather(immich.asset(asset_id), immich._req("GET", "/faces", params={"id": asset_id}),
                                        return_exceptions=True)
    if isinstance(asset, BaseException):
        if ml:
            ml.cancel()
        raise asset
    out = {"id": asset_id, "source": "basic", "scenes": [], "exif": _exif(asset)}
    if isinstance(faces, BaseException):  # no face recognition / no permission (face.read)
        out["faces"] = None
        out["facesError"] = str(faces)[:200]
    else:
        out["faces"] = _faces(faces, asset)
    if ml:
        try:
            c = await ml
            out.update(source="ml", scenes=c["scenes"], model=c.get("model"))
        except Exception as e:
            out["mlError"] = str(e)[:300]
            _status.update(ok=False, error=str(e)[:300], t=time.time())
            log.warning("scene %s: Immich ML failed: %s", asset_id, e)
    return out


def status() -> dict:
    return {**_status, "model": _model, "modelFrom": _model_from}


def forget(asset_id: str):
    cp = _cache_path(asset_id)
    if cp:
        cp.unlink(missing_ok=True)
