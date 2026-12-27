"""Print sheets: photos on paper (white pages with 300 dpi, sizes in mm) as JPEG pages and one PDF."""
from __future__ import annotations

import io
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw, ImageFont, ImageOps

DPI = 300
MAX_PAGES = 100
FONTS = ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "DejaVuSans.ttf")


def px(mm: float) -> int:
    return round(mm / 25.4 * DPI)


def clean(body: dict) -> dict:
    """the layout sent by the browser, checked: paper and cells in mm"""
    def num(v, lo, hi):
        v = float(v)
        if not lo <= v <= hi:  # (also refuses NaN)
            raise ValueError("Maße ungültig")
        return v

    try:
        pw, ph = (num(v, 40, 450) for v in body["paper"])
        cells = [tuple(num(v, 0, 450) for v in c) for c in body["cells"]]
    except (KeyError, TypeError, ValueError) as e:
        raise ValueError("Seitenaufteilung ungültig") from e
    if not 1 <= len(cells) <= 100 or any(len(c) != 4 or c[2] < 5 or c[3] < 5 or c[0] + c[2] > pw + .1 or c[1] + c[3] > ph + .1 for c in cells):
        raise ValueError("Seitenaufteilung ungültig")
    return {"paper": (pw, ph), "cells": cells, "fill": bool(body.get("fill")), "rotate": bool(body.get("rotate", True)),
            "marks": bool(body.get("marks")), "caption": body.get("caption") if body.get("caption") in ("name", "date", "text") else None,
            "copies": max(1, min(50, int(body.get("copies") or 1)))}


def _font(size: int):
    for f in FONTS:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default(size)


def _fit_text(d: ImageDraw.ImageDraw, text: str, font, width: int) -> str:
    text = " ".join(text.split())
    if d.textlength(text, font=font) <= width:
        return text
    while text and d.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text.rstrip() + "…" if text else ""


def _tile(path: Path, w: int, h: int, o: dict, caption: str) -> Image.Image:
    """one photo in its cell (w x h px), white where it does not reach"""
    with Image.open(path) as im:
        turn = o["rotate"] and im.width != im.height and w != h and (im.width > im.height) != (w > h)
        if turn:
            w, h = h, w  # laid out upright, then turned with its caption
        ch = min(px(5), h // 6) if caption else 0
        im.draft("RGB", (w * 2, h * 2))
        im = im.convert("RGB")
        box = (w, max(1, h - ch))
        im = ImageOps.fit(im, box, Image.LANCZOS) if o["fill"] else ImageOps.contain(im, box, Image.LANCZOS)
    out = Image.new("RGB", (w, h), "white")
    y = (h - ch - im.height) // 2
    out.paste(im, ((w - im.width) // 2, y))
    if ch:
        d = ImageDraw.Draw(out)
        font = _font(max(8, round(ch * .58)))
        t = _fit_text(d, caption, font, w)
        d.text((w / 2, y + im.height + ch * .55), t, fill=(60, 60, 60), font=font, anchor="mm")
    return out.transpose(Image.Transpose.ROTATE_90) if turn else out


def _cut_marks(d: ImageDraw.ImageDraw, x: int, y: int, w: int, h: int, n: int):
    """short lines outside the corners"""
    for cx, sx in ((x, -1), (x + w - 1, 1)):
        for cy, sy in ((y, -1), (y + h - 1, 1)):
            d.line((cx + sx * n // 4, cy, cx + sx * n, cy), fill=(150, 150, 150), width=2)
            d.line((cx, cy + sy * n // 4, cx, cy + sy * n), fill=(150, 150, 150), width=2)


def pages(photos: list[tuple[Path, str]], o: dict, dest) -> list[Path]:
    """photos: (JPEG, caption); dest(n) -> path of page n. Every photo o['copies'] times."""
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    seq = [p for p in photos for _ in range(o["copies"])]
    W, H = (px(v) for v in o["paper"])
    out = []
    last_key, tile = None, None
    for start in range(0, len(seq), len(o["cells"])):
        page = Image.new("RGB", (W, H), "white")
        d = ImageDraw.Draw(page)
        for (path, caption), (x, y, w, h) in zip(seq[start:start + len(o["cells"])], o["cells"]):
            x, y, w, h = px(x), px(y), px(w), px(h)
            if (path, w, h) != last_key:  # (copies: only once)
                last_key, tile = (path, w, h), _tile(path, w, h, o, caption)
            page.paste(tile, (x, y))
            if o["marks"]:
                _cut_marks(d, x, y, w, h, px(3))
        p = dest(len(out))
        page.save(p, "JPEG", quality=95, subsampling=0, dpi=(DPI, DPI), icc_profile=icc)
        out.append(p)
    return out


def pdf(files: list[Path], paper: tuple[float, float], dest: Path):
    """the pages as PDF in their exact size; the JPEGs go in unchanged"""
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    w, h = (v / 25.4 * 72 for v in paper)
    with open(dest, "wb") as f:
        at: dict[int, int] = {}

        def obj(n: int, head: str, stream: bytes | None = None):
            at[n] = f.tell()
            f.write(f"{n} 0 obj\n".encode())
            if stream is None:
                f.write(f"<<{head}>>\n".encode())
            else:
                f.write(f"<<{head} /Length {len(stream)}>>\nstream\n".encode() + stream + b"\nendstream\n")
            f.write(b"endobj\n")

        f.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        kids = " ".join(f"{4 + 3 * i} 0 R" for i in range(len(files)))
        obj(1, "/Type /Catalog /Pages 2 0 R /ViewerPreferences <</PrintScaling /None>>")
        obj(2, f"/Type /Pages /Kids [{kids}] /Count {len(files)}")
        obj(3, "/N 3 /Alternate /DeviceRGB", icc)
        for i, p in enumerate(files):
            n = 4 + 3 * i
            data = p.read_bytes()
            with Image.open(io.BytesIO(data)) as im:
                iw, ih = im.size
            obj(n, f"/Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.3f} {h:.3f}] /Contents {n + 1} 0 R /Resources <</XObject <</P {n + 2} 0 R>>>>")
            obj(n + 1, "", f"q {w:.3f} 0 0 {h:.3f} 0 0 cm /P Do Q".encode())
            obj(n + 2, f"/Type /XObject /Subtype /Image /Width {iw} /Height {ih} /ColorSpace [/ICCBased 3 0 R] /BitsPerComponent 8 /Filter /DCTDecode", data)
        start, size = f.tell(), len(at) + 1
        f.write(f"xref\n0 {size}\n0000000000 65535 f \n".encode())
        for n in range(1, size):
            f.write(f"{at[n]:010d} 00000 n \n".encode())
        f.write(f"trailer\n<</Size {size} /Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n".encode())
