"""Camera look: a starting look per RAW, fitted to the camera's own JPEG.

Every RAW carries the JPEG the camera made of it.  Its brightness and colour
are what the photographer saw on the camera, and Darkroom's neutral RAW
rendering differs from it (flatter and paler).  From that JPEG and the
neutral rendering of the same photo two curves are fitted:

* a tone curve on Oklab lightness: the i-th 1/32 of the neutral rendering's
  sorted lightness goes to the i-th 1/32 of the JPEG's (quantile matching -
  monotone by construction and needs no pixel-exact registration);
* a colourfulness curve over the new lightness (8 nodes): how much more or
  less colourful the camera renders each lightness (shadows more, bright
  areas washed out).

Both are applied after the tone mapping (engine.render, shader.js), so all
sliders still work on top.  Clipped pixels are left out; a third of the
pixels is held back and the look is used only when it brings the rendering
at least 30 % closer to the JPEG on those.  Otherwise the photo keeps the
neutral rendering.

The method (quantile matching, chroma curve over lightness, the clipped-pixel
and hold-out checks) follows LightCraft's camera starting look
(github.com/storytold/lightcraft, docs/camera-preview-colour.md, MIT OR
Apache-2.0); the code here is our own.
"""
from __future__ import annotations

import io

import cv2
import numpy as np
from PIL import Image

from . import engine as E

TONE_N = 33  # tone curve nodes over lightness 0..1
CHROMA_N = 8  # colourfulness nodes over lightness 0..1
HUE_N = 12  # hue / saturation nodes over the hue circle (every 30 degrees)
GRID = 128  # long edge of the comparison grids
VERSION = 2


def _rot(a: np.ndarray, k: int) -> np.ndarray:
    return np.ascontiguousarray(np.rot90(a, k))


def _thumb(data: bytes) -> np.ndarray | None:
    """the camera's embedded JPEG as sRGB-encoded float, or None.  A file
    handle of its own: LibRaw can crash reading it after developing."""
    import rawpy

    try:
        with rawpy.imread(io.BytesIO(data)) as raw:
            th = raw.extract_thumb()
    except Exception:
        return None
    try:
        if th.format.name == "JPEG":
            im = Image.open(io.BytesIO(th.data))
            im.draft("RGB", (GRID * 4, GRID * 4))  # DCT scaling: fast
            im = im.convert("RGB")
            a = np.asarray(im)
        else:
            a = np.asarray(th.data)
    except Exception:
        return None
    if a.ndim != 3 or a.shape[2] < 3 or min(a.shape[:2]) < 32:
        return None
    return a[..., :3].astype(np.float32) / (65535.0 if a.dtype == np.uint16 else 255.0)


def _grid(a: np.ndarray, w: int, h: int) -> np.ndarray:
    return cv2.resize(a, (w, h), interpolation=cv2.INTER_AREA)


def _lab(enc: np.ndarray):
    """sRGB-encoded -> Oklab L, chroma"""
    L, C, _ = _lch(enc)
    return L, C


def _lch(enc: np.ndarray):
    """sRGB-encoded -> Oklab L, chroma, hue (degrees)"""
    L, a, b = E.to_oklab(E.srgb_decode(np.clip(enc, 0, 1)))
    return L.astype(np.float32), np.hypot(a, b).astype(np.float32), (np.degrees(np.arctan2(b, a)) % 360).astype(np.float32)


def hue_interp(h: np.ndarray, vals) -> np.ndarray:
    """periodic interpolation of HUE_N values over the hue circle"""
    v = np.asarray(vals, np.float32)
    n = len(v)
    xs = np.arange(n + 1, dtype=np.float32) * (360.0 / n)
    return np.interp(np.asarray(h) % 360.0, xs, np.append(v, v[0])).astype(np.float32)


def _hue_table(hr, hj, cr, cj):
    """per hue node: the camera's hue shift (degrees) and colourfulness ratio,
    from pixel pairs (both coloured, away from edges)"""
    d = (hj - hr + 180.0) % 360.0 - 180.0
    shifts, sats = [], []
    for k in range(HUE_N):
        c = k * 360.0 / HUE_N
        dist = np.abs((hr - c + 180.0) % 360.0 - 180.0)
        w = np.clip(1 - dist / (360.0 / HUE_N), 0, 1) * np.minimum(cr, cj)
        n = float((w > 0).sum())
        ws = float(w.sum())
        if n < 8 or ws <= 0:
            shifts.append(0.0)
            sats.append(1.0)
            continue
        ang = np.radians(d)
        mean = float(np.degrees(np.arctan2((w * np.sin(ang)).sum(), (w * np.cos(ang)).sum())))
        ratio = float((w * cj).sum() / max((w * cr).sum(), 1e-6))
        k_ = n / (n + 40.0)  # few pixels: stay near identity
        shifts.append(round(k_ * min(max(mean, -25.0), 25.0), 2))
        sats.append(round(k_ * min(max(ratio, 0.5), 2.0) + (1 - k_), 4))
    return shifts, sats


