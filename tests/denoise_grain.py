"""What KI-Entrauschen leaves of the noise: from strength 50 on no coloured noise, and a grain of
the brightness that stays fine however noisy the photo is; 0 = the photo, 100 = the network.
The network is replaced by the clean picture. Usage: python tests/denoise_grain.py"""
import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from app import denoise as DN, engine as E  # noqa: E402

bad = 0


def ok(c, m):
    global bad
    bad += not c
    print(("PASS " if c else "FAIL ") + m)


H, W = 900, 1300
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
base = 0.12 + 0.05 * np.sin(xx / 170) * np.cos(yy / 130)
clean = (np.stack([base * 1.1, base, base * 0.85], 2) * E.RAW_BASELINE * 0.4).astype(np.float32)
unit = np.random.default_rng(3).normal(0, 1, clean.shape).astype(np.float32) * np.sqrt(clean)
DN.session = lambda: None
DN.run_tiles = lambda x, sess, progress=None, **k: DN.to_net(clean, DN.lift_for(clean))
YC = E.YC.astype(np.float32)


def rest(noise, strength):
    """(brightness, colour) of the noise left, as shown brightened"""
    lin = clean + unit * noise
    d = DN.denoise(lin, strength) - clean
    d = (d - cv2.GaussianBlur(d, (0, 0), 6)) / np.sqrt(clean)
    y = d @ YC
    return float(y.std()), float((d - y[..., None]).std()), lin


weak, mid, strong = (rest(n, 50) for n in (0.01, 0.05, 0.15))
full = {n: float(((unit * n) / np.sqrt(clean) @ YC).std()) for n in (0.01, 0.05, 0.15)}
ok(max(r[1] for r in (weak, mid, strong)) < 0.03 * 0.15, "50: no coloured noise left")
ok(0.2 < weak[0] / full[0.01] < 0.35, f"little noise: the usual grain stays ({weak[0] / full[0.01]:.2f})")
ok(strong[0] / full[0.15] < 0.12, f"strong noise: far less of it ({strong[0] / full[0.15]:.2f})")
ok(strong[0] < mid[0] * 1.5, f"three times the noise, about the same grain ({mid[0]:.4f} -> {strong[0]:.4f})")
z = DN.denoise(strong[2], 0)
ok(float(np.abs(z - strong[2]).max()) < 1e-4, "0: the photo as it was")
ok(rest(0.15, 100)[0] < 0.03 * full[0.15], "100: the network's result")
seq = [rest(0.15, s) for s in (0, 20, 40, 50, 60, 72)]
ok(all(b[0] <= a[0] + 1e-4 and b[1] <= a[1] + 1e-4 for a, b in zip(seq, seq[1:])), "more strength never leaves more noise")
sys.exit(bool(bad))
