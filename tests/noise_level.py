"""auto.noise_level / wants_denoise on synthetic photos: calm vs. noisy, brightening, thresholds.
Usage: python tests/noise_level.py"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import auto as AU  # noqa: E402

fails = 0


def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    fails += not c


rng = np.random.default_rng(1)
h, w = 1024, 1536
yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
# a smooth scene with some structure: gradients, a few edges, a textured patch
scene = 0.05 + 0.35 * (xx / w) * (0.6 + 0.4 * np.sin(yy / 90))
scene[200:400, 300:700] = 0.4
scene[600:900, 900:1300] += 0.05 * np.sin(xx[600:900, 900:1300] / 2) * np.sin(yy[600:900, 900:1300] / 3)
img = np.repeat(scene[..., None], 3, axis=2)


def photons(lin, k):
    """photon noise as at k times the base ISO (k times fewer photons, amplified back)"""
    full = 20000.0 / k
    return (rng.poisson(np.clip(lin, 0, None) * full) / full).astype(np.float32)


levels = {k: AU.noise_level(photons(img, k)) for k in (1, 8, 32, 128)}
print("  ", levels)
ok(levels[1] < AU.NOISE_LEVELS["light"], f"clean photo below every threshold ({levels[1]})")
ok(levels[1] < levels[8] < levels[32] < levels[128], "more noise, higher value")
ok(levels[128] >= AU.NOISE_LEVELS["strong"], f"very noisy: strong ({levels[128]})")
k32 = photons(img, 32)
ok(AU.noise_level(k32, 4) > AU.noise_level(k32) * 1.7, "brightened by +2 EV: noise more visible")
ok(AU.noise_level(np.zeros((64, 64, 3), np.float32)) == 0.0, "black frame: 0")
ok(AU.wants_denoise({"nr": "iso", "nrIso": 3200}, 6400, None)[0] and not AU.wants_denoise({"nr": "iso", "nrIso": 3200}, 1600, None)[0], "ISO threshold")
ok(not AU.wants_denoise({"nr": "iso", "nrIso": 3200}, 0, None)[0], "no ISO: no denoise")
d = AU.wants_denoise({"nr": "detect", "nrLevel": "clear"}, 0, 1.8)
ok(d[0] and "deutlich" in d[1], f"detect clear: {d}")
ok(not AU.wants_denoise({"nr": "detect", "nrLevel": "strong"}, 0, 1.8)[0], "detect strong: not yet at 1.8")
ok(AU.wants_denoise({"nr": "detect", "nrLevel": "light"}, 0, 1.2)[0], "detect light: from 1.1")
ok(not AU.wants_denoise({"nr": "off"}, 25600, 9)[0], "off: never")
sys.exit(1 if fails else 0)
