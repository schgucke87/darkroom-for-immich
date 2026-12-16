"""Graphics memory: idle models leave the card (setting gpuKeep), a model that
does not fit makes room by dropping the idle ones, busy models stay, the
setting is stored.  Uses fake CUDA sessions (no graphics card needed).
Usage: DATA_DIR=<empty dir> DENOISE_MODEL=<scunet onnx> python tests/gpu_memory.py"""
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import accel as AC  # noqa: E402
from app import denoise as DN  # noqa: E402

ok = True


def check(c, m):
    global ok
    print(("PASS " if c else "FAIL ") + m)
    ok &= bool(c)


class FakeGpu:
    def __init__(self, real=None, fail=0):
        self.real, self.fail, self.calls = real, fail, []

    def get_providers(self):
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]

    def get_inputs(self):
        return self.real.get_inputs()

    def run(self, out, feed, ro=None):
        self.calls.append(ro)
        if self.fail:
            self.fail -= 1
            raise RuntimeError("CUDA failure 2: out of memory (simulated)")
        return self.real.run(out, feed)


AC.configure(os.environ["DATA_DIR"])
check(AC.keep() == AC.KEEP_DEFAULT, f"default: models leave the card after {AC.KEEP_DEFAULT} s unused")
cpu = DN.session()
inp = {cpu.get_inputs()[0].name: np.random.default_rng(2).random((1, 3, 256, 256), dtype=np.float32)}
ref = cpu.run(None, inp)[0]

a = AC.Model("depth", DN.MODEL)
b = AC.Model("retouch", DN.MODEL)
for m in (a, b):
    m._s, m._gen = FakeGpu(cpu), AC._gen
check(set(AC.on_gpu_now()) == {AC.TASKS["depth"], AC.TASKS["retouch"]}, f"both on the card: {AC.on_gpu_now()}")
# out of memory while running a: b (idle) leaves the card, a runs again on the card
a._s.fail = 1
r = a.run(None, inp)[0]
check(np.abs(r - ref).max() < 1e-5 and AC.on_gpu(a._s) and b._s is None, "out of memory: the idle model made room, the run stayed on the card")
check(AC.status()["depth"].get("fellBack") is not True, "no CPU fallback needed")
# the working memory is given back after a run (arena shrinkage)
ro = a._s.calls[-1]
check(ro is not None and ro.get_run_config_entry("memory.enable_memory_arena_shrinkage") == "cpu:0;gpu:0",
      "runs with arena shrinkage on card and processor")
# the CPU runs shrink their arena too
r2, _ = a.run_on(cpu, None, inp)
check(np.abs(r2[0] - ref).max() < 1e-5 and False not in AC._no_shrink, "CPU run with arena shrinkage works")
# a busy model is not dropped
b._s, b._gen = FakeGpu(cpu), AC._gen
with b.busy():
    check(AC.release_all() == 1 and b._s is not None and a._s is None, "release: idle model dropped, running one kept")
check(AC.release_all() == 1 and b._s is None and AC.on_gpu_now() == [], "release after the run")
# a model on the CPU is not touched by the release
a._s = cpu
check(AC.release_all() == 0 and a._s is cpu, "CPU sessions stay")
# idle timer
AC.put({}, gpu_keep=15)
a._s, a._gen = FakeGpu(cpu), AC._gen
a.last_used = time.monotonic() - 30
time.sleep(6)
check(a._s is None, "unused for longer than the setting: dropped by the timer")
b._s, b._gen = FakeGpu(cpu), AC._gen
b.last_used = time.monotonic()
time.sleep(6)
check(b._s is not None, "recently used: still on the card")
AC.put({}, gpu_keep=0)
b.last_used = time.monotonic() - 10000
time.sleep(6)
check(b._s is not None, "setting 'keep': never dropped")
try:
    AC.put({}, gpu_keep=7)
    check(False, "invalid keep refused")
except ValueError:
    check(True, "invalid keep refused")
# stored
AC.configure(os.environ["DATA_DIR"])
check(AC.keep() == 0 and AC.public()["gpuKeep"] == 0, "setting stored in ai_settings.json")
AC.put({}, gpu_keep=AC.KEEP_DEFAULT)
# a model that will not even build on the card after making room falls back to the CPU
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
