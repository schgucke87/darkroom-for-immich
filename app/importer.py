"""'Originale zuordnen': camera originals kept outside Immich (a backup folder,
mounted read-only at IMPORT_DIR) are matched to the photos already in Immich
(e.g. iCloud exports) and uploaded into their stack.

Matching uses the capture time (wall clock: EXIF DateTimeOriginal of the file,
Immich's localDateTime) and the file name stem:
- sure:   same stem and the same time (±2 s); the camera, if both know it, agrees
- unsure: same stem, other time (the clock was corrected later), or the same
          time and camera with another name
- none:   no partner
- present: the file is in Immich already (same name and size)
"""
from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import os
import re
import subprocess
import tempfile
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from . import engine as E
from . import aae as AAE
from . import xmpimport as XI

log = logging.getLogger("darkroom.import")

EXTS = E.RAW_EXTENSIONS | {"jpg", "jpeg", "heic", "heif", "tif", "tiff", "png"}
TOL = 2.0  # seconds
MAX_CANDS = 8
ORDER = {"sure": 0, "unsure": 1, "none": 2, "present": 3}
SIM_SURE = 0.9    # image comparison: this similar = the same photo ...
SIM_GAP = 0.08    # ... and clearly more than the next candidate
SIM_LOW = 0.5     # below: rather another photo
CHUNK = 200  # files per exiftool call


def stem_key(name: str) -> str:
    """IMG_8853.CR3, IMG_E8853.JPG (Apple: edited), IMG_8853 (1).jpg -> img_8853"""
    s = name.rsplit(".", 1)[0].lower().strip()
    s = re.sub(r"\s*\(\d+\)$", "", s)
    s = re.sub(r"^img_e(\d)", r"img_\1", s)
    return s


def parse_time(s) -> datetime | None:
    """EXIF '2024:06:01 10:00:00' or ISO '2024-06-01T10:00:00.000Z' -> naive wall clock"""
    if not s or not isinstance(s, str):
        return None
    m = re.match(r"(\d{4})[:-](\d\d)[:-](\d\d)[T ](\d\d):(\d\d):(\d\d)", s)
    if not m or m.group(1) == "0000":
        return None
    try:
        return datetime(*map(int, m.groups()))
    except ValueError:
        return None


def _norm_cam(make, model) -> str:
    m = f"{model or ''}".lower().replace("canon ", "").replace("nikon ", "").strip()
    return re.sub(r"\s+", " ", m)


def cam_label(make, model) -> str | None:
    make, model = (make or "").strip(), (model or "").strip()
    if model.lower().startswith(make.lower()):
        return model or None
    return " ".join(v for v in (make, model) if v) or None


def fmt_delta(sec: float) -> str:
    sec = abs(sec)
    if sec < 120:
        return f"{sec:.0f} s"
    if sec < 3600:
        return f"{sec / 60:.0f} min"
    if sec < 172800:
        h = sec / 3600
        return f"{h:.0f} h" if abs(h - round(h)) < 0.02 else f"{h:.1f} h".replace(".", ",")
    return f"{sec / 86400:.0f} Tage"


