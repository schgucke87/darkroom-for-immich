"""Darkroom-Helfer: lends this computer's graphics card to Darkroom for Immich (another machine in
the home network).  It only runs the neural networks: Darkroom sends the network (once, checked by its
SHA-256) and small tiles of numbers, and gets numbers back.  No photos are stored, no access to Immich.

  python helper.py             window (address, key, pause)
  python helper.py --console   without a window
      --port N  --key K  --data DIR  --cpu (allow the processor, for tests)

Protocol (HTTP, every request with "Authorization: Bearer <key>"):
  GET  /status            what runs here
  PUT  /model/<sha256>    an ONNX file
  POST /run/<sha256>      X-Tensor: {"shape": [...], "dtype": "unit16" | "float32", "batch": n}, body: the raw
                          numbers for the network's only input; the answer has the same form.
                          unit16: 0..1 stored as 16 bit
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
import re
import secrets
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = 1
PORT = 8790
IDLE = 300  # seconds after which an unused network leaves the graphics card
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
        if not key and self.key != cfg.get("key"):
            self.save()
        self.gpu = gpu_name()
        self.paused = False
        self.running = 0  # requests being worked on
        self.tiles = 0
        self.last = 0.0  # last work
        self.seen = 0.0  # last contact with Darkroom
        self.error = ""
        self._sessions: dict[str, object] = {}
        self._lock = threading.Lock()  # one computation at a time
        self._count = threading.Lock()
        threading.Thread(target=self._reaper, daemon=True).start()

    def save(self):
        tmp = self.cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"key": self.key, "port": self.port}))
        try:
            tmp.chmod(0o600)
        except OSError:
            pass
        tmp.replace(self.cfg_path)

    def _reaper(self):
        while True:
            time.sleep(5)
            if self._sessions and (time.monotonic() - self.last > IDLE or (self.paused and not self.running)):
                self.unload()

    def unload(self):
        with self._lock:
            self._sessions.clear()
        import gc

        gc.collect()

    def model_path(self, sha: str) -> Path:
        return self.data / "models" / f"{sha}.onnx"

    def usable(self):
        if self.paused:
            raise Refused(503, "paused", "Der Helfer ist pausiert")
        if not self.gpu and not self.cpu:
            raise Refused(503, "nogpu", "Keine NVIDIA-Grafikkarte gefunden (Treiber installiert?)")

    def _session(self, sha: str):
        if s := self._sessions.get(sha):
            return s
        p = self.model_path(sha)
        if not p.exists():
            raise Refused(404, "nomodel", "Das Modell fehlt noch")
        import onnxruntime as ort

        if self.gpu and hasattr(ort, "preload_dlls"):
            ort.preload_dlls()  # CUDA / cuDNN from the nvidia-* packages
        so = ort.SessionOptions()
        so.log_severity_level = 3
        t0 = time.monotonic()
        prov = [(CUDA, {"arena_extend_strategy": "kSameAsRequested", "cudnn_conv_algo_search": "HEURISTIC"})] if self.gpu else []
        s = ort.InferenceSession(str(p), sess_options=so, providers=[*prov, "CPUExecutionProvider"])
        if CUDA not in s.get_providers() and not self.cpu:
            raise Refused(503, "nogpu", "Die Grafikkarte ließ sich nicht starten (NVIDIA-Treiber aktualisieren)")
        log.info("network %s loaded in %.1fs (%s)", sha[:8], time.monotonic() - t0, s.get_providers()[0])
        self._sessions[sha] = s
        return s

    def run(self, sha: str, x, batch: int):
        """x (N, …) through the network, `batch` at a time"""
        import numpy as np

        with self._count:
            self.running += 1
        try:
            if WINDOWS:
                ctypes.windll.kernel32.SetThreadExecutionState(1)  # work in progress: not the moment to go to sleep
            with self._lock:
                self.usable()
                s = self._session(sha)
                name = s.get_inputs()[0].name
                while True:
                    try:
                        out = [s.run(None, {name: x[i:i + batch]})[0] for i in range(0, len(x), batch)]
                        break
                    except Exception as e:
                        t = str(e).lower()
                        if batch > 1 and ("memory" in t or "allocate" in t or "dimension" in t):
                            batch = 1  # the card is full (a game?) or the network takes one at a time
                            continue
                        raise
            self.tiles += len(x)
            self.error = ""
            return np.concatenate(out)
        except Refused as e:
            self.error = "" if e.code in ("paused", "nomodel") else str(e)
            raise
        except Exception as e:
            self.error = str(e)[:200]
            raise
        finally:
            self.last = time.monotonic()
            with self._count:
                self.running -= 1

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
                    shape, unit = [int(v) for v in t["shape"]], t["dtype"] == "unit16"
                    batch = max(1, min(64, int(t.get("batch") or 1)))
                    if t["dtype"] not in ("unit16", "float32") or min(shape) < 1 or math.prod(shape) * (2 if unit else 4) != n:
                        raise ValueError
                except (ValueError, KeyError, TypeError):
                    raise Refused(400, "tensor", "X-Tensor passt nicht zu den Daten") from None
                hp.usable()
                data = self.rfile.read(n)
                if len(data) != n:
                    raise ConnectionError("cut off")
                self.read = True
                x = np.frombuffer(data, "<u2" if unit else "<f4").reshape(shape)
                if unit:
                    x = x.astype(np.float32) / np.float32(65535)
                y = hp.run(m[1], x, batch)
                y = np.rint(np.clip(np.nan_to_num(y), 0, 1) * 65535).astype("<u2") if unit else y.astype("<f4")
                self._send(200, y.tobytes(), "application/octet-stream", {"X-Tensor": json.dumps({"shape": list(y.shape), "dtype": t["dtype"]})})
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
            winreg.SetValueEx(k, "DarkroomHelfer", 0, winreg.REG_SZ, f'"{exe}" -I "{Path(__file__).resolve()}" --min')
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


def window(hp: Helper, minimized: bool = False, shot: str | None = None):
    import tkinter as tk
    from tkinter import ttk

    if WINDOWS:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)  # sharp on high-resolution screens
        except (AttributeError, OSError):
            pass
    root = tk.Tk()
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
    btn.grid(row=6, column=0, columnspan=3, sticky="ew", pady=(14, 8))
    if WINDOWS:
        auto = tk.BooleanVar(value=autostart())
        ttk.Checkbutton(f, text="Mit Windows starten (minimiert)", variable=auto, command=lambda: auto.set(autostart(auto.get()))).grid(row=7, column=0, columnspan=3, sticky="w")
    ttk.Label(f, text="Das Fenster schließen beendet den Helfer; Darkroom rechnet dann auf dem Server weiter.", style="Dim.TLabel", wraplength=440).grid(row=8, column=0, columnspan=3, sticky="w", pady=(8, 0))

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
        if again:
            root.after(500, tick)

    tick()
    if minimized:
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
    root.mainloop()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--console", action="store_true")
    ap.add_argument("--min", action="store_true")
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--port", type=int)
    ap.add_argument("--key")
    ap.add_argument("--data", type=Path)
    ap.add_argument("--shot")
    a = ap.parse_args()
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
    window(hp, a.min, a.shot)


if __name__ == "__main__":
    main()
