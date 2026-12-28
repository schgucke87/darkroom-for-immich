"""Where the AI models run: graphics card (CUDA) or processor - chosen per task
in the settings, with an optional fallback to the processor when the graphics
card fails (out of memory, driver error).

Tasks: "denoise" (SCUNet), "depth" (Depth Anything: lens blur and the sky
mask), "retouch" (LaMa removal, ISNet subject mask).  The settings are kept in
DATA/ai_settings.json; the environment variable DENOISE_DEVICE=cpu still
works as the default for the denoise task.

Graphics memory: every run frees its working memory again (arena
shrinkage), models that were not used for a while (setting "gpuKeep") are
dropped from the card, and when a model does not fit, the idle ones are
dropped first and it is tried again, then after a few pauses, before falling
back to the CPU.
"""
from __future__ import annotations

import contextlib
import gc
import json
import logging
import os
import threading
import time
import weakref
from pathlib import Path

from . import helper as HP

log = logging.getLogger("darkroom.accel")

TASKS = {
    "denoise": "KI-Entrauschen",
    "depth": "Tiefe (Unschärfe, Himmel)",
    "retouch": "Entfernen, Motiv",
}
DEVICES = ("auto", "gpu", "cpu")
CUDA = "CUDAExecutionProvider"
KEEP_CHOICES = (15, 60, 300, 0)  # seconds a model stays on the graphics card unused; 0 = until restart
KEEP_DEFAULT = 60

_path: Path | None = None
_settings: dict | None = None
_status: dict[str, dict] = {}
_hooks: list = []
_lock = threading.Lock()
_gen = 0
_preloaded = False
_keep: int | None = None
_models: "weakref.WeakSet[Model]" = weakref.WeakSet()
_reaper: threading.Thread | None = None


def configure(data_dir: Path):
    global _path, _settings, _keep
    _path = Path(data_dir) / "ai_settings.json"
    _settings = None
    _keep = None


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
                        if t == "gpuKeep" and v in KEEP_CHOICES:
                            _set_keep(v)
                        if t in s and isinstance(v, dict):
                            if v.get("device") in DEVICES:
                                s[t]["device"] = v["device"]
                            if isinstance(v.get("fallback"), bool):
                                s[t]["fallback"] = v["fallback"]
                except Exception as e:
                    log.warning("ai settings unreadable: %s", e)
            _settings = s
        return json.loads(json.dumps(_settings))


def _set_keep(v: int):
    global _keep
    _keep = v


def keep() -> int:
    """seconds an unused model stays on the graphics card (0 = keep)"""
    get()
    if _keep is None:
        try:
            v = int(os.environ.get("AI_GPU_KEEP", KEEP_DEFAULT))
        except ValueError:
            v = KEEP_DEFAULT
        return v if v in KEEP_CHOICES else KEEP_DEFAULT
    return _keep


def put(new: dict, gpu_keep: int | None = None) -> dict:
    """change settings (only the given tasks / fields); sessions are rebuilt"""
    global _settings, _gen
    cur = get()
    if gpu_keep is not None:
        if gpu_keep not in KEEP_CHOICES:
            raise ValueError("gpuKeep")
        _set_keep(gpu_keep)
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
            tmp.write_text(json.dumps({**cur, **({"gpuKeep": _keep} if _keep is not None else {})}))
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
        "gpuKeep": keep(), "gpuKeepChoices": list(KEEP_CHOICES),
        "onGpu": on_gpu_now(),
    }


def on_gpu_now() -> list[str]:
    """labels of the tasks that have a model on the graphics card right now"""
    return sorted({TASKS[m.task] for m in list(_models) if m.loaded_on_gpu()})


def release_all(busy_too: bool = False) -> int:
    """drop the models from the graphics card (not while they run); returns how many"""
    n = sum(1 for m in list(_models) if m.release(only_gpu=True, busy_too=busy_too))
    if n:
        gc.collect()
    return n


def _reap_loop():
    while True:
        time.sleep(5)
        k = keep()
        if not k:
            continue
        now = time.monotonic()
        n = 0
        for m in list(_models):
            if m.loaded_on_gpu() and now - m.last_used > k:
                n += bool(m.release(only_gpu=True))
        if n:
            gc.collect()
            log.info("released %d idle model(s) from the graphics card", n)


def _start_reaper():
    global _reaper
    if _reaper is None:
        _reaper = threading.Thread(target=_reap_loop, name="gpu-reaper", daemon=True)
        _reaper.start()


def _oom(e: Exception) -> bool:
    t = str(e).lower()
    return "out of memory" in t or "cudaerrormemoryallocation" in t or "failed to allocate" in t or "bfc_arena" in t


# graphics memory full although Darkroom's idle models have left the card: another program (Immich's
# machine learning) or a second model needs it just now - seconds to wait before each new try
WAITS = (3, 7)
WAITS_NO_FALLBACK = (3, 7, 15, 30, 60)  # the photo would fail otherwise


_no_shrink: set[bool] = set()