class Importer:
    def __init__(self, immich_getter, data_dir: Path, import_dir: Path):
        self._immich = immich_getter
        self.dir = import_dir
        self.cache_path = data_dir / "import-exif.json"
        self.path = data_dir / "import.json"
        self.thumbs = data_dir / "importthumbs"
        self.thumbs.mkdir(parents=True, exist_ok=True)
        self.exif: dict[str, dict] = {}
        try:
            self.exif = json.loads(self.cache_path.read_text())
        except Exception:
            pass
        self.state: dict = {"running": False, "phase": None, "done": 0, "total": 0, "items": [], "scannedAt": None}
        try:
            self.state |= json.loads(self.path.read_text()) | {"running": False}
        except Exception:
            pass
        self.apply_state: dict = {"running": False, "done": 0, "total": 0, "ok": [], "failed": []}

    @property
    def immich(self):
        return self._immich()

    def available(self) -> bool:
        return self.dir.is_dir() and os.access(self.dir, os.R_OK)

    def resolve(self, rel: str) -> Path:
        """a path inside the import folder (nothing outside it is read)"""
        p = (self.dir / rel).resolve()
        if not p.is_relative_to(self.dir.resolve()) or not p.is_file():
            raise ValueError("Datei nicht im Import-Ordner")
        return p

    # ------------------------------------------------------------- scan
    def subdir(self, rel: str | None) -> Path:
        """a folder inside the import folder ('' = the folder itself)"""
        rel = (rel or "").strip("/")
        p = (self.dir / rel).resolve()
        if not p.is_relative_to(self.dir.resolve()) or not p.is_dir():
            raise ValueError("Ordner nicht gefunden")
        return p

    def list_dirs(self, rel: str | None) -> dict:
        """the subfolders of a folder (for the folder picker), with the number of
        photo files directly in each"""
        base = self.subdir(rel)
        root = self.dir.resolve()
        dirs = []
        try:
            entries = sorted(os.scandir(base), key=lambda e: e.name.lower())
        except OSError as e:
            raise ValueError(f"Ordner nicht lesbar: {e}")
        files_here = 0
        for e in entries:
            if e.name.startswith((".", "@")):
                continue
            try:
                if e.is_dir(follow_symlinks=False):
                    n, sub = 0, False
                    try:
                        with os.scandir(e.path) as it:
                            for x in it:
                                if x.name.startswith((".", "@")):
                                    continue
                                if x.is_dir(follow_symlinks=False):
                                    sub = True
                                elif x.name.rsplit(".", 1)[-1].lower() in EXTS:
                                    n += 1
                    except OSError:
                        pass
                    dirs.append({"name": e.name, "path": str(Path(e.path).resolve().relative_to(root)), "files": n, "sub": sub})
                elif e.name.rsplit(".", 1)[-1].lower() in EXTS:
                    files_here += 1
            except OSError:
                continue
        rel_out = "" if base == root else str(base.relative_to(root))
        return {"path": rel_out, "dirs": dirs, "files": files_here}

    def _files(self, rel: str = "") -> list[tuple[str, int, float]]:
        out = []
        for root, dirs, files in os.walk(self.subdir(rel), followlinks=False):
            dirs[:] = sorted(d for d in dirs if not d.startswith((".", "@")))
            for f in sorted(files):
                if f.startswith(".") or f.rsplit(".", 1)[-1].lower() not in EXTS:
                    continue
                p = Path(root) / f
                try:
                    st = p.stat()
                except OSError:
                    continue
                rp = p.resolve()
                if not rp.is_relative_to(self.dir.resolve()):
                    continue  # a link out of the import folder
                out.append((str(rp.relative_to(self.dir.resolve())), st.st_size, st.st_mtime))
        return out

    def _read_exif(self, rels: list[str]) -> dict[str, dict]:
        with tempfile.NamedTemporaryFile("w", suffix=".args", delete=False) as f:
            for r in rels:
                f.write(str(self.dir / r) + "\n")
            args = f.name
        try:
            r = subprocess.run(["exiftool", "-j", "-n", "-fast2", "-q", "-q", "-DateTimeOriginal", "-CreateDate", "-Make", "-Model", "-Orientation",
                                "-@", args], capture_output=True, timeout=600)
            rows = json.loads(r.stdout or b"[]")
        except Exception as e:
            log.warning("exiftool: %s", e)
            rows = []
        finally:
            os.unlink(args)
        out = {}
        base = str(self.dir).rstrip("/") + "/"
        for row in rows:
            src = row.get("SourceFile", "")
            rel = src[len(base):] if src.startswith(base) else src
            out[rel] = {"t": row.get("DateTimeOriginal") or row.get("CreateDate"), "make": row.get("Make"), "model": row.get("Model"),
                        "orient": row.get("Orientation") or 1}
        return out

    def _sidecars(self, rels: list[str], ext: str = ".xmp") -> dict[str, tuple[str, float]]:
        """file -> (its sidecar, mtime): IMG_1.xmp or IMG_1.CR2.xmp in the same folder;
        for ".aae" also IMG_O1.AAE (a Photos export's name for some edits)"""
        by_dir: dict[str, dict[str, str]] = {}
        out = {}
        for r in rels:
            d, _, name = r.rpartition("/")
            if d not in by_dir:
                try:
                    by_dir[d] = {n.lower(): n for n in os.listdir(self.dir / d) if n.lower().endswith(ext)}
                except OSError:
                    by_dir[d] = {}
            names = by_dir[d]
            stem = name.rsplit(".", 1)[0]
            cands = [stem + ext, name + ext]
            if ext == ".aae" and re.match(r"(?i)img_\d", stem):
                cands.append(stem[:4] + "O" + stem[4:] + ext)
            for cand in cands:
                if cand.lower() in names:
                    rx = f"{d}/{names[cand.lower()]}" if d else names[cand.lower()]
                    try:
                        out[r] = (rx, (self.dir / rx).stat().st_mtime)
                    except OSError:
                        pass
                    break
        return out

    async def _index(self) -> list[dict]:
        out, page = [], 1
        while True:
            res = await self.immich.search_metadata({"type": "IMAGE", "withExif": True, "page": page, "size": 1000})
            items = res["assets"]["items"]
            out.extend(a for a in items if not a.get("isTrashed"))
            if not res["assets"].get("nextPage") or not items:
                return out
            page += 1

    def start(self, run_in_thread, is_edit, fake_of, rel: str = "") -> dict:
        if not self.state["running"]:
            self.subdir(rel)  # raises for a folder outside / missing
            self.state |= {"running": True, "phase": "Dateien suchen", "done": 0, "total": 0, "error": None, "path": (rel or "").strip("/")}
            asyncio.create_task(self._scan(run_in_thread, is_edit, fake_of))
        return self.state

    async def _scan(self, run_in_thread, is_edit, fake_of):
        st = self.state
        t0 = time.time()
        try:
            if not self.available():
                raise RuntimeError(f"Import-Ordner {self.dir} nicht gefunden")
            rel = st.get("path") or ""
            files = await run_in_thread(self._files, rel)
            st |= {"phase": "Aufnahmedaten lesen", "total": len(files)}
            todo = [r for r, size, mt in files if (c := self.exif.get(r)) is None or c.get("size") != size or c.get("mtime") != mt or "orient" not in c]
            st["done"] = len(files) - len(todo)
            meta = {r: (size, mt) for r, size, mt in files}
            for i in range(0, len(todo), CHUNK):
                part = todo[i:i + CHUNK]
                got = await run_in_thread(self._read_exif, part)
                for r in part:
                    self.exif[r] = (got.get(r) or {}) | {"size": meta[r][0], "mtime": meta[r][1]}
                st["done"] += len(part)
            # XMP sidecars next to the files: what they would bring (read again when changed)
            st |= {"phase": "XMP-Dateien lesen", "done": 0}
            side = await run_in_thread(self._sidecars, [r for r, _, _ in files])
            xtodo = []
            for r, _, _ in files:
                c = self.exif[r]
                if r not in side:
                    c.pop("xmp", None)
                elif (c.get("xmp") or {}).get("file") != side[r][0] or c["xmp"].get("mtime") != side[r][1]:
                    xtodo.append(r)
            st["total"] = len(xtodo)
            for i in range(0, len(xtodo), CHUNK):
                part = xtodo[i:i + CHUNK]
                tags = await run_in_thread(XI.read_tags, [self.dir / side[r][0] for r in part])
                for r in part:
                    tg = tags.get(str(self.dir / side[r][0])) or {}
                    self.exif[r]["xmp"] = {"file": side[r][0], "mtime": side[r][1], "sum": XI.summary(tg, self.exif[r].get("orient"))}
                st["done"] += len(part)
            # Apple AAE sidecars (edits from Photos / iPhoto / Aperture)
            st |= {"phase": "AAE-Dateien lesen", "done": 0}
            side = await run_in_thread(self._sidecars, [r for r, _, _ in files], ".aae")
            atodo = []
            for r, _, _ in files:
                c = self.exif[r]
                if r not in side:
                    c.pop("aae", None)
                elif ((c.get("aae") or {}).get("file") != side[r][0] or c["aae"].get("mtime") != side[r][1]
                      or "geo" not in c["aae"]["sum"] and any(n in ("Zuschnitt", "Spiegeln", "Drehung") for n in c["aae"]["sum"].get("develop") or [])):
                    atodo.append(r)
            st["total"] = len(atodo)

            def read_aae(part):
                return {r: AAE.summary(AAE.read(self.dir / side[r][0]), self.exif[r].get("orient")) for r in part}
            for i in range(0, len(atodo), CHUNK):
                part = atodo[i:i + CHUNK]
                got = await run_in_thread(read_aae, part)
                for r in part:
                    self.exif[r]["aae"] = {"file": side[r][0], "mtime": side[r][1], "sum": got[r]}
                st["done"] += len(part)
            # forget files that are gone from the scanned folder (other folders keep theirs)
            pre = rel + "/" if rel else ""
            self.exif = {k: v for k, v in self.exif.items() if k in meta or not k.startswith(pre)}
            self.cache_path.write_text(json.dumps(self.exif))
            st |= {"phase": "Immich-Fotos lesen", "done": 0, "total": 0}
            assets = [a for a in await self._index() if not is_edit(a)]
            st["phase"] = "Zuordnen"
            items = self.match([(r, self.exif[r]) for r, _, _ in files], assets, fake_of)
            # unsure ones: compare the pictures (the original's preview with each candidate)
            unsure = [it for it in items if it["status"] == "unsure" and it.get("cands")]
            if unsure:
                st |= {"phase": "Bilder vergleichen", "done": 0, "total": len(unsure)}
                await self._compare(unsure, run_in_thread)
                self.cache_path.write_text(json.dumps(self.exif))
                items.sort(key=lambda i: (ORDER[i["status"]], i["time"] or "", i["file"]))
            counts = {}
            for it in items:
                counts[it["status"]] = counts.get(it["status"], 0) + 1
            st |= {"items": items, "counts": counts, "scannedAt": time.time(), "seconds": round(time.time() - t0, 1), "files": len(files)}
            log.info("import scan: %d files, %s (%.1fs)", len(files), counts, time.time() - t0)
        except Exception as e:
            log.exception("import scan")
            st["error"] = str(e)[:300]
        finally:
            st |= {"running": False, "phase": None}
            self.save()

    async def _compare(self, items: list[dict], run_in_thread):
        st = self.state
        sem = asyncio.Semaphore(4)

        async def immich_thumb(aid):
            r = await self.immich.stream_thumbnail(aid, "thumbnail")
            try:
                if r.status_code >= 400:
                    raise RuntimeError(f"Vorschau {r.status_code}")
                return await r.aread()
            finally:
                await r.aclose()

        async def one(it):
            async with sem:
                try:
                    c = self.exif.get(it["file"]) or {}
                    geo = ((c.get("aae") or {}).get("sum") or {}).get("geo")
                    # comparisons of an earlier version (without the AAE's crop / mirror) are redone
                    c.pop("sims", None)
                    sims = c.setdefault("sims2", {})
                    need = [x for x in it["cands"] if x["id"] not in sims]
                    if need:
                        orig = await run_in_thread(self.thumb, it["file"])
                        if not orig:
                            raise RuntimeError("keine Vorschau im Original")
                        for x in need:
                            try:
                                sims[x["id"]] = round(await run_in_thread(image_sim, orig, await immich_thumb(x["id"]), geo), 3)
                            except Exception as e:
                                log.info("import compare %s ~ %s: %s", it["file"], x["id"], e)
                    for x in it["cands"]:
                        x["sim"] = sims.get(x["id"])
                    decide_by_image(it)
                except Exception as e:
                    log.info("import compare %s: %s", it["file"], e)
                st["done"] += 1

        await asyncio.gather(*(one(it) for it in items))

    def choose(self, rel: str, target_id: str) -> dict:
        """the user picks another of the candidates as the partner"""
        it = next((x for x in self.state.get("items") or [] if x["file"] == rel), None)
        c = next((x for x in (it or {}).get("cands") or [] if x["id"] == target_id), None)
        if not it or not c or it["status"] not in ("sure", "unsure"):
            raise ValueError("Kein Kandidat dieser Datei")
        it["target"] = {k: v for k, v in c.items() if k not in ("delta", "sim")}
        d, sim = c.get("delta"), c.get("sim")
        it["reason"] = " · ".join(x for x in ("Von Hand gewählt",
                                              f"Zeit weicht um {fmt_delta(d)} ab" if d is not None and d > TOL else None,
                                              f"Bildvergleich {round(max(0.0, sim) * 100)} %" if sim is not None else None) if x)
        it["chosen"] = True
        self.save()
        return it

    @staticmethod
    def asset_info(a: dict, fake_of=None) -> dict:
        x = a.get("exifInfo") or {}
        return {"id": a["id"], "name": a.get("originalFileName"), "time": a.get("localDateTime") or x.get("dateTimeOriginal"),
                "camera": cam_label(x.get("make"), x.get("model")),
                "fake": fake_of(a) if fake_of else None}

    def match(self, files: list[tuple[str, dict]], assets: list[dict], fake_of=None) -> list[dict]:
        by_stem: dict[str, list] = {}
        by_sec: dict[int, list] = {}
        by_name_size = set()
        for a in assets:
            name = a.get("originalFileName") or ""
            x = a.get("exifInfo") or {}
            t = parse_time(a.get("localDateTime") or x.get("dateTimeOriginal"))
            rec = (a, t, _norm_cam(x.get("make"), x.get("model")))
            by_stem.setdefault(stem_key(name), []).append(rec)
            if t:
                by_sec.setdefault(int(t.timestamp()), []).append(rec)
            by_name_size.add((name.lower(), x.get("fileSizeInByte")))
        out = []
        for rel, ex in files:
            name = rel.rsplit("/", 1)[-1]
            t = parse_time(ex.get("t"))
            cam = _norm_cam(ex.get("make"), ex.get("model"))
            item = {"file": rel, "name": name, "size": ex.get("size"), "time": t.isoformat() if t else None,
                    "camera": cam_label(ex.get("make"), ex.get("model")),
                    "status": "none", "reason": "Kein passendes Foto in Immich", "kind": "nomatch" if t else "notime", "target": None,
                    "xmp": ({**ex["xmp"]["sum"], "file": ex["xmp"]["file"]} if ex.get("xmp") else None),
                    "aae": ({**ex["aae"]["sum"], "file": ex["aae"]["file"]} if ex.get("aae") else None)}
            out.append(item)
            if (name.lower(), ex.get("size")) in by_name_size:
                item |= {"status": "present", "reason": "Datei ist schon in Immich", "kind": "present"}
                continue
            # candidates with the same name stem; the exact same name only when it is another file
            # (other size: e.g. a recompressed copy from the phone/iCloud) - not the file itself
            def other_file(c):
                if (c[0].get("originalFileName") or "").lower() != name.lower() or fake_of and fake_of(c[0]):
                    return True
                sz = (c[0].get("exifInfo") or {}).get("fileSizeInByte")
                return bool(sz) and bool(ex.get("size")) and sz != ex.get("size")
            cands = [c for c in by_stem.get(stem_key(name), []) if other_file(c)]
            cam_ok = lambda c: not cam or not c[2] or c[2] == cam  # noqa: E731

            def dt(c):
                return abs((c[1] - t).total_seconds()) if (t and c[1]) else None

            def cand_list(cs):  # the photos it could be, nearest in time first (for the image comparison)
                cs = sorted(cs, key=lambda c: dt(c) if dt(c) is not None else 1e12)[:MAX_CANDS]
                return [self.asset_info(c[0], fake_of) | {"delta": dt(c)} for c in cs]

            sure = [c for c in cands if dt(c) is not None and dt(c) <= TOL and cam_ok(c)]
            if len(sure) == 1:
                same = (sure[0][0].get("originalFileName") or "").lower() == name.lower()
                item |= {"status": "sure", "target": self.asset_info(sure[0][0], fake_of), "kind": "recompressed" if same else "nametime",
                         "reason": "Name und Aufnahmezeit passen" + (" – in Immich als andere Datei (z. B. neu komprimiert)" if same else "")}
                continue
            if len(sure) > 1:
                best = min(sure, key=lambda c: (0 if fake_of and fake_of(c[0]) else 1, dt(c)))
                item |= {"status": "unsure", "reason": f"{len(sure)} Fotos mit gleichem Namen und gleicher Zeit", "kind": "several",
                         "target": self.asset_info(best[0], fake_of), "cands": cand_list(sure)}
                continue
            # the same name from another camera is another photo (Canon and iPhone both count IMG_0001 ...)
            named = [c for c in cands if cam_ok(c)]
            other_cam = len(cands) - len(named)
            if named:
                # whole hours off to the second (up to 14 h): a camera clock in another time zone /
                # summer time - far likelier than a photo of the same name a few minutes away
                def zoned(c):
                    d = dt(c)
                    return d is not None and 1800 <= d <= 14 * 3600 and abs(d - round(d / 3600) * 3600) <= TOL
                best = min(named, key=lambda c: (0 if zoned(c) else 1, dt(c) if dt(c) is not None else 1e12))
                d = dt(best)
                why = f"Name passt, Zeit weicht um {fmt_delta(d)} ab" if d is not None else "Name passt, Aufnahmezeit unbekannt"
                if len(named) > 1:
                    why += f" ({len(named)} Fotos mit diesem Namen)"
                # whole hours off: mostly the camera clock in another time zone
                kind = "nametime_unknown" if d is None else "timezone" if zoned(best) else "timeoff"
                item |= {"status": "unsure", "reason": why, "kind": kind, "target": self.asset_info(best[0], fake_of), "cands": cand_list(named)}
                continue
            if t and cam:
                s = int(t.timestamp())
                timed = [c for k in range(s - int(TOL), s + int(TOL) + 1) for c in by_sec.get(k, []) if c[2] == cam]
                if len(timed) == 1:
                    same = (timed[0][0].get("originalFileName") or "").lower() == name.lower()
                    item |= {"status": "unsure", "reason": "Name, Aufnahmezeit und Kamera passen – Dateigröße in Immich unbekannt, vielleicht dieselbe Datei"
                             if same else "Aufnahmezeit und Kamera passen, Name anders", "kind": "sizeunknown" if same else "othername",
                             "target": self.asset_info(timed[0][0], fake_of), "cands": cand_list(timed)}
                    continue
                elif len(timed) > 1:
                    item |= {"reason": f"{len(timed)} Fotos mit gleicher Zeit – nicht eindeutig", "kind": "ambiguous"}
                    continue
            if other_cam:
                cams = sorted({cam_label((c[0].get("exifInfo") or {}).get("make"), (c[0].get("exifInfo") or {}).get("model")) or "?" for c in cands})
                item |= {"reason": f"Kein passendes Foto – nur {other_cam} gleichnamige{'s' if other_cam == 1 else ''} Foto{'' if other_cam == 1 else 's'} "
                                   f"einer anderen Kamera ({', '.join(cams[:3])})",
                         "kind": "othercam"}
        out.sort(key=lambda i: (ORDER[i["status"]], i["time"] or "", i["file"]))
        return out

    def drop(self, files):
        files = set(files)
        for it in self.state["items"]:
            if it["file"] in files:
                it |= {"status": "present", "reason": "Zugeordnet und hochgeladen", "kind": "uploaded"}
        counts = {}
        for it in self.state["items"]:
            counts[it["status"]] = counts.get(it["status"], 0) + 1
        self.state["counts"] = counts
        self.save()

    def save(self):
        keep = {k: self.state.get(k) for k in ("items", "counts", "scannedAt", "seconds", "files", "path")}
        self.path.write_text(json.dumps(keep))

    # ------------------------------------------------------------- thumbnails
    def thumb(self, rel: str, large: bool = False) -> bytes | None:
        """a small JPEG of a file in the import folder (its embedded preview);
        large: up to 1600 px (the big view when hovering)"""
        p = self.resolve(rel)
        import hashlib
        st = p.stat()
        key = hashlib.sha1(f"{rel}|{st.st_size}|{st.st_mtime}".encode()).hexdigest()[:20] + ("-l" if large else "")
        cp = self.thumbs / f"{key}.jpg"
        if cp.exists():
            return cp.read_bytes()
        data = None
        for tag in ("PreviewImage", "JpgFromRaw", "ThumbnailImage"):
            r = subprocess.run(["exiftool", "-b", f"-{tag}", "--", str(p)], capture_output=True, timeout=60)
            if r.returncode == 0 and r.stdout[:3] == b"\xff\xd8\xff":
                data = r.stdout
                break
        from PIL import Image, ImageOps
        import io
        try:
            src = io.BytesIO(data) if data else p
            im = Image.open(src)
            if data:  # embedded previews follow the main image's orientation tag
                o = subprocess.run(["exiftool", "-n", "-s3", "-Orientation", "--", str(p)], capture_output=True, timeout=30).stdout.strip()
                rot = {b"3": 180, b"6": 270, b"8": 90}.get(o)
                im = im.rotate(rot, expand=True) if rot else im
            else:
                im = ImageOps.exif_transpose(im)
            im.thumbnail((1600, 1600) if large else (400, 400))
            buf = io.BytesIO()
            im.convert("RGB").save(buf, "JPEG", quality=85 if large else 80)
        except Exception as e:
            log.info("import thumb %s: %s", rel, e)
            return None
        cp.write_bytes(buf.getvalue())
        return buf.getvalue()


