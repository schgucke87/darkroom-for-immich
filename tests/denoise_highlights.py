"""KI-Entrauschen in bright parts: no coloured blotches on a white, warmly lit surface.
Stand-in networks (identity, tiny errors, pulling bright parts towards white, a blur) on a
synthetic dark photo with a warm white cloth; no model needed.
Usage: python tests/denoise_highlights.py"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import denoise as DN  # noqa: E402
from app import engine as E  # noqa: E402

fails = 0


def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    fails += not c


rng = np.random.default_rng(3)
h, w = 900, 1400
yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
# a dark room (median low: the network input is lifted) with a warm white cloth, brighter towards the light
img = np.zeros((h, w, 3), np.float32)
img[...] = np.array([0.020, 0.016, 0.010], np.float32) * (1 + 0.5 * np.sin(xx / 70)[..., None])
cloth = (yy > 350) & (yy < 750) & (xx > 300) & (xx < 1200)
shade = 0.35 + 0.65 * (xx - 300) / 900
img[cloth] = (np.array([0.62, 0.55, 0.40], np.float32) * shade[cloth][:, None])
img = np.clip(img + rng.normal(0, 0.004, img.shape).astype(np.float32) * np.sqrt(img + 0.002), 0, None) * np.float32(E.RAW_BASELINE)


class Sess:
    def get_inputs(self):
        class I:  # noqa: E742
            name = "x"
        return [I()]


NETS = {
    "identity": lambda t: t,
    "tiny errors": lambda t: t + rng.normal(0, 0.002, t.shape).astype(np.float32),
    "pulls bright parts to white": lambda t: t + (t.mean(axis=1, keepdims=True) - t) * 0.5 * np.clip((t.max(axis=1, keepdims=True) - 0.8) / 0.15, 0, 1),
    "blur": lambda t: np.stack([np.stack([cv2.GaussianBlur(c, (0, 0), 1.5) for c in b]) for b in t]),
}
DN.session = lambda: Sess()
DN._on_gpu = lambda s: False
calls = {"n": 0}


def chroma(a):
    return a[..., 2] / (a.sum(axis=2) + 1e-6)


def blotch(x):
    return float(np.abs(cv2.GaussianBlur((chroma(x) - chroma(img)) * cloth, (0, 0), 12)).max())


g = DN.lift_for(img)
print(f"   lift {g:.2f}, cloth lifted up to {float(img[cloth].max() * g / E.RAW_BASELINE):.2f}")
ok(img[cloth].max() * g / E.RAW_BASELINE > 1.5, "the cloth lies in the roll-off (as in the dark photo with a white tablecloth)")
for name, f in NETS.items():
    def run_on(s, outs, feed, shrink=True, f=f):
        calls["n"] += len(next(iter(feed.values())))
        return [f(next(iter(feed.values())))], s
    DN._model.run_on = run_on
    old = DN.from_net(DN.run_tiles(DN.to_net(img, g), Sess()), g)
    calls["n"] = 0
    new = DN.denoise(img, 100)
    b_old, b_new = blotch(old), blotch(new)
    print(f"   {name}: blotches before {b_old:.4f}, now {b_new:.4f} ({calls['n']} tiles)")
    ok(b_new < 0.004, f"{name}: no coloured blotches on the cloth ({b_new:.4f})")
    if name == "identity":
        ok(float(np.abs(new - img).max()) < 1e-3 * E.RAW_BASELINE, "identity network: the photo comes back unchanged")
    if name == "blur":
        dark = cv2.erode((~cloth).astype(np.uint8), np.ones((61, 61), np.uint8)).astype(bool)  # away from the cloth's edge
        fine = lambda a: float(np.std(a[dark] - cv2.GaussianBlur(a, (0, 0), 3)[dark]))  # noqa: E731
        before, net, after = fine(img), fine(old), fine(new)
        ok(after < before * 0.8 and abs(after - net) < 0.1 * net, f"denoises as much as the network ({before:.5f} -> {after:.5f}, network alone {net:.5f})")
step = DN.TILE - 2 * DN.PAD
total = -(-h // step) * -(-w // step)
ok(total < calls["n"] < 2 * total, f"second pass only for the tiles with the cloth ({calls['n'] - total} of {total})")
sys.exit(1 if fails else 0)
