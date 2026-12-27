"""Time left of the background tasks (app/eta.py): even pace, change of pace, phases, standstill;
one photo's denoising; learned times kept. Usage: python tests/eta.py"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
tmp = Path(tempfile.mkdtemp())
os.environ.update(DATA_DIR=str(tmp / "data"), IMMICH_URL="http://127.0.0.1:9", IMMICH_API_KEY="x")
from app import eta as ET  # noqa: E402

bad = 0


def ok(c, m):
    global bad
    bad += not c
    print(("PASS " if c else "FAIL ") + m)


clock = [1000.0]
ET.time.monotonic = lambda: clock[0]
near = lambda a, b, tol=0.15: a is not None and abs(a - b) <= max(1.5, tol * b)  # noqa: E731

t = ET.Trail()
ok(t.left("a", 0, now=0) is None, "nothing known at the start")
v = [t.left("a", i / 100, now=i * 2) for i in range(1, 31)]
ok(near(v[-1], 140), f"2 s each, 70 left: {v[-1]:.0f} s")
ok(near(t.left("a", 0.30, now=61), 139), "between two steps it counts down")
for i in range(31, 91):
    x = t.left("a", i / 100, now=60 + (i - 30) * 10)
ok(near(x, 100), f"slower now (10 s each), 10 left: {x:.0f} s")
ok(t.left("a", 0.0, "next", now=700) is None, "a new phase starts anew")
t.left("b", 0, now=0), t.left("b", 0.9, now=10)
ok(t.left("b", 0.9, now=14) == 1.0 and t.left("b", 0.9, now=100) is None, "standing still: no invented time")
t.keep({"a"})
ok(set(t.runs) == {"a"}, "finished ones are forgotten")

T = ET.Times(tmp / "times.json")
dev = ["cuda"]
o = ET.OnePhoto(T, lambda: dev[0])


def photo(net, dng, look=()):
    seen = {}
    o.begin()
    t0 = clock[0]
    for i in range(1, 101):
        clock[0] = t0 + net * i / 100
        o.at(i / 100)
        if i in look:
            seen[i] = o.left()
    clock[0] += dng
    seen["end"] = o.left()
    o.end(True)
    return seen


ok(o.left() is None, "never denoised: unknown")
s = photo(60, 10, (5, 50))
ok(s[5] is None and near(s[50], 39, 0.2), f"first photo: known once it is a bit further ({s[50]:.0f} s at the half)")
s = photo(60, 10, (1, 50))
ok(near(s[1], 69) and near(s[50], 40), f"second: from the start ({s[1]:.0f} s)")
s = photo(120, 10, (90,))
ok(near(s[90], 22, 0.6), f"a bigger photo: goes by what it shows ({s[90]:.0f} s left at 90 %)")
dev[0] = "cpu"
ok(o.whole() is None, "the processor has its own times")
dev[0] = "cuda"
ok(ET.Times(tmp / "times.json").t == T.t and T.t, "kept over a restart")
(tmp / "times.json").write_text("[broken")
ok(ET.Times(tmp / "times.json").t == {}, "a broken file is ignored")

# "Auto verbessern" in steps, 10 photos in blocks of 5, half of them noisy
from app import main as M  # noqa: E402

M.times.t.update({"auto-1": 2, "auto-3": 3, "auto-4": 1, "denoise-net-x": 50, "denoise-dng-x": 10})
M.one_nr.device = lambda: "x"
ids = [str(i) for i in range(10)]
j = {"id": "j", "stop": False, "ids": ids, "processed": [], "cur": ["0"], "notes": {}, "prof": {"nr": "detect"}}
st = lambda n, done, total, alive: {"n": n, "done": done, "total": total, "alive": alive, "checked": 0 if n == 1 else 6, "noisy": 0 if n == 1 else 3, "t0": clock[0], "last": clock[0]}  # noqa: E731
M.times.t["auto-noisy"] = 0.5
e = M._auto_left({**j, "step": st(1, 0, 5, 5)})
ok(near(e, 360, 0.01), f"start: 10 x 6 s + 5 x 60 s = {e:.0f} s")
e = M._auto_left({**j, "step": st(2, 0, 3, 5)})
ok(near(e, 180 + 20 + 30 + 150, 0.01), f"denoising the first block: {e:.0f} s")
e = M._auto_left({**j, "processed": ids[:5], "step": st(4, 0, 5, 5)})
ok(near(e, 5, 0.01), f"last step of the last block: {e:.0f} s")
ok(M._auto_left({**j, "ids": ["0"], "notes": {}, "step": None}) > 30, "a single photo: the denoising is expected")
ok(M._auto_left({**j, "stop": True, "step": None}) is None, "cancelled: no time")
sys.exit(bool(bad))
