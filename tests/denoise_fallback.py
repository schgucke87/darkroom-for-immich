"""CPU fallback: a GPU session that fails mid-run (like CUDA out of memory)
must not abort the denoise; the rest runs on the CPU, the result is the same."""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import denoise as DN  # noqa: E402


class FakeGpu:
    def __init__(self, real, fail_at):
        self.real, self.n, self.fail_at = real, 0, fail_at

    def get_providers(self):
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]

    def get_inputs(self):
        return self.real.get_inputs()

    def run(self, *a, **k):
        self.n += 1
        if self.n in (self.fail_at if not isinstance(self.fail_at, int) else (self.fail_at,)):
            raise RuntimeError("CUDA failure 2: out of memory (simulated)")
        return self.real.run(*a, **k)


ok = True
rng = np.random.default_rng(1)
x = rng.random((600, 700, 3), dtype=np.float32)
cpu = DN.session()
ref = DN.run_tiles(x, cpu, batch=1)
DN.AC.WAITS = DN.AC.WAITS_NO_FALLBACK = (0.01, 0.01)
# graphics memory full for a moment: tried again on the card, no change to the CPU
fake = FakeGpu(cpu, fail_at=(3, 4))
DN._model._s = fake
d = float(np.abs(DN.run_tiles(x, fake) - ref).max())
ok &= d < 1e-5 and DN._model._s is fake and not DN.info().get("fellBack")
print("full for a moment: still on the card", DN._model._s is fake)
# ... and for good without fallback: the error is reported
real_fallback, DN.AC.fallback = DN.AC.fallback, lambda t: False
try:
    DN.run_tiles(x, FakeGpu(cpu, fail_at=range(1, 99)))
    ok = False
except RuntimeError as e:
    ok &= "Grafikkarte" in str(e)
DN.AC.fallback = real_fallback
fake = FakeGpu(cpu, fail_at=range(3, 99))
DN._model._s = fake
out = DN.run_tiles(x, fake)
d = float(np.abs(out - ref).max())
print("max diff", d)
ok &= d < 1e-5
ok &= DN.info()["device"] == "cpu" and DN.info().get("fellBack") is True
ok &= DN._model._s is not fake and "CUDAExecutionProvider" not in DN._model._s.get_providers()
print("device", DN.info()["device"], "gpuError", DN.info().get("gpuError"))
# a CPU session that fails is a real error
class Bad(FakeGpu):
    def get_providers(self):
        return ["CPUExecutionProvider"]
try:
    DN.run_tiles(x, Bad(cpu, 1))
    ok = False
except RuntimeError:
    pass
# fallback switched off in the settings: the GPU error is reported, nothing runs on the CPU
from app import accel as AC  # noqa: E402
AC.put({"denoise": {"fallback": False}})
try:
    DN.run_tiles(x, FakeGpu(cpu, range(2, 99)))
    ok = False
    print("no error without fallback")
except RuntimeError as e:
    ok &= "Grafikkarte" in str(e)
AC.put({"denoise": {"fallback": True}})
# the shared model wrapper (depth, retouch) does the same
m = AC.Model("depth", DN.MODEL)
m._s, m._gen = FakeGpu(cpu, range(1, 99)), AC._gen
inp = {cpu.get_inputs()[0].name: x[:256, :256].transpose(2, 0, 1)[None].astype(np.float32)}
r = m.run(None, inp)[0]
ok &= float(np.abs(r - cpu.run(None, inp)[0]).max()) < 1e-5 and not AC.on_gpu(m._s)
ok &= AC.status()["depth"].get("fellBack") is True and AC.status()["depth"]["device"] == "cpu"
AC.put({"depth": {"fallback": False}})
m._s, m._gen = FakeGpu(cpu, range(1, 99)), AC._gen
try:
    m.run(None, inp)
    ok = False
    print("model: no error without fallback")
except RuntimeError as e:
    ok &= "Grafikkarte" in str(e)
ok &= m._s is not None  # settings change resets: put() changed depth -> reset
AC.put({"depth": {"device": "cpu"}})
ok &= m._s is None
print("status", AC.status())
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