def _sig(g: np.ndarray) -> np.ndarray:
    a = cv2.resize(g, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    a = cv2.GaussianBlur(a, (3, 3), 0)
    a -= a.mean()
    return a / (a.std() + 1e-6)


def _gray(data: bytes) -> np.ndarray:
    g = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE)
    if g is None:  # e.g. a format this OpenCV cannot read
        from PIL import Image
        import io
        g = np.asarray(Image.open(io.BytesIO(data)).convert("L"))
    return g


def apply_geo(g: np.ndarray, geo: dict | None) -> np.ndarray:
    """the original's preview as an edit shows it: mirrored, turned clockwise, cropped
    (the order of engine.source_uv; straightening is left out - a few degrees hardly matter)"""
    if not geo:
        return g
    if geo.get("flip"):
        g = g[:, ::-1]
    g = np.rot90(g, -(int(geo.get("rot") or 0) % 4))
    c = geo.get("crop")
    if c and len(c) == 4 and (c[2] < 0.999 or c[3] < 0.999):
        H, W = g.shape[:2]
        x0, y0 = int(round(c[0] * W)), int(round(c[1] * H))
        x1, y1 = max(x0 + 4, int(round((c[0] + c[2]) * W))), max(y0 + 4, int(round((c[1] + c[3]) * H)))
        g = g[max(0, y0):min(H, y1), max(0, x0):min(W, x1)]
    return np.ascontiguousarray(g)