def _spearman(x: np.ndarray, y: np.ndarray) -> float:
    rx = np.argsort(np.argsort(x)).astype(np.float64)
    ry = np.argsort(np.argsort(y)).astype(np.float64)
    if rx.std() == 0 or ry.std() == 0:
        return 0.0
    return float(np.corrcoef(rx, ry)[0, 1])


def tone_lut(knots_x: np.ndarray, knots_y: np.ndarray) -> list[float]:
    """quantile knots -> TONE_N nodes over 0..1 (through 0 and 1, monotone)"""
    xs = np.concatenate([[0.0], knots_x, [1.0]])
    ys = np.concatenate([[0.0], knots_y, [1.0]])
    ys = np.maximum.accumulate(np.clip(ys, 0, 1))
    keep = np.concatenate([[True], np.diff(xs) > 1e-4])
    xs, ys = xs[keep], ys[keep]
    xs[-1], ys[-1] = 1.0, 1.0
    grid = np.linspace(0, 1, TONE_N)
    d = np.interp(grid, xs, ys) - grid
    d[1:-1] = 0.25 * d[:-2] + 0.5 * d[1:-1] + 0.25 * d[2:]  # quantile noise -> no kinks
    nodes = np.clip(grid + d, 0, 1)
    return [round(float(v), 5) for v in np.maximum.accumulate(nodes)]


def apply_tone(L: np.ndarray, tone) -> np.ndarray:
    t = np.asarray(tone, np.float32)
    return np.interp(np.clip(L, 0, 1), np.linspace(0, 1, len(t)), t).astype(np.float32)


def chroma_gain(L: np.ndarray, chroma) -> np.ndarray:
    c = np.asarray(chroma, np.float32)
    return np.interp(np.clip(L, 0, 1), np.linspace(0, 1, len(c)), c).astype(np.float32)


def _quantile_knots(src: np.ndarray, dst: np.ndarray, n: int = 32):
    s, d = np.sort(src), np.sort(dst)
    parts = np.array_split(np.arange(len(s)), n)
    return np.array([np.median(s[p]) for p in parts]), np.array([np.median(d[p]) for p in parts])


def _chroma_curve(Lt: np.ndarray, Cr: np.ndarray, Cj: np.ndarray) -> list[float]:
    """camera colourfulness / neutral colourfulness per lightness node"""
    nodes = np.linspace(0, 1, CHROMA_N)
    width = nodes[1] - nodes[0]
    out = []
    for c in nodes:
        w = np.clip(1 - np.abs(Lt - c) / width, 0, 1) * (Cr > 0.01)
        n = float(w.sum())
        if n < 1:
            out.append(1.0)
            continue
        ratio = float((w * Cj).sum()) / max(float((w * Cr).sum()), 1e-6)
        ratio = min(max(ratio, 0.1), 2.5)
        k = n / (n + 20.0)  # few pixels: stay near 1
        out.append(round(k * ratio + (1 - k), 4))
    return out


def _dist_err(L1, C1, L2, C2) -> float:
    """how far apart two pictures' lightness distributions and colourfulness
    per lightness are - registration-free, like the fit"""
    q = np.linspace(0.02, 0.98, 25)
    e = float(np.mean((np.quantile(L1, q) - np.quantile(L2, q)) ** 2))
    for lo, hi in zip(q[:-1:3], q[3::3]):
        a1, b1 = np.quantile(L1, [lo, hi])
        a2, b2 = np.quantile(L2, [lo, hi])
        m1, m2 = (L1 >= a1) & (L1 <= b1), (L2 >= a2) & (L2 <= b2)
        if m1.any() and m2.any():
            e += float((C1[m1].mean() - C2[m2].mean()) ** 2) / 8
    return e


def _px_err(L1, C1, h1, L2, C2, h2) -> float:
    """per pixel, in Oklab (lightness and the colour's a/b)"""
    r1, r2 = np.radians(h1), np.radians(h2)
    return float(np.mean((L1 - L2) ** 2 + (C1 * np.cos(r1) - C2 * np.cos(r2)) ** 2 + (C1 * np.sin(r1) - C2 * np.sin(r2)) ** 2))


