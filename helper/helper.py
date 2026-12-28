"""Darkroom-Helfer: lends this computer's graphics card to Darkroom for Immich (another machine in
the home network).  It only runs the neural networks: Darkroom sends the network (once, checked by its
SHA-256) and small tiles of numbers, and gets numbers back.  No photos are stored, no access to Immich.

  python helper.py             window (address, key, pause); on Windows closing it leaves an icon near the clock
  python helper.py --console   without a window
      --port N  --key K  --data DIR  --cpu (allow the processor, for tests)

Protocol (HTTP, every request with "Authorization: Bearer <key>"):
  GET  /status            what runs here
  PUT  /model/<sha256>    an ONNX file
  POST /run/<sha256>      X-Tensor: {"shape": [...], "dtype": "unit16" | "float32", "batch": n}, body: the raw
                          numbers for the network's only input; the answer has the same form.
                          unit16: 0..1 stored as 16 bit
                          several inputs: {"inputs": [{"shape", "dtype": "float32"}, …]}, their numbers one after the
                          other; the answer is the network's first output
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import hmac
import json
import logging
import math
import os
import queue
import re
import secrets
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = 2
PORT = 8790
IDLE = 120  # seconds without work after which the computing process ends (all its memory is free again)
GROWTH = 1500 << 20  # more main memory than after its first work: the computing process starts afresh
SHARE = 0.6  # of the graphics card's memory, at most, for one network
MAX_MODEL = 1 << 30
MAX_RUN = 1 << 28
CUDA = "CUDAExecutionProvider"
WINDOWS = os.name == "nt"
log = logging.getLogger("helper")


class Refused(Exception):
    def __init__(self, status: int, code: str, text: str):
        super().__init__(text)
        self.status, self.code = status, code


def data_dir() -> Path:
    if WINDOWS and os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "DarkroomHelfer"
    return Path.home() / ".local" / "share" / "darkroom-helfer"


def new_key() -> str:
    """four groups of four, without characters that look alike (about 79 bits)"""
    abc = "abcdefghjkmnpqrstuvwxyz23456789"
    return "-".join("".join(secrets.choice(abc) for _ in range(4)) for _ in range(4))


def gpu_name() -> str | None:
    """the NVIDIA card as its driver names it (None: no card or no driver)"""
    try:
        cu = ctypes.WinDLL("nvcuda.dll") if WINDOWS else ctypes.CDLL("libcuda.so.1")
        n, dev, buf = ctypes.c_int(), ctypes.c_int(), ctypes.create_string_buffer(128)
        if cu.cuInit(0) or cu.cuDeviceGetCount(ctypes.byref(n)) or not n.value:
            return None
        cu.cuDeviceGet(ctypes.byref(dev), 0)
        cu.cuDeviceGetName(buf, 128, dev)
        return buf.value.decode(errors="replace")
    except (OSError, AttributeError):
        return None


def gpu_memory() -> tuple[int, int] | None:
    """(used, total) bytes of the graphics card, by all programs"""
    class Mem(ctypes.Structure):
        _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]

    try:
        nv = ctypes.WinDLL("nvml.dll") if WINDOWS else ctypes.CDLL("libnvidia-ml.so.1")
        dev, m = ctypes.c_void_p(), Mem()
        if nv.nvmlInit_v2():
            return None
        try:
            if nv.nvmlDeviceGetHandleByIndex_v2(0, ctypes.byref(dev)) or nv.nvmlDeviceGetMemoryInfo(dev, ctypes.byref(m)):
                return None
            return m.used, m.total
        finally:
            nv.nvmlShutdown()
    except (OSError, AttributeError):
        return None


def own_memory() -> int:
    """main memory of this process in bytes (0: unknown)"""
    if not WINDOWS:
        try:
            return int(Path("/proc/self/statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE")
        except (OSError, ValueError, IndexError):
            return 0

    class Mem(ctypes.Structure):  # PROCESS_MEMORY_COUNTERS
        _fields_ = [("cb", ctypes.c_ulong), ("faults", ctypes.c_ulong), ("peak", ctypes.c_size_t), ("now", ctypes.c_size_t), *[(f"x{i}", ctypes.c_size_t) for i in range(6)]]

    m, k = Mem(), ctypes.WinDLL("kernel32")
    m.cb = ctypes.sizeof(m)
    k.GetCurrentProcess.restype = ctypes.c_void_p
    k.K32GetProcessMemoryInfo.argtypes = (ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong)
    return m.now if k.K32GetProcessMemoryInfo(k.GetCurrentProcess(), ctypes.byref(m), m.cb) else 0


# ---------------------------------------------------------------- the computing process
# The networks run in a process of their own: only its end gives back everything that CUDA and
# onnxruntime took (main memory and the card's).  It talks through stdin / stdout: a length,
# JSON, then the raw float32 numbers of "shapes".
def _send_msg(f, head: dict, xs=()):
    import numpy as np

    j = json.dumps(head | {"shapes": [list(x.shape) for x in xs]}).encode()
    f.write(struct.pack("<I", len(j)) + j)
    for x in xs:
        f.write(np.ascontiguousarray(x, "<f4").tobytes())
    f.flush()


def _read_msg(f) -> tuple[dict, list]:
    import numpy as np

    def take(n):
        b = f.read(n)
        if len(b) != n:
            raise EOFError("Der Rechenprozess wurde beendet")
        return b

    head = json.loads(take(struct.unpack("<I", take(4))[0]))
    return head, [np.frombuffer(take(4 * math.prod(s)), "<f4").reshape(s) for s in head["shapes"]]


class Networks:
    """(in the computing process) the loaded networks"""

    def __init__(self, gpu: bool, cpu: bool):
        self.gpu, self.cpu = gpu, cpu
        self.loaded: dict[str, list] = {}  # path: [session, last used]
        self.single: set[str] = set()  # networks for which the card has room for one tile at a time only
        self.shrinks = True

    def session(self, path: str):
        now = time.monotonic()
        for k in [k for k, v in self.loaded.items() if k != path and now - v[1] > IDLE]:
            del self.loaded[k]
        if path in self.loaded:
            self.loaded[path][1] = now
            return self.loaded[path][0]
        import onnxruntime as ort

        if self.gpu and hasattr(ort, "preload_dlls"):
            ort.preload_dlls()  # CUDA / cuDNN from the nvidia-* packages
        so = ort.SessionOptions()
        so.log_severity_level = 3
        prov = []
        if self.gpu:
            so.enable_cpu_mem_arena = False
            m = gpu_memory()
            cap = int(m[1] * SHARE) if m else 4 << 30
            prov = [(CUDA, {"gpu_mem_limit": cap, "arena_extend_strategy": "kSameAsRequested", "cudnn_conv_algo_search": "HEURISTIC"})]
        s = ort.InferenceSession(path, sess_options=so, providers=[*prov, "CPUExecutionProvider"])
        if CUDA not in s.get_providers() and not self.cpu:
            raise Refused(503, "nogpu", "Die Grafikkarte ließ sich nicht starten (NVIDIA-Treiber aktualisieren)")
        self.loaded[path] = [s, now]
        return s

    def _once(self, s, feed: dict, shrink: bool):
        """shrink: the working memory goes back to the card afterwards, only the weights stay"""
        import onnxruntime as ort

        first = [s.get_outputs()[0].name]
        if shrink and self.shrinks and CUDA in s.get_providers():
            ro = ort.RunOptions()
            ro.add_run_config_entry("memory.enable_memory_arena_shrinkage", "gpu:0")
            try:
                return s.run(first, feed, ro)[0]
            except Exception as e:
                if "arena shrink" not in str(e):
                    raise
                self.shrinks = False
        return s.run(first, feed)[0]

    def _all(self, path: str, xs: list, batch: int, shrink: bool):
        import numpy as np

        s = self.session(path)
        names = [i.name for i in s.get_inputs()]
        if not batch:  # one run with these inputs
            if len(xs) != len(names):
                raise Refused(400, "tensor", "Das Modell erwartet andere Eingaben")
            return self._once(s, dict(zip(names, xs)), shrink)
        x, n = xs[0], 1 if path in self.single else batch
        full = len(x) // n * n  # (the rest one by one: every other size would take new memory on the card)
        parts = [x[i:i + n] for i in range(0, full, n)] + [x[i:i + 1] for i in range(full, len(x))]
        return np.concatenate([self._once(s, {names[0]: p}, shrink and i == len(parts) - 1) for i, p in enumerate(parts)])

    def run(self, path: str, xs: list, batch: int, shrink: bool):
        import gc

        for again in (True, True, False):
            try:
                return self._all(path, xs, batch, shrink)
            except Exception as e:
                t = str(e).lower()
                full = "memory" in t or "allocate" in t
                if not again or isinstance(e, Refused) or not (full or batch > 1 and "dimension" in t):
                    raise
                if not full or not any(k != path for k in self.loaded):  # (else: the others make room)
                    self.single.add(path)  # the card is full (a game?) or the network takes one at a time
            if full:
                self.loaded.clear()
                gc.collect()


def compute(gpu: bool, cpu: bool):
    """the computing process: answers until its input ends (= the helper is gone)"""
    if WINDOWS:
        import msvcrt

        msvcrt.setmode(0, os.O_BINARY)
        msvcrt.setmode(1, os.O_BINARY)
    inp, out = os.fdopen(0, "rb", closefd=False), os.fdopen(os.dup(1), "wb")
    if WINDOWS:
        msvcrt.setmode(out.fileno(), os.O_BINARY)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)  # what libraries print must not get in between
    nets = Networks(gpu, cpu)
    while True:
        try:
            q, xs = _read_msg(inp)
        except EOFError:
            os._exit(0)
        try:
            y = [nets.run(q["path"], xs, q["batch"], q["shrink"])]
            a = {}
        except Refused as e:
            y, a = [], {"refused": [e.status, e.code, str(e)]}
        except Exception as e:
            y, a = [], {"error": str(e)[:1000]}
        del xs
        _send_msg(out, a | {"ram": own_memory(), "loaded": len(nets.loaded)}, y)
        del y


def addresses() -> list[str]:
    """this computer's addresses in the home network, the most likely one first"""
    out = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))  # (nothing is sent)
            out.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        out += [a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    return [a for a in dict.fromkeys(out) if not a.startswith(("127.", "169.254."))]


class Helper:
    def __init__(self, data: Path, key: str | None = None, port: int | None = None, cpu: bool = False):
        self.data, self.cpu = data, cpu
        (data / "models").mkdir(parents=True, exist_ok=True)
        self.cfg_path = data / "helper.json"
        try:
            cfg = json.loads(self.cfg_path.read_text())
        except (OSError, ValueError):
            cfg = {}
        self.key = key or str(cfg.get("key") or "") or new_key()
        self.port = port or int(cfg.get("port") or PORT)
        self.minimized = cfg.get("min") is True  # start without the window
        self.told = cfg.get("told") is True  # said once where the closed window went
        if not key and self.key != cfg.get("key"):
            self.save()
        self.gpu = gpu_name()
        self.paused = False
        self.running = 0  # requests being worked on
        self.tiles = 0
        self.last = 0.0  # last work
        self.seen = 0.0  # last contact with Darkroom
        self.error = ""
        self._proc: subprocess.Popen | None = None  # the computing process
        self._base = 0  # its main memory after the first work
        self._want: dict[str, int] = {}  # network: requests for it
        self._lock = threading.Lock()  # one computation at a time
        self._count = threading.Lock()
        threading.Thread(target=self._reaper, daemon=True).start()

    def save(self):
        tmp = self.cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"key": self.key, "port": self.port, "min": self.minimized, "told": self.told}))
        try:
            tmp.chmod(0o600)
        except OSError:
            pass
        tmp.replace(self.cfg_path)

    def _reaper(self):
        while True:
            time.sleep(5)
            if self._proc and not self.running and (self.paused or time.monotonic() - self.last > IDLE):
                with self._lock:
                    if not self.running:
                        self._stop("paused" if self.paused else "nothing to do")

    def _stop(self, why: str):
        """end the computing process (with _lock)"""
        p, self._proc, self._base = self._proc, None, 0
        if p:
            p.kill()
            p.wait()
            for f in (p.stdin, p.stdout):
                try:
                    f.close()
                except OSError:
                    pass
            log.info("computing process ended: %s", why)

    def unload(self):
        with self._lock:
            self._stop("unload")

    def _ask(self, head: dict, xs: list) -> tuple[dict, list]:
        """one request to the computing process, started when there is none"""
        for again in (True, False):
            if not self._proc:
                exe = Path(sys.executable)
                cmd = [str(exe), "-I", str(Path(__file__).resolve()), "--compute", *["--gpu"] * bool(self.gpu), *["--cpu"] * self.cpu]
                self._proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                              creationflags=subprocess.CREATE_NO_WINDOW if WINDOWS else 0)
                log.info("computing process started")
            try:
                _send_msg(self._proc.stdin, head, xs)
                return _read_msg(self._proc.stdout)
            except (OSError, EOFError, ValueError) as e:
                self._stop(f"failed ({e})")
                if not again:
                    raise RuntimeError("Der Rechenprozess ist abgestürzt") from e

    def model_path(self, sha: str) -> Path:
        return self.data / "models" / f"{sha}.onnx"

    def usable(self):
        if self.paused:
            raise Refused(503, "paused", "Der Helfer ist pausiert")
        if not self.gpu and not self.cpu:
            raise Refused(503, "nogpu", "Keine NVIDIA-Grafikkarte gefunden (Treiber installiert?)")

    def run(self, sha: str, x, batch: int):
        """x (N, …) through the network, `batch` at a time; x a list: the network's inputs, one run"""
        many = isinstance(x, list)
        with self._count:
            self.running += 1
            self._want[sha] = self._want.get(sha, 0) + 1
        try:
            if WINDOWS:
                ctypes.windll.kernel32.SetThreadExecutionState(1)  # work in progress: not the moment to go to sleep
            with self._lock:
                self.usable()
                p = self.model_path(sha)
                if not p.exists():
                    raise Refused(404, "nomodel", "Das Modell fehlt noch")
                last = self._want[sha] == 1  # no more for this network under way: its working memory goes back
                a, y = self._ask({"path": str(p), "batch": 0 if many else batch, "shrink": last}, x if many else [x])
                if last:
                    self._check_memory(a["ram"], a["loaded"])
                if "refused" in a:
                    raise Refused(*a["refused"])
                if "error" in a:
                    raise RuntimeError(a["error"])
                self.tiles += 1 if many else len(x)
                self.error = ""
                return y[0]
        except Refused as e:
            self.error = "" if e.code in ("paused", "nomodel", "tensor") else str(e)
            raise
        except Exception as e:
            self.error = str(e)[:200]
            raise
        finally:
            self.last = time.monotonic()
            with self._count:
                self.running -= 1
                self._want[sha] -= 1
                if not self._want[sha]:
                    del self._want[sha]

    def _check_memory(self, ram: int, loaded: int):
        g = gpu_memory()
        log.info("memory: %d MB, graphics card %s, %d network(s)", ram >> 20, f"{g[0] >> 20} of {g[1] >> 20} MB" if g else "?", loaded)
        self._base = self._base or ram
        if ram > self._base + GROWTH:
            self._stop("took too much memory, starts afresh")

    def status(self) -> dict:
        return {"app": "darkroom-helper", "version": VERSION, "name": socket.gethostname(), "gpu": self.gpu or ("CPU" if self.cpu else None),
                "paused": self.paused, "running": self.running, "models": [p.stem for p in (self.data / "models").glob("*.onnx")]}


