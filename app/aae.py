"""Apple .AAE sidecars (IMG_1234.AAE next to IMG_1234.CR2, as a Photos export
writes them): the edits made in Photos / iPhoto / Aperture, translated into a
Darkroom recipe as start settings.

An AAE is a property list; for edits of the "com.apple.photo" format the
adjustments are raw-deflated JSON in adjustmentData.  Two flavours exist:

* Photos (macOS / iOS): {"identifier": "Crop" | "SmartTone" | "SmartColor" |
  "Effect" | ..., "settings": {...}}
* iPhoto / Aperture ("com.apple.OSX.legacy"): {"identifier":
  "RKExposureOperation" | "RKEnhanceOperation" | ..., "settings":
  {"inputKeys": {...}}}

Crop and straightening are taken over geometrically, the sliders only
approximately: Apple's tone mapping is not ours.  Markup (drawings) and other
formats are recognised but not translated.
"""
from __future__ import annotations

import json
import logging
import plistlib
import zlib
from pathlib import Path

log = logging.getLogger("darkroom.aae")

QUARTERS = {1: 0, 6: 1, 3: 2, 8: 3}  # EXIF orientation -> clockwise quarter turns
MAX_BYTES = 4 << 20

# effects of Photos (iOS 7+ filter names, "3D..." since iOS 13): German label and the
# settings that come closest at full intensity
EFFECTS: dict[str, tuple[str, dict]] = {
    "Vivid": ("Lebendig", {"vibrance": 30, "contrast": 12}),
    "VividWarm": ("Lebendig warm", {"vibrance": 30, "contrast": 12, "temp": 12}),
    "VividCool": ("Lebendig kühl", {"vibrance": 30, "contrast": 12, "temp": -12}),
    "Dramatic": ("Dramatisch", {"contrast": 25, "highlights": -30, "shadows": 20, "clarity": 20, "saturation": -15}),
    "DramaticWarm": ("Dramatisch warm", {"contrast": 25, "highlights": -30, "shadows": 20, "clarity": 20, "saturation": -15, "temp": 12}),
    "DramaticCool": ("Dramatisch kühl", {"contrast": 25, "highlights": -30, "shadows": 20, "clarity": 20, "saturation": -15, "temp": -12}),
    "Mono": ("Mono", {"saturation": -100}),
    "Silvertone": ("Silberton", {"saturation": -100, "contrast": 15, "whites": 10}),
    "Noir": ("Schwarz", {"saturation": -100, "contrast": 45, "blacks": -20}),
    "Chrome": ("Chrom", {"contrast": 15, "saturation": 15}),
    "Fade": ("Verblassen", {"contrast": -25, "saturation": -20, "blacks": 25}),
    "Instant": ("Sofortbild", {"contrast": -10, "temp": 10, "blacks": 15}),
    "Process": ("Prozess", {"contrast": 10, "temp": -10, "tint": 6, "saturation": -10}),
    "Transfer": ("Transfer", {"contrast": -10, "temp": 8, "saturation": -15}),
    "Tonal": ("Tonal", {"saturation": -100, "contrast": -10}),
}
LABELS = {  # what is recognised but not translated
    "Retouch": "Retuschieren", "RedEye": "Rote Augen", "RKRetouchOperation": "Retuschieren",
    "RKRedEyeOperation": "Rote Augen", "DepthEffect": "Tiefeneffekt", "Portrait": "Porträtlicht",
    "PortraitVideo": "Porträtvideo", "Mute": "Ton aus", "Trim": "Videoschnitt", "SlowMotion": "Zeitlupe",
    "LivePhotoKeyFrame": "Live-Foto-Titelbild", "AutoLoop": "Endlosschleife", "HighResolutionFusion": "Fusion",
    "RKSepiaOperation": "Sepia", "RKLevelsOperation": "Tonwerte", "RKCurvesOperation": "Kurven",
}
MONO = {"Schwarz-Weiß"} | {f"Filter „{v[0]}“" for v in EFFECTS.values() if v[1].get("saturation") == -100}
SILENT = {"RKRawDecodeOperation", "RawNoiseReduction", "Source", "SourceSelect", "RAW", "Orientation"}


