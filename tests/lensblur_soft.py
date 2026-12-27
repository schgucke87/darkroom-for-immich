"""Lens blur: soft at full strength, whatever the sliders are set to (needs nothing, synthetic picture).

Usage: python tests/lensblur_soft.py
"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import engine as E  # noqa: E402

bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m)
    bad += not c


H, W = 683, 1024
yy, xx = np.mgrid[0:H, 0:W]
# background: large light and dark fields; subject: a red block in the middle; foreground: a dark bar at the bottom
g = np.where(((xx // 128) + (yy // 128)) % 2 == 0, 0.6, 0.05).astype(np.float32)
img = np.dstack([g, g, g])
depth = np.full((H, W), 20, np.uint8)
subj = (abs(xx - 512) < 110) & (yy > 200)
img[subj] = (0.5, 0.05, 0.05)
depth[subj] = 128
near = yy > 560
img[near] = (0.02, 0.02, 0.02)
depth[near] = 250


def recipe(amount, **kw):
    r = E.merge_recipe(None, "raw")
    r["lensBlur"].update(amount=amount, focus=50.2, range=20, boost=0)
    r.update(kw)
    return r


maps = E.blur_maps(img)


def out(amount, **kw):
    r = recipe(amount, **kw)
    lay = E.lens_blur_layer(img, depth, r, maps) if amount else None
    return E.render(img, maps, "raw", r, lblur=lay).astype(np.float32)


def steep(a, reg):
    """steepest brightness step between neighbours, compared with the range of the region"""
    v = a[reg].mean(axis=-1)
    return float(max(np.abs(np.diff(v, axis=0)).max(), np.abs(np.diff(v, axis=1)).max()) / max(np.ptp(v), 1e-6))


bg = np.s_[40:520, 40:330]
s = {a: steep(out(a), bg) for a in (0, 12, 50, 100)}
ok(s[0] > s[12] > s[50] > s[100], "the more, the softer: " + ", ".join(f"{k}: {v:.3f}" for k, v in s.items()))
ok(s[100] < 0.06, f"no outlines at 100 ({s[100]:.3f})")
for name, kw in {
    "highlights / shadows": dict(highlights=-100, shadows=100),
    "clarity": dict(clarity=100),
    "dehaze": dict(dehaze=60),
    "texture": dict(texture=100),
}.items():
    v, w = steep(out(100, **kw), bg), steep(out(12, **kw), bg)
    ok(v < 0.08 and v < w, f"{name} draw no outlines over the blur ({v:.3f}; at 12: {w:.3f})")

lay = E.lens_blur_layer(img, depth, recipe(100), maps)
ok(float(lay[300:440, 440:580, 3].max()) < 1e-6, "the subject in focus stays untouched")
halo = lay[250:450, 340:398]
ok(float((halo[..., 0] - halo[..., 1]).max()) < 0.02, "the subject's colour does not leak into the background")
edge = E.lens_blur_layer(img, depth, recipe(100), maps)[500:620, 512]
ok(0.05 < float(edge[30, 3]) < 1 and steep(out(100), np.s_[500:620, 450:574]) < 0.08, "a blurred foreground has a soft outline over the subject")

r = recipe(100, clarity=60, shadows=80)
part = E.render(img, maps, "raw", r, region=(100, 100, 400, 400), lblur=lay)
ok(np.abs(part - out(100, clarity=60, shadows=80)[100:400, 100:400]).max() < 0.02, "same result when rendered in parts")
sys.exit(bad > 0)
