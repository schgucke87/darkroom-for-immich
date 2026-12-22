"""Apple AAE: selective colour, turns and mirroring (all 8 EXIF orientations), the crop of iPhoto / Aperture
(stored picture, numbers as text) and their white balance - synthetic, as an export from Photos
for Mac writes them (pipeline "OSX.3"). Usage: python tests/aae_orient.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import aae as A  # noqa: E402

fails = 0


def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    fails += not c


# Darkroom's geometry (mirror, then turns) applied to the photo as the camera shows it gives
# what Apple shows, for every pair of orientations
bad = []
for o_from in range(1, 9):
    for o_to in range(1, 9):
        flip, k = A._turn(o_from, o_to)
        g = A._darkroom(flip, k)
        for u, v in ((0.2, 0.3), (0.9, 0.6)):
            p = g(*A._ORIENT[o_from](u, v))
            q = A._ORIENT[o_to](u, v)
            if abs(p[0] - q[0]) > 1e-9 or abs(p[1] - q[1]) > 1e-9:
                bad.append((o_from, o_to))
ok(not bad, f"all 64 pairs of orientations ({len(bad)} wrong)")
ok(A._turn(6, 6) == (False, 0) and A._turn(1, 6) == (False, 1) and A._turn(1, 2) == (True, 0), "simple cases")


def legacy(orientation, crop=None, wb=None):
    adj = [{"identifier": "RKRawDecodeOperation", "settings": {"inputKeys": {}}}]
    if wb:
        adj.append({"identifier": "WhiteBalance", "settings": wb})
    if crop:
        adj.append({"identifier": "Crop", "settings": {k: str(v) for k, v in crop.items()}})
    return {"metadata": {"masterWidth": 5184, "masterHeight": 3456, "orientation": orientation, "pipelineVersion": "OSX.3"},
            "adjustments": adj, "editor": "com.apple.OSX.legacy"}


# a slide photographed with the camera turned (EXIF 6): in Photos mirrored and turned back
# (orientation 7), cut down to the slide - its crop in the stored (sensor) picture
d = legacy(7, {"xOrigin": 1244, "yOrigin": 257, "width": 1840, "height": 2760, "straightenAngle": "-0"},
           {"temperature": 4185.055, "tint": 17.21084, "colorType": 2})
r, notes = A.to_recipe(d, 6, 5200)
g = r.get("geometry") or {}
ok(g.get("flip") is True and g.get("rot") == 2, f"mirrored and turned: {g}")
c = g.get("crop") or [0] * 4
# the shown picture (orientation 7) is 3456 x 5184: the crop 2760 x 1840 across
ok(abs(c[2] * 3456 - 2760) < 1 and abs(c[3] * 5184 - 1840) < 1, f"crop size in the shown picture: {c}")
# its corners: stored (1244..3084, from the top 439..3199) through orientation 7
u = [A._ORIENT[7](x / 5184, y / 3456) for x, y in ((1244, 439), (3084, 3199))]
ok(abs(c[0] - min(p[0] for p in u)) < 1e-4 and abs(c[1] - min(p[1] for p in u)) < 1e-4, "crop position")
ok("Spiegeln" in notes and "Zuschnitt" in notes and "Drehung" in notes, "notes: " + ", ".join(notes))
ok(abs(r.get("temp", 0) + 5.1) < 0.2 and abs(r.get("tint", 0) - 5.2) < 0.2, f"white balance of iPhoto / Aperture, weighed: temp {r.get('temp')} tint {r.get('tint')}")
# a second one: portrait result from a landscape cut (1859 x 2788 shown), white balance near as shot
d2 = legacy(7, {"xOrigin": 769, "yOrigin": 709, "width": 2788, "height": 1859, "straightenAngle": "-0"},
            {"temperature": 4270.424, "tint": 1.870463, "colorType": 2})
r5, _ = A.to_recipe(d2, 6, 5200)
c5 = (r5.get("geometry") or {}).get("crop") or [0] * 4
ok(abs(c5[2] * 3456 - 1859) < 1 and abs(c5[3] * 5184 - 2788) < 1 and r5["geometry"].get("flip") and r5["geometry"].get("rot") == 2,
   f"second photo: upright cut {c5}")
ok(abs(r5.get("temp", 0) + 4.6) < 0.2 and abs(r5.get("tint", 0) - 0.6) < 0.2, f"second photo: white balance temp {r5.get('temp')} tint {r5.get('tint')}")
# the camera's own orientation kept (nothing turned in Photos): no geometry
r2, _ = A.to_recipe(legacy(6), 6, 5200)
ok("geometry" not in r2, "as the camera shot it: nothing to turn")
# Photos (not legacy): orientation 6 in the metadata is the camera's, a turn is an adjustment
mod = {"metadata": {"masterWidth": 3456, "masterHeight": 5184, "orientation": 6},
       "adjustments": [{"identifier": "Orientation", "settings": {"value": 1}}]}
r3, _ = A.to_recipe(mod, 6)
ok((r3.get("geometry") or {}) == {"rot": 3}, f"Photos: turned back by a quarter: {r3.get('geometry')}")
mod["adjustments"][0]["settings"]["value"] = 5
r4, _ = A.to_recipe(mod, 6)
ok((r4.get("geometry") or {}).get("flip") is True, f"Photos: mirrored: {r4.get('geometry')}")
# Photos: "Selektive Farbe" - a skin tone desaturated (the other five standard colours untouched):
# the HSL bands around its Oklab hue (orange, yellow), red (a pink toy) stays
sel = {"metadata": {"masterWidth": 5184, "masterHeight": 3456, "orientation": 6, "pipelineVersion": "OSX.4"},
       "adjustments": [{"identifier": "SmartTone", "settings": {"inputLight": 0.112, "offsetHighlights": 1.0165}},
                       {"identifier": "RKSelectiveColorOperation", "settings": {"corrections": [
                           {"red": 0.4745, "green": 0.339, "blue": 0.2357, "saturation": -100, "luminance": 0, "hueShift": 0, "spread": 1},
                           {"red": 1, "green": 1, "blue": 0, "saturation": 0, "luminance": 0, "hueShift": 0, "spread": 1}]}},
                       {"identifier": "SmartBlackAndWhite", "enabled": False, "settings": {"inputBlackAndWhite": -0.64}}]}
r6, n6 = A.to_recipe(sel, 6)
ok((r6.get("hsl") or {}).get("sat") == [0, -100, -100, 0, 0, 0, 0, 0], f"selective colour onto orange + yellow: {(r6.get('hsl') or {}).get('sat')}")
ok("Selektive Farbe" in n6 and r6.get("saturation") is None, "noted; the switched-off black and white is not used: " + ", ".join(n6))
ok(abs(r6.get("highlights", 0) - 20.3) < 0.2, f"highlights weighed as fitted: {r6.get('highlights')}")
ok(abs(A._oklab_hue(1, 0, 0) - 29.2) < 0.5 and A._oklab_hue(0.5, 0.5, 0.5) is None, "Oklab hue of red, none for grey")
# Photos' automatic (light 0.607, colour 0.2) as fitted on a photo with its export
au = {"metadata": {"masterWidth": 6000, "masterHeight": 4000, "orientation": 1},
      "adjustments": [{"identifier": "SmartColor", "settings": {"inputColor": 0.2, "auto": True}},
                      {"identifier": "SmartTone", "settings": {"inputLight": 0.6074, "auto": True}}]}
r7, _ = A.to_recipe(au, 1)
ok(abs(r7["exposure"] - 0.36) < 0.01 and abs(r7["shadows"] - 30.4) < 0.2 and r7["saturation"] == 20, f"Photos' auto light / colour: {r7}")
# iPhoto / Aperture "Shadows & Highlights" (V1, 0..100) and a small legacy tint
sl = {"metadata": {"masterWidth": 5184, "masterHeight": 3456, "orientation": 6, "pipelineVersion": "OSX.3"},
      "adjustments": [{"identifier": "WhiteBalance", "settings": {"temperature": 5200, "tint": -0.83, "colorType": 2}},
                      {"identifier": "RKShadowHighlightOperationV1", "settings": {"inputKeys": {
                          "inputShadowAmount": 40.74, "inputHighlightAmount": 100, "inputMidtoneContrast": 0}}}]}
r8, n8 = A.to_recipe(sl, 6, 5200)
ok(abs(r8.get("shadows", 0) - 20.4) < 0.1 and r8.get("highlights") == -100 and "contrast" not in r8, f"shadows and highlights V1 weighed as fitted: {r8}")
ok("Lichter/Schatten" in n8 and not any("ShadowHighlight" in x for x in n8), "noted, not skipped: " + ", ".join(n8))
ok(abs(r8.get("tint", 0)) < 0.5, f"a small legacy tint stays small: {r8.get('tint')}")
# Aperture / iPhoto "Levels": five points per channel (from -> to) become a point curve
lk = {"inputAutoLuminance": 0, "inputUseAutoCalculatedValues": False}
for ch in ("RGB", "Red", "Green", "Blue"):
    for pos, v in zip(("Black", "Shadow", "Mid", "Hilight", "White"), (0, .25, .5, .75, 1)):
        lk[f"input{pos}Src{ch}"] = v
        lk[f"input{pos}Dst{ch}"] = v
lk |= {"inputBlackSrcRGB": 0.05, "inputShadowSrcRGB": 0.1787, "inputMidSrcRGB": 0.3574, "inputHilightSrcRGB": 0.6787, "inputWhiteSrcBlue": 0.9}
lv = {"metadata": {"masterWidth": 5184, "masterHeight": 3456, "orientation": 1, "pipelineVersion": "OSX.3"},
      "adjustments": [{"identifier": "RKLevelsOperation", "settings": {"inputKeys": lk}}]}
r9, n9 = A.to_recipe(lv, 1)
cv = r9.get("curve") or {}
ok(cv.get("master") == [[0.0, 0.0], [0.05, 0.0], [0.1787, 0.25], [0.3574, 0.5], [0.6787, 0.75], [1.0, 1.0]], f"levels: luminance as a curve {cv.get('master')}")
ok(cv.get("b", [[0]])[-1] == [1.0, 1.0] and cv["b"][-2] == [0.9, 1.0] and "r" not in cv and "g" not in cv, f"levels: only the changed channel (blue) {cv.get('b')}")
ok("Tonwerte" in n9, "noted: " + ", ".join(n9))
_, n10 = A.to_recipe({"metadata": {"masterWidth": 10, "masterHeight": 10, "orientation": 1}, "adjustments": [
    {"identifier": "RKLevelsOperation", "settings": {"inputKeys": {"inputAutoLuminance": 1, "inputUseAutoCalculatedValues": 1}}}]}, 1)
ok(any("Tonwerte (automatisch" in x for x in n10), "automatic levels without values: said so " + ", ".join(n10))
sys.exit(1 if fails else 0)