def image_sim(a: bytes, b: bytes, geo: dict | None = None) -> float:
    """how alike two pictures are (correlation of tiny grey versions, -1..1), the first
    turned whichever way fits best - tone edits and sizes hardly matter, other photos do.
    geo: the original's edit (crop, mirror, turn from an AAE) - the photo in Immich shows it"""
    ga, sb = _gray(a), _sig(_gray(b))
    best = max((_sig(np.rot90(ga, k)) * sb).mean() for k in range(4))
    if geo:
        ge = apply_geo(ga, geo)
        best = max(best, max((_sig(np.rot90(ge, k)) * sb).mean() for k in range(4)))
    return float(best)


def decide_by_image(it: dict):
    cs = sorted((c for c in it.get("cands") or [] if c.get("sim") is not None), key=lambda c: -c["sim"])
    if not cs:
        return
    b = cs[0]
    # by time: the candidate the name / time matching chose (nearest in time; whole hours
    # off with the same minutes and seconds = a time zone - a strong sign)
    tid = (it.get("target") or {}).get("id")
    by_time = next((c for c in cs if c["id"] == tid), None)
    if by_time is not None and b is not by_time and b["sim"] < SIM_SURE and (b["sim"] < SIM_LOW or b["sim"] - by_time["sim"] < SIM_GAP or it.get("kind") == "timezone"):
        # the comparison does not tell them apart (e.g. a scan, cropped or edited): time decides
        b = by_time
    pct = f"{round(max(0.0, b['sim']) * 100)} %"
    target = {k: v for k, v in b.items() if k not in ("delta", "sim")}
    it["sim"] = b["sim"]
    alike = [c for c in cs if c["sim"] >= SIM_SURE]
    if b["sim"] >= SIM_SURE and len(alike) == 1:
        it |= {"status": "sure", "target": target, "kind": "image", "reason": f"Bildvergleich: dasselbe Foto ({pct}) – {it['reason']}"}
    elif len(alike) > 1:
        # the same picture several times in Immich (uploaded twice): any is right - the nearest in time
        near = min(alike, key=lambda c: c["delta"] if c.get("delta") is not None else 1e12)
        it |= {"status": "sure", "kind": "duplicates", "target": {k: v for k, v in near.items() if k not in ("delta", "sim")},
               "reason": f"Bildvergleich: dasselbe Foto liegt {len(alike)}× in Immich (Duplikat) – das zeitlich nächste gewählt"}
    elif b["sim"] < SIM_LOW:
        it |= {"target": target, "lowsim": True, "reason": f"Bild weicht ab (Bildvergleich {pct}) – {it['reason']}"}
    else:
        it |= {"target": target, "reason": f"{it['reason']} · Bildvergleich {pct}"}


def mime_of(name: str) -> str:
    ext = name.rsplit(".", 1)[-1].lower()
    return {"cr2": "image/x-canon-cr2", "cr3": "image/x-canon-cr3", "nef": "image/x-nikon-nef", "arw": "image/x-sony-arw",
            "dng": "image/x-adobe-dng", "heic": "image/heic"}.get(ext) or mimetypes.guess_type(name)[0] or "application/octet-stream"
