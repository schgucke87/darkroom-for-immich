"""Where the AI models run: graphics card (CUDA) or processor - chosen per task
in the settings, with an optional fallback to the processor when the graphics
card fails (out of memory, driver error).

Tasks: "denoise" (SCUNet), "depth" (Depth Anything: lens blur and the sky
mask), "retouch" (LaMa removal, ISNet subject mask).  The settings are kept in
DATA/ai_settings.json; the environment variable DENOISE_DEVICE=cpu still
works as the default for the denoise task.
"""
from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

log = logging.getLogger("darkroom.accel")

TASKS = {
    "denoise": "KI-Entrauschen",
    "depth": "Tiefe (Unschärfe, Himmel)",
    "retouch": "Entfernen, Motiv",
}
DEVICES = ("auto", "gpu", "cpu")
CUDA = "CUDAExecutionProvider"

_path: Path | None = None
_settings: dict | None = None
_status: dict[str, dict] = {}
_hooks: list = []
_lock = threading.Lock()
_gen = 0
_preloaded = False


def configure(data_dir: Path):
    global _path, _settings
    _path = Path(data_dir) / "ai_settings.json"
    _settings = None


def _ort():
    try:
        import onnxruntime as ort

        return ort
    except Exception:
        return None


def gpu_available() -> bool:
    ort = _ort()
    try:
        return bool(ort) and CUDA in ort.get_available_providers()
    except Exception:
        return False


def _defaults() -> dict:
    d = {t: {"device": "auto", "fallback": True} for t in TASKS}
    if os.environ.get("DENOISE_DEVICE", "auto").lower() == "cpu":
        d["denoise"]["device"] = "cpu"
    return d


def get() -> dict:
    global _settings
    with _lock:
        if _settings is None:
            s = _defaults()
            if _path and _path.exists():
                try:
                    for t, v in json.loads(_path.read_text()).items():
                        if t in s and isinstance(v, dict):
                            if v.get("device") in DEVICES:
                                s[t]["device"] = v["device"]
                            if isinstance(v.get("fallback"), bool):
                                s[t]["fallback"] = v["fallback"]
                except Exception as e:
                    log.warning("ai settings unreadable: %s", e)
            _settings = s
        return json.loads(json.dumps(_settings))


def put(new: dict) -> dict:
    """change settings (only the given tasks / fields); sessions are rebuilt"""
    global _settings, _gen
    cur = get()
    changed = set()
    for t, v in (new or {}).items():
        if t not in TASKS or not isinstance(v, dict):
            continue
        if v.get("device") in DEVICES and v["device"] != cur[t]["device"]:
            cur[t]["device"] = v["device"]
            changed.add(t)
        if isinstance(v.get("fallback"), bool) and v["fallback"] != cur[t]["fallback"]:
            cur[t]["fallback"] = v["fallback"]
            changed.add(t)
    with _lock:
        _settings = cur
        if _path:
            tmp = _path.with_suffix(".tmp")
            tmp.write_text(json.dumps(cur))
            tmp.replace(_path)
        if changed:
            _gen += 1
            for t in changed:
                _status.pop(t, None)
    for t in changed:
        for fn in list(_hooks):
            try:
                fn(t)
            except Exception:
                log.exception("reset hook")
    return cur


def on_change(fn):
    """fn(task) is called when the settings of a task change (drop sessions)"""
    _hooks.append(fn)
    return fn


def want_gpu(task: str) -> bool:
    return get()[task]["device"] in ("auto", "gpu") and gpu_available()


def fallback(task: str) -> bool:
    return get()[task]["fallback"]


def report(task: str, device: str, error: str | None = None, fell_back: bool = False):
    st = {"device": device}
    if error:
        st["error"] = error[:300]
    if fell_back:
        st["fellBack"] = True
    _status[task] = st


def status() -> dict:
    return {t: dict(_status.get(t) or {}) for t in TASKS}


def public() -> dict:
    s = get()
    return {
        "gpu": gpu_available(),
        "variant": os.environ.get("DARKROOM_VARIANT", ""),
        "tasks": [{"id": t, "label": lbl, **s[t], "status": status()[t]} for t, lbl in TASKS.items()],
    }


