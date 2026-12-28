"""The other side of helper/helper.py: a computer in the home network with a better graphics card runs
the neural networks the settings give it (TASKS).  Darkroom keeps everything else (colours, tiles, the result); when the
helper is off, paused or fails half way, the rest is computed here as before.

Settings in DATA/helper.json (own file: its key is not part of backups and never sent to the browser);
the environment variable HELPER_KEY takes precedence over the key entered there."""
from __future__ import annotations

import collections
import hashlib
import json
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np

log = logging.getLogger("darkroom.helper")

PORT = 8790
CHUNK = 8  # tiles per request
VERSION = 2  # of helper/helper.py: networks with several inputs ("Entfernen") need 2
TASKS = {"denoise": "KI-Entrauschen", "depth": "Tiefe (Objektivunschärfe, Himmel)", "erase": "Entfernen", "subject": "Motiv erkennen"}
FLIGHT = 3  # requests on their way at the same time: the card does not wait for the network
_path: Path | None = None
_cfg: dict | None = None
_state = {"t": 0.0, "ok": False, "info": None, "error": ""}
_sha: dict = {}
_lock = threading.Lock()


class HelperError(Exception):
    pass


def configure(data_dir: Path):
    global _path, _cfg
    _path, _cfg = Path(data_dir) / "helper.json", None
    _state.update(t=0.0, ok=False, info=None, error="")


def clean_url(u: str) -> str:
    """"192.168.1.50" -> "http://192.168.1.50:8790" ("" = none)"""
    u = str(u or "").strip().rstrip("/")
    if not u:
        return ""
    m = re.fullmatch(r"(?:(https?)://)?([A-Za-z0-9.\-_]{1,120}|\[[0-9a-fA-F:]{2,45}\])(?::(\d{1,5}))?", u)
    if not m or (m[3] and not 0 < int(m[3]) < 65536):
        raise ValueError("Adresse wie 192.168.1.50 oder 192.168.1.50:8790")
    return f"{m[1] or 'http'}://{m[2]}:{m[3] or PORT}"


def cfg() -> dict:
    global _cfg
    if _cfg is None:
        c = {"on": False, "url": "", "key": "", "tasks": list(TASKS)}
        try:
            j = json.loads(_path.read_text()) if _path and _path.exists() else {}
            c = {"on": j.get("on") is True, "url": clean_url(j.get("url") or ""), "key": str(j.get("key") or ""),
                 "tasks": [t for t in TASKS if t in j["tasks"]] if isinstance(j.get("tasks"), list) else list(TASKS)}
        except Exception as e:
            log.warning("helper settings unreadable: %s", e)
        _cfg = c
    return {**_cfg, "key": os.environ.get("HELPER_KEY", "").strip() or _cfg["key"]}


def put(body: dict):
    global _cfg
    cfg()
    c = dict(_cfg)
    if "url" in body:
        u = clean_url(body["url"])
        if u != c["url"]:
            c.update(url=u, key="")  # the key belongs to the old address: never sent to another one
    if str(body.get("key") or "").strip():
        k = re.sub(r"\s", "", str(body["key"]))
        if not re.fullmatch(r"[\x21-\x7e]{8,200}", k):
            raise ValueError("Der Schlüssel steht im Fenster des Helfers (vier Gruppen)")
        c["key"] = k
    if "on" in body:
        c["on"] = body["on"] is True
    if isinstance(body.get("tasks"), list):
        c["tasks"] = [t for t in TASKS if t in body["tasks"]]
    tmp = _path.with_suffix(".tmp")
    tmp.touch(0o600)
    tmp.write_text(json.dumps(c))
    tmp.replace(_path)
    _cfg = c
    _state.update(t=0.0, ok=False, info=None, error="")


def public() -> dict:
    c = cfg()
    return {"on": c["on"], "url": c["url"], "hasKey": bool(c["key"]), "keyEnv": bool(os.environ.get("HELPER_KEY", "").strip()),
            "tasks": [{"id": t, "label": n, "on": t in c["tasks"]} for t, n in TASKS.items()]}