def read(path: Path) -> dict | None:
    """the decoded adjustments, {"unsupported": label} for other AAE formats,
    None for files that are no AAE at all"""
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        p = plistlib.loads(path.read_bytes())
    except Exception as e:
        log.info("aae %s: %s", path.name, e)
        return None
    if not isinstance(p, dict):
        return None
    fmt = str(p.get("adjustmentFormatIdentifier") or "")
    if fmt != "com.apple.photo":
        return {"unsupported": "Markierungen" if "Markup" in fmt else (fmt or "unbekannt")}
    try:
        d = json.loads(zlib.decompress(p["adjustmentData"], -15, MAX_BYTES * 4))
    except Exception:
        try:
            d = json.loads(zlib.decompress(p["adjustmentData"]))
        except Exception as e:
            log.info("aae %s: %s", path.name, e)
            return {"unsupported": "nicht lesbar"}
    if not isinstance(d, dict):
        return {"unsupported": "nicht lesbar"}
    d["editor"] = str(p.get("adjustmentEditorBundleID") or "")
    return d


def _f(s: dict, *keys, default=0.0) -> float:
    for k in keys:
        v = s.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return float(v)
        if isinstance(v, str):  # iPhoto / Aperture write some numbers as text ("2760", "-0")
            try:
                return float(v)
            except ValueError:
                pass
    return default


# EXIF orientations as maps of normalised points (top-left origin) of the stored picture to the shown one
_ORIENT = {
    1: lambda u, v: (u, v), 2: lambda u, v: (1 - u, v), 3: lambda u, v: (1 - u, 1 - v), 4: lambda u, v: (u, 1 - v),
    5: lambda u, v: (v, u), 6: lambda u, v: (1 - v, u), 7: lambda u, v: (1 - v, 1 - u), 8: lambda u, v: (v, 1 - u),
}
_INV = {1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 8, 7: 7, 8: 6}
_PROBE = ((0.2, 0.3), (0.7, 0.1), (0.4, 0.9))


def _darkroom(flip: bool, k: int):
    """Darkroom's geometry as a map: mirror (left-right) first, then k clockwise quarter turns"""
    def f(u, v):
        if flip:
            u = 1 - u
        for _ in range(k % 4):
            u, v = 1 - v, u
        return u, v
    return f


def _turn(o_from: int, o_to: int) -> tuple[bool, int]:
    """(flip, quarter turns) that take the picture shown with orientation o_from to o_to"""
    a, b = _ORIENT.get(o_from, _ORIENT[1]), _ORIENT.get(o_to, _ORIENT[1])
    for flip in (False, True):
        for k in range(4):
            g = _darkroom(flip, k)
            if all(_close(g(*a(u, v)), b(u, v)) for u, v in _PROBE):
                return flip, k
    return False, 0


def _close(p, q) -> bool:
    return abs(p[0] - q[0]) < 1e-9 and abs(p[1] - q[1]) < 1e-9


def _crop_mapped(x, y, w, h, fw, fh, o_frame: int, o_final: int):
    """Apple crop in pixels of a frame (the stored picture turned by o_frame; Core Image: origin
    at the bottom left) -> Darkroom [x, y, w, h], normalised, top left origin, in the picture as
    shown at o_final (Darkroom's geometry already applied)"""
    if fw <= 0 or fh <= 0 or w <= 0 or h <= 0:
        return None
    l, r = x / fw, (x + w) / fw
    tp, b = 1 - (y + h) / fh, 1 - y / fh
    to_stored, to_final = _ORIENT[_INV.get(o_frame, 1)], _ORIENT.get(o_final, _ORIENT[1])
    pts = [to_final(*to_stored(u, v)) for u, v in ((l, tp), (r, tp), (l, b), (r, b))]
    l, tp = max(0.0, min(p[0] for p in pts)), max(0.0, min(p[1] for p in pts))
    r, b = min(1.0, max(p[0] for p in pts)), min(1.0, max(p[1] for p in pts))
    if r - l < 0.01 or b - tp < 0.01 or (l < 1e-3 and tp < 1e-3 and r > 1 - 1e-3 and b > 1 - 1e-3):
        return None
    return [round(l, 6), round(tp, 6), round(r - l, 6), round(b - tp, 6)]


