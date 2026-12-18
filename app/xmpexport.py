"""XMP sidecars for the export: the metadata of the photo (rating, keywords,
description, location, date) and - for an exported camera original - the
Darkroom settings in the crs: namespace raw converters read.  The inverse of
xmpimport.to_recipe: what that reads back comes out the same."""
from __future__ import annotations

import math
import os
import subprocess
import tempfile

from .xmpimport import COLORS, QUARTERS

_ORIENT = {v: k for k, v in QUARTERS.items()}  # clockwise quarters -> EXIF orientation


def _n(v, nd=2) -> str:
    """a slider value as converters write it: +0.50, -30, 0"""
    v = round(float(v), nd)
    if v == int(v):
        v = int(v)
    return f"+{v}" if v > 0 else str(v)


def recipe_to_crs(rec: dict, raw_orientation: int | None = 1, as_shot_kelvin: float | None = None) -> tuple[dict, list[str]]:
    """Darkroom recipe -> crs attributes (name -> text) and what has no place there"""
    c: dict[str, str] = {"Version": "15.4", "ProcessVersion": "11.0", "HasSettings": "True"}
    skipped: list[str] = []
    for key, tag in (("exposure", "Exposure2012"), ("contrast", "Contrast2012"), ("highlights", "Highlights2012"),
                     ("shadows", "Shadows2012"), ("whites", "Whites2012"), ("blacks", "Blacks2012"), ("texture", "Texture"),
                     ("clarity", "Clarity2012"), ("dehaze", "Dehaze"), ("vibrance", "Vibrance"), ("saturation", "Saturation")):
        c[tag] = _n(rec.get(key) or 0)
    # white balance: relative in Darkroom, absolute Kelvin in the sidecar
    temp, tint = float(rec.get("temp") or 0), float(rec.get("tint") or 0)
    if abs(temp) >= 0.5 or abs(tint) >= 0.5:
        if as_shot_kelvin and as_shot_kelvin > 1000:
            mired = 1e6 / as_shot_kelvin - temp / 0.6
            c |= {"WhiteBalance": "Custom", "ColorTemperature": str(round(1e6 / max(mired, 20))), "Tint": _n(tint / 0.6, 0)}
        else:
            skipped.append("Weißabgleich")
            c["WhiteBalance"] = "As Shot"
    else:
        c["WhiteBalance"] = "As Shot"
    sh = rec.get("sharpen") or {}
    c |= {"Sharpness": _n(sh.get("amount", 0), 0), "SharpenRadius": _n(sh.get("radius", 1.0), 1), "SharpenEdgeMasking": _n(sh.get("masking", 0), 0)}
    nr = rec.get("nr") or {}
    c |= {"LuminanceSmoothing": _n(nr.get("luma", 0), 0), "ColorNoiseReduction": _n(nr.get("color", 0), 0)}
    hsl = rec.get("hsl") or {}
    for i, col in enumerate(COLORS):
        for part, tag in (("hue", "HueAdjustment"), ("sat", "SaturationAdjustment"), ("lum", "LuminanceAdjustment")):
            vals = hsl.get(part) or []
            c[tag + col] = _n(vals[i] if i < len(vals) else 0, 0)
    if float(rec.get("saturation") or 0) <= -100:
        c["ConvertToGrayscale"] = "True"
    g = rec.get("grading") or {}
    if any(abs((g.get(k) or {}).get("s", 0)) > 0 or abs((g.get(k) or {}).get("l", 0)) > 0 for k in ("shadows", "midtones", "highlights", "global")):
        gs, gm, gh, gg = (g.get(k) or {} for k in ("shadows", "midtones", "highlights", "global"))
        c |= {"SplitToningShadowHue": _n(gs.get("h", 0), 0), "SplitToningShadowSaturation": _n(gs.get("s", 0), 0), "ColorGradeShadowLum": _n(gs.get("l", 0), 0),
              "ColorGradeMidtoneHue": _n(gm.get("h", 0), 0), "ColorGradeMidtoneSat": _n(gm.get("s", 0), 0), "ColorGradeMidtoneLum": _n(gm.get("l", 0), 0),
              "SplitToningHighlightHue": _n(gh.get("h", 0), 0), "SplitToningHighlightSaturation": _n(gh.get("s", 0), 0), "ColorGradeHighlightLum": _n(gh.get("l", 0), 0),
              "ColorGradeGlobalHue": _n(gg.get("h", 0), 0), "ColorGradeGlobalSat": _n(gg.get("s", 0), 0), "ColorGradeGlobalLum": _n(gg.get("l", 0), 0),
              "ColorGradeBlending": _n(g.get("blending", 50), 0), "SplitToningBalance": _n(g.get("balance", 0), 0)}
    v = rec.get("vignette") or {}
    if abs(float(v.get("amount") or 0)) > 0:
        c |= {"PostCropVignetteAmount": _n(v["amount"], 0), "PostCropVignetteMidpoint": _n(max(0, min(100, (float(v.get("midpoint", 50)) - 45) / 0.5)), 0),
              "PostCropVignetteFeather": _n(max(0, min(100, float(v.get("feather", 50)) / 0.65)), 0)}
    gr = rec.get("grain") or {}
    if float(gr.get("amount") or 0) > 0:
        c |= {"GrainAmount": _n(gr["amount"], 0), "GrainSize": _n(gr.get("size", 25), 0)}
    ln = rec.get("lens") or {}
    if ln.get("profile"):
        c["LensProfileEnable"] = "1"
    if ln.get("ca") and ln.get("profile"):
        c["AutoLateralCA"] = "1"
    if abs(float(ln.get("manual") or 0)) > 0:
        c["LensManualDistortionAmount"] = _n(ln["manual"], 0)
    if abs(float(ln.get("manualVig") or 0)) > 0:
        c["VignetteAmount"] = _n(ln["manualVig"], 0)
    # geometry: the sidecar's crop is in the image as stored, its orientation the whole turn
    geo = rec.get("geometry") or {}
    k_raw = QUARTERS.get(raw_orientation or 1, 0)
    k = (k_raw + int(geo.get("rot") or 0)) % 4
    if geo.get("flip"):
        skipped.append("Spiegeln")
    c["_orient"] = str(_ORIENT[k])
    x, y, w, h = (list(geo.get("crop") or [0, 0, 1, 1]) + [0, 0, 1, 1])[:4]
    if not (x < 1e-4 and y < 1e-4 and w > 1 - 1e-4 and h > 1 - 1e-4):
        l, tp, r, b = x, y, x + w, y + h
        for _ in range(k):  # a turn counter-clockwise: (x, y) -> (y, 1 - x)
            l, tp, r, b = tp, 1 - r, b, 1 - l
        c |= {"HasCrop": "True", "CropLeft": f"{l:.6f}", "CropTop": f"{tp:.6f}", "CropRight": f"{r:.6f}", "CropBottom": f"{b:.6f}"}
    else:
        c["HasCrop"] = "False"
    c["CropAngle"] = f"{float(geo.get('angle') or 0):.3f}"
    p = geo.get("persp") or {}
    if any(abs(float(p.get(q) or 0)) > 0.01 for q in ("v", "h", "aspect", "x", "y")) or abs(float(p.get("scale", 100)) - 100) > 0.01:
        c |= {"PerspectiveVertical": _n(p.get("v", 0), 0), "PerspectiveHorizontal": _n(p.get("h", 0), 0), "PerspectiveAspect": _n(p.get("aspect", 0), 0),
              "PerspectiveScale": _n(p.get("scale", 100), 0), "PerspectiveX": _n(p.get("x", 0), 1), "PerspectiveY": _n(p.get("y", 0), 1)}
    curves = {}
    for key, tag in (("master", "ToneCurvePV2012"), ("r", "ToneCurvePV2012Red"), ("g", "ToneCurvePV2012Green"), ("b", "ToneCurvePV2012Blue")):
        pts = ((rec.get("curve") or {}).get(key)) or []
        if len(pts) >= 2 and not all(abs(a - b) < 1e-3 for a, b in pts):
            curves[tag] = [f"{round(a * 255)}, {round(b * 255)}" for a, b in pts]
    for name, label in (("masks", "Masken"), ("spots", "Bereichsreparatur"), ("erase", "Entfernen")):
        if rec.get(name):
            skipped.append(label)
    if float((rec.get("lensBlur") or {}).get("amount") or 0) > 0:
        skipped.append("Objektivunschärfe")
    if not math.isfinite(float(rec.get("exposure") or 0)):
        c["Exposure2012"] = "0"
    return c | {"_curves": curves}, skipped


