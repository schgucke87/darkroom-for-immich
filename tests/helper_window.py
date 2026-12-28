"""The helper's window on Windows: start minimised, close = icon near the clock, a second start shows
it again, quit.  Usage (Windows): python tests/helper_window.py <folder of the helper>"""
import ctypes
import json
import subprocess
import sys
import tempfile
import time
import urllib.request
from ctypes import wintypes as w
from pathlib import Path

H, PORT, KEY = Path(sys.argv[1]), 18797, "test-key-test"
data = Path(tempfile.mkdtemp())
cfg = data / "helper.json"
u = ctypes.WinDLL("user32")
u.FindWindowW.restype, u.FindWindowW.argtypes = w.HWND, (w.LPCWSTR, w.LPCWSTR)
u.PostMessageW.argtypes = (w.HWND, w.UINT, w.WPARAM, w.LPARAM)
u.IsWindowVisible.argtypes = u.IsIconic.argtypes = (w.HWND,)
bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m, flush=True)
    bad += not c


def start():
    return subprocess.Popen([str(H / "python" / "pythonw.exe"), "-I", str(H / "helper.py"), "--cpu", "--port", str(PORT), "--data", str(data)])


def until(fn, s=30):
    t = time.monotonic()
    while time.monotonic() - t < s:
        if fn():
            return True
        time.sleep(0.2)
    return False


def answers():
    try:
        r = urllib.request.Request(f"http://127.0.0.1:{PORT}/status", headers={"Authorization": f"Bearer {KEY}"})
        return json.load(urllib.request.urlopen(r, timeout=2))["app"] == "darkroom-helper"
    except OSError:
        return False


def shown():
    h = u.FindWindowW("TkTopLevel", "Darkroom-Helfer")
    return bool(h and u.IsWindowVisible(h) and not u.IsIconic(h))


def tray():
    return u.FindWindowW("DarkroomHelferTray", None)


cfg.write_text(json.dumps({"key": KEY, "port": PORT, "min": False}))
p = start()
ok(until(answers) and until(shown), "started normally: window there")
ok(until(tray), "icon's window there")
time.sleep(1)
u.PostMessageW(u.FindWindowW("TkTopLevel", "Darkroom-Helfer"), 0x10, 0, 0)  # the X
ok(until(lambda: not shown(), 5) and p.poll() is None and answers(), "closed: hidden, still working")
q = start()
ok(q.wait(30) == 0 and until(shown, 10), "started again: the running one shows its window")
u.PostMessageW(tray(), 0x8002, 2, 0)
time.sleep(1)
r = urllib.request.Request(f"http://127.0.0.1:{PORT}/status", headers={"Authorization": f"Bearer {KEY}"})
ok(json.load(urllib.request.urlopen(r))["paused"] is True, "paused from the icon")
u.PostMessageW(tray(), 0x8002, 3, 0)
ok(until(lambda: p.poll() is not None, 10) and p.returncode == 0 and not answers(), f"quit from the icon ({p.poll()})")
c = json.loads(cfg.read_text())
ok(c["key"] == KEY, "key kept")
cfg.write_text(json.dumps({**c, "min": True}))
p = start()
ok(until(answers), "started minimised: working")
seen = [shown() for _ in range(25) if not time.sleep(0.2)]
ok(not any(seen) and tray(), "no window, only the icon")
u.PostMessageW(tray(), 0x8002, 1, 0)
ok(until(shown, 5), "a click on the icon opens it")
u.PostMessageW(tray(), 0x8002, 3, 0)
ok(until(lambda: p.poll() is not None, 10), "quit")
log = (data / "helfer.log").read_text(encoding="utf-8")
ok("Traceback" not in log, "no errors in the log " + log[-1500:] * ("Traceback" in log))
sys.exit(bool(bad))