# Darkroom's HSL bands: centres of their hues in Oklab (engine.HSL_CENTERS)
HSL_CENTERS = [20.0, 50.0, 100.0, 140.0, 190.0, 250.0, 290.0, 335.0]


def _oklab_hue(r: float, g: float, b: float) -> float | None:
    """the Oklab hue (degrees) of an sRGB colour, None for a grey"""
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b)]
    l_ = (0.4122214708 * lin[0] + 0.5363325363 * lin[1] + 0.0514459929 * lin[2]) ** (1 / 3)
    m_ = (0.2119034982 * lin[0] + 0.6806995451 * lin[1] + 0.1073969566 * lin[2]) ** (1 / 3)
    s_ = (0.0883024619 * lin[0] + 0.2817188376 * lin[1] + 0.6299787005 * lin[2]) ** (1 / 3)
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    if abs(a) < 1e-4 and abs(bb) < 1e-4:
        return None
    import math
    return math.degrees(math.atan2(bb, a)) % 360


def _bands(h: float) -> tuple[int, int]:
    """the two HSL bands whose centres enclose the hue"""
    for i in range(8):
        c0, c1 = HSL_CENTERS[i], HSL_CENTERS[(i + 1) % 8]
        if (h - c0) % 360 <= (c1 - c0) % 360:
            return i, (i + 1) % 8
    return 7, 0


def _crop(x, y, w, h, mw, mh, k: int):
    """Apple crop in pixels of the oriented master (Core Image: origin at the
    bottom left) -> Darkroom [x, y, w, h], normalised, top-left origin, then k
    further clockwise quarter turns"""
    if mw <= 0 or mh <= 0 or w <= 0 or h <= 0:
        return None
    l, r = x / mw, (x + w) / mw
    tp, b = 1 - (y + h) / mh, 1 - y / mh
    for _ in range(k % 4):
        l, tp, r, b = 1 - b, l, 1 - tp, r
    l, tp, r, b = max(0.0, l), max(0.0, tp), min(1.0, r), min(1.0, b)
    if r - l < 0.01 or b - tp < 0.01 or (l < 1e-3 and tp < 1e-3 and r > 1 - 1e-3 and b > 1 - 1e-3):
        return None
    return [round(l, 6), round(tp, 6), round(r - l, 6), round(b - tp, 6)]