def threads() -> int:
    return int(os.environ.get("DENOISE_THREADS") or os.cpu_count() or 4)


def providers(gpu: bool, mem_mb: float):
    if not gpu:
        return ["CPUExecutionProvider"]
    mem = int(float(mem_mb) * 1024 * 1024)
    return [(CUDA, {"gpu_mem_limit": mem, "arena_extend_strategy": "kSameAsRequested",
                    "cudnn_conv_algo_search": "HEURISTIC"}), "CPUExecutionProvider"]


def preload():
    global _preloaded
    ort = _ort()
    if not _preloaded and ort is not None and hasattr(ort, "preload_dlls"):
        _preloaded = True
        try:
            ort.preload_dlls()  # CUDA/cuDNN from the nvidia-* wheels
        except Exception as e:
            log.info("preload_dlls: %s", e)


def on_gpu(sess) -> bool:
    try:
        return CUDA in sess.get_providers()
    except Exception:
        return False


class Model:
    """an ONNX model of a task: session on the chosen device, CPU fallback"""

    def __init__(self, task: str, path, mem_env: str = "AI_GPU_MB", mem_default: float = 1000):
        self.task, self._path = task, path
        self.mem_env, self.mem_default = mem_env, mem_default
        self._s = None
        self._gen = -1
        self._lock = threading.Lock()
        on_change(lambda t: self.reset() if t == self.task else None)

    @property
    def path(self) -> Path:
        return Path(self._path() if callable(self._path) else self._path)

    def reset(self):
        with self._lock:
            self._s = None

    def _build(self, gpu: bool):
        ort = _ort()
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.intra_op_num_threads = threads()
        so.log_severity_level = 3
        if gpu:
            preload()
        mem = os.environ.get(self.mem_env) or os.environ.get("DENOISE_GPU_MB") or self.mem_default
        return ort.InferenceSession(str(self.path), sess_options=so, providers=providers(gpu, mem))

    def session(self):
        with self._lock:
            if self._s is not None and self._gen == _gen:
                return self._s
            if _ort() is None:
                raise RuntimeError("onnxruntime ist nicht installiert.")
            if not self.path.exists():
                raise RuntimeError(f"Modell fehlt: {self.path.name}")
            dev = get()[self.task]["device"]
            gpu = dev != "cpu" and gpu_available()
            if dev == "gpu" and not gpu:
                if not fallback(self.task):
                    raise RuntimeError("Keine Grafikkarte verfügbar (CUDA). Für NVIDIA das Image :latest-cuda verwenden "
                                       "oder in den Einstellungen den Prozessor wählen.")
                report(self.task, "cpu", "Keine Grafikkarte verfügbar", True)
            err = None
            try:
                s = self._build(gpu)
            except Exception as e:
                if not gpu:
                    raise
                if not fallback(self.task):
                    raise RuntimeError(f"Grafikkarte: {e}") from e
                log.warning("%s: CUDA session failed (%s) - using the CPU", self.task, e)
                err = str(e)
                s = self._build(False)
            used = "gpu" if on_gpu(s) else "cpu"
            if gpu and used == "cpu" and err is None:
                err = "CUDA nicht nutzbar"
            if not (dev == "gpu" and not gpu):
                report(self.task, used, err, fell_back=bool(gpu and used == "cpu"))
            log.info("%s session (%s): %s", self.task, self.path.name, s.get_providers())
            self._s, self._gen = s, _gen
            return s

    def run(self, outputs, feed: dict):
        """sess.run; a graphics card error mid-run continues on the CPU (if allowed)"""
        s = self.session()
        try:
            return s.run(outputs, feed)
        except Exception as e:
            if not on_gpu(s):
                raise
            if not fallback(self.task):
                raise RuntimeError(f"Grafikkarte: {e}") from e
            log.warning("%s: GPU failed (%s) - continuing on the CPU", self.task, e)
            with self._lock:
                self._s = self._build(False)
                self._gen = _gen
            report(self.task, "cpu", str(e), True)
            return self._s.run(outputs, feed)
