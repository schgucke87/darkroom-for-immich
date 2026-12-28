"""How denoised DNGs are packed (merge.DNG_MODES): size, accuracy when Darkroom reads them back, the same
picture in LibRaw (what Immich uses), camera data added by exiftool, older uncompressed files.
Usage: python tests/dng_size.py"""
import io
import os
import struct
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
import numpy as np
import rawpy
import tifffile

from app import merge as MG

bad = 0


def ok(c, m):
    global bad
    print(("PASS " if c else "FAIL ") + m)
    bad += not c


rng = np.random.default_rng(1)
H, W = 1130, 1601  # no multiple of the tile size
y, x = np.mgrid[0:H, 0:W].astype(np.float32)
img = np.stack([x / W, y / H, 1 - x / W], -1) ** 2.2 * 0.8 + 0.002
img[200:400, 300:700] = (0.6, 0.05, 0.02)
img[600:700, 900:1000] = 3.5  # brighter than white
img = np.clip(img + rng.normal(0, 0.002, img.shape).astype(np.float32), 0, None).astype(np.float32)
look = {"v": 1, "tone": [0.0] * 33, "chroma": [1.0] * 8}


def libraw(d):
    with rawpy.imread(io.BytesIO(d)) as r:
        return r.postprocess(use_camera_wb=True, no_auto_bright=True, output_bps=8, user_flip=0).astype(int)


def tone(a, ev=0):  # as it is seen
    return np.clip(a * 2.0**ev, 0, 1) ** (1 / 2.2) * 255


plain = MG.write_dng(img, look=look)
ref, old = libraw(plain), MG.read_dng(plain)
ok(np.abs(old - img).max() < 1e-4, "uncompressed (older files): read as before")
size = {None: len(plain)}
# (small: the grain of this picture is far stronger than in a denoised photo - there it is about 6 / 15)
for mode, lim, lim3, lr in (("lossless", 0.001, 0.001, 0), ("compact", 0.6, 1.2, 1), ("small", 12, 30, 12)):
    d = MG.write_dng(img, look=look, mode=mode)
    size[mode] = len(d)
    b = MG.read_dng(d)
    with tifffile.TiffFile(io.BytesIO(d)) as tf:
        bits = tuple(tf.pages[0].tags[258].value)
    ok(bits == ((8,) if mode == "small" else (16,)) * 3, f"{mode}: bits per sample {bits}")
    ok(b is not None and b.shape == img.shape, f"{mode}: read back, {len(d) / len(plain):.0%} of the uncompressed size")
    e, e3 = (np.percentile(np.abs(tone(b, v) - tone(old, v)), 99.9) for v in (0, 3))
    ok(e <= lim and e3 <= lim3, f"{mode}: difference {e:.2f} of 255, with +3 EV {e3:.2f}")
    ok(abs(float(b[620:680, 920:980].mean()) - 3.5) < 0.05, f"{mode}: highlights above white kept")
    ok(MG.dng_look(d) == look, f"{mode}: camera look kept")
    p = np.percentile(np.abs(libraw(d) - ref), 99.9)
    ok(p <= lr, f"{mode}: LibRaw shows the same picture (difference {p:.0f} of 255)")
    from app import main as A
    src = io.BytesIO()
    tifffile.imwrite(src, np.zeros((8, 8, 3), np.uint8), photometric="rgb", extratags=[(271, 2, 0, "TestCam", True), (50712, 3, 4, (0, 1, 2, 3), True), (51009, 7, 4, b"\0\0\0\0", True)])
    t = A._exif_into_dng(src.getvalue(), "a.tif", d, W, H, True, [])
    with tifffile.TiffFile(io.BytesIO(t)) as tf:
        make = tf.pages[0].tags.get(271)
    c = MG.read_dng(t)
    ok(make is not None and make.value == "TestCam" and c is not None and np.array_equal(c, b), f"{mode}: camera data added, pixels untouched")
    ok(np.percentile(np.abs(libraw(t) - ref), 99.9) <= lr, f"{mode}: … and still right in LibRaw")


