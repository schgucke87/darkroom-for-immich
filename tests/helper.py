"""Rechen-Helfer: helper/helper.py (this computer's card lent to Darkroom) and app/helper.py together.
Same picture as without it, a helper that dies / is paused half way, wrong key, settings.
Runs on Windows too (CI).  DENOISE_MODEL: any N x 3 x 256 x 256 network.
Usage: DENOISE_MODEL=... python tests/helper.py"""
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
import httpx
import numpy as np

from app import accel as AC
from app import denoise as DN
from app import helper as HP

spec = importlib.util.spec_from_file_location("helper_program", ROOT / "helper" / "helper.py")
W = importlib.util.module_from_spec(spec)
spec.loader.exec_module(W)
bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m, flush=True)
    bad += not c


data = Path(tempfile.mkdtemp())
AC.configure(data)
HP.configure(data)
hp = W.Helper(Path(tempfile.mkdtemp()), port=18790, cpu=True)
ok(len(hp.key) == 19 and json.loads(hp.cfg_path.read_text())["key"] == hp.key, "a key is made up and kept")
srv = W.server(hp)
threading.Thread(target=srv.serve_forever, daemon=True).start()
U = "http://127.0.0.1:18790"

# ---- settings
ok(HP.clean_url("192.168.1.50") == "http://192.168.1.50:8790" and HP.clean_url(" pc.local:9/ ") == "http://pc.local:9", "address without port / http")
for u in ("a b", "ftp://x", "x:99999", "http://x/y", "user@x"):
    try:
        HP.clean_url(u)
        ok(False, f"refused: {u}")
    except ValueError:
        pass
HP.put({"url": U, "key": hp.key, "on": True})
pub = HP.public()
ok([t["id"] for t in pub.pop("tasks") if t["on"]] == ["denoise", "depth", "erase", "subject"] and pub == {"on": True, "url": U, "hasKey": True, "keyEnv": False} and hp.key not in json.dumps(HP.public()), "the key is never given out")
HP.put({"url": "http://127.0.0.1:18791"})
ok(HP.cfg()["key"] == "", "another address: the key is not sent there")
ok(HP.ready(0) is None and "Schlüssel" in HP.error(), "without key: not used")
HP.put({"url": U, "key": "wrong-key-wrong"})
ok(HP.ready(0) is None and HP.error() == "Falscher Schlüssel", "wrong key: " + HP.error())
ok(all(httpx.request(m, U + p, content=b"x").status_code == 401 for m, p in (("GET", "/status"), ("PUT", "/model/" + "0" * 64), ("POST", "/run/" + "0" * 64))), "nothing works without the key")
HP.put({"key": hp.key})
ok((HP.ready(0) or {}).get("gpu") == "CPU", "ready")
H = {"Authorization": f"Bearer {hp.key}"}
ok(httpx.put(f"{U}/model/{'0' * 64}", content=b"abc", headers=H).status_code == 400 and not list((hp.data / "models").iterdir()), "a file with another hash is not kept")
ok(httpx.put(f"{U}/model/../../x", content=b"abc", headers=H).status_code == 404, "no other paths")
ok(httpx.post(f"{U}/run/{'0' * 64}", content=b"abc", headers={**H, "X-Tensor": '{"shape":[1,3],"dtype":"unit16"}'}).status_code == 400, "shape and data must match")

# ---- the same picture
rng = np.random.default_rng(3)
lin = np.clip(np.linspace(0, .5, 900 * 700 * 3, dtype=np.float32).reshape(700, 900, 3) + rng.normal(0, .02, (700, 900, 3)).astype(np.float32), 0, None)
lin[100:300, 100:400] = 1.2
HP.put({"on": False})
ref = DN.denoise(lin, 80)
ok(DN.info()["device"] in ("cpu", "gpu"), "off: computed here")
HP.put({"on": True})
said = []
out = DN.denoise(lin, 80, lambda f, t="": said.append((f, t)))
sha = hashlib.sha256(DN.MODEL.read_bytes()).hexdigest()
ok(hp.tiles >= 20 and hp.model_path(sha).exists(), f"the network was sent once, {hp.tiles} tiles computed there")
ok(float(np.abs(out - ref).max()) < 2e-3, f"same picture (difference {np.abs(out - ref).max():.1e})")
ok(DN.info()["device"] == "helper" and hp.gpu is None and any("Entrauschen auf " in t for _, t in said) and said[-1][0] == 1, "progress names the helper")

