"""Graphics card load and memory for the meter in the top bar, read through
NVML (libnvidia-ml, the library nvidia-smi uses; the NVIDIA container runtime
mounts it).  No extra package: ctypes.  Without a card or library: None."""
from __future__ import annotations

import ctypes
import logging
import os
import threading
import time

log = logging.getLogger("darkroom.gpuinfo")

_lib = None
_handle = None
_name = ""
_failed_at = 0.0
_lock = threading.Lock()


class _Mem(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]


class _Util(ctypes.Structure):
    _fields_ = [("gpu", ctypes.c_uint), ("memory", ctypes.c_uint)]


def _open() -> bool:
    global _lib, _handle, _name, _failed_at
    if _handle is not None:
        return True
    if _failed_at and time.monotonic() - _failed_at < 60:
        return False
    try:
        lib = ctypes.CDLL(os.environ.get("NVML_LIBRARY") or "libnvidia-ml.so.1")
        if lib.nvmlInit_v2() != 0:
            raise OSError("nvmlInit failed")
        n = ctypes.c_uint(0)
        if lib.nvmlDeviceGetCount_v2(ctypes.byref(n)) != 0 or n.value < 1:
            raise OSError("no device")
        h = ctypes.c_void_p()
        if lib.nvmlDeviceGetHandleByIndex_v2(0, ctypes.byref(h)) != 0:
            raise OSError("no handle")
        buf = ctypes.create_string_buffer(96)
        name = buf.value.decode(errors="replace") if lib.nvmlDeviceGetName(h, buf, 96) == 0 else ""
        _lib, _handle, _name = lib, h, name
        log.info("NVML: %s", name or "graphics card")
        return True
    except Exception as e:
        if not _failed_at:
            log.info("no graphics card information (NVML): %s", e)
        _failed_at = time.monotonic()
        return False


def read() -> dict | None:
    """{name, util (%), memUsedMb, memTotalMb} of the first visible card, or None"""
    global _handle
    with _lock:
        if not _open():
            return None
        m, u = _Mem(), _Util()
        if _lib.nvmlDeviceGetMemoryInfo(_handle, ctypes.byref(m)) != 0:
            _handle = None
            return None
        util = u.gpu if _lib.nvmlDeviceGetUtilizationRates(_handle, ctypes.byref(u)) == 0 else None
        return {"name": _name, "util": util, "memUsedMb": m.used // 2**20, "memTotalMb": m.total // 2**20}