def strip_preview(d):  # as Darkroom wrote them before: the SubIFDs entry becomes an unknown tag
    e = "<" if d[:2] == b"II" else ">"
    at = struct.unpack_from(e + "I", d, 4)[0]
    d = bytearray(d)
    for k in range(struct.unpack_from(e + "H", d, at)[0]):
        if struct.unpack_from(e + "H", d, at + 2 + 12 * k)[0] == 330:
            struct.pack_into(e + "H", d, at + 2 + 12 * k, 331)
    return bytes(d)


# tool "Entrauschte DNGs": packed anew, nothing decoded or developed again
from app import dngsize as DS

ok(DS.packing(plain[:DS.HEAD]) == ("none", True, True), "recognised: uncompressed")
for a, m in (("none", "lossless"), ("none", "compact"), ("none", "small"), ("lossless", "compact"), ("compact", "small")):
    src = MG.write_dng(img, look=look, mode=None if a == "none" else a)
    new, far, w, h = MG.repack(src, m)
    b, c = MG.read_dng(src), MG.read_dng(new)
    ok(DS.packing(new[:DS.HEAD]) == (m, True, True) and len(new) < len(src) and (w, h) == (W, H) and MG.dng_look(new) == look, f"{a} -> {m}: smaller, camera look kept, recognised")
    e = np.percentile(np.abs(tone(b) - tone(c)), 99.9)
    ok((np.allclose(b, c, rtol=1e-6, atol=1e-7) if m == "lossless" else e < (12 if m == "small" else 0.6)) and far < {"lossless": 1e-3, "compact": 0.5, "small": 6}[m], f"{a} -> {m}: difference {e:.2f} of 255, mean {far:.3f}")
ok(DS.packing(MG.write_dng(img[:50, :50], camera_model="Other Cam"))[1] is False and DS.packing(b"\xff\xd8\xff\xe0 no tiff")[0] is None, "other files are left alone")

# ---- the preview: what Immich shows (exiftool -PreviewImage), in full size and not brightened
import subprocess
from app import engine as E


def preview(d):
    with tempfile.NamedTemporaryFile(suffix=".dng") as f:
        f.write(d)
        f.flush()
        j = subprocess.run(["exiftool", "-b", "-PreviewImage", f.name], capture_output=True).stdout
    import cv2
    return cv2.imdecode(np.frombuffer(j, np.uint8), 1)[..., ::-1].astype(int) if j else None


night = np.clip(np.full((1500, 2200, 3), (0.004, 0.003, 0.006), np.float32) + rng.normal(0, 0.0005, (1500, 2200, 3)), 0, None).astype(np.float32)
night[1000:1400, 200:1800] = (0.9, 0.7, 0.3)
want = E.render_parallel(night, E.blur_maps(night), "raw", E.default_recipe("raw"), look=look) * 255
for mode in (None, *MG.DNG_MODES):
    d = A._exif_into_dng(src.getvalue() if hasattr(src, "getvalue") else src, "a.dng", MG.write_dng(night, look=look, mode=mode), 2200, 1500, True, [])
    v = preview(d)
    ok(v is not None and v.shape == want.shape and np.abs(v - want).mean() < 2, f"{mode}: preview in full size, as Darkroom shows it ({'none' if v is None else round(float(np.abs(v - want).mean()), 2)})")
    if mode:
        old = strip_preview(d)
        new, far, _, _ = MG.repack(old, mode)
        with tifffile.TiffFile(io.BytesIO(old)) as p, tifffile.TiffFile(io.BytesIO(new)) as q:
            same = [old[o:o + n] for o, n in zip(p.pages[0].dataoffsets, p.pages[0].databytecounts)] == [new[o:o + n] for o, n in zip(q.pages[0].dataoffsets, q.pages[0].databytecounts)]
        ok(DS.packing(old[:DS.HEAD]) == (mode, True, False) and DS.packing(new[:DS.HEAD]) == (mode, True, True) and same and far < 0.02 and preview(new) is not None, f"{mode}: older file gets a preview, its data untouched")
ok(size["small"] < size["compact"] < size["lossless"] < size[None], "sizes: " + str({k: round(v / 1e6, 1) for k, v in size.items()}))
sys.exit(bool(bad))