def to_recipe(d: dict | None, raw_orientation: int | None = 1, as_shot_kelvin: float | None = None) -> tuple[dict, list[str]]:
    """adjustments -> partial Darkroom recipe and short German notes (what was
    taken over; things that were not end in "nicht übernommen")"""
    if not d or d.get("unsupported") or not isinstance(d.get("adjustments"), list):
        return {}, []
    clamp = lambda v, lo=-100, hi=100: max(lo, min(hi, v))  # noqa: E731
    acc: dict[str, float] = {}
    notes: list[str] = []
    skipped: list[str] = []
    geo: dict = {}
    md = d.get("metadata") or {}
    mw, mh = _f(md, "masterWidth"), _f(md, "masterHeight")
    o_meta = int(_f(md, "orientation", default=1)) or 1
    o_final = o_meta
    crop_px = None
    extra: dict = {}
    hsl_acc: dict[str, list[float]] = {}

    def add(key, v):
        acc[key] = acc.get(key, 0.0) + v

    def note(n):
        if n not in notes:
            notes.append(n)

    for a in d["adjustments"]:
        if not isinstance(a, dict) or a.get("enabled") is False:
            continue
        ident = str(a.get("identifier") or "")
        s = a.get("settings") or {}
        if not isinstance(s, dict):
            continue
        if s.get("enabled") is False:
            continue
        k = s.get("inputKeys") if isinstance(s.get("inputKeys"), dict) else s
        if ident in ("Orientation",):
            o_final = int(_f(s, "value", default=o_final)) or o_final
        elif ident in ("Crop", "RKCropOperation", "RKStraightenCropOperation"):
            w, h = _f(k, "width", "inputWidth"), _f(k, "height", "inputHeight")
            if w > 0 and h > 0:
                crop_px = (_f(k, "xOrigin", "inputXOrigin"), _f(k, "yOrigin", "inputYOrigin"), w, h)
            ang = _f(k, "straightenAngle", "inputStraightenAngle", "inputAngle", "inputRotation")
            if abs(ang) > 0.01:
                geo["angle"] = round(max(-45.0, min(45.0, -ang)), 3)
                note("Ausrichten")
            if abs(_f(k, "pitch")) > 1e-3 or abs(_f(k, "yaw")) > 1e-3:
                skipped.append("Perspektive")
        elif ident == "SmartTone":
            L = _f(k, "inputLight")
            # (inputLight / inputColor: fitted on photos with their export from Photos)
            add("exposure", 0.6 * L + _f(k, "offsetExposure") + 0.5 * _f(k, "offsetBrightness"))
            add("shadows", 50 * L + 100 * _f(k, "offsetShadows"))
            add("contrast", 60 * _f(k, "offsetContrast"))
            add("highlights", 20 * _f(k, "offsetHighlights"))  # (fitted on a photo with its export from Photos)
            add("blacks", -100 * _f(k, "offsetBlackPoint"))
            ll = _f(k, "offsetLocalLight")
            add("shadows", 30 * ll), add("highlights", -30 * ll), add("clarity", 15 * ll)
            note("Licht")
        elif ident == "SmartColor":
            c = _f(k, "inputColor")
            if c <= -0.99:
                add("saturation", -100)
            else:
                add("saturation", 100 * c + 100 * _f(k, "offsetSaturation"))
                add("vibrance", 30 * c + 100 * _f(k, "offsetContrast"))
            add("temp", 30 * _f(k, "offsetCast"))
            note("Farbe")
        elif ident in ("SmartBlackAndWhite", "RKBlackAndWhiteOperation"):
            add("saturation", -200)
            add("contrast", 40 * _f(k, "inputTone", "offsetTone"))
            g = _f(k, "inputGrain", "offsetGrain")
            if g > 0:
                extra["grain"] = {"amount": round(clamp(100 * g, 0, 100)), "size": 25}
            note("Schwarz-Weiß")
        elif ident in ("WhiteBalance", "RKWhiteBalanceOperation"):
            kel = _f(k, "warmTemp", "inputTemperature", "temperature")
            tint = _f(k, "warmTint", "inputTint", "tint")
            # iPhoto / Aperture ("temperature" / "tint"): their Kelvin scale is not the camera's
            # (EXIF) one - weighed far less (fitted on a photo with its export from Photos)
            old = "temperature" in k
            if kel > 1000 and as_shot_kelvin and as_shot_kelvin > 1000:
                add("temp", (0.11 if old else 0.6) * (1e6 / as_shot_kelvin - 1e6 / kel))
            if abs(tint) > 1e-3:
                # (the old tint is on the same scale when small: -0.83 means a hint, not -50)
                add("tint", 0.3 * tint if old else 0.6 * tint if abs(tint) > 1.5 else 60 * tint)
            if kel > 1000 or abs(tint) > 1e-3:
                note("Weißabgleich")
            else:
                skipped.append("Weißabgleich (Hautton/Grau)")
        elif ident in ("Vignette", "RKVignetteOperation"):
            i = _f(k, "inputIntensity", "inputStrength")
            if abs(i) > 1e-3:
                extra["vignette"] = {"amount": round(clamp(-100 * i)), "midpoint": 50, "feather": 50}
                note("Vignette")
        elif ident in ("Definition", "RKDefinitionOperation"):
            add("clarity", 50 * _f(k, "inputIntensity", "inputDefinition"))
            note("Definition")
        elif ident in ("SharpenV2", "Sharpen", "RKSharpenOperation", "RKEdgeSharpenOperation", "RKProSharpenOperation"):
            i = _f(k, "inputIntensity", "inputSharpness", "inputAmount")
            if i > 0:
                extra["sharpen"] = {"amount": round(clamp(100 * i if i <= 1.5 else i, 0, 150))}
                note("Schärfen")
        elif ident in ("NoiseReduction", "RKNoiseReductionOperation"):
            i = _f(k, "inputAmount", "inputRadius", "inputDetailAmount")
            if i > 0:
                extra["nr"] = {"luma": round(clamp(100 * i if i <= 1.5 else i, 0, 100))}
                note("Rauschreduzierung")
        elif ident in ("RKSelectiveColorOperation", "SelectiveColor"):
            # a colour picked in Photos (or one of its six standard ones) with saturation /
            # brightness: onto the two HSL bands around its hue (fitted on a photo with its export)
            used = False
            for c in s.get("corrections") or []:
                if not isinstance(c, dict):
                    continue
                sat, lum = _f(c, "saturation"), _f(c, "luminance")
                if abs(sat) < 0.5 and abs(lum) < 0.5:
                    continue
                hue = _oklab_hue(_f(c, "red"), _f(c, "green"), _f(c, "blue"))
                if hue is None:
                    continue
                for band in _bands(hue):
                    hsl_acc.setdefault("sat", [0.0] * 8)[band] += sat
                    hsl_acc.setdefault("lum", [0.0] * 8)[band] += lum
                used = True
                if abs(_f(c, "hueShift")) > 1e-3:
                    skipped.append("Farbton der selektiven Farbe")
            if used:
                note("Selektive Farbe")
        elif ident == "Effect":
            name = str(k.get("effectName") or "").removeprefix("3D")
            amt = _f(k, "effectIntensity", default=1.0)
            if name in EFFECTS:
                label, vals = EFFECTS[name]
                for key, v in vals.items():
                    add(key, v * amt)
                note(f"Filter „{label}“")
            elif name:
                skipped.append(f"Filter „{name}“")
        elif ident == "RKExposureOperation":
            add("exposure", _f(k, "inputEV") + 0.5 * _f(k, "inputBrightness"))
            add("highlights", -60 * _f(k, "inputRecoveryEV", "inputRecovery"))
            add("blacks", -200 * _f(k, "inputBlackPoint"))
            note("Belichtung")
        elif ident == "RKEnhanceOperation":
            add("contrast", 100 * _f(k, "inputContrast"))
            add("clarity", 50 * _f(k, "inputDefinition"))
            sat = _f(k, "inputSaturation", default=1.0)
            add("saturation", 100 * (sat - 1))
            add("vibrance", 100 * _f(k, "inputVibrancy"))
            note("Kontrast/Sättigung")
        elif ident == "RKHighlightsAndShadowsOperation":
            hi, sh = _f(k, "inputHighlights"), _f(k, "inputShadows")
            add("highlights", -(hi if abs(hi) > 1.5 else 100 * hi))
            add("shadows", sh if abs(sh) > 1.5 else 100 * sh)
            note("Lichter/Schatten")
        elif ident == "RKLevelsOperation":
            # Aperture / iPhoto "Levels": per channel five points black / shadow (quarter tone) /
            # mid / highlight / white, each from Src to Dst (0..1, gamma encoded) - a point curve
            curve = {}
            for ch, key in (("RGB", "master"), ("Red", "r"), ("Green", "g"), ("Blue", "b")):
                pts = []
                for pos in ("Black", "Shadow", "Mid", "Hilight", "White"):
                    xs, ys = k.get(f"input{pos}Src{ch}"), k.get(f"input{pos}Dst{ch}")
                    try:
                        x, y = float(xs), float(ys)
                    except (TypeError, ValueError):
                        continue
                    if 0 <= x <= 1 and 0 <= y <= 1 and (not pts or x > pts[-1][0] + 1e-4):
                        pts.append([round(x, 4), round(min(1.0, max(0.0, y)), 4)])
                if len(pts) >= 2 and any(abs(x - y) > 1e-3 for x, y in pts):
                    if pts[0][0] > 0:  # below the black point: black
                        pts.insert(0, [0.0, pts[0][1]])
                    if pts[-1][0] < 1:  # above the white point: white
                        pts.append([1.0, pts[-1][1]])
                    curve[key] = pts
            if curve:
                extra["curve"] = curve
                note("Tonwerte")
            elif _f(k, "inputUseAutoCalculatedValues") and not any(str(x).startswith("inputBlackSrc") for x in k):
                skipped.append("Tonwerte (automatisch, ohne Werte)")
        elif ident in ("RKShadowHighlightOperationV1", "RKShadowHighlightOperation"):
            # iPhoto / Aperture "Shadows & Highlights", both 0..100 (fitted on a photo with its
            # export from Photos: shadows about half as strong as ours, highlights 1:1)
            sh, hi = _f(k, "inputShadowAmount"), _f(k, "inputHighlightAmount")
            add("shadows", 0.5 * sh)
            add("highlights", -hi)
            mc = _f(k, "inputMidtoneContrast")
            if abs(mc) > 1e-3:
                add("contrast", 0.5 * mc)
            if sh or hi or mc:
                note("Lichter/Schatten")
        elif ident in SILENT:
            continue
        else:
            skipped.append(LABELS.get(ident, ident.removeprefix("RK").removesuffix("Operation") or "?"))

    r: dict = {}
    for key, v in acc.items():
        v = clamp(v, -5, 5) if key == "exposure" else clamp(v)
        if abs(v) >= (0.01 if key == "exposure" else 0.5):
            r[key] = round(v, 2 if key == "exposure" else 1)
    if acc.get("saturation", 0) <= -99 or any(n in notes for n in MONO):
        r["saturation"] = -100  # black and white: no colour left to boost
        r.pop("vibrance", None)
    r |= extra
    if hsl_acc:
        r["hsl"] = {k: [round(clamp(v)) for v in hsl_acc.get(k, [0.0] * 8)] for k in ("hue", "sat", "lum")}
    # Photos (macOS / iOS): the master's orientation is the camera's, a turn made in Photos is an
    # "Orientation" adjustment, the crop is in the master as shown. iPhoto / Aperture ("OSX.*"):
    # the orientation in the metadata is the final one (turned / mirrored there), the crop is in
    # the stored picture (sensor). Darkroom's photo is shown as the camera says (raw_orientation).
    legacy = str(md.get("pipelineVersion") or "").startswith("OSX") or d.get("editor") == "com.apple.OSX.legacy"
    o_cam = (raw_orientation or 1) if legacy else o_meta
    flip, turns = _turn(o_cam, o_final)
    if flip:
        geo["flip"] = True
        note("Spiegeln")
    if turns:
        geo["rot"] = turns
        note("Drehung")
    if crop_px:
        c = _crop_mapped(*crop_px, mw, mh, 1 if legacy else o_meta, o_final)
        if c:
            geo["crop"] = c
            notes.insert(0, "Zuschnitt")
    if geo:
        r["geometry"] = geo
    if not r:
        notes = []
    for s in dict.fromkeys(skipped):
        notes.append(f"{s} nicht übernommen")
    return r, notes


def summary(d: dict | None, raw_orientation: int | None = 1) -> dict:
    """short info for the list: what the AAE would bring"""
    if d and d.get("unsupported"):
        return {"develop": [], "unsupported": d["unsupported"]}
    r, notes = to_recipe(d, raw_orientation)
    out = {"develop": notes}
    if r.get("geometry"):  # the picture as Apple shows it (for the image comparison when importing)
        out["geo"] = r["geometry"]
    return out
