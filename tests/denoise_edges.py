"""KI-Entrauschen up to the edges of the photo: no noisy strip at the right and at the bottom.
With the real network (DENOISE_MODEL) the noise left at the edges is measured on a synthetic dark, noisy
photo; without it only how the tiles lie.  Usage: python tests/denoise_edges.py [older denoise.py to compare]"""
import importlib.util
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import denoise as DN  # noqa: E402
from app import engine as E  # noqa: E402

bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m, flush=True)
    bad += not c


class Net:  # keeps what it is given
    def __init__(self):
        self.x = []

    def get_inputs(self):
        return [type("I", (), {"name": "x"})]

    def get_providers(self):
        return []

    def run(self, _, f, *a):
        self.x.append(f["x"])
        return [f["x"]]


rng = np.random.default_rng(5)
for h, w in ((700, 900), (100, 150), (192, 192), (193, 400), (4660, 6984)):
    x = rng.random((h, w, 3), np.float32)
    n = Net()
    y = DN.run_tiles(x, n)
    ok(np.allclose(y, x, atol=1e-5), f"{w}x{h}: every pixel comes back")
    if min(h, w) >= 192:
        # nothing but the border of PAD px is mirrored: count the canvas the tiles cover
        t = np.concatenate(n.x)
        last = t[-1]
        real = x[h - (DN.TILE - DN.PAD):, w - (DN.TILE - DN.PAD):].transpose(2, 0, 1)
        ok(np.array_equal(last[:, :-DN.PAD, :-DN.PAD][:, -real.shape[1]:, -real.shape[2]:], real), f"{w}x{h}: the last tile is full of picture")

M = Path(os.environ.get("DENOISE_MODEL", ""))
if M.is_file() and M.stat().st_size > 1e6:
    def left(mod, x):
        s = mod.session()
        y = mod.run_tiles(x, s)
        d = np.abs(np.diff(y, axis=1)).mean(2)  # (the picture is smooth: what differs from pixel to pixel is noise)
        d = d[:, :x.shape[1] - 1]
        return {"middle": d[100:-100, 100:-100].mean(), "left": d[100:-100, :40].mean(), "right": d[100:-100, -40:].mean(),
                "top": d[:40, 100:-100].mean(), "bottom": d[-40:, 100:-100].mean()}

    h, w = 4 * 192 + 52, 5 * 192 + 72  # the last tiles as in a photo of 6984 x 4660
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    clean = np.stack([0.12 + 0.05 * np.sin(xx / 90), 0.10 + 0.04 * np.cos(yy / 110), 0.16 + 0.05 * np.sin((xx + yy) / 130)], -1)
    import cv2
    # as a night photo at ISO 25600, lifted 16 times: noise of the sensor's mosaic, cut off at black
    amp = rng.normal(0, 1, (h, w)) * 170 + 27
    cfa = np.clip(amp * 4 + 8000, 0, 65535).astype(np.uint16)
    rgb = (cv2.cvtColor(cfa, cv2.COLOR_BayerRG2RGB_EA).astype(np.float32) - 8000) / 4 / 14336
    rgb = rgb * np.array([1.2, 1.0, 2.26], np.float32) + clean.astype(np.float32) * 0.004
    x = DN.to_net(rgb * E.RAW_BASELINE, 16.0)
    hp = x - cv2.GaussianBlur(x, (0, 0), 3)
    print("noise put in:", hp.std((0, 1)).round(3), "cut off at black:", (x <= 0).mean((0, 1)).round(2))
    new = left(DN, x)
    print("noise left, new tiles:", {k: round(float(v), 5) for k, v in new.items()})
    if len(sys.argv) > 1:
        sp = importlib.util.spec_from_file_location("app.denoise_old", sys.argv[1])
        old = importlib.util.module_from_spec(sp)
        sp.loader.exec_module(old)
        print("noise left, old tiles:", {k: round(float(v), 5) for k, v in left(old, x).items()})
    for k in ("left", "right", "top", "bottom"):
        ok(new[k] < 2 * new["middle"] + 1e-3, f"{k}: as clean as the middle")
else:
    print("(no real network here: only the tiles are checked)")
sys.exit(bool(bad))
