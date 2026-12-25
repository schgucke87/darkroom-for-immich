"""The server is killed in the middle of "Auto verbessern" (as when memory is full): serve.py starts
it again, the batch goes on, a photo that brings it down twice is left out. And memgate: big work
waits while memory is short, alone it never waits.
Usage: MOCK=http://localhost:2283 (fresh mock) DENOISE_MODEL=... python tests/crash.py <data dir> [port]"""
import asyncio
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
data, port = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "8099"
mock = os.environ.get("MOCK", "http://localhost:2283")
base = f"http://localhost:{port}"
fails = 0


def ok(c, m):
    global fails
    fails += not c
    print(("PASS " if c else "FAIL ") + m, flush=True)


def call(path, body=None, root=base):
    req = urllib.request.Request(root + path, None if body is None else json.dumps(body).encode(), {"content-type": "application/json", "x-api-key": "test-key"})
    return json.load(urllib.request.urlopen(req, timeout=20))


def until(fn, s=60):
    t = time.time()
    while time.time() - t < s:
        try:
            if r := fn():
                return r
        except OSError:
            pass
        time.sleep(0.05)
    return None


# ---- memory
from app import memgate as MM  # noqa: E402


async def gate():
    free, log = [5000], []
    MM.free_mb = lambda: free[0]
    MM._rss = lambda: 0

    async def job(n, mb, gone):
        async with MM.room(mb, n):
            log.append(n)
            await gone.wait()

    a, b, c = (asyncio.Event() for _ in range(3))
    ts = [asyncio.create_task(job("a", 9000, a))]
    await asyncio.sleep(0.05)
    ok(log == ["a"], "alone: starts even when it is too big")
    ts.append(asyncio.create_task(job("b", 1000, b)))
    await asyncio.sleep(0.4)
    ok(log == ["a"], "the second waits")
    a.set()
    await asyncio.sleep(0.6)
    ts.append(asyncio.create_task(job("c", 1000, c)))
    await asyncio.sleep(0.4)
    ok(log == ["a", "b", "c"], "with room for both: at the same time")
    b.set(), c.set()
    await asyncio.gather(*ts)
    ok(not MM._held, "everything given back")


asyncio.run(gate())

# ---- a normal end and a wrong start are no crash
serve = [sys.executable, "-m", "app.serve"]
ok(subprocess.run([*serve, sys.executable, "-c", "raise SystemExit(3)"], cwd=ROOT).returncode == 3, "an error at the start: ends with it")
r = subprocess.run([*serve, sys.executable, "-c", "import os; os.kill(os.getpid(), 9)"], cwd=ROOT, env={**os.environ, "SERVE_PAUSE": "0"}, capture_output=True, text=True)
ok(r.returncode == 137 and r.stdout.count("neuer Start") == 5, "killed again and again: five new starts, then the end")

# ---- the real server
env = {**os.environ, "DATA_DIR": data, "IMMICH_URL": mock, "IMMICH_API_KEY": "test-key", "AUTO_WORKERS": "2", "SERVE_PAUSE": "0.5"}
p = subprocess.Popen([*serve, sys.executable, "-m", "uvicorn", "app.main:app", "--port", port], cwd=ROOT, env=env)


def server():
    out = subprocess.run(["pgrep", "-P", str(p.pid)], capture_output=True, text=True).stdout.split()
    return int(out[0]) if out else None


def saved():
    try:
        return next(iter(json.load(open(f"{data}/jobs/auto.json")).values()), None)
    except (OSError, ValueError):
        return None


try:
    ok(until(lambda: call("/api/tasks")), "server up")
    st = call("/mock/state", root=mock)["assets"]
    ids = [i for i, a in st.items() if a["type"] == "IMAGE" and not a["isTrashed"]][:3]
    raw = next(i for i in ids if not st[i]["originalFileName"].lower().endswith(".jpg"))
    ids = [raw, *(i for i in ids if i != raw)]
    call("/api/auto/batch", {"ids": ids, "profile": {"id": "x", "nr": "iso", "nrIso": 0}})
    for n in (1, 2):
        ok(until(lambda: raw in ((s := saved() or {}).get("begun") or []) and (s.get("tries") or {}).get(raw, 0) == n - 1), f"working on the photo ({n})")
        pid = server()
        os.kill(pid, signal.SIGKILL)
        ok(until(lambda: server() not in (None, pid)), "killed: started again")
        until(lambda: call("/api/tasks"))
    t = until(lambda: next((t for t in call("/api/tasks")["tasks"] if t["kind"] == "auto" and t["state"] != "running"), None), 150)
    ok(t is not None, "the batch came to its end: " + str(t and t["text"]))
    ok(t and "2 Fotos" in t["text"] and "1 nicht" in t["text"], "only the one that was being worked on twice is left out")
    ok("neu gestartet" in json.dumps(call("/api/tasks"), ensure_ascii=False), "the task list says that there was a crash")
    ok(saved() is None, "nothing left over")
    ok(p.poll() is None, "still the same first process")
    p.send_signal(signal.SIGTERM)
    ok(p.wait(20) == 0, "docker stop: a normal end")
finally:
    if p.poll() is None:
        p.kill()
print("ok" if not fails else f"{fails} failed")
sys.exit(bool(fails))
