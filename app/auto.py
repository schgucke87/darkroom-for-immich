"""The automatic ("Auto") on the server: the same steps as autoTone / autoToneCore / autoAi in
static/js/app.js, so "Auto verbessern" for many photos runs here and the app may be closed.

Every slider is set by measuring the real result: a small version of the photo (192 px) is
developed from the same preview the editor uses (engine.render without the sharpening /
noise reduction the live preview does not do either - see tests/parity.mjs) and its
histogram is analysed after each step. The numbers, tables and rounding follow app.js
(JavaScript's Math.round: halves up); tests/autoserver.mjs compares both on the same photos.
"""
from __future__ import annotations

import gzip
import json
import math
import random
import string
import struct

import numpy as np

from . import engine as E

MAX_MASKS = 8  # static/js/local.js
MASK_ADJ = ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temp", "tint", "saturation", "clarity", "dehaze", "texture"]

# ---------------------------------------------------------------- profiles (as in app.js)
AUTO_DEF = {"ev": 0, "contrast": 0, "tone": 50, "highlights": 100, "shadows": 100, "whites": 100, "blacks": 100, "dehaze": 100,
            "vibrance": 100, "scene": True, "saturation": 5, "wb": 60, "warmth": 0, "detail": 100, "noise": 100, "sky": 100, "subject": 60,
            "background": 80, "bokeh": 0, "nr": "off", "nrIso": 3200, "nrLevel": "clear", "nrStrength": 50}
# key, min, max, step (the bounds the KI-Automatik keeps a profile in)
AUTO_PARAMS = [("ev", -1, 1, 0.05), ("contrast", -30, 30, 1), ("tone", 0, 100, 5), ("highlights", 0, 200, 5), ("shadows", 0, 200, 5),
               ("whites", 0, 200, 5), ("blacks", 0, 200, 5), ("dehaze", 0, 200, 5), ("vibrance", 0, 200, 5), ("saturation", -100, 50, 1),
               ("wb", 0, 100, 5), ("warmth", -40, 40, 1), ("detail", 0, 200, 5), ("noise", 0, 200, 5), ("sky", 0, 200, 5), ("subject", 0, 200, 5),
               ("background", 0, 200, 5), ("bokeh", 0, 100, 1)]
SCENE_ADJ = {
    "portrait": {"tone": -10, "shadows": 10, "vibrance": -20, "saturation": -5, "wb": 10, "warmth": 1, "detail": -25, "noise": -25, "subject": 40, "sky": -30},
    "group": {"tone": -5, "shadows": 10, "vibrance": -10, "warmth": 1, "detail": -15, "noise": -15, "subject": 20, "background": -60, "sky": -20},
    "landscape": {"tone": 15, "contrast": 5, "dehaze": 40, "vibrance": 30, "detail": 10, "noise": 10, "sky": 20, "subject": -60, "background": -80},
    "sunset": {"wb": -45, "warmth": 8, "highlights": 30, "whites": -20, "vibrance": 25, "dehaze": -30, "sky": -60, "subject": -30, "background": -50},
    "night": {"ev": -0.2, "tone": -20, "shadows": -50, "blacks": 30, "vibrance": -20, "wb": -20, "detail": 20, "noise": 20, "sky": -100, "subject": -40, "background": -80},
    "city": {"tone": 10, "contrast": 5, "dehaze": 15, "vibrance": -10, "saturation": -3, "detail": 20, "noise": 20, "subject": -60, "background": -80},
    "interior": {"shadows": 30, "highlights": 20, "wb": 20, "vibrance": -10, "sky": -100, "subject": -40, "background": -80},
    "food": {"tone": -10, "contrast": 6, "warmth": 8, "saturation": 6, "vibrance": 20, "wb": 10, "detail": 20, "noise": 20, "sky": -100, "subject": -60, "background": -60},
    "animal": {"detail": 20, "noise": 20, "sky": -20, "subject": -20, "background": -30},
    "macro": {"vibrance": 20, "detail": 30, "noise": 30, "sky": -100, "subject": -30, "background": -40},
    "snow": {"ev": 0.3, "whites": 30, "wb": 30, "warmth": -4, "vibrance": -10, "highlights": 10},
    "beach": {"ev": 0.15, "tone": 5, "dehaze": 10, "vibrance": 20, "warmth": 4},
    "fog": {"tone": -20, "contrast": -6, "dehaze": -90, "vibrance": -20, "sky": -70, "background": -60},
    "stage": {"tone": -10, "shadows": -30, "blacks": 20, "wb": -40, "vibrance": 10, "detail": 20, "noise": 20, "sky": -100, "background": -60},
    "document": {"tone": -50, "contrast": 15, "saturation": -10, "vibrance": -60, "whites": 40, "wb": 40, "sky": -100, "subject": -60, "background": -80},
}
SCENE_LABEL = {"portrait": "Porträt", "group": "Personengruppe", "landscape": "Landschaft", "sunset": "Sonnenuntergang", "night": "Nacht",
               "city": "Stadt & Architektur", "interior": "Innenraum", "food": "Essen", "animal": "Tier", "macro": "Nahaufnahme", "snow": "Schnee",
               "beach": "Strand & Meer", "fog": "Nebel", "stage": "Bühne & Konzert", "document": "Dokument"}
