"""Simple video editing with ffmpeg: trim, rotate / flip, sound off, speed,
crop to an aspect ratio and a few colour controls.

The colour controls are one affine RGB transform (gain, saturation, contrast)
so that the live preview in the browser (an SVG colour matrix) and ffmpeg
(colorchannelmixer + lutrgb) compute the same thing.
"""
from __future__ import annotations

import json
import math
import shutil
import subprocess
from pathlib import Path

ASPECTS = {"orig": None, "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1.0, "4:5": 4 / 5, "5:4": 5 / 4, "4:3": 4 / 3, "3:4": 3 / 4}
SPEEDS = (0.5, 0.75, 1.0, 1.25, 1.5, 2.0)
DEFAULT = {"start": 0.0, "end": None, "rotate": 0, "flip": False, "mute": False, "speed": 1.0, "crop": "orig",
           "exposure": 0.0, "contrast": 0, "saturation": 0, "temp": 0, "exact": False}
LUMA = (0.2126, 0.7152, 0.0722)


def available() -> bool:
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def probe(path: Path) -> dict:
    """size as shown (rotation applied), duration, frame rate, sound."""
    r = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
                       capture_output=True, timeout=60)
    if r.returncode:
        raise RuntimeError("ffprobe: " + r.stderr.decode(errors="replace")[:300])
    j = json.loads(r.stdout or b"{}")
    vs = next((s for s in j.get("streams", []) if s.get("codec_type") == "video"), None)
    if not vs:
        raise RuntimeError("Keine Videospur gefunden")
    rot = 0
    for sd in vs.get("side_data_list") or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    if not rot and (vs.get("tags") or {}).get("rotate"):
        rot = int(vs["tags"]["rotate"])
    w, h = int(vs.get("width") or 0), int(vs.get("height") or 0)
    if abs(rot) % 180 == 90:
        w, h = h, w
    dur = float((j.get("format") or {}).get("duration") or vs.get("duration") or 0)
    return {"w": w, "h": h, "duration": dur, "rotation": rot, "codec": vs.get("codec_name"),
            "pix_fmt": vs.get("pix_fmt"), "audio": any(s.get("codec_type") == "audio" for s in j.get("streams", []))}


def clean(r: dict | None, duration: float) -> dict:
    """complete and clamp a recipe from the browser"""
    r = {**DEFAULT, **{k: v for k, v in (r or {}).items() if k in DEFAULT}}
    for k in ("start", "end", "speed", "exposure", "contrast", "saturation", "temp", "rotate"):
        if r[k] not in (None, "") and not math.isfinite(float(r[k])):
            raise ValueError(f"Ungültiger Wert für {k}")
    dur = max(0.0, float(duration or 0))
    start = min(max(0.0, float(r["start"] or 0)), dur)
    end = dur if r["end"] in (None, "") else min(max(float(r["end"]), 0.0), dur)
    if end - start < 0.1:
        raise ValueError("Der gekürzte Ausschnitt ist zu kurz")
    rot = int(r["rotate"] or 0) % 360
    return {
        "start": round(start, 3), "end": round(end, 3),
        "rotate": rot if rot in (0, 90, 180, 270) else 0,
        "flip": bool(r["flip"]), "mute": bool(r["mute"]),
        "speed": min(SPEEDS, key=lambda s: abs(s - float(r["speed"] or 1))),
        "crop": r["crop"] if r["crop"] in ASPECTS else "orig",
        "exposure": max(-2.0, min(2.0, float(r["exposure"] or 0))),
        "contrast": max(-100, min(100, int(r["contrast"] or 0))),
        "saturation": max(-100, min(100, int(r["saturation"] or 0))),
        "temp": max(-100, min(100, int(r["temp"] or 0))),
        "exact": bool(r["exact"]),
    }


def color_matrix(r: dict) -> tuple[list[list[float]], list[float]]:
    """out = M @ rgb + off (rgb 0..1). Same formula as videoMatrix() in the browser."""
    g = 2.0 ** r["exposure"]
    t = r["temp"] / 100 * 0.18
    d = (g * (1 + t), g, g * (1 - t))
    s = 1 + r["saturation"] / 100
    k = 1 + r["contrast"] / 100
    m = [[k * ((1 - s) * LUMA[j] + (s if i == j else 0)) * d[j] for j in range(3)] for i in range(3)]
    return m, [0.5 * (1 - k)] * 3


