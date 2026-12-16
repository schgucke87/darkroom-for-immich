"""Import from the phone or the computer: files chosen in the browser (a memory
card in a USB reader, a folder) are sent to Darkroom in pieces and from there
uploaded to Immich.

Resumable: a file is known by its name, size and modification time.  The
pieces collect in DATA/uploads/<key>.part; after a dropped connection (or a
reloaded page and the same files chosen again) the upload goes on where it
stopped, and files that reached Immich already are skipped (done.json).
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from pathlib import Path

from . import engine as E

# what a camera, a phone or a folder of photos holds and Immich takes
EXTS = E.RAW_EXTENSIONS | {"jpg", "jpeg", "heic", "heif", "tif", "tiff", "png", "webp", "avif",
                           "mp4", "mov", "m4v", "avi", "mts", "m2ts", "3gp", "mkv", "webm"}
MAX_SIZE = 20 * 1024**3       # one file (long videos)
MAX_CHUNK = 32 * 1024**2      # one piece
KEEP_DONE = 90 * 86400        # remembered as uploaded
KEEP_PART = 7 * 86400         # unfinished pieces


def ext_of(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def clean_name(name: str) -> str:
    """Only the file name (a folder upload sends "DCIM/100CANON/IMG_0001.CR3")."""
    n = re.split(r"[\\/]", str(name or ""))[-1].strip()
    n = re.sub(r"[\x00-\x1f]", "", n)
    if not n or n in (".", "..") or len(n) > 255:
        raise ValueError("Ungültiger Dateiname")
    return n


class Uploads:
    def __init__(self, data: Path):
        self.dir = data / "uploads"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.done_path = self.dir / "done.json"
        self.lock = threading.Lock()
        try:
            self.done: dict = json.loads(self.done_path.read_text())
        except Exception:
            self.done = {}
        self.prune()

    @staticmethod
    def key(name: str, size: int, mtime: int) -> str:
        return hashlib.sha1(f"{name}\0{int(size)}\0{int(mtime)}".encode()).hexdigest()[:32]

    def part(self, key: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}", key or ""):
            raise ValueError("Unbekannter Upload")
        return self.dir / f"{key}.part"

    def meta_path(self, key: str) -> Path:
        return self.part(key).with_suffix(".json")

    def meta(self, key: str) -> dict:
        try:
            return json.loads(self.meta_path(key).read_text())
        except Exception:
            raise ValueError("Unbekannter Upload") from None

    def begin(self, f: dict) -> dict:
        """One file of the list: its key, how much is here already, whether it is in Immich."""
        name = clean_name(f.get("name"))
        size, mtime = int(f.get("size") or 0), int(f.get("mtime") or 0)
        if ext_of(name) not in EXTS:
            return {"name": name, "skip": "Dateityp wird nicht importiert"}
        if size <= 0 or size > MAX_SIZE:
            return {"name": name, "skip": "Leere oder zu große Datei"}
        k = self.key(name, size, mtime)
        if d := self.done.get(k):
            return {"name": name, "key": k, "offset": size, "done": d}
        p = self.part(k)
        if not p.exists():
            p.write_bytes(b"")
        self.meta_path(k).write_text(json.dumps({"name": name, "size": size, "mtime": mtime}))
        off = p.stat().st_size
        if off > size:  # cannot be: start again
            p.write_bytes(b"")
            off = 0
        return {"name": name, "key": k, "offset": off}

    def append(self, key: str, offset: int, data: bytes) -> int:
        m = self.meta(key)
        p = self.part(key)
        with self.lock:
            have = p.stat().st_size if p.exists() else 0
            if offset != have:
                raise OffsetError(have)
            if have + len(data) > m["size"]:
                raise ValueError("Mehr Daten als die Datei groß ist")
            with open(p, "ab") as fh:
                fh.write(data)
            return have + len(data)

    def complete(self, key: str) -> tuple[Path, dict]:
        m = self.meta(key)
        p = self.part(key)
        if not p.exists() or p.stat().st_size != m["size"]:
            raise OffsetError(p.stat().st_size if p.exists() else 0)
        return p, m

    def finished(self, key: str, info: dict):
        with self.lock:
            self.done[key] = {**info, "t": int(time.time())}
            self._store()
        for q in (self.part(key), self.meta_path(key)):
            q.unlink(missing_ok=True)

    def forget(self, key: str):
        """The asset is gone from Immich (trash emptied): upload it again."""
        with self.lock:
            if self.done.pop(key, None) is not None:
                self._store()

    def _store(self):
        tmp = self.done_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.done))
        tmp.replace(self.done_path)

    def prune(self):
        now = time.time()
        with self.lock:
            old = [k for k, v in self.done.items() if now - v.get("t", 0) > KEEP_DONE]
            for k in old:
                del self.done[k]
            if old:
                self._store()
        for p in self.dir.glob("*.part"):
            try:
                if now - p.stat().st_mtime > KEEP_PART:
                    p.unlink()
                    p.with_suffix(".json").unlink(missing_ok=True)
            except OSError:
                pass


class OffsetError(Exception):
    def __init__(self, have: int):
        super().__init__(f"Offset {have}")
        self.have = have