def build(meta: dict, crs: dict | None = None) -> bytes:
    """the sidecar (written by exiftool): meta {rating, description, keywords [A/B],
    lat, lon, date}, crs from recipe_to_crs"""
    args = []
    if meta.get("rating") is not None:
        args.append(f"-XMP-xmp:Rating={int(meta['rating'])}")
    if meta.get("date"):
        args.append(f"-XMP-exif:DateTimeOriginal={meta['date']}")
    if meta.get("description"):
        args.append("-XMP-dc:Description=" + str(meta["description"]).replace("\n", " "))
    kws = [k for k in dict.fromkeys(meta.get("keywords") or []) if k]
    for k in kws:
        args += [f"-XMP-dc:Subject+={k.rsplit('/', 1)[-1]}", f"-XMP-lr:HierarchicalSubject+={k.replace('/', '|')}"]
    lat, lon = meta.get("lat"), meta.get("lon")
    if lat is not None and lon is not None:
        args += [f"-XMP-exif:GPSLatitude={abs(float(lat))} {'N' if float(lat) >= 0 else 'S'}",
                 f"-XMP-exif:GPSLongitude={abs(float(lon))} {'E' if float(lon) >= 0 else 'W'}"]
    if crs:
        crs = dict(crs)
        if o := crs.pop("_orient", None):
            args.append(f"-XMP-tiff:Orientation#={o}")
        for tag, pts in (crs.pop("_curves", {}) or {}).items():
            args += [f"-XMP-crs:{tag}+={p}" for p in pts]
        args += [f"-XMP-crs:{k}={v}" for k, v in crs.items()]
    with tempfile.TemporaryDirectory() as d:
        out, af = os.path.join(d, "x.xmp"), os.path.join(d, "args")
        with open(af, "w", encoding="utf-8") as f:
            f.write("\n".join(a.replace("\n", " ") for a in args) + "\n")
        r = subprocess.run(["exiftool", "-q", "-q", "-charset", "utf8", "-@", af, out], capture_output=True, timeout=60)
        if not os.path.exists(out):
            raise RuntimeError("XMP: " + r.stderr.decode(errors="replace")[:200])
        with open(out, "rb") as f:
            return f.read()
