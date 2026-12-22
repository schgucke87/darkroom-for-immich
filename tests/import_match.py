"""Originale zuordnen: the time decides when the image comparison cannot tell photos apart;
whole hours off to the second (time zone) wins; the comparison sees the AAE's crop / mirror.
Run: python tests/import_match.py"""
import sys, types
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cv2
import numpy as np
from app import importer as I

fails = 0


def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    fails += 0 if c else 1


def asset(i, name, t):
    return {"id": i, "originalFileName": name, "localDateTime": t, "exifInfo": {"make": "Canon", "model": "EOS 650D", "fileSizeInByte": 1}}


me = types.SimpleNamespace(asset_info=I.Importer.asset_info)
ex = {"t": "2017-11-13T22:36:32", "make": "Canon", "model": "EOS 650D", "size": 99}
# one photo of that name 1 h off to the second, another only 40 min off
assets = [asset("tz", "IMG_0050.jpg", "2017-11-13T23:36:32"), asset("near", "IMG_0050.jpg", "2017-11-13T22:56:10")]
it = I.Importer.match(me, [("Dias/IMG_0050.CR2", ex)], assets)[0]
ok(it["kind"] == "timezone" and it["target"]["id"] == "tz", f"whole hours to the second beat a nearer time: {it['kind']} {it['target']['id']}")

# image comparison that cannot tell them apart (a scan, cropped): the time stays
for x in it["cands"]:
    x["sim"] = {"tz": 0.20, "near": 0.35}[x["id"]]
I.decide_by_image(it)
ok(it["target"]["id"] == "tz" and it["status"] == "unsure", f"low similarities do not override the time: {it['target']['id']} - {it['reason']}")

# a clear picture match still wins
it2 = I.Importer.match(me, [("Dias/IMG_0050.CR2", ex)], [asset("a", "IMG_0050.jpg", "2017-11-13T22:40:00"), asset("b", "IMG_0050.jpg", "2017-11-14T03:12:00")])[0]
ok(it2["target"]["id"] == "a" and it2["kind"] == "timeoff", "no time zone: the nearest in time")
for x in it2["cands"]:
    x["sim"] = {"a": 0.30, "b": 0.95}[x["id"]]
I.decide_by_image(it2)
ok(it2["target"]["id"] == "b" and it2["status"] == "sure", "the same picture (95 %) wins over the time")
it3 = I.Importer.match(me, [("Dias/IMG_0050.CR2", ex)], [asset("a", "IMG_0050.jpg", "2017-11-13T22:40:00"), asset("b", "IMG_0050.jpg", "2017-11-14T03:12:00")])[0]
for x in it3["cands"]:
    x["sim"] = {"a": 0.55, "b": 0.75}[x["id"]]
I.decide_by_image(it3)
ok(it3["target"]["id"] == "b" and it3["status"] == "unsure", "clearly more alike (75 vs 55 %): the picture, still unsure")


# the comparison applies the AAE's mirror + crop to the original
rng = np.random.default_rng(3)
base = cv2.GaussianBlur((rng.random((300, 450)) * 255).astype(np.uint8), (0, 0), 6)
base = cv2.normalize(base, None, 0, 255, cv2.NORM_MINMAX)
geo = {"flip": True, "rot": 0, "crop": [0.1, 0.2, 0.5, 0.6]}
shown = I.apply_geo(base, geo)
enc = lambda g: cv2.imencode(".jpg", g)[1].tobytes()  # noqa: E731
s0, s1 = I.image_sim(enc(base), enc(shown)), I.image_sim(enc(base), enc(shown), geo)
ok(s1 > 0.9 and s0 < 0.6, f"mirrored and cropped in Photos: {s0:.2f} without, {s1:.2f} with the AAE's geometry")
other = cv2.GaussianBlur((rng.random((300, 450)) * 255).astype(np.uint8), (0, 0), 6)
ok(I.image_sim(enc(other), enc(shown), geo) < 0.6, "another picture stays unlike")
sys.exit(1 if fails else 0)
