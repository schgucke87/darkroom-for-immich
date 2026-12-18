"""A stand-in for Immich's machine learning service (only what Darkroom uses):
GET /ping, POST /predict with CLIP text / image entries and face detection (a pure red
square is a face, found only while it is in the top left quarter: upright).  Text embeddings are
pseudo-random per text; an image gets the embedding of the scene set with
POST /mock/scene (default: landscape), so the classification is predictable.
Usage: uvicorn tests.mock_ml:app --port 3003"""
import asyncio
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from fastapi import FastAPI, Form, HTTPException, Request, UploadFile, File
from fastapi.responses import PlainTextResponse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.scene import SCENES  # noqa: E402

app = FastAPI()
DIM = 512
STATE = {"scene": "landscape", "orient": False, "delay": 0.0, "calls": {"text": 0, "image": 0}, "models": []}


def text_vec(t: str) -> np.ndarray:
    rng = np.random.default_rng(int(hashlib.sha1(t.encode()).hexdigest()[:8], 16))
    v = rng.standard_normal(DIM).astype(np.float32)
    return v / np.linalg.norm(v)


@app.get("/ping")
def ping():
    return PlainTextResponse("pong")


@app.post("/mock/scene")
async def set_scene(req: Request):
    b = await req.json()
    STATE["scene"] = b["scene"]
    STATE["delay"] = float(b.get("delay", 0))  # a slow recognition (seconds per photo)
    STATE["orient"] = bool(b.get("orient", False))  # photos are upright when their bright part is on top
    return STATE


@app.get("/mock/state")
def state():
    return STATE


@app.post("/predict")
async def predict(entries: str = Form(...), text: str | None = Form(None), image: UploadFile | None = File(None)):
    e = json.loads(entries)
    fr = e.get("facial-recognition") or {}
    if "detection" in fr and image is not None:
        import cv2
        a = cv2.imdecode(np.frombuffer(await image.read(), np.uint8), cv2.IMREAD_COLOR).astype(np.int16)
        h, w = a.shape[:2]
        STATE["calls"]["faces"] = STATE["calls"].get("faces", 0) + 1
        red = (a[..., 2] > 200) & (a[..., 1] < 70) & (a[..., 0] < 70)
        ys, xs = np.nonzero(red)
        if len(xs) > 20 and xs.mean() < w / 2 and ys.mean() < h / 2:
            x1, y1, x2, y2 = float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())
            cx, fw, fh = (x1 + x2) / 2, x2 - x1, y2 - y1
            lm = [[x1 + fw * .3, y1 + fh * .35], [x1 + fw * .7, y1 + fh * .35], [cx, y1 + fh * .55], [x1 + fw * .35, y1 + fh * .8], [x1 + fw * .65, y1 + fh * .8]]
            det = {"boxes": [[x1, y1, x2, y2]], "scores": [0.9], "landmarks": [lm]}
        else:
            det = {"boxes": [], "scores": [], "landmarks": []}
        return {"facial-recognition": det, "imageHeight": h, "imageWidth": w}
    clip = e.get("clip") or {}
    if "textual" in clip and text is not None:
        STATE["calls"]["text"] += 1
        STATE["models"].append(clip["textual"].get("modelName"))
        return {"clip": json.dumps(text_vec(text).tolist())}
    if "visual" in clip and image is not None:
        data = await image.read()
        if STATE["delay"]:
            await asyncio.sleep(STATE["delay"])
        if not data.startswith(b"\xff\xd8"):
            raise HTTPException(422, "not a JPEG")
        STATE["calls"]["image"] += 1
        STATE["models"].append(clip["visual"].get("modelName"))
        prompts = next(p for k, _, p in SCENES if k == STATE["scene"])
        if STATE["orient"]:
            # test photos have a bright "sky": on top = an ordinary photo, else one lying on its side
            import cv2
            a = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE).astype(np.float32)
            h, w = a.shape
            sides = {"top": a[: h // 4].mean(), "bottom": a[-h // 4:].mean(), "left": a[:, : w // 4].mean(), "right": a[:, -w // 4:].mean()}
            where = max(sides, key=sides.get)
            t = prompts[0] if where == "top" else "an upside down photo" if where == "bottom" else "a photo rotated by 90 degrees, lying on its side"
            v = text_vec(t) + 0.3 * text_vec(prompts[-1])
            v /= np.linalg.norm(v)
            return {"clip": json.dumps(v.tolist()), "imageHeight": h, "imageWidth": w}
        rng = np.random.default_rng(len(data))
        v = text_vec(prompts[0]) + 0.6 * text_vec(prompts[-1]) + 0.15 * rng.standard_normal(DIM).astype(np.float32) / np.sqrt(DIM) * 8
        v /= np.linalg.norm(v)
        return {"clip": json.dumps(v.tolist()), "imageHeight": 1440, "imageWidth": 1080}
    raise HTTPException(422, "unsupported request")