def server(hp: Helper) -> ThreadingHTTPServer:
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version, sys_version = "DarkroomHelfer", ""
        timeout = 120
        disable_nagle_algorithm = True

        def log_message(self, *a):
            pass

        def _send(self, status: int, body: bytes, kind="application/json", extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body)

        def _refuse(self, e: Refused):
            self._send(e.status, json.dumps({"code": e.code, "error": str(e)}).encode())

        def _body_size(self, limit: int) -> int:
            n = self.headers.get("Content-Length", "")
            if not n.isdigit() or int(n) > limit:
                raise Refused(413, "size", "Größe fehlt oder zu groß")
            return int(n)

        def _handle(self, fn):
            self.read = False  # request body taken? if not, the connection cannot be used again
            try:
                got = self.headers.get("Authorization", "")
                if not hmac.compare_digest(got.encode(), f"Bearer {hp.key}".encode()):
                    time.sleep(0.5)
                    raise Refused(401, "key", "Falscher Schlüssel")
                hp.seen = time.monotonic()
                fn()
            except Refused as e:
                n = self.headers.get("Content-Length", "0")
                if not self.read and e.code in ("paused", "nogpu") and n.isdigit() and int(n) <= MAX_RUN:
                    left = int(n)  # take the rest of the request, else the answer may get lost
                    while left > 0 and (b := self.rfile.read(min(left, 1 << 20))):
                        left -= len(b)
                    self.read = left == 0
                self.close_connection = self.close_connection or not self.read
                self._refuse(e)
            except (ConnectionError, TimeoutError):
                self.close_connection = True
            except Exception as e:
                log.exception("request")
                self.close_connection = True
                self._refuse(Refused(500, "failed", str(e)[:300]))

        def do_GET(self):
            def go():
                self.read = True
                if self.path != "/status":
                    raise Refused(404, "path", "Unbekannt")
                self._send(200, json.dumps(hp.status()).encode())
            self._handle(go)

        def do_PUT(self):
            def go():
                m = re.fullmatch(r"/model/([0-9a-f]{64})", self.path)
                if not m:
                    raise Refused(404, "path", "Unbekannt")
                left, h = self._body_size(MAX_MODEL), hashlib.sha256()
                tmp = hp.data / "models" / f"{m[1]}.{threading.get_ident()}.part"
                try:
                    with open(tmp, "wb") as f:
                        while left:
                            b = self.rfile.read(min(left, 1 << 20))
                            if not b:
                                raise ConnectionError("cut off")
                            left -= len(b)
                            h.update(b)
                            f.write(b)
                    self.read = True
                    if h.hexdigest() != m[1]:
                        raise Refused(400, "hash", "Prüfsumme stimmt nicht")
                    if not hp.model_path(m[1]).exists():
                        tmp.replace(hp.model_path(m[1]))
                    old = sorted((hp.data / "models").glob("*.onnx"), key=lambda p: p.stat().st_mtime, reverse=True)[8:]
                    for p in old:
                        p.unlink(missing_ok=True)
                finally:
                    tmp.unlink(missing_ok=True)
                self._send(200, b"{}")
            self._handle(go)

        def do_POST(self):
            def go():
                import numpy as np

                m = re.fullmatch(r"/run/([0-9a-f]{64})", self.path)
                if not m:
                    raise Refused(404, "path", "Unbekannt")
                n = self._body_size(MAX_RUN)
                try:
                    t = json.loads(self.headers.get("X-Tensor", ""))
                    many = "inputs" in t
                    parts = t["inputs"] if many else [t]
                    shapes, unit = [[int(v) for v in p["shape"]] for p in parts], not many and t["dtype"] == "unit16"
                    batch = 1 if many else max(1, min(64, int(t.get("batch") or 1)))
                    sizes = [math.prod(s) * (2 if unit else 4) for s in shapes]
                    if (not 1 <= len(parts) <= 8 or any(p["dtype"] != "float32" for p in parts if not unit)
                            or any(v < 1 for s in shapes for v in s) or sum(sizes) != n):
                        raise ValueError
                except (ValueError, KeyError, TypeError):
                    raise Refused(400, "tensor", "X-Tensor passt nicht zu den Daten") from None
                hp.usable()
                data = self.rfile.read(n)
                if len(data) != n:
                    raise ConnectionError("cut off")
                self.read = True
                if many:
                    x, at = [], 0
                    for s, k in zip(shapes, sizes):
                        x.append(np.frombuffer(data, "<f4", k // 4, at).reshape(s))
                        at += k
                else:
                    x = np.frombuffer(data, "<u2" if unit else "<f4").reshape(shapes[0])
                if unit:
                    x = x.astype(np.float32) / np.float32(65535)
                y = hp.run(m[1], x, batch)
                y = np.rint(np.clip(np.nan_to_num(y), 0, 1) * 65535).astype("<u2") if unit else y.astype("<f4")
                self._send(200, y.tobytes(), "application/octet-stream", {"X-Tensor": json.dumps({"shape": list(y.shape), "dtype": "unit16" if unit else "float32"})})
            self._handle(go)

    class S(ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = not WINDOWS  # (on Windows two programs could share the port then)

        def handle_error(self, request, client_address):  # a dropped connection is nothing to report
            pass

    return S(("0.0.0.0", hp.port), H)


# ---------------------------------------------------------------- window
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def autostart(on: bool | None = None) -> bool:
    """start with Windows (for this user): read, or switch on / off"""
    if not WINDOWS:
        return False
    import winreg

    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_READ | winreg.KEY_WRITE) as k:
        if on:
            exe = Path(sys.executable).with_name("pythonw.exe")
            winreg.SetValueEx(k, "DarkroomHelfer", 0, winreg.REG_SZ, f'"{exe}" -I "{Path(__file__).resolve()}"')
        elif on is False:
            try:
                winreg.DeleteValue(k, "DarkroomHelfer")
            except FileNotFoundError:
                pass
        try:
            winreg.QueryValueEx(k, "DarkroomHelfer")
            return True
        except FileNotFoundError:
            return False


def autostart_minimized() -> bool:
    """entries made by the first version carry the choice themselves"""
    if not autostart():
        return False
    import winreg

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
        return "--min" in str(winreg.QueryValueEx(k, "DarkroomHelfer")[0])


TRAY = "DarkroomHelferTray"  # window class behind the icon near the clock
OPEN, PAUSE, QUIT = 1, 2, 3


class Tray:
    """the icon near the clock (Windows): own thread with a hidden window; what is chosen there
    goes into .events for the main window"""

    def __init__(self, icon: Path):
        self.events: queue.SimpleQueue = queue.SimpleQueue()
        self.icon, self.ok, self.paused, self.tip, self._data = icon, False, False, "Darkroom-Helfer", None
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        try:
            self._loop()
        except Exception:
            self.ok = False
            log.exception("icon near the clock")

    def _loop(self):
        from ctypes import wintypes as w

        u, sh, k = ctypes.WinDLL("user32"), ctypes.WinDLL("shell32"), ctypes.WinDLL("kernel32")
        proc_t = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)

        class Class(ctypes.Structure):
            _fields_ = [("style", w.UINT), ("proc", proc_t), ("a", ctypes.c_int), ("b", ctypes.c_int), ("inst", w.HINSTANCE), ("icon", w.HICON),
                        ("cursor", w.HANDLE), ("brush", w.HBRUSH), ("menu", w.LPCWSTR), ("name", w.LPCWSTR)]

        class Data(ctypes.Structure):  # NOTIFYICONDATAW
            _fields_ = [("size", w.DWORD), ("hwnd", w.HWND), ("id", w.UINT), ("flags", w.UINT), ("msg", w.UINT), ("icon", w.HICON), ("tip", w.WCHAR * 128),
                        ("state", w.DWORD), ("mask", w.DWORD), ("info", w.WCHAR * 256), ("version", w.UINT), ("title", w.WCHAR * 64), ("kind", w.DWORD),
                        ("guid", ctypes.c_byte * 16), ("balloon", w.HICON)]

        def sig(f, res, *args):
            f.restype, f.argtypes = res, args
            return f

        defproc = sig(u.DefWindowProcW, ctypes.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
        create = sig(u.CreateWindowExW, w.HWND, w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, *[ctypes.c_int] * 4, w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID)
        load = sig(u.LoadImageW, w.HANDLE, w.HINSTANCE, w.LPCWSTR, w.UINT, ctypes.c_int, ctypes.c_int, w.UINT)
        append = sig(u.AppendMenuW, w.BOOL, w.HMENU, w.UINT, ctypes.c_size_t, w.LPCWSTR)
        popup = sig(u.TrackPopupMenu, ctypes.c_int, w.HMENU, w.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.HWND, w.LPVOID)
        new_menu, del_menu = sig(u.CreatePopupMenu, w.HMENU), sig(u.DestroyMenu, w.BOOL, w.HMENU)
        front, timer = sig(u.SetForegroundWindow, w.BOOL, w.HWND), sig(u.SetTimer, ctypes.c_size_t, w.HWND, ctypes.c_size_t, w.UINT, w.LPVOID)
        self._notify = sig(sh.Shell_NotifyIconW, w.BOOL, w.DWORD, ctypes.POINTER(Data))
        inst = sig(k.GetModuleHandleW, w.HMODULE, w.LPCWSTR)(None)
        restarted = u.RegisterWindowMessageW("TaskbarCreated")  # (Explorer started anew: the icon is gone)

        def add():
            self.ok = bool(self._notify(0, ctypes.byref(self._data)))

        def menu(hwnd):
            m, p = new_menu(), w.POINT()
            append(m, 0, OPEN, "Öffnen")
            append(m, 0, PAUSE, "Weitermachen" if self.paused else "Pausieren")
            append(m, 0x800, 0, None)
            append(m, 0, QUIT, "Beenden")
            u.GetCursorPos(ctypes.byref(p))
            front(hwnd)  # (else the menu does not close on a click elsewhere)
            if c := popup(m, 0x0100 | 0x0080 | 0x0002, p.x, p.y, 0, hwnd, None):
                self.events.put(c)
            del_menu(m)

        def on(hwnd, msg, wp, lp):
            if msg == 0x8001:  # the icon: left click / right click
                if lp & 0xFFFF in (0x0202, 0x0203):
                    self.events.put(OPEN)
                elif lp & 0xFFFF == 0x0205:
                    menu(hwnd)
                return 0
            if msg == 0x8002:  # from another start of the helper (or a test)
                if wp in (OPEN, PAUSE, QUIT):
                    self.events.put(int(wp))
                return 0
            if msg == restarted or msg == 0x0113 and not self.ok:  # timer: signed in just now, no taskbar yet
                add()
                return 0
            return defproc(hwnd, msg, wp, lp)

        self._proc = proc_t(on)  # (kept: Windows calls it)
        c = Class(proc=self._proc, inst=inst, name=TRAY)
        if not u.RegisterClassW(ctypes.byref(c)):
            raise ctypes.WinError()
        hwnd = create(0, TRAY, TRAY, 0, 0, 0, 0, 0, None, None, inst, None)
        px = u.GetSystemMetrics(49) or 16
        d = self._data = Data(hwnd=hwnd, id=1, flags=1 | 2 | 4, msg=0x8001, icon=load(None, str(self.icon), 1, px, px, 0x10), tip=self.tip)
        d.size = ctypes.sizeof(Data)
        add()
        timer(hwnd, 1, 3000, None)
        m = w.MSG()
        while u.GetMessageW(ctypes.byref(m), None, 0, 0) > 0:
            u.DispatchMessageW(ctypes.byref(m))

    def show(self, tip: str, paused: bool):
        self.paused = paused
        if tip != self.tip:
            self.tip = tip
            if self._data:
                self._data.tip, self._data.flags = tip[:127], 1 | 2 | 4
                self._notify(1, ctypes.byref(self._data))

    def say(self, text: str):
        if self.ok:
            d = self._data
            d.title, d.info, d.kind, d.flags = "Darkroom-Helfer", text, 1, 1 | 2 | 4 | 0x10
            self._notify(1, ctypes.byref(d))
            d.info, d.flags = "", 1 | 2 | 4

    def close(self):
        if self._data:
            self._notify(2, ctypes.byref(self._data))


def tell_running(what: int) -> bool:
    """the helper already running here: show its window (OPEN)"""
    if not WINDOWS:
        return False
    from ctypes import wintypes as w

    u = ctypes.WinDLL("user32")
    u.FindWindowW.restype, u.FindWindowW.argtypes = w.HWND, (w.LPCWSTR, w.LPCWSTR)
    u.PostMessageW.argtypes = (w.HWND, w.UINT, w.WPARAM, w.LPARAM)
    hwnd = u.FindWindowW(TRAY, None)
    if hwnd:
        u.AllowSetForegroundWindow(w.DWORD(-1))
    return bool(hwnd and u.PostMessageW(hwnd, 0x8002, what, 0))


def window(hp: Helper, minimized: bool = False, shot: str | None = None):
    import tkinter as tk
    from tkinter import ttk

    if WINDOWS:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)  # sharp on high-resolution screens
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("Darkroom.Helfer")  # own icon in the taskbar, not Python's
        except (AttributeError, OSError):
            pass
    root = tk.Tk()
    root.withdraw()  # (shown at the end, or not at all)
    icon = Path(__file__).resolve().with_name("helfer.ico")
    tray = None
    if WINDOWS:
        tray = Tray(icon)
        try:
            root.iconbitmap(default=str(icon))
        except tk.TclError:
            pass
    root.title("Darkroom-Helfer")
    root.resizable(False, False)
    bg, fg, dim, line = "#12161c", "#e6e9ee", "#8b93a1", "#232a34"
    root.configure(bg=bg)
    st = ttk.Style(root)
    st.theme_use("clam")
    st.configure(".", background=bg, foreground=fg, font=("Segoe UI", 10))
    st.configure("Dim.TLabel", foreground=dim)
    st.configure("Big.TLabel", font=("Segoe UI Semibold", 14))
    st.configure("TButton", background=line, foreground=fg, borderwidth=0, padding=(12, 6))
    st.map("TButton", background=[("active", "#2d3643")])
    st.configure("Go.TButton", background="#3d7bfd")
    st.map("Go.TButton", background=[("active", "#5b90ff")])
    st.map("TCheckbutton", background=[("active", bg)])
    f = ttk.Frame(root, padding=18)
    f.grid()
    dot = tk.Canvas(f, width=14, height=14, bg=bg, highlightthickness=0)
    ball = dot.create_oval(2, 2, 12, 12, fill=dim, outline="")
    dot.grid(row=0, column=0, padx=(0, 8))
    big = ttk.Label(f, style="Big.TLabel")
    big.grid(row=0, column=1, columnspan=2, sticky="w")
    sub = ttk.Label(f, style="Dim.TLabel", wraplength=400)
    sub.grid(row=1, column=1, columnspan=2, sticky="w", pady=(0, 12))
    ttk.Label(f, text="In Darkroom eintragen: Einstellungen → KI → Rechen-Helfer").grid(row=2, column=0, columnspan=3, sticky="w", pady=(0, 6))

    def copy(text, b):
        root.clipboard_clear()
        root.clipboard_append(text)
        b.configure(text="Kopiert")
        root.after(1500, lambda: b.configure(text="Kopieren"))

    ips = addresses()
    rows = [("Adresse", f"{ips[0] if ips else socket.gethostname()}:{hp.port}"), ("Schlüssel", hp.key)]
    for r, (name, val) in enumerate(rows, 3):
        ttk.Label(f, text=name, style="Dim.TLabel").grid(row=r, column=0, columnspan=2, sticky="w", padx=(0, 10))
        e = tk.Entry(f, width=30, font=("Consolas", 11), bg=line, fg=fg, readonlybackground=line, relief="flat", bd=6)
        e.insert(0, val)
        e.configure(state="readonly")
        e.grid(row=r, column=1, sticky="w", padx=(80, 8), pady=3)
        b = ttk.Button(f, text="Kopieren", width=10)
        b.configure(command=lambda v=val, b=b: copy(v, b))
        b.grid(row=r, column=2, sticky="e")
    if len(ips) > 1:
        ttk.Label(f, text="Weitere Adressen dieses PCs: " + ", ".join(ips[1:4]), style="Dim.TLabel").grid(row=5, column=0, columnspan=3, sticky="w")

    def pause():
        hp.paused = not hp.paused
        tick(False)

    btn = ttk.Button(f, command=pause, style="Go.TButton")
    btn.grid(row=6, column=0, columnspan=2, sticky="ew", pady=(14, 8), padx=(0, 8))
    ttk.Button(f, text="Beenden", width=10, command=root.destroy).grid(row=6, column=2, sticky="e", pady=(14, 8))
    if WINDOWS:
        auto = tk.BooleanVar(value=autostart())
        small = tk.BooleanVar(value=hp.minimized or autostart_minimized())

        def options():
            hp.minimized = small.get()
            hp.save()
            auto.set(autostart(auto.get()))

        ttk.Checkbutton(f, text="Mit Windows starten", variable=auto, command=options).grid(row=7, column=0, columnspan=3, sticky="w")
        ttk.Checkbutton(f, text="Minimiert starten (nur Symbol neben der Uhr)", variable=small, command=options).grid(row=8, column=0, columnspan=3, sticky="w")
    ttk.Label(f, text="Das Fenster schließen beendet den Helfer nicht: Er arbeitet " + ("über das Symbol neben der Uhr" if WINDOWS else "minimiert") + " weiter.", style="Dim.TLabel", wraplength=440).grid(row=9, column=0, columnspan=3, sticky="w", pady=(8, 0))

    def hide():
        if not (tray and tray.ok):
            root.iconify()  # (no icon near the clock: into the taskbar)
            return
        root.withdraw()
        if not hp.told:
            hp.told = True
            hp.save()
            tray.say("Läuft hier weiter. Klicken öffnet das Fenster, Rechtsklick zum Beenden.")

    def show():
        root.deiconify()
        root.lift()
        root.focus_force()

    def chosen():
        while not tray.events.empty():
            c = tray.events.get()
            if c == QUIT:
                root.destroy()
                return
            show() if c == OPEN else pause()
        root.after(150, chosen)

    root.protocol("WM_DELETE_WINDOW", hide)

    def tick(again=True):
        now = time.monotonic()
        if hp.paused:
            t, c, s = "Pausiert", "#e0a83a", "Die Grafikkarte ist frei. Darkroom rechnet solange auf dem Server."
        elif not hp.gpu and not hp.cpu:
            t, c, s = "Keine Grafikkarte", "#e05555", "Keine NVIDIA-Grafikkarte gefunden. Ist der Treiber installiert?"
        elif hp.running or now - hp.last < 1.5 and hp.last:
            t, c, s = "Rechnet für Darkroom", "#3d9bfd", hp.gpu or "Prozessor"
        else:
            t, c, s = "Bereit", "#3fb950", (hp.gpu or "Prozessor") + ("" if hp.seen else " · Darkroom hat sich noch nicht gemeldet")
        if hp.error and not hp.paused:
            c, s = "#e05555", "Fehler: " + hp.error
        dot.itemconfigure(ball, fill=c)
        big.configure(text=t)
        sub.configure(text=s)
        btn.configure(text="Weitermachen" if hp.paused else "Pausieren (z. B. zum Spielen)")
        if tray:
            tray.show(f"Darkroom-Helfer: {t}", hp.paused)
        if again:
            root.after(500, tick)

    tick()
    if tray:
        chosen()
    if not minimized:
        root.deiconify()
    elif tray:  # signed in just now: the taskbar may take a while; without an icon the window must be reachable
        root.after(20000, lambda: tray.ok or root.state() != "withdrawn" or root.iconify())
    else:
        root.iconify()
    if shot:  # (test: a picture of the window)
        def snap():
            from PIL import ImageGrab

            root.lift()
            root.update()
            x, y = root.winfo_rootx(), root.winfo_rooty()
            ImageGrab.grab((x, y, x + root.winfo_width(), y + root.winfo_height())).save(shot)
            root.destroy()

        root.after(1500, snap)
    try:
        root.mainloop()
    finally:
        if tray:
            tray.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--compute", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--gpu", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--console", action="store_true")
    ap.add_argument("--min", action="store_true")
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--port", type=int)
    ap.add_argument("--key")
    ap.add_argument("--data", type=Path)
    ap.add_argument("--shot")
    a = ap.parse_args()
    if a.compute:
        return compute(a.gpu, a.cpu)
    d = a.data or data_dir()
    d.mkdir(parents=True, exist_ok=True)
    if a.console:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    else:  # (pythonw has no output)
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", filename=str(d / "helfer.log"), filemode="w", encoding="utf-8")
    hp = Helper(d, a.key, a.port, a.cpu)
    try:
        srv = server(hp)
    except OSError as e:
        text = f"Der Helfer läuft schon, oder ein anderes Programm belegt den Anschluss {hp.port}."
        log.error("%s (%s)", text, e)
        if not a.console and not a.min and tell_running(OPEN):
            sys.exit(0)  # its window comes up
        if not a.console and WINDOWS and not a.min:
            ctypes.windll.user32.MessageBoxW(0, text, "Darkroom-Helfer", 0x40)
        sys.exit(1)
    log.info("ready on port %d, graphics card: %s", hp.port, hp.gpu)
    if a.console:
        if not a.key:
            print(f"Adresse: {(addresses() or ['?'])[0]}:{hp.port}\nSchlüssel: {hp.key}", flush=True)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
        return
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    window(hp, (a.min or hp.minimized) and not a.shot, a.shot)


if __name__ == "__main__":
    main()
