"""XMP sidecars next to camera originals (IMG_5089.CR2 + IMG_5089.xmp), as raw
converters write them: metadata (rating, keywords, description) and develop
settings (crs: namespace).  The develop settings are translated into a Darkroom
recipe - crop and rotation exactly, the sliders approximately (other tone
curves), white balance via the camera's as-shot temperature.
"""
from __future__ import annotations

import json
import logging
import math
import subprocess
import tempfile
import os
from pathlib import Path

log = logging.getLogger("darkroom.xmp")

COLORS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"]
# EXIF orientation -> clockwise quarter turns
QUARTERS = {1: 0, 6: 1, 3: 2, 8: 3}


def read_tags(paths: list[Path]) -> dict[str, dict]:
    """exiftool, numbers as numbers: path -> {tag: value}"""
    if not paths:
        return {}
    with tempfile.NamedTemporaryFile("w", suffix=".args", delete=False) as f:
        for p in paths:
            f.write(str(p) + "\n")
        args = f.name
    try:
        r = subprocess.run(["exiftool", "-j", "-n", "-q", "-q", "-XMP-crs:all", "-XMP-xmp:Rating", "-XMP-xmp:Label",
                            "-XMP-dc:Subject", "-XMP-dc:Description", "-XMP-dc:Title", "-XMP-lr:HierarchicalSubject",
                            "-XMP-tiff:Orientation", "-XMP-exif:GPSLatitude", "-XMP-exif:GPSLongitude", "-@", args],
                           capture_output=True, timeout=600)
        rows = json.loads(r.stdout or b"[]")
    except Exception as e:
        log.warning("exiftool xmp: %s", e)
        rows = []
    finally:
        os.unlink(args)
    return {row.get("SourceFile", ""): row for row in rows}


def _num(t: dict, k: str, default=0.0) -> float:
    v = t.get(k)
    try:
        return float(str(v).replace("+", "")) if v is not None and v != "" else default
    except ValueError:
        return default


def _list(v) -> list:
    if v is None or v == "":
        return []
    return v if isinstance(v, list) else [v]


def keywords(t: dict) -> list[str]:
    """hierarchical keywords (A|B -> Immich tag A/B) if there are any, else the flat ones"""
    hier = [str(k).replace("|", "/").strip() for k in _list(t.get("HierarchicalSubject"))]
    flat = [str(k).strip() for k in _list(t.get("Subject"))]
    out = hier or flat
    return [k.strip("/") for k in dict.fromkeys(out) if k.strip("/")][:200]


def meta(t: dict) -> dict:
    out = {}
    if t.get("Rating") not in (None, ""):
        r = int(_num(t, "Rating"))
        if 1 <= r <= 5:
            out["rating"] = r
        elif r == -1:
            out["rejected"] = True
    desc = t.get("Description") or t.get("Title")
    if desc:
        out["description"] = str(desc)[:2000]
    kw = keywords(t)
    if kw:
        out["keywords"] = kw
    if t.get("Label"):
        out["label"] = str(t["Label"])
    return out


def _crop(t: dict, k: int):
    """ACR crop (normalised, in the image as stored, before the orientation) ->
    Darkroom crop [x, y, w, h] in the oriented image (k clockwise quarters)"""
    if str(t.get("HasCrop")).lower() not in ("true", "1"):
        return None
    l, tp, r, b = (_num(t, "CropLeft"), _num(t, "CropTop"), _num(t, "CropRight", 1), _num(t, "CropBottom", 1))
    for _ in range(k % 4):  # a turn clockwise: (x, y) -> (1 - y, x)
        l, tp, r, b = 1 - b, l, 1 - tp, r
    l, tp, r, b = max(0.0, l), max(0.0, tp), min(1.0, r), min(1.0, b)
    if r - l < 0.01 or b - tp < 0.01 or (l < 1e-4 and tp < 1e-4 and r > 1 - 1e-4 and b > 1 - 1e-4):
        return None
    return [round(l, 6), round(tp, 6), round(r - l, 6), round(b - tp, 6)]


def _curve(v) -> list | None:
    pts = []
    for p in _list(v):
        try:
            x, y = (float(s) for s in str(p).split(","))
            pts.append([round(x / 255, 4), round(y / 255, 4)])
        except ValueError:
            continue
    if len(pts) < 2 or all(abs(x - y) < 1e-3 for x, y in pts):
        return None
    return pts


