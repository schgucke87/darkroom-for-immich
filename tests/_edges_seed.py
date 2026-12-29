"""KI-Entrauschen of a very dark photo at a high ISO: no noise left in a strip at the right and at the bottom, nor as
specks in between (the noise, lifted 16 times, was taken for bright parts and put back).
A blur stands in for the network; with the real one (DENOISE_MODEL) it is measured, too.
Usage: python tests/denoise_edges.py [older denoise.py to compare]"""
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
import cv2  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import denoise as DN  # noqa: E402
from app import engine as E  # noqa: E402

bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m, flush=True)
    bad += not c


class Net:
    def __init__(self, fn=lambda t: t):
        self.fn = fn

    def get_inputs(self):
        return [type("I", (), {"name": "x"})]

    def get_providers(self):
        return []

    def run(self, _, f, *a):
        return [np.stack([self.fn(t) for t in f["x"]])]


rng = np.random.default_rng(int(__import__("os").environ.get("SEED","5")))
for h, w in ((700, 900), (100, 150), (192, 192), (193, 400), (1213, 1416)):
    x = rng.random((h, w, 3), np.float32)
    ok(np.allclose(DN.run_tiles(x, Net()), x, atol=1e-5), f"{w}x{h}: every pixel comes back")

# a night photo at ISO 25600: the noise of the sensor's mosaic, a few lamps and a lit stage; the last tiles as at 6984 x 4660
h, w = 5 * 192 + 52, 6 * 192 + 72
light = np.zeros((h, w), np.float32)
light[150:420, 150:500] = 0.25
for y, x in ((520, 300), (600, 800), (200, 900), (800, 500)):
    cv2.circle(light, (x, y), 9, 0.8, -1)
amp = rng.normal(0, 1, (h, w)) * 170 + 27 + light * 14336
cfa = np.clip(amp * 3 + 8000, 0, 65535).astype(np.uint16)
rgb = (cv2.cvtColor(cfa, cv2.COLOR_BayerRG2RGB_EA).astype(np.float32) - 8000) / 3 / 14336
photo = (rgb * np.array([1.2, 1.0, 2.26], np.float32) * E.RAW_BASELINE).astype(np.float32)
AREAS = {"middle": np.s_[650:950, 700:1100], "right": np.s_[250:950, -48:-2], "bottom": np.s_[-46:-2, 600:1100], "corner": np.s_[-46:-2, -48:-2], "corner tl": np.s_[2:46, 2:48], "corner tr": np.s_[2:46, -48:-2], "corner bl": np.s_[-46:-2, 2:48]}


def left(mod):
    y = mod.denoise(photo, 100) @ E.YC
    d = np.abs(np.diff(y, axis=1, append=y[:, -1:])) * 1e5
    ok(abs(float(y[200:380, 200:450].mean() / (photo @ E.YC)[200:380, 200:450].mean()) - 1) < 0.05, "the stage keeps its brightness")
    return {k: round(float(d[s].mean()), 1) for k, s in AREAS.items()} | {"specks": round(float(np.percentile(d[AREAS["middle"]], 99.9)), 1)}


mods = [("now", DN)]
if len(sys.argv) > 1:
    sp = importlib.util.spec_from_file_location("app.denoise_old", sys.argv[1])
    old = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(old)
    mods.append(("before", old))
M = Path(os.environ.get("DENOISE_MODEL", ""))
nets = ["blur"] + (["real network"] if M.is_file() and M.stat().st_size > 1e6 else [])
for net in reversed(nets):  # (the real one first: the stand-in replaces what loads it)
    for name, m in mods:
        if net == "blur":
            m._local = lambda: Net(lambda t: np.stack([cv2.GaussianBlur(c, (0, 0), 6) for c in t]))
            m.info = lambda: {"available": True, "device": "cpu"}
            m.HP.start = lambda p: None
        r = left(m)
        print(f"   {net}, {name}: noise left {r}")
        if m is DN:
            ok(max(r["right"], r["bottom"], r["corner"]) < 1.6 * r["middle"] + 1, f"{net}: the edges are as clean as the middle")
            ok(r["specks"] < 12 * r["middle"] + 2, f"{net}: no specks of noise")
sys.exit(bool(bad))