def run_options(gpu: bool, shrink: bool = True):
    """after each run the working memory goes back (models keep only their weights)"""
    ort = _ort()
    ro = ort.RunOptions()
    if not shrink or gpu in _no_shrink:
        return ro
    try:
        ro.add_run_config_entry("memory.enable_memory_arena_shrinkage", "cpu:0;gpu:0" if gpu else "cpu:0")
    except Exception:
        pass
    return ro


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
        self._shape = (None, [])
        self._lock = threading.RLock()
        self._busy = 0
        self.last_used = time.monotonic()
        on_change(lambda t: self.reset() if t == self.task else None)
        _models.add(self)
        _start_reaper()

    @property
    def path(self) -> Path:
        return Path(self._path() if callable(self._path) else self._path)

    def reset(self):
        with self._lock:
            self._s = None

    def loaded_on_gpu(self) -> bool:
        s = self._s
        return s is not None and on_gpu(s)

    def release(self, only_gpu: bool = False, busy_too: bool = False) -> bool:
        """drop the session (frees its graphics memory); not while it runs or is
        being set up (no waiting: two models making room for each other must not block)"""
        if not self._lock.acquire(blocking=False):
            return False
        try:
            if self._s is None or (self._busy and not busy_too) or (only_gpu and not on_gpu(self._s)):
                return False
            self._s = None
            log.info("%s (%s): released", self.task, self.path.name)
            return True
        finally:
            self._lock.release()

    @contextlib.contextmanager
    def busy(self):
        """mark the model as in use (it is not dropped from the card meanwhile)"""
        with self._lock:
            self._busy += 1
        try:
            yield
        finally:
            with self._lock:
                self._busy -= 1
                self.last_used = time.monotonic()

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

    def _make_room(self) -> int:
        """drop the other models from the card (idle ones only)"""
        n = sum(1 for m in list(_models) if m is not self and m.release(only_gpu=True))
        if n:
            gc.collect()
            log.info("%s: released %d other model(s) from the graphics card", self.task, n)
        return n

    def _again(self, fn):
        """fn(); graphics memory full: the idle models leave the card and it is tried again,
        then a few times more after a pause"""
        waits = iter(WAITS if fallback(self.task) else WAITS_NO_FALLBACK)
        while True:
            try:
                return fn()
            except Exception as e:
                if not _oom(e):
                    raise
                if not self._make_room():
                    w = next(waits, None)
                    if w is None:
                        raise
                    log.info("%s: graphics memory full, next try in %d s", self.task, w)
                    time.sleep(w)

    def session(self):
        with self._lock:
            self.last_used = time.monotonic()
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
                s = self._again(lambda: self._build(gpu)) if gpu else self._build(False)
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

    def to_cpu(self, err: Exception):
        """the graphics card failed while running: continue on the processor (if allowed)"""
        if not fallback(self.task):
            raise RuntimeError(f"Grafikkarte: {err}") from err
        log.warning("%s: GPU failed (%s) - continuing on the CPU", self.task, err)
        with self._lock:
            self._s = self._build(False)
            self._gen = _gen
        report(self.task, "cpu", str(err), True)
        return self._s

    @staticmethod
    def _run(s, outputs, feed, gpu: bool, shrink: bool):
        try:
            return s.run(outputs, feed, run_options(gpu, shrink))
        except Exception as e:
            if "arena shrink" not in str(e):
                raise
            # this build has no arena to shrink on that device: run without from now on
            log.info("arena shrinkage not available (%s): %s", "gpu" if gpu else "cpu", e)
            _no_shrink.add(gpu)
            return s.run(outputs, feed, run_options(gpu, False))

    def run_on(self, s, outputs, feed: dict, shrink: bool = True):
        """run on session s (from session()); returns (result, session actually used).
        Out of graphics memory: see _again; a further error continues on the CPU (if allowed)."""
        with self.busy():
            gpu = on_gpu(s)
            if not gpu:
                return self._run(s, outputs, feed, False, shrink), s
            try:
                return self._again(lambda: self._run(s, outputs, feed, True, shrink)), s
            except Exception as e:
                s = self.to_cpu(e)
                return self._run(s, outputs, feed, False, shrink), s

    def input_shape(self) -> list:
        """shape of the first input, without taking the network onto the graphics card"""
        k = (str(self.path), self.path.stat().st_mtime_ns)
        if self._shape[0] != k:
            s = self._s
            if s is None:
                ort = _ort()
                so = ort.SessionOptions()
                so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
                so.log_severity_level = 3
                s = ort.InferenceSession(str(self.path), sess_options=so, providers=["CPUExecutionProvider"])
            self._shape = (k, list(s.get_inputs()[0].shape))
        return self._shape[1]

    def infer(self, job: str, *xs):
        """the network's first output for these inputs: on the helper in the network if the
        settings give it this job (helper.TASKS) and it is there, else here"""
        if _ort() is not None and self.path.exists() and (y := HP.call(job, self.path, list(xs))) is not None:
            report(self.task, "helper")
            return y
        s = self.session()
        if status()[self.task].get("device") == "helper":
            report(self.task, "gpu" if on_gpu(s) else "cpu")
        return self.run([s.get_outputs()[0].name], {i.name: x for i, x in zip(s.get_inputs(), xs)})[0]

    def run(self, outputs, feed: dict):
        """sess.run; a graphics card error mid-run continues on the CPU (if allowed)"""
        return self.run_on(self.session(), outputs, feed)[0]