def _client(c: dict) -> httpx.Client:
    return httpx.Client(base_url=c["url"], headers={"Authorization": f"Bearer {c['key']}"}, trust_env=False,
                        timeout=httpx.Timeout(60, connect=2.5), limits=httpx.Limits(max_connections=FLIGHT + 1))


def _why(e: Exception) -> str:
    if isinstance(e, HelperError):
        return str(e)
    if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)):
        return "nicht erreichbar (PC aus, Helfer nicht gestartet oder Windows-Firewall)"
    if isinstance(e, httpx.TimeoutException):
        return "antwortet nicht mehr"
    return str(e) or type(e).__name__


def _check(r: httpx.Response) -> httpx.Response:
    if r.status_code == 200:
        return r
    try:
        j = r.json()
        code, text = j.get("code"), str(j.get("error") or "")[:300]
    except ValueError:
        code, text = None, f"unerwartete Antwort ({r.status_code})"
    if code == "nomodel":
        raise FileNotFoundError(text)
    raise HelperError("Falscher Schlüssel" if code == "key" else text or f"Fehler {r.status_code}")


def status(c: dict | None = None) -> dict:
    """ask the helper now; raises HelperError when it cannot be used"""
    c = c or cfg()
    if not c["url"] or not c["key"]:
        raise HelperError("Adresse oder Schlüssel fehlt")
    try:
        with _client(c) as cl:
            r = cl.get("/status", timeout=httpx.Timeout(5, connect=2.5))
        i = _check(r).json()
        if not isinstance(i, dict) or i.get("app") != "darkroom-helper":
            raise HelperError("Dort antwortet ein anderes Programm")
    except HelperError:
        raise
    except (httpx.HTTPError, ValueError, FileNotFoundError) as e:
        raise HelperError(_why(e)) from e
    if i.get("paused"):
        raise HelperError("ist pausiert")
    if not i.get("gpu"):
        raise HelperError("hat keine nutzbare NVIDIA-Grafikkarte")
    return i


def ready(max_age: float = 5.0) -> dict | None:
    """what the helper says of itself, None: not in use or not to be used just now"""
    if not cfg()["on"]:
        return None
    with _lock:
        if time.monotonic() - _state["t"] > max_age or not _state["t"]:
            try:
                i, err = status(), ""
            except HelperError as e:
                i, err = None, str(e)
                if err != _state["error"]:
                    log.info("helper: %s", err)
            _state.update(t=time.monotonic(), ok=bool(i), info=i, error=err)
        return _state["info"]


def ready_for(task: str, max_age: float = 5.0) -> dict | None:
    """like ready(), None also when this task is not given to the helper"""
    return ready(max_age) if task in cfg()["tasks"] else None


def error() -> str:
    return _state["error"]


def sha_of(path: Path) -> str:
    s = path.stat()
    k = (str(path), s.st_mtime_ns, s.st_size)
    if k not in _sha:
        with open(path, "rb") as f:
            _sha[k] = hashlib.file_digest(f, "sha256").hexdigest()
    return _sha[k]