def fit(data: bytes, img: np.ndarray) -> dict | None:
    """Camera look for a decoded RAW (`data`: the file, `img`: its decoded
    linear Rec.2020 image).  None when the camera JPEG is missing or
    the fit does not bring the rendering closer to it."""
    th = _thumb(data)
    if th is None:
        return None
    H, W = img.shape[:2]
    # the JPEG may not be turned like the developed photo: try the four turns
    cands = [k for k in range(4) if abs((th.shape[1] if k % 2 == 0 else th.shape[0]) / (th.shape[0] if k % 2 == 0 else th.shape[1]) - W / H) < 0.03 * W / H]
    if not cands:
        return None
    s = GRID / max(W, H)
    gw, gh = max(8, round(W * s)), max(8, round(H * s))
    small = E.resize_long(img, GRID * 2)
    neutral = E.render(small, E.blur_maps(small), "raw", E.default_recipe("raw"), spatial=False)
    neutral = _grid(neutral, gw, gh)
    # clipped sensor values: any channel at the top of the RAW's range
    top = float(np.percentile(small.max(axis=2), 99.9))
    clip = _grid((small.max(axis=2) >= top * 0.98).astype(np.float32), gw, gh) > 0.0
    Lr, Cr, Hr = _lch(neutral)
    best = None
    for k in cands:
        j = _grid(_rot(th, k), gw, gh)
        Lj, Cj = _lab(j)
        ok = (~clip) & (j.max(axis=2) < 0.985) & (neutral.max(axis=2) < 0.995) & (Lj > 0.02)
        if ok.sum() < 256:
            continue
        rho = _spearman(Lr[ok], Lj[ok])
        if best is None or rho > best[0]:
            best = (rho, j, Lj, Cj, ok)
    if best is None or best[0] < 0.5:
        return None
    _, j, Lj, Cj, ok = best
    Hj = _lch(j)[2]
    yy, xx = np.mgrid[0:gh, 0:gw]
    hold = ((xx + 2 * yy) % 3 == 0)
    tr, ho = ok & ~hold, ok & hold
    if tr.sum() < 256 or ho.sum() < 64:
        return None
    lo, hi = np.percentile(Lr[tr], [2, 98])
    if hi - lo < 0.1:  # nearly flat picture: nothing to learn
        return None
    kx, ky = _quantile_knots(Lr[tr], Lj[tr])
    tone = tone_lut(kx, ky)
    Lt = apply_tone(Lr, tone)
    # monochrome JPEG: tone only
    mono = float(np.percentile(Cj[ok], 95)) < 0.01
    # colourfulness also from bright pixels (not clipped in the sensor)
    cm = tr | ((~clip) & ~hold & (Lj > 0.02))
    chroma = [1.0] * CHROMA_N if mono else _chroma_curve(Lt[cm], Cr[cm], Cj[cm])
    Ch = Cr * chroma_gain(Lt, chroma)
    Hh = Hr
    hue, sat = [0.0] * HUE_N, [1.0] * HUE_N
    if not mono:
        # hues: only where both pictures agree pixel for pixel (not at edges,
        # which a lens-corrected or sharpened JPEG moves) and both are coloured
        def flat(L):
            return np.abs(L - cv2.blur(L, (3, 3))) < 0.025
        hm = tr & flat(Lr) & flat(Lj) & (Cr > 0.03) & (Cj > 0.03)
        if hm.sum() >= 128:
            hue, sat = _hue_table(Hr[hm], Hj[hm], Ch[hm], Cj[hm])
            Hh = Hr + hue_interp(Hr, hue)
            Ch = Ch * hue_interp(Hr, sat)
    # held-back pixels: the look must bring the picture clearly closer to the
    # camera's (its tones and colourfulness), and no pixel-wise further away
    e0 = _dist_err(Lr[ho], Cr[ho], Lj[ho], Cj[ho])
    e1 = _dist_err(Lt[ho], Ch[ho], Lj[ho], Cj[ho])
    p0 = _px_err(Lr[ho], Cr[ho], Hr[ho], Lj[ho], Cj[ho], Hj[ho])
    p1 = _px_err(Lt[ho], Ch[ho], Hh[ho], Lj[ho], Cj[ho], Hj[ho])
    if not (np.isfinite(e1) and np.isfinite(p1)) or e0 < 2e-4 or e1 > 0.7 * e0 or p1 > p0 * 1.02:
        return None
    return {"v": VERSION, "tone": tone, "chroma": chroma, "hue": hue, "sat": sat}