# ---- fails half way: the rest here, nothing lost
def breaks(how, after=2):
    n, run = [0], hp.run

    def f(*a):
        n[0] += 1
        if n[0] > after:
            how()
        return run(*a)
    hp.run = f
    t0 = time.monotonic()
    try:
        return DN.denoise(lin, 80), time.monotonic() - t0
    finally:
        hp.run = run


def boom():
    raise RuntimeError("CUDA error")


r, _ = breaks(boom)
ok(float(np.abs(r - ref).max()) < 2e-3 and DN.info()["device"] in ("cpu", "gpu"), "an error on the card there: finished here")
r, _ = breaks(lambda: setattr(hp, "paused", True))
ok(float(np.abs(r - ref).max()) < 2e-3 and "pausiert" in HP.error(), "paused half way: finished here")
before = hp.tiles
r = DN.denoise(lin, 80)
ok(hp.tiles == before and HP.ready(0) is None, "paused: not asked at all")
hp.paused = False
r = DN.denoise(lin, 80)
ok(hp.tiles > before and DN.info()["device"] == "helper", "goes on after the pause")

# ---- the other networks: one run, inputs as they are, first output; several inputs (removal)
def field(n, v):  # protobuf by hand (onnx is no dependency)
    def vi(x):
        o = b""
        while x > 127:
            o, x = o + bytes([x & 127 | 128]), x >> 7
        return o + bytes([x])
    v = v.encode() if isinstance(v, str) else v
    return vi(n << 3) + vi(v) if isinstance(v, int) else vi(n << 3 | 2) + vi(len(v)) + v


def value(name, dims):
    return field(1, name) + field(2, field(1, field(1, 1) + field(2, b"".join(field(1, field(1, d)) for d in dims))))


# out1 = image * mask, out2 = image + mask
net = b"".join(field(1, field(1, "image") + field(1, "mask") + field(2, o) + field(4, op)) for o, op in (("out1", "Mul"), ("out2", "Add")))
net += field(2, "g") + field(11, value("image", (1, 3, 8, 8))) + field(11, value("mask", (1, 1, 8, 8))) + field(12, value("out1", (1, 3, 8, 8))) + field(12, value("out2", (1, 3, 8, 8)))
two = data / "two.onnx"
two.write_bytes(field(1, 8) + field(7, net) + field(8, field(1, "") + field(2, 13)))
a, b = rng.normal(0, 50, (1, 3, 8, 8)).astype(np.float32), (rng.random((1, 1, 8, 8)) > 0.5).astype(np.float32)
md = AC.Model("retouch", lambda: two)
n = hp.tiles
y = md.infer("erase", a, b)
ok(np.array_equal(y, a * b) and hp.tiles == n + 1 and AC.status()["retouch"]["device"] == "helper" and md._s is None, "two inputs: computed there, exact numbers, nothing loaded here")
ok(md.input_shape() == [1, 3, 8, 8] and md._s is None, "input size known without loading it")
HP.put({"tasks": ["denoise", "nonsense"]})
ok(HP.cfg()["tasks"] == ["denoise"] and HP.ready_for("denoise", 0) and not HP.ready_for("erase"), "only the chosen tasks")
ok(np.array_equal(md.infer("erase", a, b), a * b) and hp.tiles == n + 1 and AC.status()["retouch"]["device"] in ("cpu", "gpu"), "not chosen: computed here")
HP.put({"tasks": ["erase", "subject"]})
r = DN.denoise(lin, 80)
ok(hp.tiles == n + 1 and DN.info()["device"] != "helper", "denoise not chosen: computed here")
HP.put({"tasks": list(HP.TASKS)})
hp.paused = True
ok(np.array_equal(md.infer("erase", a, b), a * b) and hp.tiles == n + 1, "paused: computed here")
hp.paused = False
HP.ready(0)
W.VERSION = 1
HP.ready(0)
ok(HP.call("erase", two, [a, b]) is None and HP.call("subject", DN.MODEL, [np.zeros((1, 3, 256, 256), np.float32)]) is not None, "older helper: gets only what it knows")
W.VERSION = 2
HP.ready(0)
for t in ({"inputs": []}, {"inputs": [{"shape": [2], "dtype": "float32"}]}, {"inputs": [{"shape": [-1, -1], "dtype": "float32"}]}, {"inputs": 3}, [1]):
    ok(httpx.post(f"{U}/run/{'0' * 64}", content=b"abcd", headers={**H, "X-Tensor": json.dumps(t)}).status_code == 400, f"refused: {t}")