class Remote:
    """one network on the helper"""

    def __init__(self, path: Path, info: dict, c: dict | None = None):
        self.path, self.sha, self.name = path, sha_of(path), str(info.get("name") or "Helfer")[:60]
        self.ok = True
        self._cl = _client(c or cfg())
        self._up = threading.Lock()
        self._has = self.sha in (info.get("models") or [])

    def _upload(self):
        with self._up:
            if not self._has:
                log.info("helper %s: sending the network (%.0f MB)", self.name, self.path.stat().st_size / 1e6)
                with open(self.path, "rb") as f:
                    _check(self._cl.put(f"/model/{self.sha}", content=iter(lambda: f.read(1 << 20), b""), timeout=300,
                                        headers={"Content-Length": str(self.path.stat().st_size)}))
                self._has = True

    def run(self, x: np.ndarray, batch: int = 4) -> np.ndarray:
        """x: values 0..1 (N, C, H, W) -> the network's output, 0..1"""
        body = np.rint(np.clip(x, 0, 1) * 65535).astype("<u2").tobytes()
        head = {"X-Tensor": json.dumps({"shape": list(x.shape), "dtype": "unit16", "batch": batch}), "Content-Type": "application/octet-stream"}
        if not self._has:
            self._upload()
        try:
            r = _check(self._cl.post(f"/run/{self.sha}", content=body, headers=head))
        except FileNotFoundError:  # (its folder was emptied meanwhile)
            self._has = False
            self._upload()
            r = _check(self._cl.post(f"/run/{self.sha}", content=body, headers=head))
        y = np.frombuffer(r.content, "<u2")
        if y.size != x.size:
            raise HelperError("unerwartete Antwort")
        return y.reshape(x.shape).astype(np.float32) / np.float32(65535)

    def call(self, xs: list[np.ndarray]) -> np.ndarray:
        """one run of a network, its inputs as they are (float32) -> its first output"""
        info = [{"shape": list(x.shape), "dtype": "float32"} for x in xs]
        head = {"X-Tensor": json.dumps(info[0] | {"batch": 1} if len(xs) == 1 else {"inputs": info}), "Content-Type": "application/octet-stream"}
        body = b"".join(np.ascontiguousarray(x, "<f4").tobytes() for x in xs)
        for again in (True, False):
            try:
                if not self._has:
                    self._upload()
                r = _check(self._cl.post(f"/run/{self.sha}", content=body, headers=head))
                break
            except FileNotFoundError:
                self._has = False
                if not again:
                    raise
        return np.frombuffer(r.content, "<f4").reshape(json.loads(r.headers["X-Tensor"])["shape"]).copy()

    def each(self, chunks: list, make):
        """yields (chunk, run(make(chunk))) in order, a few of them under way at a time"""
        with ThreadPoolExecutor(FLIGHT) as ex:
            todo, fly = iter(chunks), collections.deque()
            try:
                while True:
                    while len(fly) < FLIGHT and (c := next(todo, None)) is not None:
                        fly.append((c, ex.submit(self.run, make(c))))
                    if not fly:
                        return
                    c, fu = fly.popleft()
                    yield c, fu.result()
            except Exception as e:
                for _, fu in fly:
                    fu.cancel()
                raise HelperError(_why(e)) from e

    def failed(self, e: Exception):
        self.ok = False
        log.warning("helper %s: %s - going on here", self.name, _why(e))
        _state.update(t=time.monotonic(), ok=False, info=None, error=_why(e))

    def close(self):
        self._cl.close()


def call(task: str, path: Path, xs: list[np.ndarray]) -> np.ndarray | None:
    """a single run (depth, removal, subject) on the helper; None: to be computed here"""
    i = ready_for(task, 5 if _state["ok"] else 30)  # (someone waits for the result: a PC that is off is not asked each time)
    if not i or (len(xs) > 1 and int(i.get("version") or 1) < 2):
        return None
    try:
        r = Remote(path, i)
    except OSError as e:
        log.warning("helper: %s", e)
        return None
    try:
        return r.call(xs)
    except (HelperError, httpx.HTTPError, OSError, ValueError, KeyError) as e:
        r.failed(e)
        return None
    finally:
        r.close()


def start(path: Path) -> Remote | None:
    i = ready_for("denoise", 0)
    if not i:
        return None
    try:
        return Remote(path, i)
    except OSError as e:
        log.warning("helper: %s", e)
        return None


def test(path: Path, url: str | None = None, key: str | None = None) -> dict:
    """for the settings: reachable? and how fast (seconds for a 24 MP photo); raises HelperError / ValueError"""
    c = cfg()
    if url is not None and clean_url(url) != c["url"]:
        c.update(url=clean_url(url), key="")
    if key:
        c["key"] = re.sub(r"\s", "", key)
    i = status(c)
    out = {"name": i.get("name"), "gpu": i.get("gpu"), "seconds": None}
    if path.exists():
        r = Remote(path, i, c)
        try:
            x = np.random.default_rng(0).random((CHUNK, 3, 256, 256), np.float32)
            r.run(x)  # (loads the network)
            n, t0 = 6, time.monotonic()
            for _ in r.each([x] * n, lambda v: v):
                pass
            out["seconds"] = round((time.monotonic() - t0) / (n * CHUNK) * 24e6 / 192**2, 1)
        except (httpx.HTTPError, FileNotFoundError, OSError) as e:
            raise HelperError(_why(e)) from e
        finally:
            r.close()
    return out