def has_color(r: dict) -> bool:
    return bool(r["exposure"] or r["contrast"] or r["saturation"] or r["temp"])


def needs_encode(r: dict) -> bool:
    return bool(has_color(r) or r["crop"] != "orig" or r["rotate"] or r["flip"] or r["speed"] != 1 or r["exact"])


def crop_box(w: int, h: int, aspect: str) -> tuple[int, int, int, int]:
    """centred crop (w, h, x, y) in even pixels"""
    a = ASPECTS.get(aspect)
    if not a:
        return w, h, 0, 0
    if w / h > a:
        cw, ch = int(h * a), h
    else:
        cw, ch = w, int(w / a)
    cw, ch = max(2, cw - cw % 2), max(2, ch - ch % 2)
    return cw, ch, (w - cw) // 2, (h - ch) // 2


def out_ext(src_name: str, r: dict) -> str:
    ext = src_name.rsplit(".", 1)[-1].lower() if "." in src_name else "mp4"
    if not needs_encode(r) and ext in ("mp4", "mov", "m4v"):
        return ext  # stream copy keeps the container
    return "mp4"


def command(src: Path, out: Path, r: dict, info: dict) -> list[str]:
    cmd = ["ffmpeg", "-y", "-v", "error", "-nostdin", "-progress", "pipe:1", "-nostats",
           "-ss", f"{r['start']:.3f}", "-t", f"{r['end'] - r['start']:.3f}", "-i", str(src),
           "-map", "0:v:0", "-map_metadata", "0"]
    if r["mute"] or not info.get("audio"):
        cmd += ["-an"]
    else:
        cmd += ["-map", "0:a:0?"]
    if not needs_encode(r):
        # quick: no re-encoding (cuts at the nearest key frame before the start)
        return cmd + ["-c", "copy", "-movflags", "+faststart+use_metadata_tags", str(out)]
    vf = []
    if r["flip"]:
        vf.append("hflip")
    vf += {90: ["transpose=1"], 180: ["hflip", "vflip"], 270: ["transpose=2"]}.get(r["rotate"], [])
    w, h = (info["h"], info["w"]) if r["rotate"] in (90, 270) else (info["w"], info["h"])
    if r["crop"] != "orig":
        cw, ch, x, y = crop_box(w, h, r["crop"])
        vf.append(f"crop={cw}:{ch}:{x}:{y}")
    if has_color(r):
        m, off = color_matrix(r)
        names = "rgb"
        mix = ":".join(f"{a}{b}={m[i][j]:.5f}" for i, a in enumerate(names) for j, b in enumerate(names))
        vf.append(f"format=gbrp,colorchannelmixer={mix}")
        if off[0]:
            o = off[0] * 255
            vf.append("lutrgb=" + ":".join(f"{c}='clip(val+{o:.2f},0,255)'" for c in "rgb"))
    if r["speed"] != 1:
        vf.append(f"setpts=PTS/{r['speed']}")
    vf += ["scale=trunc(iw/2)*2:trunc(ih/2)*2", "format=yuv420p"]
    cmd += ["-vf", ",".join(vf), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
            "-metadata:s:v:0", "rotate=0"]
    if not (r["mute"] or not info.get("audio")):
        if r["speed"] != 1:
            cmd += ["-af", f"atempo={r['speed']}"]
        cmd += ["-c:a", "aac", "-b:a", "160k"]
    return cmd + ["-movflags", "+faststart+use_metadata_tags", str(out)]


def run(cmd: list[str], seconds: float, progress=None, cancelled=None) -> None:
    """run ffmpeg; progress(0..1) from its -progress output"""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        for line in p.stdout:
            if cancelled and cancelled():
                p.kill()
                raise RuntimeError("abgebrochen")
            k, _, v = line.strip().partition("=")
            if k == "out_time_us" and v.isdigit() and progress and seconds > 0:
                progress(min(0.99, int(v) / 1e6 / seconds))
        p.wait(timeout=60)
    finally:
        if p.poll() is None:
            p.kill()
    if p.returncode:
        err = (p.stderr.read() if p.stderr else "")[-600:]
        raise RuntimeError("ffmpeg: " + (err.strip() or f"Fehler {p.returncode}"))
