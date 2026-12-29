"""AI noise reduction: a pretrained network
(SCUNet, real-noise model) run with onnxruntime on the GPU (CUDA) when there
is one, else on the CPU.

The network was trained on sRGB images, so the linear data is brought into
that range first: an automatic exposure lift for dark photos, a soft and
invertible highlight roll-off (nothing is clipped) and the sRGB curve.  The
result goes back the same way, mixed with the input by the strength (see shares).
Bright parts get a second pass with less lift (see HI0), and the photo's own coarse
colours are kept (keep_colours).
"""
from __future__ import annotations

import logging
import math
import os
import time
from pathlib import Path

import numpy as np

from . import accel as AC
from . import engine as E
from . import helper as HP

log = logging.getLogger("darkroom.denoise")

MODEL = Path(os.environ.get("DENOISE_MODEL", "/app/models/scunet_real_256.onnx"))
TILE = 256
PAD = 32  # overlap on each side
KNEE = 0.8

_info: dict | None = None
_model = AC.Model("denoise", lambda: MODEL, mem_env="DENOISE_GPU_MB", mem_default=1500)


@AC.on_change
def _reset(task):
    global _info
    if task == "denoise":
        _info = None


def _ort():
    try:
        import onnxruntime as ort

        return ort
    except Exception as e:  # pragma: no cover - optional dependency
        log.info("onnxruntime not available: %s", e)
        return None


def info() -> dict:
    """What the UI shows: available?, CPU/GPU, why not."""
    global _info
    if _info is None:
        ort = _ort()
        if ort is None:
            _info = {"available": False, "reason": "onnxruntime ist nicht installiert."}
        elif not MODEL.exists():
            _info = {"available": False, "reason": f"Modell fehlt ({MODEL.name}). Es wird beim Bauen des Docker-Images erzeugt."}
        else:
            _info = {"available": True, "model": "SCUNet (real noise)", "providers": ort.get_available_providers()}
    if not _info["available"]:
        return _info
    st = AC.status()["denoise"]
    out = {**_info, "device": st.get("device") or ("gpu" if AC.want_gpu("denoise") else "cpu")}
    if st.get("error"):
        out["gpuError"] = st["error"]
    if st.get("fellBack"):
        out["fellBack"] = True
    return out


def session():
    """onnxruntime session, CUDA first (with a memory cap for small GPUs)."""
    inf = info()
    if not inf["available"]:
        raise RuntimeError(inf["reason"])
    return _model.session()


def stay():
    """context manager: the network stays loaded meanwhile (several photos in a row)"""
    return _model.busy()


def _local():
    """the session on this machine (its device goes into the status again after a helper was used)"""
    s = session()
    if AC.status()["denoise"].get("device") == "helper":
        AC.report("denoise", "gpu" if AC.on_gpu(s) else "cpu")
    return s


def _on_gpu(sess) -> bool:
    return AC.on_gpu(sess)


# ---------------------------------------------------------------- tone mapping in/out of the network range
def _srgb(x):
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 0.0031308), 1 / 2.4) - 0.055)


def _lin(y):
    return np.where(y <= 0.04045, y / 12.92, np.power((np.maximum(y, 0.04045) + 0.055) / 1.055, 2.4))


def _roll(v):
    """identity below KNEE, then a tanh shoulder that never reaches 1"""
    k = KNEE
    return np.where(v < k, v, k + (1 - k) * np.tanh((v - k) / (1 - k)))


def _unroll(y):
    k = KNEE
    t = np.clip((y - k) / (1 - k), -0.999999, 0.999999)
    return np.where(y < k, y, k + (1 - k) * np.arctanh(t))


def lift_for(lin: np.ndarray) -> float:
    """Exposure lift so the network sees a normally bright photo (shadow
    noise is what it should clean up)."""
    y = E.resize_long(lin, 512) @ E.YC
    med = float(np.median(y)) / E.RAW_BASELINE
    return float(np.clip(0.18 / max(med, 1e-4), 1.0, 16.0))