AUTO_PARTS = ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "dehaze", "vibrance", "saturation",
              "temp", "tint", "sharpen", "nr", "masks", "lensBlur"]


def full(p: dict) -> dict:
    """a profile with all its values; one from before sharpening and noise reduction were two sliders: both as the one"""
    return {**AUTO_DEF, **p, "noise": p["noise"] if p.get("noise") is not None else p.get("detail", AUTO_DEF["noise"])}


def constants() -> dict:
    """for the test that keeps these tables equal to app.js"""
    return {"AUTO_DEF": AUTO_DEF, "AUTO_PARAMS": [{"k": k, "min": a, "max": b, "step": s} for k, a, b, s in AUTO_PARAMS],
            "SCENE_ADJ": SCENE_ADJ, "SCENE_LABEL": SCENE_LABEL, "MAX_MASKS": MAX_MASKS, "MASK_ADJ": MASK_ADJ}


# ---------------------------------------------------------------- noise (KI-Entrauschen before the automatic)
# noise_level() of a preview from which on a profile with nr "detect" denoises first. Measured on
# Canon RAWs with photon noise added for higher ISOs: ISO 400 about 0.7, 1600 about 1.2,
# 3200 about 1.7, 6400 about 2.4, 12800 about 3.6 (brightened by +1 EV: times 1.4)
NOISE_LEVELS = {"light": 1.1, "clear": 1.5, "strong": 2.2}
NOISE_NAMES = {"light": "leicht", "clear": "deutlich", "strong": "stark"}
_LAPLACE = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], np.float32)  # noise sigma s -> std 6 s


