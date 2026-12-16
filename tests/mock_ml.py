"""A stand-in for Immich's machine learning service (only what Darkroom uses):
GET /ping, POST /predict with CLIP text / image entries.  Text embeddings are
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
STATE = {"scene": "landscape", "delay": 0.0, "calls": {"text": 0, "image": 0}, "models": []}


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
    return STATE


@app.get("/mock/state")
def state():
    return STATE


@app.post("/predict")
async def predict(entries: str = Form(...), text: str | None = Form(None), image: UploadFile | None = File(None)):
    e = json.loads(entries)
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
        rng = np.random.default_rng(len(data))
        v = text_vec(prompts[0]) + 0.6 * text_vec(prompts[-1]) + 0.15 * rng.standard_normal(DIM).astype(np.float32) / np.sqrt(DIM) * 8
        v /= np.linalg.norm(v)
        return {"clip": json.dumps(v.tolist()), "imageHeight": 1440, "imageWidth": 1080}
    raise HTTPException(422, "unsupported request")