def to_net(lin: np.ndarray, gain: float) -> np.ndarray:
    v = np.maximum(lin, 0) * np.float32(gain / E.RAW_BASELINE)
    return _srgb(_roll(v)).astype(np.float32)


def from_net(y: np.ndarray, gain: float) -> np.ndarray:
    return (_unroll(_lin(np.clip(y, 0, 1))) * np.float32(E.RAW_BASELINE / gain)).astype(np.float32)


def _rows(fn, a: np.ndarray, out: np.ndarray | None = None, n: int = 256) -> np.ndarray:
    """fn over strips of rows (its intermediate results stay small); out may be a itself"""
    if out is None:
        out = np.empty(a.shape, np.float32)
    for y in range(0, a.shape[0], n):
        out[y:y + n] = fn(a[y:y + n])
    return out


# ---------------------------------------------------------------- tiling
def _window(n: int, pad: int) -> np.ndarray:
    """1 in the middle, cosine ramps over the overlap"""
    w = np.ones(n, np.float32)
    r = 0.5 - 0.5 * np.cos(np.pi * (np.arange(pad, dtype=np.float32) + 0.5) / pad)
    w[:pad] = r
    w[-pad:] = r[::-1]
    return w


def run_tiles(x: np.ndarray, sess, progress=lambda f: None, batch: int | None = None, mask: np.ndarray | None = None,
              min_share: float = 0.0, remote: HP.Remote | None = None) -> np.ndarray:
    """x: HxWx3 in 0..1 -> network output, same size (tiles TILE with PAD overlap).
    mask (HxW): only tiles whose middle has more than min_share of it go through the
    network, the others stay as they are.
    remote: a helper that computes; sess (None: loaded when needed) takes over when it fails."""
    H, W = x.shape[:2]
    step = TILE - 2 * PAD
    nx, ny = max(1, math.ceil((W + 0) / step)), max(1, math.ceil((H + 0) / step))
    # padded canvas: PAD reflect border; the last tile of a row / column ends with it (it overlaps
    # more instead of being filled up: with a mask, a tile that is mostly filling was left out
    # and the noise stayed in a strip at the right and at the bottom)
    PW, PH = max(TILE, W + 2 * PAD), max(TILE, H + 2 * PAD)
    src = np.pad(x, ((PAD, PH - H - PAD), (PAD, PW - W - PAD), (0, 0)), mode="reflect")
    del x
    out = np.zeros((PH, PW, 3), np.float32)
    wsum = np.zeros((PH, PW), np.float32)
    win = np.outer(_window(TILE, PAD), _window(TILE, PAD))
    coords = [(min(j * step, PH - TILE), min(i * step, PW - TILE)) for j in range(ny) for i in range(nx)]
    if mask is not None:
        mp = np.pad(mask, ((PAD, PH - H - PAD), (PAD, PW - W - PAD)), mode="constant")
        skip = {(y, x0) for y, x0 in coords if not mp[y + PAD:y + TILE - PAD, x0 + PAD:x0 + TILE - PAD].mean() > min_share}
        for y, x0 in skip:
            out[y:y + TILE, x0:x0 + TILE] += src[y:y + TILE, x0:x0 + TILE] * win[..., None]
            wsum[y:y + TILE, x0:x0 + TILE] += win
        coords = [c for c in coords if c not in skip]

    def tiles(cs):
        return np.stack([src[y:y + TILE, x0:x0 + TILE].transpose(2, 0, 1) for y, x0 in cs]).astype(np.float32)

    def put(cs, res):
        for (y, x0), r in zip(cs, res):
            out[y:y + TILE, x0:x0 + TILE] += r.transpose(1, 2, 0) * win[..., None]
            wsum[y:y + TILE, x0:x0 + TILE] += win

    first = 0  # tiles done by the helper
    if remote and remote.ok:
        try:
            for cs, res in remote.each([coords[k:k + HP.CHUNK] for k in range(0, len(coords), HP.CHUNK)], tiles):
                put(cs, res)
                first += len(cs)
                progress(first / len(coords))
        except HP.HelperError as e:
            remote.failed(e)
    if first < len(coords):
        sess = sess or _local()
        name_in = sess.get_inputs()[0].name
        batch = batch or (1 if _on_gpu(sess) else 4)
    for b0 in range(first, len(coords), batch or 1):
        cs = coords[b0:b0 + batch]
        inp = tiles(cs)
        # working memory is given back after the last tile only (not per tile)
        r, sess = _model.run_on(sess, None, {name_in: inp}, shrink=b0 + batch >= len(coords))
        put(cs, r[0])
        progress(min(1.0, (b0 + len(cs)) / len(coords)))
    del src
    np.maximum(wsum, 1e-6, out=wsum)
    out /= wsum[..., None]
    return out[PAD:PAD + H, PAD:PAD + W]


