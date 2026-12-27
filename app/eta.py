"""How long the background tasks still take (the task list shows it).

Two ways: Trail reads the pace off a progress that counts evenly (scans, imports, exports).
Where one photo takes long or the kinds of work differ (KI-Entrauschen, Auto, saving, HDR),
Times remembers how long each took on this server, also after a restart."""
from __future__ import annotations

import json
import time
from collections import deque
from pathlib import Path


class Times:
    """seconds per piece of work: a running average, the newest counts 30 %"""

    def __init__(self, path: Path):
        self.path = path
        self.t: dict[str, float] = {}
        try:
            d = json.loads(path.read_text())
            self.t = {str(k): float(v) for k, v in d.items() if 0 <= float(v) < 1e6}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    def get(self, key: str, default: float | None = None) -> float | None:
        return self.t.get(key, default)

    def learn(self, key: str, sec: float):
        old = self.t.get(key)
        self.t[key] = round(sec if old is None else old + 0.3 * (sec - old), 3)
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.t))
            tmp.replace(self.path)
        except OSError:
            pass


class Trail:
    """the pace of a progress 0..1 over about the last two minutes"""

    WINDOW = 120.0

    def __init__(self):
        self.runs: dict[str, dict] = {}

    def left(self, key: str, frac: float, phase=None, now: float | None = None) -> float | None:
        now = time.monotonic() if now is None else now
        r = self.runs.get(key)
        if not r or r["phase"] != phase or frac < r["pts"][-1][1] - 1e-9:
            r = self.runs[key] = {"phase": phase, "pts": deque([(now, frac)])}
            return None
        pts = r["pts"]
        if frac > pts[-1][1]:
            pts.append((now, frac))
            while len(pts) > 5 and now - pts[1][0] > self.WINDOW:
                pts.popleft()
        (t0, f0), (t1, f1) = pts[0], pts[-1]
        if f1 <= f0 or now - t0 < 4:
            return None
        pace = (f1 - f0) / max(1e-3, t1 - t0)
        rest = (1 - f1) / pace
        if now - t1 > rest:  # stands still longer than all the rest should take: not to be trusted
            return None if now - t1 > 3 * rest + 30 else 1.0
        return rest - (now - t1)

    def keep(self, keys):
        for k in [k for k in self.runs if k not in keys]:
            del self.runs[k]


class OnePhoto:
    """KI-Entrauschen of one photo (one at a time): the network reports its progress, writing and
    sending the DNG after it does not"""

    def __init__(self, times: Times, device):
        self.times, self.device = times, device
        self.cur: dict | None = None

    def key(self, part: str) -> str:
        return f"denoise-{part}-{self.device() or 'cpu'}"

    def begin(self):
        self.cur = {"t0": time.monotonic(), "f": 0.0, "t1": None}

    def at(self, f: float):
        if self.cur and self.cur["t1"] is None:
            self.cur["f"] = float(f)
            if f >= 1:
                self.cur["t1"] = time.monotonic()

    def end(self, ok: bool):
        c, self.cur = self.cur, None
        if ok and c and c["t1"]:
            self.times.learn(self.key("net"), c["t1"] - c["t0"])
            self.times.learn(self.key("dng"), time.monotonic() - c["t1"])

    def _net(self) -> float | None:
        """seconds for the network part: learned, more and more what this photo shows"""
        t, c = self.times.get(self.key("net")), self.cur
        if c and c["t1"]:
            return c["t1"] - c["t0"]
        if c and c["f"] >= (0.1 if t is None else 0.02):
            seen = (time.monotonic() - c["t0"]) / c["f"]
            return seen if t is None else t + (seen - t) * c["f"]
        return t

    def _dng(self, net: float) -> float:
        return self.times.get(self.key("dng"), 0.15 * net)

    def whole(self) -> float | None:
        n = self._net()
        return None if n is None else n + self._dng(n)

    def left(self) -> float | None:
        w = self.whole()
        if w is None or not self.cur:
            return w
        return max(1.0, w - (time.monotonic() - self.cur["t0"]))
