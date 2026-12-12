"""AI retouching: remove objects (LaMa inpainting) and AI masks (sky, subject).

Remove ("Entfernen"): the strokes painted over an object become a mask; a
square around it (about twice the object, for context) goes through LaMa at
512 x 512 and the result is blended back into the linear source image inside
the mask only.  Each removal works on the result of the ones before it.  The
network sees a display version of the linear image (fixed gain + sRGB curve),
which is inverted afterwards, so the fill keeps the photo's raw values.  Its
output is kept on disk, so saving does not run the network again.

Masks: "subject" is ISNet (dichotomous image segmentation, the salient
object).  "sky" needs no model of its own: Depth Anything (already used for
the lens blur) puts the sky at exactly zero disparity.  That is the seed; a
colour model (k-means clusters of sky and of clearly near ground) decides at
the edges and in gaps between branches, and a colour guided filter snaps the
edges to the photo.  Both maps are 8 bit at AI_EDGE (long edge) in source
orientation, the browser samples the same values as the export.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from . import depth as DP
from . import engine as E

log = logging.getLogger("darkroom.retouch")

LAMA_MODEL = Path(os.environ.get("LAMA_MODEL", "/app/models/lama_inpaint.onnx"))
SUBJECT_MODEL = Path(os.environ.get("SUBJECT_MODEL", "/app/models/isnet_general.onnx"))
NET = 512  # LaMa input
AI_EDGE = 1600  # mask maps: long edge
MAX_ERASE = 24  # removals per photo
MAX_STROKE_PTS = 4000

_sess: dict[Path, object] = {}
_lock = threading.Lock()
_run_lock = threading.Lock()  # one network at a time (memory, CPU)


# ---------------------------------------------------------------- models
def info() -> dict:
    try:
        import onnxruntime  # noqa: F401
    except Exception:
        reason = "onnxruntime ist nicht installiert."
        return {k: {"available": False, "reason": reason} for k in ("erase", "subject", "sky")}

    def one(p: Path, what: str) -> dict:
        if p.exists():
            return {"available": True}
        return {"available": False, "reason": f"{what} fehlt ({p.name}). Es wird beim Bauen des Docker-Images geladen."}

    d = DP.info()
    return {
        "erase": one(LAMA_MODEL, "Modell zum Entfernen"),
        "subject": one(SUBJECT_MODEL, "Modell für die Motiverkennung"),
        "sky": {"available": True} if d["available"] else {"available": False, "reason": d["reason"]},
    }


def _session(path: Path):
    with _lock:
        s = _sess.get(path)
        if s is None:
            import onnxruntime as ort

            if not path.exists():
                raise RuntimeError(f"Modell fehlt: {path.name}")
            so = ort.SessionOptions()
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            so.intra_op_num_threads = int(os.environ.get("DENOISE_THREADS") or os.cpu_count() or 4)
            so.log_severity_level = 3
            s = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
            _sess[path] = s
        return s


def _display(lin: np.ndarray) -> np.ndarray:
    """linear Rec.2020 -> sRGB-ish 0..1 for the segmentation networks"""
    return DP._display(lin)


# ---------------------------------------------------------------- remove (LaMa)
def clean_ops(ops) -> list:
    """the recipe's removals, checked and rounded (they are hashed for caching)"""
    out = []
    for op in (ops or [])[:MAX_ERASE]:
        if not isinstance(op, dict):
            continue
        strokes = []
        for st in (op.get("strokes") or [])[:64]:
            if not isinstance(st, dict):
                continue
            pts = [round(float(x), 5) for x in (st.get("pts") or [])[: 2 * MAX_STROKE_PTS]]
            if len(pts) < 2 or any(not math.isfinite(x) for x in pts):
                continue
            r = float(st.get("r", 0.02))
            if not math.isfinite(r):
                continue
            strokes.append({"pts": pts[: len(pts) // 2 * 2], "r": round(min(0.5, max(0.001, r)), 5)})
        if strokes:
            out.append({"id": str(op.get("id") or "")[:16], "strokes": strokes})
    return out


def _to_source(strokes: list, lctx, W: int, H: int) -> list:
    """stroke points are in corrected coordinates (where the user sees the
    object); the removal works on the source image: map them through the lens
    correction like the shader samples the source."""
    L = max(W, H)
    ax, ay = W / L, H / L
    out = []
    for st in strokes:
        P = np.asarray(st["pts"], np.float32).reshape(-1, 2)
        if lctx is not None:
            u = (P[:, 0] / ax)[None, :].astype(np.float32)
            v = (P[:, 1] / ay)[None, :].astype(np.float32)
            uvs, _ = E.lens_uv(u, v, lctx)
            su, sv = uvs[1]
            P = np.stack([np.asarray(su, np.float32).reshape(-1) * ax, np.asarray(sv, np.float32).reshape(-1) * ay], -1)
        out.append({"P": P * L, "r": st["r"] * L})  # pixels of the full image
    return out


def _raster(strokes_px: list, box, size, grow: float = 0.0) -> np.ndarray:
    """strokes (full-image pixels) -> hard mask for `box` drawn at `size`"""
    x0, y0, x1, y1 = box
    w, h = size
    sx, sy = w / (x1 - x0), h / (y1 - y0)
    m = np.zeros((h, w), np.uint8)
    sh = 4  # sub-pixel precision of cv2 drawing
    for st in strokes_px:
        pts = np.stack([(st["P"][:, 0] - x0) * sx, (st["P"][:, 1] - y0) * sy], -1)
        rad = st["r"] * (sx + sy) / 2 + grow
        ip = np.round(pts * (1 << sh)).astype(np.int32)
        t = max(1, int(round(2 * rad)))
        if len(ip) == 1:
            cv2.circle(m, tuple(ip[0]), int(round(rad * (1 << sh))), 1, -1, cv2.LINE_AA, sh)
        else:
            cv2.polylines(m, [ip.reshape(-1, 1, 2)], False, 1, t, cv2.LINE_AA, sh)
            for p in (ip[0], ip[-1]):
                cv2.circle(m, tuple(p), int(round(rad * (1 << sh))), 1, -1, cv2.LINE_AA, sh)
    return m.astype(np.float32)


def _box(strokes_px: list, W: int, H: int) -> tuple[int, int, int, int]:
    """square around the strokes, about twice their size (context for the network)"""
    xs = np.concatenate([s["P"][:, 0] for s in strokes_px])
    ys = np.concatenate([s["P"][:, 1] for s in strokes_px])
    r = max(s["r"] for s in strokes_px)
    bx0, bx1 = xs.min() - r, xs.max() + r
    by0, by1 = ys.min() - r, ys.max() + r
    side = max(bx1 - bx0, by1 - by0) * 2.0 + 16
    side = max(side, min(384.0, max(W, H)))
    cx, cy = (bx0 + bx1) / 2, (by0 + by1) / 2
    sw, sh = min(W, int(math.ceil(side))), min(H, int(math.ceil(side)))
    x0 = int(np.clip(round(cx - sw / 2), 0, W - sw))
    y0 = int(np.clip(round(cy - sh / 2), 0, H - sh))
    return x0, y0, x0 + sw, y0 + sh


def _lama(x: np.ndarray, m: np.ndarray) -> np.ndarray:
    """x: 512x512x3 display 0..1, m: 512x512 0/1 -> 512x512x3 uint8"""
    s = _session(LAMA_MODEL)
    ins = s.get_inputs()
    feed = {ins[0].name: x.transpose(2, 0, 1)[None].astype(np.float32), ins[1].name: m[None, None].astype(np.float32)}
    with _run_lock:
        o = s.run(None, feed)[0][0]
    o = np.asarray(o, np.float32).transpose(1, 2, 0)
    if o.max() <= 1.5:  # some exports give 0..1
        o = o * 255.0
    return np.clip(np.round(o), 0, 255).astype(np.uint8)


def apply_erase(img: np.ndarray, ops: list, lctx, cache_dir: Path, key: str) -> np.ndarray:
    """img (linear, full size) with the removals applied (a new array)."""
    H, W = img.shape[:2]
    out = img.copy()
    chain = key
    for op in ops:
        sp = _to_source(op["strokes"], lctx, W, H)
        chain = hashlib.sha1(f"{chain}|{json.dumps(op['strokes'], sort_keys=True)}".encode()).hexdigest()
        box = _box(sp, W, H)
        x0, y0, x1, y1 = box
        crop = out[y0:y1, x0:x1]
        cw, ch = x1 - x0, y1 - y0
        cp = cache_dir / f"{chain[:24]}.png"
        meta = cache_dir / f"{chain[:24]}.json"
        res = None
        if cp.exists() and meta.exists():
            try:
                mt = json.loads(meta.read_text())
                if mt.get("box") == list(box):
                    res = cv2.cvtColor(cv2.imread(str(cp), cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
                    gain = float(mt["gain"])
            except Exception:
                res = None
        if res is None:
            t0 = time.time()
            y = crop @ E.YC
            gain = float(np.clip(0.9 / max(float(np.percentile(y, 99.5)), 1e-6), 1e-3, 1e5))
            disp = E.srgb_encode(np.clip(crop * np.float32(gain), 0, 1))
            interp = cv2.INTER_AREA if max(cw, ch) > NET else cv2.INTER_CUBIC
            x = np.clip(cv2.resize(disp, (NET, NET), interpolation=interp), 0, 1)
            # the network gets a slightly bigger mask than painted: no rim of the object left
            m = _raster(sp, box, (NET, NET), grow=2.0)
            m = (m > 0.01).astype(np.float32)
            res = _lama(x, m)
            cache_dir.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(cp), cv2.cvtColor(res, cv2.COLOR_RGB2BGR))
            meta.write_text(json.dumps({"box": list(box), "gain": gain}))
            log.info("erase %dx%d in %.1fs", cw, ch, time.time() - t0)
        fill = cv2.resize(res.astype(np.float32) / 255.0, (cw, ch), interpolation=cv2.INTER_CUBIC)
        lin = E.srgb_decode(np.clip(fill, 0, 1)) / np.float32(gain)
        # blend: painted area (+ the margin the network got), soft edge
        up = max(cw, ch) / NET
        a = _raster(sp, box, (cw, ch), grow=2.0 * up)
        a = cv2.GaussianBlur(a, (0, 0), max(1.0, 1.2 * up))[..., None]
        if up > 1.5:  # the fill is softer than the photo: add grain like the surroundings
            rng = np.random.default_rng(int(chain[:8], 16))
            hp = crop - cv2.GaussianBlur(crop, (0, 0), 1.0)
            keep = a[..., 0] < 0.05
            sd = np.sqrt(np.mean(hp[keep] ** 2, axis=0)) if keep.any() else np.zeros(3, np.float32)
            rel = sd / np.maximum(np.mean(crop[keep], axis=0), 1e-6) if keep.any() else np.zeros(3, np.float32)
            noise = rng.standard_normal((ch, cw, 1)).astype(np.float32)
            lin = lin * (1 + noise * np.float32(min(float(np.mean(rel)), 0.2)) * (1 - 1 / up))
        out[y0:y1, x0:x1] = crop * (1 - a) + lin.astype(np.float32) * a
    return out


# ---------------------------------------------------------------- masks
def ai_size(W: int, H: int) -> tuple[int, int]:
    s = min(1.0, AI_EDGE / max(W, H))
    return max(1, round(W * s)), max(1, round(H * s))


def _guided_color(I: np.ndarray, p: np.ndarray, r: int, eps: float) -> np.ndarray:
    """He et al. guided filter with a colour guide: edges of p follow the photo"""
    box = lambda a: cv2.boxFilter(a, -1, (2 * r + 1, 2 * r + 1), borderType=cv2.BORDER_REFLECT)
    mI = [box(I[..., c]) for c in range(3)]
    mp = box(p)
    cov = np.stack([box(I[..., c] * p) - mI[c] * mp for c in range(3)], -1)
    var = np.empty(I.shape[:2] + (3, 3), np.float32)
    for i in range(3):
        for j in range(i, 3):
            var[..., i, j] = var[..., j, i] = box(I[..., i] * I[..., j]) - mI[i] * mI[j]
    var += np.float32(eps) * np.eye(3, dtype=np.float32)
    a = np.linalg.solve(var, cov[..., None])[..., 0]
    b = mp - sum(a[..., c] * mI[c] for c in range(3))
    return sum(box(a[..., c]) * I[..., c] for c in range(3)) + box(b)


def _kmeans(X: np.ndarray, k: int):
    X = X[np.random.default_rng(0).choice(len(X), min(len(X), 20000), replace=False)].astype(np.float32)
    k = max(1, min(k, len(X)))
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.1)
    cv2.setRNGSeed(0)
    _, lab, cen = cv2.kmeans(X, k, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    lab = lab[:, 0]
    sd = np.array([max(1.5, float(np.sqrt(((X[lab == i] - cen[i]) ** 2).sum(1).mean()))) if (lab == i).any() else 5.0
                   for i in range(k)], np.float32)
    return cen, sd


def _cdist(X: np.ndarray, cen: np.ndarray, sd: np.ndarray) -> np.ndarray:
    best = np.full(len(X), np.inf, np.float32)
    for c, s in zip(cen, sd):
        best = np.minimum(best, np.sqrt(((X - c) ** 2).sum(1)) / s)
    return best


def sky_map(lin: np.ndarray) -> np.ndarray:
    """uint8 (ai_size), 255 = sky"""
    t0 = time.time()
    H, W = lin.shape[:2]
    disp = _display(E.resize_long(lin, 2048))
    s = 1036 / max(disp.shape[:2])
    nw = max(14, int(round(disp.shape[1] * s / 14)) * 14)
    nh = max(14, int(round(disp.shape[0] * s / 14)) * 14)
    x = cv2.resize(disp, (nw, nh), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
    x = ((x - DP.MEAN) / DP.STD).transpose(2, 0, 1)[None].astype(np.float32)
    sess = DP.session()
    with _run_lock:
        d = sess.run(None, {sess.get_inputs()[0].name: x})[0]
    d = np.asarray(d, np.float32).reshape(d.shape[-2], d.shape[-1])
    aw, ah = ai_size(W, H)
    img = cv2.resize(disp, (aw, ah), interpolation=cv2.INTER_AREA).astype(np.float32)
    d = cv2.resize(d, (aw, ah), interpolation=cv2.INTER_LINEAR) / max(float(d.max()), 1e-6)
    seed = d < 0.004  # the network puts the sky at zero disparity
    if seed.sum() < 0.002 * seed.size:
        return np.zeros((ah, aw), np.uint8)
    lab = cv2.cvtColor(img, cv2.COLOR_RGB2LAB)
    X = lab.reshape(-1, 3)
    cs, ss = _kmeans(X[seed.reshape(-1)], 4)
    ground = d > 0.3  # clearly near: walls, ground (not tree crowns with sky between the twigs)
    if ground.sum() > 100:
        cg, sg = _kmeans(X[ground.reshape(-1)], 6)
    else:
        cg, sg = np.zeros((1, 3), np.float32), np.array([20.0], np.float32)
    dsky = _cdist(X, cs, ss).reshape(ah, aw)
    dgr = _cdist(X, cg, sg).reshape(ah, aw)
    # evidence: colour (sky-like vs ground-like) + depth (zero = sky, nearer = ground)
    logit = 1.5 * (dgr - dsky) + np.interp(d, [0, 0.004, 0.06, 0.3, 0.4], [3, 3, 0, -0.5, -4]).astype(np.float32)
    # only near the sky the depth model saw: gaps in big tree crowns, not far-off white walls
    dist = cv2.distanceTransform((~seed).astype(np.uint8), cv2.DIST_L2, 5) / max(aw, ah)
    reach = np.clip(1 - (dist - 0.15) / 0.1, 0, 1)
    p = (reach / (1 + np.exp(-np.clip(logit, -30, 30)))).astype(np.float32)
    q = np.clip(_guided_color(img, p, max(2, round(max(aw, ah) / 260)), 2e-3), 0, 1)
    log.info("sky %dx%d in %.1fs", aw, ah, time.time() - t0)
    return np.round(q * 255).astype(np.uint8)


def subject_map(lin: np.ndarray) -> np.ndarray:
    """uint8 (ai_size), 255 = subject"""
    t0 = time.time()
    H, W = lin.shape[:2]
    disp = _display(E.resize_long(lin, 2048))
    s = _session(SUBJECT_MODEL)
    inp = s.get_inputs()[0]
    n = int(inp.shape[-1]) if isinstance(inp.shape[-1], int) else 1024
    x = cv2.resize(disp, (n, n), interpolation=cv2.INTER_AREA)
    x = (x - 0.5).transpose(2, 0, 1)[None].astype(np.float32)
    with _run_lock:
        o = s.run([s.get_outputs()[0].name], {inp.name: x})[0]
    o = np.asarray(o, np.float32).reshape(o.shape[-2], o.shape[-1])
    o = (o - o.min()) / max(float(o.max() - o.min()), 1e-6)
    aw, ah = ai_size(W, H)
    img = cv2.resize(disp, (aw, ah), interpolation=cv2.INTER_AREA).astype(np.float32)
    p = cv2.resize(o, (aw, ah), interpolation=cv2.INTER_LINEAR)
    q = np.clip(_guided_color(img, p, max(2, round(max(aw, ah) / 400)), 1e-3), 0, 1)
    log.info("subject %dx%d in %.1fs", aw, ah, time.time() - t0)
    return np.round(q * 255).astype(np.uint8)


KINDS = {"sky": sky_map, "subject": subject_map}


def ai_kinds(recipe: dict) -> set:
    return {m.get("type") for m in (recipe.get("masks") or [])[: E.MAX_MASKS] if m.get("type") in KINDS}