def noise_level(img: np.ndarray, gain: float = 1.0) -> float:
    """How strong the noise is in a (linear) preview after brightening by gain: the noise of
    the brightness in a square-root scale (there photon noise is about equally strong
    in dark and bright parts), 0-255 like an 8-bit image, in the calmest fifth of the
    16x16 blocks that are neither black nor white (structure only adds to it)."""
    import cv2

    y = img[..., 0] * 0.2627 + img[..., 1] * 0.6780 + img[..., 2] * 0.0593
    v = np.sqrt(np.clip(y * np.float32(gain), 0, 1)) * np.float32(255)
    r = cv2.filter2D(v, -1, _LAPLACE)[1:-1, 1:-1]
    v = v[1:-1, 1:-1]
    b = 16
    hh, ww = (r.shape[0] // b) * b, (r.shape[1] // b) * b
    if hh < b or ww < b:
        return 0.0
    sd = r[:hh, :ww].reshape(hh // b, b, ww // b, b).std(axis=(1, 3))
    mv = v[:hh, :ww].reshape(hh // b, b, ww // b, b).mean(axis=(1, 3))
    ok = (mv > 25) & (mv < 230)
    if ok.sum() < 20:
        return 0.0
    return round(float(np.percentile(sd[ok], 20)) / 6, 2)


def wants_denoise(p: dict, iso: float, noise: float | None) -> tuple[bool, str]:
    """(denoise first?, why) for a profile's nr setting: "iso" from nrIso on, "detect" from
    the noise measured (nrLevel: light / clear / strong)"""
    mode = p.get("nr")
    if mode == "iso":
        lim = max(100.0, num(p.get("nrIso")) or 3200.0)
        return (bool(iso) and iso >= lim), (f"ISO {iso:.0f}" if iso else "ISO unbekannt")
    if mode == "detect" and noise is not None:
        lv = p.get("nrLevel") if p.get("nrLevel") in NOISE_LEVELS else "clear"
        found = next((NOISE_NAMES[k] for k in ("strong", "clear", "light") if noise >= NOISE_LEVELS[k]), "kaum")
        return noise >= NOISE_LEVELS[lv], f"Rauschen {found} ({noise:.1f})".replace(".", ",")
    return False, ""


# ---------------------------------------------------------------- JavaScript arithmetic
def jround(x: float) -> int:
    """Math.round: halves go up (Python's round() goes to the even number)"""
    return int(math.floor(x + 0.5))


def r2(v: float) -> float:
    return jround(v * 100) / 100


def clamp(v, a, b):
    return min(b, max(a, v))


def num(v) -> float:
    """+v || 0"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    return 0.0 if math.isnan(f) else f


def deep(v):
    return json.loads(json.dumps(v))


# ---------------------------------------------------------------- the preview the editor uses
class Ctx:
    """A preview (DRK2 payload of /api/proxy) as the browser's renderer has it, plus what the
    automatic needs around it (lens profile, AI maps, depth, ISO)."""

    denoised = False  # the DNG of a KI-Entrauschen

    def __init__(self, payload: bytes):
        data = gzip.decompress(payload) if payload[:2] == b"\x1f\x8b" else payload
        if data[:4] not in (b"DRK2", b"DRK1"):
            raise ValueError("unbekanntes Vorschauformat")
        n = struct.unpack("<I", data[4:8])[0]
        hdr = json.loads(data[8 : 8 + n])
        body = memoryview(data)[8 + n :]
        w, h, qw, qh = hdr["w"], hdr["h"], hdr["qw"], hdr["qh"]
        bw, bh = hdr.get("bw") or qw, hdr.get("bh") or qh
        offs = hdr["offsets"]
        split = hdr.get("enc") == "delta-split"

        def plane(name, rows, cols, ch):
            cnt = rows * cols * ch
            seg = np.frombuffer(body, np.uint8, cnt * 2, offs[name])
            if split:  # high bytes, low bytes of row-wise deltas (per channel): see main._pack_plane
                d = (seg[:cnt].astype(np.uint16) << 8) | seg[cnt:].astype(np.uint16)
                u = np.cumsum(d.reshape(rows, cols, ch), axis=1, dtype=np.uint16)
            else:
                u = seg.view(np.uint16).reshape(rows, cols, ch)
            a = u.view(np.float16).astype(np.float32)
            return a if ch > 1 else a[..., 0]

        self.w, self.h, self.mode = w, h, hdr["mode"]
        self.full_w, self.full_h = hdr.get("fullW") or w, hdr.get("fullH") or h
        self.look = hdr.get("look")
        self.img = np.ascontiguousarray(plane("rgb", h, w, 3))
        # each map at its own size, sampled like the GPU's textures (engine.sample / map_px)
        self.maps = {"t": plane("t", h, w, 1), "c": plane("c", qh, qw, 1), "b": plane("b", bh, bw, 1)}
        self.lens = None  # lensfun profile (engine), when the recipe uses it
        self.ai: dict[str, np.ndarray] = {}  # 'sky' / 'subject': 8-bit maps as /api/aimask sends them
        self.ai_ok: set[str] = set()  # kinds whose model is there
        self.depth: np.ndarray | None = None  # 8-bit, as /api/depth sends it
        self.iso = 0.0

    @property
    def raw(self) -> bool:
        return self.mode == "raw"

    # what the browser's readSmall gives: the output at <= max_edge, 8-bit
    def render_small(self, rec: dict, max_edge: int) -> np.ndarray:
        geo = rec["geometry"]
        w1, h1 = (self.h, self.w) if geo["rot"] % 2 else (self.w, self.h)
        ow, oh = geo["crop"][2] * w1, geo["crop"][3] * h1
        s = min(1.0, max_edge / max(ow, oh))
        w, h = max(1, jround(ow * s)), max(1, jround(oh * s))
        ai = {k: v for k, v in self.ai.items()}
        y = E.render(self.img, self.maps, self.mode, rec, scale=s, spatial=False, lens=self.lens, ai=ai or None, look=self.look)
        if y.shape[:2] != (h, w):  # (a rounding of half a pixel the other way)
            import cv2

            y = cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)
        return np.floor(np.clip(y, 0, 1) * 255 + 0.5).astype(np.uint8)


class Measure:
    def __init__(self, L32, key, chroma, clip_hi, clip_lo, ch_clip, ch2):
        self.L, self.key, self.chroma = L32, key, chroma
        self.clipHi, self.clipLo, self.chClip, self.ch2 = clip_hi, clip_lo, ch_clip, ch2

    def q(self, p: float) -> float:
        n = len(self.L)
        return float(self.L[min(n - 1, max(0, math.floor(p * n)))])


def measure(ctx: Ctx, rec: dict) -> Measure:
    d = ctx.render_small(rec, 192).reshape(-1, 3).astype(np.float64) / 255
    r, g, b = d[:, 0], d[:, 1], d[:, 2]
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    n = len(y)
    mx, mn = d.max(axis=1), d.min(axis=1)
    L = np.sort(y.astype(np.float32))
    key = math.exp(float(np.log(y + 0.02).sum()) / n) - 0.02
    chm = mx >= 0.996
    two = ((r >= 0.996).astype(int) + (g >= 0.996) + (b >= 0.996)) >= 2
    return Measure(L, key, float((mx - mn).sum()) / n, float((y >= 0.985).sum()) / n, float((mx <= 0.006).sum()) / n,
                   float(chm.sum()) / n, float((chm & two).sum()) / n)


def find_value(ctx, rec, key, end, ok, steps=7):
    """smallest |value| in [0, end] for which ok() holds; bisection"""
    rec[key] = 0
    if ok(measure(ctx, rec)):
        return 0
    rec[key] = end
    if not ok(measure(ctx, rec)):
        return end
    a, b = 0, end
    for _ in range(steps):
        m = (a + b) / 2
        rec[key] = m
        if ok(measure(ctx, rec)):
            b = m
        else:
            a = m
    return b


def wb_from_neutral(c):
    r, g, b = (max(float(x), 1e-6) for x in c)
    a = 0.5 * math.log2(b / r)
    t = math.log2(g / math.sqrt(r * b))
    cv = lambda v: max(-200, min(200, jround(v)))  # noqa: E731
    return {"temp": cv(a / 0.9 * 100), "tint": cv(t / 0.6 * 100)}


def wb_neutral(ctx: Ctx):
    """white balance that makes the mid tones neutral (grey world on the source)"""
    px = ctx.img.reshape(-1, 3)
    n = px.shape[0]
    step = max(1, n // 60000)
    s = px[::step].astype(np.float64)
    Y = 0.2627 * s[:, 0] + 0.678 * s[:, 1] + 0.0593 * s[:, 2]
    ys = np.sort(Y)
    lo, hi = ys[math.floor(len(ys) * 0.2)], ys[math.floor(len(ys) * 0.98)]
    sel = (Y >= lo) & (Y <= hi)
    if not sel.any():
        return None
    return wb_from_neutral(s[sel].sum(axis=0) / sel.sum())


def auto_detail(iso: float, raw: bool, s: float, n: float, denoised: bool = False) -> dict:
    """sharpening (strength s) and noise reduction (n) from the ISO; a KI-entrauschtes DNG: no noise reduction on top"""
    n = 0 if denoised else n
    t = clamp(math.log2((iso or (200 if raw else 100)) / 100), 0, 7)

    def at(pts):
        i = min(len(pts) - 2, math.floor(t))
        return pts[i] + (pts[i + 1] - pts[i]) * (t - i)

    r = lambda v: jround(clamp(v, 0, 150))  # noqa: E731
    if raw:
        return {"sharpen": {"amount": r(at([45, 45, 40, 35, 30, 25, 20, 15]) * s), "radius": 1, "masking": jround(at([10, 15, 25, 35, 45, 55, 65, 70]))},
                "nr": {"luma": r(at([0, 0, 10, 18, 28, 38, 48, 58]) * n), "color": r(at([20, 25, 25, 30, 35, 40, 50, 60]) * n)}}
    return {"sharpen": {"amount": r(at([15, 15, 12, 8, 4, 0, 0, 0]) * s), "radius": 1, "masking": jround(at([20, 25, 35, 45, 55, 65, 70, 70]))},
            "nr": {"luma": r(at([0, 0, 0, 5, 12, 20, 30, 38]) * n), "color": r(at([0, 0, 0, 5, 8, 12, 18, 25]) * n)}}


# ---------------------------------------------------------------- KI-Automatik: the profile for what the photo shows
def scene_weights(sc: dict | None) -> dict:
    w: dict[str, float] = {}
    for x in (sc or {}).get("scenes") or []:
        if num(x.get("p")) >= 0.1 and x.get("key") in SCENE_ADJ:
            w[x["key"]] = x["p"]
    f = (sc or {}).get("faces")
    if f and f.get("count"):
        portrait = clamp((num(f.get("maxArea")) - 0.008) / 0.05, 0, 1)
        if f["count"] >= 3:
            w["group"] = max(w.get("group", 0), clamp(num(f.get("sumArea")) / 0.03, 0.3, 0.9))
        else:
            w["portrait"] = max(w.get("portrait", 0), portrait * 0.9)
    if sc and sc.get("source") != "ml":
        x = sc.get("exif") or {}
        if num(x.get("iso")) >= 3200 and num(x.get("exposureSeconds")) >= 1 / 30:
            w["night"] = max(w.get("night", 0), 0.5)
    return w


def smart_profile(base: dict, sc: dict | None) -> dict:
    w = scene_weights(sc)
    out = full(base)
    for k, wt in w.items():
        for pk, d in SCENE_ADJ[k].items():
            out[pk] = num(out.get(pk)) + d * wt
    if base.get("bokeh"):
        g = lambda k: w.get(k, 0)  # noqa: E731
        subj = max(g("portrait"), g("group") * 0.7, g("animal"), g("macro"), g("food") * 0.8)
        wide = max(g("landscape"), g("city"), g("night"), g("document"), g("fog"), g("snow"), g("beach"), g("sunset"), g("stage"))
        out["bokeh"] = base["bokeh"] * clamp(subj / 0.5, 0, 1) * (1 if subj >= wide else 0.5 * (subj >= 0.25))
    for k, lo, hi, step in AUTO_PARAMS:
        if out.get(k) is None:
            continue
        v = clamp(num(out[k]), lo, hi)
        out[k] = jround(v * 100) / 100 if step < 1 else jround(v)
    shown = [SCENE_LABEL[k] for k, v in sorted(((k, v) for k, v in w.items() if v >= 0.25), key=lambda kv: -kv[1])]
    out["found"] = " · ".join(shown) if shown else ("nichts Besonderes – Standard" if (sc or {}).get("source") == "ml" else "ohne Immich-KI – Standard")
    out["name"] = f"KI: {' · '.join(shown) if shown else 'Standard'}"
    out["smart"] = False
    return out


def ai_needs(p: dict, avail: set[str]) -> set[str]:
    """the AI maps the automatic with this profile asks for"""
    need = set()
    if p.get("sky") and "sky" in avail:
        need.add("sky")
    if (p.get("subject") or p.get("background") or p.get("bokeh")) and "subject" in avail:
        need.add("subject")
    if p.get("bokeh") and "depth" in avail:
        need.add("depth")
    return need


# ---------------------------------------------------------------- the global automatic
def auto_tone_core(ctx: Ctx, recipe: dict, p: dict) -> dict:
    """autoToneCore: returns the recipe with the automatic's sliders (masks of an earlier
    automatic run measured anew); 'scene' tells night / lowkey / normal"""
    p = full(p)
    raw = ctx.raw
    before = {k: deep(recipe.get(k)) for k in AUTO_PARTS}
    rec = deep(recipe)
    rec.update(exposure=0, contrast=0, highlights=0, shadows=0, whites=0, blacks=0, dehaze=0, vibrance=0,
               saturation=jround(clamp(num(p.get("saturation")), -100, 100)))
    rnd = lambda v, d=0: jround(v * 10**d) / 10**d  # noqa: E731
    rec["masks"] = [m for m in rec.get("masks") or [] if not m.get("auto")]
    if before.get("lensBlur"):
        rec["lensBlur"] = deep(before["lensBlur"])

    # 0. white balance
    nb = wb_neutral(ctx) if p.get("wb") else None
    if nb:
        soft = lambda d, k: d / (1 + abs(d) / k)  # noqa: E731
        f = (p["wb"] / 100) * (1 if raw else 0.5)
        rec["temp"] = jround(soft(nb["temp"] * f * (0.5 if nb["temp"] < 0 else 1), 70))
        rec["tint"] = jround(soft(nb["tint"] * f, 45))
    else:
        rec["temp"] = before["temp"] if before.get("temp") is not None else rec["temp"]
        rec["tint"] = before["tint"] if before.get("tint") is not None else rec["tint"]
    if p.get("warmth"):
        rec["temp"] = jround(clamp(rec["temp"] + num(p["warmth"]), -100, 100))
    det = auto_detail(num(ctx.iso), raw, num(p.get("detail")) / 100, num(p.get("noise")) / 100, ctx.denoised)
    rec.update({part: det[part] for k, part in (("detail", "sharpen"), ("noise", "nr")) if p.get(k)})  # (0: as it was)

    # 1. brightness
    base = measure(ctx, rec)
    ratio = base.q(0.98) / (base.q(0.5) + 0.01)
    night = bool(p.get("scene")) and base.key < 0.06 and ratio > 4
    low_key = bool(p.get("scene")) and not night and ratio > 3.5
    target = (0.13 if night else 0.22 if low_key else 0.38) * (1 + clamp(num(p.get("tone")), 0, 100) * 0.003)
    max_shadows = 15 if night else 25 if low_key else 70

    def lift(e):
        if raw:
            return e
        return e * (0.45 if (low_key or night) else 0.7) if e > 0 else e * 0.6

    st = lambda key, v: jround(clamp(v * p[key] / 100, -100, 100))  # noqa: E731

    def expo_for(tgt):
        a, b = -2.5, (1.5 if night else 3)
        for _ in range(12):
            rec["exposure"] = (a + b) / 2
            if measure(ctx, rec).key < tgt:
                a = rec["exposure"]
            else:
                b = rec["exposure"]
        return rnd((a + b) / 2, 2)

    ev = clamp(num(p.get("ev")), -2, 2)
    ev_up, ev_down = max(0, ev), min(0, ev)
    rec["exposure"] = rnd(clamp(lift(expo_for(target)) + ev_up, -5, 5), 2)
    clip_ok = lambda x: x.clipHi <= 0.002 + ev_up * 0.02 and x.ch2 <= 0.004 + ev_up * 0.02 and x.q(0.99) <= 0.93 + ev_up * 0.05  # noqa: E731

    def guard():
        if rec["exposure"] <= 0 or clip_ok(measure(ctx, rec)):
            return
        lo, hi = 0, rec["exposure"]
        rec["exposure"] = 0
        if not clip_ok(measure(ctx, rec)):
            return
        for _ in range(9):
            rec["exposure"] = (lo + hi) / 2
            if clip_ok(measure(ctx, rec)):
                lo = rec["exposure"]
            else:
                hi = rec["exposure"]
        rec["exposure"] = rnd(lo, 2)

    # 2. highlights, 3. shadows
    tone = clamp(num(p.get("tone")), 0, 100)
    hl_base, sh_base = -jround(tone * 1.35), jround(min(tone * 0.95, max_shadows))
    if p.get("highlights"):
        rec["highlights"] = min(hl_base, st("highlights", find_value(ctx, rec, "highlights", -90, lambda m: m.clipHi < 0.003 and m.q(0.995) < 0.97)))
    else:
        rec["highlights"] = hl_base
    if p.get("shadows"):
        rec["shadows"] = max(sh_base, st("shadows", find_value(ctx, rec, "shadows", max_shadows, lambda m: m.q(0.08) >= (0.03 if night else 0.085))))
    else:
        rec["shadows"] = sh_base
    tmp = rec["exposure"]
    rec["exposure"] = rnd(clamp(lift(expo_for(target)) + ev_up, tmp - 1, tmp + 1), 2)
    guard()
    rec["exposure"] = rnd(rec["exposure"] + ev_down, 2)

    # 4. white point
    m = measure(ctx, rec)
    ch_w = max(m.chClip * 1.3 + 0.002, 0.006)
    if not p.get("whites"):
        pass
    elif m.q(0.998) < 0.9 + tone * 0.0008:
        rec["whites"] = st("whites", find_value(ctx, rec, "whites", 60, lambda x: x.q(0.998) >= 0.93 + tone * 0.0006 or x.clipHi > 0.003 or x.chClip > ch_w))
    elif m.clipHi > 0.004:
        rec["whites"] = st("whites", find_value(ctx, rec, "whites", -60, lambda x: x.clipHi <= 0.003))
    # 5. black point
    m = measure(ctx, rec)
    if not p.get("blacks"):
        pass
    elif not night and m.q(0.003) > 0.05 + tone * 0.0003:
        rec["blacks"] = st("blacks", find_value(ctx, rec, "blacks", -40, lambda x: x.q(0.003) <= 0.035 + tone * 0.0003 or x.clipLo > 0.004))
    elif m.clipLo > 0.01:
        rec["blacks"] = st("blacks", find_value(ctx, rec, "blacks", 50, lambda x: x.clipLo <= 0.006))

    # 6. contrast, 7. haze, 8. colourfulness
    m = measure(ctx, rec)
    spread = m.q(0.75) - m.q(0.25)
    if spread < 0.24:
        c0 = jround(clamp((0.3 - spread) * 220, 0, 35))
    elif spread > 0.45:
        c0 = -jround(clamp((spread - 0.45) * 150, 0, 20))
    else:
        c0 = 8 if raw else 0
    rec["contrast"] = jround(clamp((c0 / 2 if (low_key or night) else c0) + num(p.get("contrast")), -100, 100))
    m = measure(ctx, rec)
    if p.get("dehaze") and m.q(0.02) > 0.1 and m.chroma < 0.16:
        rec["dehaze"] = st("dehaze", clamp((m.q(0.02) - 0.08) * 160, 0, 25))
    m = measure(ctx, rec)
    vib = (8 if night else 25 if m.chroma < 0.07 else 18 if m.chroma < 0.13 else 10 if m.chroma < 0.2 else 3)
    rec["vibrance"] = st("vibrance", max(0 if night else tone * 0.4, vib))
    if rec["vibrance"] > 0:
        v0 = rec["vibrance"]
        rec["vibrance"] = 0
        limit = max(measure(ctx, rec).chClip * 1.3, 0.008)
        rec["vibrance"] = v0
        if measure(ctx, rec).chClip > limit:
            def fits(f):
                rec["vibrance"] = jround(v0 * f)
                return measure(ctx, rec).chClip <= limit

            lo, hi = 0.0, 1.0
            for _ in range(6):
                f = (lo + hi) / 2
                if fits(f):
                    lo = f
                else:
                    hi = f
            fits(lo)
    guard()

    out = deep(recipe)
    for k in AUTO_PARTS:
        if k in rec:
            out[k] = deep(rec[k])
    out["_scene"] = "night" if night else "lowkey" if low_key else "normal"
    return out


# ---------------------------------------------------------------- the AI part (masks, lens blur)
def new_mask(type_: str) -> dict:
    return {"id": "".join(random.choices(string.ascii_lowercase + string.digits, k=8)), "name": "Maske 1", "type": type_, "on": True,
            "invert": False, "geo": None, "strokes": [], "range": {"on": False, "lo": 0, "hi": 100, "smooth": 20},
            "adj": {k: 0 for k in MASK_ADJ}}


def ai_mask_stats(ctx: Ctx, mask: np.ndarray) -> dict:
    mh, mw = mask.shape
    ph, pw = ctx.h, ctx.w
    step = max(1, (mw * mh) // 40000)
    i = np.arange(0, mw * mh, step)
    x, y = i % mw, i // mw
    py = np.minimum(ph - 1, np.floor((y + 0.5) * ph / mh).astype(np.int64))
    pxx = np.minimum(pw - 1, np.floor((x + 0.5) * pw / mw).astype(np.int64))
    c = ctx.img[py, pxx].astype(np.float64)
    r, g, b = c[:, 0], c[:, 1], c[:, 2]
    Y = 0.2627 * r + 0.678 * g + 0.0593 * b
    w = mask.reshape(-1)[i].astype(np.float64) / 255
    mx, mn = c.max(axis=1), c.min(axis=1)
    sw, sy = float(w.sum()), float((w * Y).sum())
    rw, ry = float((1 - w).sum()), float(((1 - w) * Y).sum())
    sat = float((w * (mx - mn) / (mx + 1e-4)).sum())
    return {"cover": sw / ((sw + rw) or 1),
            "stops": math.log2((sy / max(sw, 1e-6) + 1e-4) / (ry / max(rw, 1e-6) + 1e-4)),
            "sat": sat / max(sw, 1e-6)}


def rendered_mask_medians(ctx: Ctx, rec: dict, mask: np.ndarray):
    if rec["geometry"] != E.default_recipe(ctx.mode)["geometry"]:
        return None
    d = ctx.render_small(rec, 160).astype(np.float64) / 255
    h, w = d.shape[:2]
    mh, mw = mask.shape
    yy = np.minimum(mh - 1, np.floor((np.arange(h) + 0.5) * mh / h).astype(np.int64))
    xx = np.minimum(mw - 1, np.floor((np.arange(w) + 0.5) * mw / w).astype(np.int64))
    mv = mask[yy[:, None], xx[None, :]].reshape(-1)
    c = d.reshape(-1, 3)
    r, g, b = c[:, 0], c[:, 1], c[:, 2]
    Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    inn_sel, out_sel = mv > 160, mv < 60
    inn, out = Y[inn_sel], Y[out_sel]
    if len(inn) < 20 or len(out) < 20:
        return None
    inn_max = c[inn_sel].max(axis=1)
    skin_sel = inn_sel & (r > g) & (g > b) & (r - b > 0.06) & (r - b < 0.6 * r + 0.05) & (Y > 0.15) & (r < 0.98)
    sn = int(skin_sel.sum())

    def q(a, f):
        a = np.sort(a)
        return float(a[min(len(a) - 1, math.floor(f * len(a)))])

    skin = None
    if sn >= 30 and sn >= len(inn) * 0.08:
        sr, sg, sb = float(r[skin_sel].sum()) / sn, float(g[skin_sel].sum()) / sn, float(b[skin_sel].sum()) / sn
        skin = {"hue": 60 * (sg - sb) / max(sr - sb, 1e-3), "sat": (sr - sb) / max(sr, 1e-3), "n": sn}
    return {"inMed": q(inn, 0.5), "inHi": max(q(inn, 0.97), q(inn_max, 0.97) * 0.95), "outMed": q(out, 0.5), "skin": skin}


def depth_at(d: np.ndarray, u: float, v: float, r: float = 0.015) -> float:
    if d is None:
        return 50
    dh, dw = d.shape
    L = max(dw, dh)
    n = max(1, jround(r * L))
    cx, cy = jround(u * dw - 0.5), jround(v * dh - 0.5)
    ys, xs = np.mgrid[cy - n : cy + n + 1, cx - n : cx + n + 1]
    ok = (xs >= 0) & (ys >= 0) & (xs < dw) & (ys < dh) & ((xs - cx) ** 2 + (ys - cy) ** 2 <= n * n)
    vals = np.sort(d[ys[ok], xs[ok]])
    if not len(vals):
        return 50
    return jround(int(vals[len(vals) >> 1]) / 255 * 1000) / 10


def auto_focus(ctx: Ctx, amount: float, subj: np.ndarray | None) -> dict:
    d = ctx.depth
    fx, fy, focus, spread = 0.5, 0.45, depth_at(d, 0.5, 0.45, 0.06), 10.0
    if subj is not None:
        import cv2

        mh, mw = subj.shape
        G = 4
        gw, gh = math.ceil(mw / G), math.ceil(mh / G)
        on = np.zeros((gh, gw), np.uint8)
        ys, xs = np.nonzero(subj > 128)
        on[ys // G, xs // G] = 1
        n_lab, lab = cv2.connectedComponents(on, connectivity=4)
        if n_lab > 1:
            sizes = np.bincount(lab.reshape(-1), minlength=n_lab)[1:]
            best = int(np.argmax(sizes)) + 1  # (the first of equal size, as app.js)
            rows = np.nonzero((lab == best).any(axis=1))[0]
            top, bot = int(rows[0]), int(rows[-1])
            band = top + (bot - top) * 0.4  # the upper 40 %: for a person the head
            cy, cx = np.nonzero(lab == best)
            sel = cy <= band
            cx, cy = cx[sel], cy[sel]
            if len(cx):
                fx, fy = (cx.sum() / len(cx) + 0.5) / gw, (cy.sum() / len(cy) + 0.5) / gh
                dh, dw = d.shape
                u, v = (cx + 0.5) / gw, (cy + 0.5) / gh
                ds = np.sort(d[np.minimum(dh - 1, np.floor(v * dh).astype(int)), np.minimum(dw - 1, np.floor(u * dw).astype(int))].astype(np.int64))
                focus = jround(int(ds[len(ds) >> 1]) / 255 * 1000) / 10
                spread = (int(ds[math.floor(len(ds) * 0.9)]) - int(ds[math.floor(len(ds) * 0.1)])) / 255 * 100
    return {"amount": jround(clamp(amount, 0, 100)), "focus": focus, "range": jround(clamp(spread * 1.2 + 8, 12, 40)), "boost": 0,
            "fx": jround(fx * 1e4) / 1e4, "fy": jround(fy * 1e4) / 1e4}


def clip_guard_masks(ctx: Ctx, recipe: dict, keep: list, add: list):
    """the AI masks must not burn out what the global automatic kept (scaled back until they fit)"""
    if not add:
        return
    push = ["exposure", "saturation", "clarity", "dehaze", "contrast", "whites"]
    orig = [dict(m["adj"]) for m in add]

    def at(f):
        for m, o in zip(add, orig):
            for k in push:
                if o.get(k, 0) > 0:
                    m["adj"][k] = jround(o[k] * f * 100) / 100 if k == "exposure" else jround(o[k] * f)
        return measure(ctx, {**recipe, "masks": [*keep, *add]})

    b = measure(ctx, {**recipe, "masks": keep})
    ok = lambda x: x.chClip <= max(b.chClip * 1.3 + 0.003, 0.006) and x.ch2 <= b.ch2 + 0.002 and x.clipHi <= b.clipHi + 0.002  # noqa: E731
    if ok(at(1)):
        return
    lo, hi = 0.0, 1.0
    for _ in range(6):
        f = (lo + hi) / 2
        if ok(at(f)):
            lo = f
        else:
            hi = f
    at(lo)


def auto_ai(ctx: Ctx, recipe: dict, p: dict) -> list[str]:
    """autoAi: sky / subject / background masks and the lens blur, into recipe; returns what was added"""
    add = []
    if p.get("sky") and "sky" in ctx.ai_ok and "sky" in ctx.ai:
        st = ai_mask_stats(ctx, ctx.ai["sky"])
        if st["cover"] >= 0.03:
            s, stops = p["sky"] / 100, clamp(st["stops"], 0, 4)
            pale = 1 - clamp(st["sat"] / 0.35, 0, 1)
            m = new_mask("sky")
            m.update(name="Himmel (Auto)", auto="sky")
            over, bright = max(0, s - 1), max(0, stops - 1.6)
            m["adj"].update(
                exposure=r2(clamp((0.4 - 0.25 * bright) * min(s, 1) - 0.9 * over, -1.5, 0.6)),
                highlights=-jround(clamp(bright * 15 * s + 30 * over, 0, 100)),
                whites=-jround(clamp(bright * 6 * s, 0, 40)),
                dehaze=jround(clamp(54 * s, 0, 100)),
                clarity=jround(clamp(100 * s, 0, 100)),
                saturation=jround(clamp(pale * 12 * s + 10 * over, 0, 50)),
                temp=-jround(clamp(20 * s, 0, 35)),
            )
            add.append(m)
    want_subject = bool(p.get("subject") or p.get("background") or p.get("bokeh")) and "subject" in ctx.ai_ok
    subj = ctx.ai.get("subject") if want_subject else None
    if subj is not None and (p.get("subject") or p.get("background")):
        st = ai_mask_stats(ctx, subj)
        if 0.008 <= st["cover"] <= 0.95:
            rm = rendered_mask_medians(ctx, recipe, subj)
            k = 2 ** clamp(st["stops"], -3, 3)
            subj_med = rm["inMed"] if rm else 0.45 * k / (1 + k)
            subj_hi = rm["inHi"] if rm else 0.8
            bg_med = rm["outMed"] if rm else 0.45 / (1 + k)
            if p.get("subject"):
                s = p["subject"] / 100
                e = clamp(math.log2(0.5 / max(subj_med, 0.02)) * 0.7, -0.4, 1.2)
                if e > 0:
                    e = min(e, max(0, math.log2(0.93 / max(subj_hi, 0.05))))
                m = new_mask("subject")
                m.update(name="Motiv (Auto)", auto="subject")
                sk = rm and rm.get("skin")
                temp = tint = sat = 0.0
                if sk:
                    if sk["hue"] < 15:
                        tint, temp = -(15 - sk["hue"]) * 2.2, -(15 - sk["hue"]) * 0.6
                    elif sk["hue"] > 32:
                        tint = (sk["hue"] - 32) * 1.2
                    if sk["sat"] > 0.45:
                        sat = -(sk["sat"] - 0.45) * 60
                    if sk["hue"] >= 15 and sk["sat"] < 0.2:
                        temp = (0.2 - sk["sat"]) * 40
                m["adj"].update(
                    exposure=r2(clamp(e * s, -0.8, 2)),
                    highlights=-jround(clamp((25 if subj_hi > 0.85 else 8) * s, 0, 60)),
                    shadows=jround(clamp(8 * s, 0, 30)),
                    contrast=jround(clamp((0 if subj_hi > 0.88 else 5) * s, 0, 15)),
                    clarity=jround(clamp((4 if subj_hi > 0.88 else 8) * s, 0, 20)),
                    texture=-jround(clamp(5 * s, 0, 20)),
                    temp=jround(clamp(temp * min(s, 1), -15, 8)),
                    tint=jround(clamp(tint * min(s, 1), -25, 12)),
                    saturation=jround(clamp(sat * min(s, 1), -15, 0)),
                )
                add.append(m)
            if p.get("background"):
                s = (p["background"] / 100) * clamp(1 - max(0, -st["stops"] - 0.5) * 1.1, 0.3, 1)
                need = math.log2(max(bg_med, 0.01) / max(subj_med * 0.33, 0.02))
                m = new_mask("subject")
                m.update(name="Hintergrund (Auto)", auto="background", invert=True)
                m["adj"].update(
                    exposure=-r2(clamp((0.7 + 0.15 * max(0, need - 0.7)) * s, 0, 4)),
                    highlights=-jround(clamp(10 * s, 0, 100)),
                    whites=-jround(clamp(20 * s, 0, 60)),
                    blacks=-jround(clamp(5 * s, 0, 40)),
                    saturation=-jround(clamp(11 * s, 0, 60)),
                    clarity=-jround(clamp(20 * s, 0, 40)),
                    texture=-jround(clamp(17 * s, 0, 40)),
                )
                add.append(m)
    lb = None
    if p.get("bokeh") and "depth" in ctx.ai_ok and ctx.depth is not None:
        lb = auto_focus(ctx, p["bokeh"], subj)
    if not add and not lb:
        return []
    masks = [m for m in recipe.get("masks") or [] if not m.get("auto")]
    fit = add[: max(0, MAX_MASKS - len(masks))]
    clip_guard_masks(ctx, recipe, masks, fit)
    recipe["masks"] = [*masks, *fit]
    if lb:
        recipe["lensBlur"] = lb
    names = {"sky": "Himmel", "subject": "Motiv", "background": "Hintergrund"}
    return [names[m["auto"]] for m in add] + (["Unschärfe"] if lb else [])


def run(ctx: Ctx, recipe: dict, p: dict) -> tuple[dict, dict]:
    """the whole automatic for one photo (p already the KI profile for a smart one).
    Returns (recipe, info) - recipe merged, info: scene class, what the AI added."""
    out = auto_tone_core(ctx, recipe, p)
    scene = out.pop("_scene")
    added = auto_ai(ctx, out, full(p))
    return out, {"scene": scene, "ai": added}