def to_recipe(t: dict, raw_orientation: int | None = 1, as_shot_kelvin: float | None = None) -> tuple[dict, list[str]]:
    """crs settings -> partial Darkroom recipe (only what differs from the
    defaults) and short German notes on what was taken over."""
    if not any(k.startswith(("Exposure2012", "Crop", "Contrast2012", "Version")) for k in t) and "ProcessVersion" not in t:
        return {}, []
    r: dict = {}
    notes: list[str] = []
    clamp = lambda v, lo=-100, hi=100: max(lo, min(hi, v))  # noqa: E731
    sliders = {"exposure": ("Exposure2012", -5, 5), "contrast": ("Contrast2012",), "highlights": ("Highlights2012",),
               "shadows": ("Shadows2012",), "whites": ("Whites2012",), "blacks": ("Blacks2012",), "texture": ("Texture",),
               "clarity": ("Clarity2012",), "dehaze": ("Dehaze",), "vibrance": ("Vibrance",), "saturation": ("Saturation",)}
    for key, (tag, *rng) in sliders.items():
        v = _num(t, tag)
        if abs(v) > 1e-6:
            r[key] = round(clamp(v, *rng) if rng else clamp(v), 2)
    if any(k in r for k in sliders):
        notes.append("Regler")
    # white balance: the converter stores absolute Kelvin / tint for anything but "As Shot"
    wb = str(t.get("WhiteBalance") or "As Shot")
    tk = "ColorTemperature" if t.get("ColorTemperature") is not None else "Temperature"  # exiftool's name for crs:Temperature
    if wb != "As Shot" and t.get(tk) is not None:
        if as_shot_kelvin and as_shot_kelvin > 1000:
            dm = 1e6 / as_shot_kelvin - 1e6 / _num(t, tk, as_shot_kelvin)
            temp = round(clamp(dm * 0.6), 1)
            if abs(temp) >= 1:
                r["temp"] = temp
        tint = round(clamp(_num(t, "Tint") * 0.6), 1)
        if abs(tint) >= 1:
            r["tint"] = tint
        if "temp" in r or "tint" in r:
            notes.append("Weißabgleich")
    # detail
    sh = {}
    if t.get("Sharpness") is not None:
        sh["amount"] = clamp(_num(t, "Sharpness"), 0, 150)
    if t.get("SharpenRadius") is not None:
        sh["radius"] = max(0.5, min(3.0, _num(t, "SharpenRadius", 1.0)))
    if t.get("SharpenEdgeMasking") is not None:
        sh["masking"] = clamp(_num(t, "SharpenEdgeMasking"), 0, 100)
    if sh:
        r["sharpen"] = sh
    nr = {}
    if t.get("LuminanceSmoothing") is not None:
        nr["luma"] = clamp(_num(t, "LuminanceSmoothing"), 0, 100)
    if t.get("ColorNoiseReduction") is not None:
        nr["color"] = clamp(_num(t, "ColorNoiseReduction"), 0, 100)
    if nr:
        r["nr"] = nr
    # colour mixer: the same eight bands
    hsl = {"hue": [clamp(_num(t, f"HueAdjustment{c}")) for c in COLORS],
           "sat": [clamp(_num(t, f"SaturationAdjustment{c}")) for c in COLORS],
           "lum": [clamp(_num(t, f"LuminanceAdjustment{c}")) for c in COLORS]}
    if any(any(v) for v in hsl.values()):
        r["hsl"] = hsl
        notes.append("Farbmischer")
    if str(t.get("ConvertToGrayscale")).lower() in ("true", "1"):
        r["saturation"] = -100
        r.pop("hsl", None)
        notes.append("Schwarz-Weiß")
    # colour grading
    g = {"shadows": {"h": _num(t, "SplitToningShadowHue"), "s": _num(t, "SplitToningShadowSaturation"), "l": _num(t, "ColorGradeShadowLum")},
         "midtones": {"h": _num(t, "ColorGradeMidtoneHue"), "s": _num(t, "ColorGradeMidtoneSat"), "l": _num(t, "ColorGradeMidtoneLum")},
         "highlights": {"h": _num(t, "SplitToningHighlightHue"), "s": _num(t, "SplitToningHighlightSaturation"), "l": _num(t, "ColorGradeHighlightLum")},
         "global": {"h": _num(t, "ColorGradeGlobalHue"), "s": _num(t, "ColorGradeGlobalSat"), "l": _num(t, "ColorGradeGlobalLum")}}
    if any(abs(v["s"]) > 0 or abs(v["l"]) > 0 for v in g.values()):
        r["grading"] = {**g, "blending": _num(t, "ColorGradeBlending", 50), "balance": clamp(_num(t, "SplitToningBalance"))}
        notes.append("Color Grading")
    # tone curve
    curve = {}
    for key, tag in (("master", "ToneCurvePV2012"), ("r", "ToneCurvePV2012Red"), ("g", "ToneCurvePV2012Green"), ("b", "ToneCurvePV2012Blue")):
        c = _curve(t.get(tag))
        if c:
            curve[key] = c
    if curve:
        r["curve"] = curve
        notes.append("Gradationskurve")
    # effects
    if abs(_num(t, "PostCropVignetteAmount")) > 0:
        # the converter's midpoint / feather span a different radius: its 9 / 100 darkens from about
        # a fifth of the way out to the corners, which is our 50 / 65 (measured on an export)
        r["vignette"] = {"amount": clamp(_num(t, "PostCropVignetteAmount")),
                         "midpoint": round(45 + 0.5 * _num(t, "PostCropVignetteMidpoint", 50)),
                         "feather": round(0.65 * _num(t, "PostCropVignetteFeather", 50))}
        notes.append("Vignette")
    if _num(t, "GrainAmount") > 0:
        r["grain"] = {"amount": clamp(_num(t, "GrainAmount"), 0, 100), "size": _num(t, "GrainSize", 25)}
        notes.append("Körnung")
    # lens
    lens = {}
    if str(t.get("LensProfileEnable")) in ("1", "True", "true"):
        lens["profile"] = True
    if str(t.get("AutoLateralCA")) in ("1", "True", "true"):
        lens["ca"] = True
    if abs(_num(t, "LensManualDistortionAmount")) > 0:
        lens["manual"] = clamp(_num(t, "LensManualDistortionAmount"))
    if abs(_num(t, "VignetteAmount")) > 0:
        lens["manualVig"] = clamp(_num(t, "VignetteAmount"))
    if lens:
        r["lens"] = lens
        notes.append("Objektivkorrektur")
    # geometry: orientation (the converter's own, may differ from the camera's), crop, angle, transform
    k_xmp = QUARTERS.get(int(_num(t, "Orientation", 0)) or (raw_orientation or 1), 0)
    k_raw = QUARTERS.get(raw_orientation or 1, 0)
    geo = {}
    if (k_xmp - k_raw) % 4:
        geo["rot"] = (k_xmp - k_raw) % 4
        notes.append("Drehung")
    crop = _crop(t, k_xmp)
    if crop:
        geo["crop"] = crop
        notes.insert(0, "Zuschnitt")
    angle = _num(t, "CropAngle") + _num(t, "PerspectiveRotate")
    if abs(angle) > 0.01:
        geo["angle"] = round(max(-45.0, min(45.0, angle)), 3)
        notes.append("Ausrichten")
    persp = {"v": _num(t, "PerspectiveVertical"), "h": _num(t, "PerspectiveHorizontal"), "aspect": _num(t, "PerspectiveAspect"),
             "scale": _num(t, "PerspectiveScale", 100), "x": _num(t, "PerspectiveX"), "y": _num(t, "PerspectiveY")}
    if any(abs(persp[k]) > 0.01 for k in ("v", "h", "aspect", "x", "y")) or abs(persp["scale"] - 100) > 0.01:
        geo["persp"] = persp
        notes.append("Transformieren")
    if geo:
        r["geometry"] = geo
    if not math.isfinite(r.get("exposure", 0)):
        r.pop("exposure")
    return r, notes