def _smooth(a, lo, hi):
    t = np.clip((a - lo) / (hi - lo), 0, 1)
    return (t * t * (3 - 2 * t)).astype(np.float32)


# bright parts (lifted linear, brightest channel): from HI0 on they come from a second pass
# with less lift (in the first one they sit in the roll-off, where the way back multiplies
# the network's tiny errors - per channel, i.e. as coloured blotches); in that pass, from
# ORIG0 on the photo itself is kept (real highlights: next to no noise there). Tiles with
# only a few bright pixels skip it: those pixels keep the photo's values
HI0, HI1 = 0.8, 1.0
HI_SHARE = 0.02  # a tile goes through the second pass from this share of bright pixels on
ORIG0, ORIG1 = 0.75, 0.95
DEN0, DEN1 = 0.4, 0.65  # below this in the denoised picture a bright pixel is only noise
COLOUR_SIGMA = 8.0  # px: coarser than this the colours stay those of the photo


def keep_colours(den: np.ndarray, lin: np.ndarray, sigma: float = COLOUR_SIGMA) -> np.ndarray:
    """the network removes noise, i.e. fine detail; on bright, warmly lit surfaces it also
    pulls the colour towards white (trained on sRGB photos) - coarser than sigma the
    result keeps the photo's own brightness and colour per channel"""
    import cv2

    eps = np.float32(1e-4)
    bo = cv2.GaussianBlur(np.maximum(lin, 0), (0, 0), sigma) + eps
    bd = cv2.GaussianBlur(np.maximum(den, 0), (0, 0), sigma) + eps
    return (den * np.clip(bo / bd, 0.5, 2.0)).astype(np.float32)


GRAIN_REF = 2.5  # noise (as noise_of) up to which the kept grain is not reduced further


def noise_of(lin: np.ndarray, gain: float) -> float:
    """how strong the noise is once the photo is brightened by the lift (auto.noise_level at
    full size, middle one of nine places)"""
    from . import auto as AU

    H, W = lin.shape[:2]
    n = 512
    lv = [AU.noise_level(lin[y:y + n, x:x + n], gain / E.RAW_BASELINE)
          for y in {int(max(0, H - n) * f) for f in (0.15, 0.5, 0.85)} for x in {int(max(0, W - n) * f) for f in (0.15, 0.5, 0.85)}]
    lv = [v for v in lv if v > 0]
    return float(np.median(lv)) if lv else 0.0


def shares(strength: float, noise: float) -> tuple[float, float]:
    """how much of what the network removed stays: (brightness, colour). Coloured noise is never
    wanted: gone from 50 on. The grain of the brightness keeps the photo from looking like
    plastic, but a fixed share of strong noise is still strong: from 50 on it stays about
    equally fine for every ISO. Below 50 both fade over to the photo as it was (0)."""
    s = float(np.clip(strength, 0, 100)) / 100.0
    rest = 1.0 - min(1.0, s * 1.4)
    t = min(1.0, s * 2)
    return rest * (1 - t * (1 - min(1.0, GRAIN_REF / max(noise, 1e-6)))), rest * (1 - t)