t = HP.test(DN.MODEL)
ok(t["seconds"] is not None and t["name"], f"speed test: {t}")
# ---- the computing process: its end frees everything
p1 = hp._proc
ok(p1 and p1.poll() is None and "onnxruntime" not in dir(W), "computes in a process of its own")
x = np.random.default_rng(3).random((7, 3, 256, 256), np.float32)
y = hp.run(sha, x, 4)
ok(np.allclose(y, np.concatenate([hp.run(sha, x[i:i + 1], 1) for i in range(7)]), atol=1e-4) and hp._proc is p1, "uneven number of tiles: same result, same process")
p1.kill()
ok(np.allclose(hp.run(sha, x, 4), y, atol=1e-4) and hp._proc is not p1, "crashed: started again, nothing lost")
p1, grow, W.GROWTH = hp._proc, W.GROWTH, -(1 << 40)
hp.run(sha, x[:1], 1)
ok(hp._proc is None and p1.poll() is not None, "took too much memory: ended after the work")
W.GROWTH = grow
hp.run(sha, x[:1], 1)
p1, hp.paused = hp._proc, True
for _ in range(80):
    if hp._proc is None:
        break
    time.sleep(0.1)
ok(hp._proc is None and p1.poll() is not None, "paused: memory free")
hp.paused = False
hp.run(sha, x[:1], 1)
idle, W.IDLE, p1 = W.IDLE, 0, hp._proc
for _ in range(80):
    if hp._proc is None:
        break
    time.sleep(0.1)
ok(hp._proc is None and p1.poll() is not None, "nothing to do: memory free")
W.IDLE = idle


class Card:  # a graphics card without room
    def __init__(self, room):
        self.room, self.n = room, []

    def get_inputs(self):
        return [type("I", (), {"name": "x"})]

    get_outputs = get_inputs

    def get_providers(self):
        return []

    def run(self, _, feed, *a):
        self.n.append(len(feed["x"]))
        if len(feed["x"]) > self.room:
            raise RuntimeError("Failed to allocate memory for requested buffer")
        return [feed["x"]]


nets, card = W.Networks(False, True), Card(1)
nets.session = lambda path: nets.loaded.setdefault(path, [card, time.monotonic()])[0]
nets.loaded["other"] = [Card(9), time.monotonic()]
r = nets.run("a", [x], 4, True)
ok(np.array_equal(r, x) and list(nets.loaded) == ["a"] and card.n == [4, 4] + [1] * 7, f"card full: the other network leaves, then one tile at a time {card.n}")
nets.run("a", [x[:4]], 4, True)
ok(card.n[9:] == [1] * 4, "remembered")
ok(W.own_memory() > 1 << 20, "own memory known")
hp.unload()
hp.model_path(sha).unlink()
r = DN.denoise(lin, 80)
ok(hp.model_path(sha).exists() and DN.info()["device"] == "helper", "its folder was emptied: the network is sent again")
srv.shutdown()
srv.server_close()
t0 = time.monotonic()
r = DN.denoise(lin, 80)
ok(float(np.abs(r - ref).max()) < 2e-3 and time.monotonic() - t0 < 20 and "erreichbar" in HP.error(), "switched off: computed here (" + HP.error() + ")")
sys.exit(bool(bad))