_RDF = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
_CRS = "{http://ns.adobe.com/camera-raw-settings/1.0/}"
# AI mask kinds of the converter (MaskSubType of a "Mask/Image"): Darkroom's own models redo them
_AI_SUBTYPE = {"1": ("subject", False), "0": ("subject", True), "2": ("sky", False)}  # 0: background


def _curve_adj(pts: list[tuple[float, float]]) -> dict:
    """a mask's tone curve, approximated: exposure from its middle, whites from its top"""
    import numpy as np

    xs, ys = zip(*sorted(pts))
    dec = lambda v: ((v + 0.055) / 1.055) ** 2.4 if v > 0.04045 else v / 12.92  # noqa: E731
    out = {}
    ym = float(np.interp(128, xs, ys))
    if abs(ym - 128) > 1:
        out["exposure"] = math.log2(max(dec(ym / 255), 1e-4) / dec(128 / 255))
    yt = float(np.interp(255, xs, ys))
    if yt < 254:
        out["whites"] = (yt - 255) / 255 * 200
    return out


def mask_corrections(xmp: bytes) -> tuple[list[dict], list[str]]:
    """The converter's masks that Darkroom can redo (subject, background,
    sky - its AI masks, here Darkroom's own) with their adjustments, as
    Darkroom masks.  Returns (masks, notes)."""
    import xml.etree.ElementTree as ET

    if len(xmp) > 4 << 20:
        return [], []
    try:
        root = ET.fromstring(xmp)
    except ET.ParseError:
        return [], []
    masks, skipped = [], 0
    for grp in root.iter(_CRS + "MaskGroupBasedCorrections"):
        for li in grp.iter(_RDF + "li"):
            d = li.find(_RDF + "Description")
            if d is None or d.get(_CRS + "What") != "Correction":
                continue
            if d.get(_CRS + "CorrectionActive", "true").lower() == "false":
                continue
            parts = [x for x in d.iter() if x is not d and x.get(_CRS + "What", "").startswith("Mask/")]
            kind = None
            if len(parts) == 1 and parts[0].get(_CRS + "What") == "Mask/Image":
                kind = _AI_SUBTYPE.get(parts[0].get(_CRS + "MaskSubType", ""))
            if kind is None:
                skipped += 1
                continue
            typ, inv = kind
            if parts[0].get(_CRS + "MaskInverted", "false").lower() == "true":
                inv = not inv
            f = lambda k: float(d.get(_CRS + k) or 0)  # noqa: E731
            amt = float(d.get(_CRS + "CorrectionAmount") or 1)
            adj = {"exposure": f("LocalExposure2012"), "contrast": f("LocalContrast2012") * 100,
                   "highlights": f("LocalHighlights2012") * 100, "shadows": f("LocalShadows2012") * 100,
                   "whites": f("LocalWhites2012") * 100, "blacks": f("LocalBlacks2012") * 100,
                   "clarity": f("LocalClarity2012") * 100, "dehaze": f("LocalDehaze") * 100, "texture": f("LocalTexture") * 100,
                   "saturation": f("LocalSaturation") * 100, "temp": f("LocalTemperature") * 100, "tint": f("LocalTint") * 100}
            cv = d.find(_CRS + "MainCurve")
            if cv is not None:
                pts = []
                for p in cv.iter(_RDF + "li"):
                    try:
                        x, y = (float(v) for v in (p.text or "").split(","))
                        pts.append((x, y))
                    except ValueError:
                        pass
                if len(pts) >= 2:
                    for k, v in _curve_adj(pts).items():
                        adj[k] += v
            adj = {k: round(max(-100.0, min(100.0, v * amt)), 2) if k != "exposure" else round(max(-4.0, min(4.0, v * amt)), 3)
                   for k, v in adj.items()}
            if not any(abs(v) > 1e-3 for v in adj.values()):
                continue
            name = d.get(_CRS + "CorrectionName") or {"sky": "Himmel", "subject": "Hintergrund" if inv else "Motiv"}[typ]
            masks.append({"id": f"xmp{len(masks) + 1}", "name": name, "type": typ, "on": True, "invert": inv, "geo": {},
                          "strokes": [], "range": {"on": False, "lo": 0, "hi": 100, "smooth": 20}, "adj": adj})
    notes = ["Masken (Motiv/Himmel)"] if masks else []
    if skipped:
        notes.append(f"{skipped} Maske{'n' if skipped > 1 else ''} nicht übernommen")
    return masks[:8], notes


def summary(t: dict, raw_orientation: int | None = 1) -> dict:
    """short info for the list: what the sidecar would bring"""
    m = meta(t)
    rec, notes = to_recipe(t, raw_orientation)
    out = {}
    if m.get("rating"):
        out["rating"] = m["rating"]
    if m.get("keywords"):
        out["keywords"] = len(m["keywords"])
    if m.get("description"):
        out["description"] = True
    # sharpening / noise reduction alone are the converter's defaults: not worth a preset
    if notes:
        out["develop"] = notes
    return out