def denoise(lin: np.ndarray, strength: float = 50.0, progress=lambda f, t="": None) -> np.ndarray:
    """lin: linear Rec.2020 (engine units).  strength 0..100: 100 = network output, 50 = a fine grain of the brightness is kept (see shares)."""
    if not info()["available"]:
        raise RuntimeError(info()["reason"])
    rem = HP.start(MODEL)
    sess = None if rem else _local()
    if rem:
        AC.report("denoise", "helper")
    try:
        return _denoise(lin, strength, progress, sess, rem)
    finally:
        if rem:
            rem.close()


def _denoise(lin, strength, progress, sess, rem) -> np.ndarray:
    def at(f, t):
        progress(f, t.replace("Entrauschen", f"Entrauschen auf {rem.name}") if rem and rem.ok else t)

    t0 = time.time()
    gain = lift_for(lin)
    m = np.maximum(lin, 0).max(axis=2) * np.float32(gain / E.RAW_BASELINE)  # lifted, brightest channel
    two = float((m > HI0).mean()) > 0.0005  # (perhaps only noise: known after the first pass)
    share = 0.75 if two else 1.0
    # (strips and no second copies: 32 MP would take 2 GB on top of the photo otherwise)
    den = run_tiles(_rows(lambda v: to_net(v, gain), lin), sess, lambda f: at(f * share, "Entrauschen…"), remote=rem)
    _rows(lambda v: from_net(v, gain), den, den)
    # what is bright is read from the denoised picture: in a dark, strongly lifted photo the noise
    # alone reaches HI0, and those pixels would get the photo's noise back
    for r in range(0, len(m), 256):
        s = slice(r, r + 256)
        m[s] *= _smooth(den[s].max(axis=2) * np.float32(gain / E.RAW_BASELINE), DEN0, DEN1)
    hi = m > HI0
    g2 = gain
    if two and hi.mean() > 0.0005:
        g2 = gain * min(1.0, 0.7 / max(float(np.percentile(m[hi], 99.9)), 1e-6))
    two = g2 < gain * 0.95
    m2 = m
    if two:
        y = run_tiles(_rows(lambda v: to_net(v, g2), lin), sess, lambda f: at(share + f * (1 - share), "Entrauschen (helle Stellen)…"), mask=hi, min_share=HI_SHARE, remote=rem)
        for r in range(0, len(den), 256):
            s = slice(r, r + 256)
            den[s] += (from_net(y[s], g2) - den[s]) * _smooth(m[s], HI0, HI1)[..., None]
        del y
        m2 = m * np.float32(g2 / gain)
    for r in range(0, len(den), 256):
        s = slice(r, r + 256)
        den[s] += (lin[s] - den[s]) * _smooth(m2[s], ORIG0, ORIG1)[..., None]
    del m, m2, hi
    noise = noise_of(lin, gain)
    grain, colour = shares(strength, noise)
    out = np.empty(lin.shape, np.float32)
    edge = int(COLOUR_SIGMA * 4) + 2  # the blur reaches this far
    for r in range(0, len(lin), 512):
        r0, r1 = max(0, r - edge), min(len(lin), r + 512 + edge)
        k = keep_colours(den[r0:r1], lin[r0:r1])[r - r0:r - r0 + 512]
        d = lin[r:r + 512] - k
        y = (d @ E.YC.astype(np.float32))[..., None]
        out[r:r + 512] = k + d * np.float32(colour) + y * np.float32(grain - colour)
    del den
    log.info("denoised %dx%d in %.1fs (%s, lift %.2f%s, noise %.1f, grain kept %.0f %%)", lin.shape[1], lin.shape[0], time.time() - t0,
             info().get("device"), gain, f", bright parts {g2:.2f}" if two else "", noise, grain * 100)
    return out
