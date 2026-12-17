"""Backup of what only Darkroom keeps (everything else lives in Immich): drafts of unsaved
edits, own presets and Auto profiles, server and AI settings, the browser settings.

A backup is one zip (darkroom-backup-YYYYMMDD-HHMMSS[-label].zip) with a manifest.json.
Automatic backups every N days, the last K are kept; export (download) and import
(upload, restore) from the settings page."""
from __future__ import annotations

import asyncio
import io
import json
import logging
import re
import time
import zipfile
from datetime import datetime
from pathlib import Path

log = logging.getLogger("darkroom.backup")

FILES = ["presets.json", "auto-presets.json", "server_settings.json", "ai_settings.json", "shared_settings.json", "client_settings.json", "start_presets.json"]
DIRS = ["drafts"]
NAME_RE = re.compile(r"^darkroom-backup-\d{8}-\d{6}(-[a-z0-9-]{1,24})?\.zip$")
MAX_IMPORT = 200 << 20          # a backup is small (JSON); refuse anything huge
MAX_MEMBER = 20 << 20
DEFAULTS = {"enabled": True, "days": 7, "keep": 10}


class Backups:
    def __init__(self, data_dir: Path, backup_dir: Path | None = None, version: str = "?"):
        self.data = Path(data_dir)
        self.dir = Path(backup_dir) if backup_dir else self.data / "backups"
        self.cfg_path = self.data / "backup.json"
        self.version = version
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None

    # ---------------------------------------------------------------- settings
    def settings(self) -> dict:
        c = dict(DEFAULTS)
        try:
            j = json.loads(self.cfg_path.read_text())
            c.update({k: j[k] for k in ("enabled", "days", "keep", "last", "lastError") if k in j})
        except Exception:
            pass
        return c

    def set_settings(self, body: dict) -> dict:
        c = self.settings()
        if "enabled" in body:
            c["enabled"] = bool(body["enabled"])
        for k, lo, hi in (("days", 1, 365), ("keep", 1, 100)):
            if k in body:
                v = body[k]
                if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
                    raise ValueError(f"{k}: {lo}–{hi}")
                c[k] = v
        self._write_cfg(c)
        self.prune(c["keep"])
        return c

    def _write_cfg(self, c: dict):
        tmp = self.cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(c))
        tmp.replace(self.cfg_path)

    # ---------------------------------------------------------------- list / create
    def list(self) -> list[dict]:
        out = []
        if self.dir.is_dir():
            for p in self.dir.iterdir():
                if NAME_RE.match(p.name):
                    st = p.stat()
                    out.append({"name": p.name, "size": st.st_size, "time": st.st_mtime, "auto": "-auto" in p.name,
                                "label": (p.stem.split("-", 4)[4] if p.stem.count("-") >= 4 else None)})
        out.sort(key=lambda x: x["name"], reverse=True)
        return out

    def path(self, name: str) -> Path:
        if not NAME_RE.match(name or ""):
            raise ValueError("Ungültiger Name")
        p = self.dir / name
        if not p.is_file():
            raise FileNotFoundError(name)
        return p

    def build(self) -> tuple[bytes, dict]:
        """the zip of the current state (in memory: it is small)"""
        buf = io.BytesIO()
        counts = {"drafts": 0, "files": []}
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f in FILES:
                p = self.data / f
                if p.is_file():
                    z.write(p, f)
                    counts["files"].append(f)
            for d in DIRS:
                for p in sorted((self.data / d).glob("*.json")):
                    z.write(p, f"{d}/{p.name}")
                    counts[d] += 1
            man = {"app": "darkroom-for-immich", "kind": "backup", "format": 1, "version": self.version,
                   "created": datetime.now().isoformat(timespec="seconds"), **counts}
            z.writestr("manifest.json", json.dumps(man, indent=1))
        return buf.getvalue(), man

    def create(self, label: str = "") -> dict:
        data, man = self.build()
        self.dir.mkdir(parents=True, exist_ok=True)
        name = f"darkroom-backup-{datetime.now():%Y%m%d-%H%M%S}{'-' + label if label else ''}.zip"
        tmp = self.dir / (name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(self.dir / name)
        log.info("backup %s (%d drafts, %s)", name, man["drafts"], ", ".join(man["files"]))
        return {"name": name, "size": len(data), **man}

    def prune(self, keep: int | None = None):
        """keep the newest K automatic backups (manual ones and those made before an import
        stay until deleted by hand)"""
        keep = keep or self.settings()["keep"]
        for b in [x for x in self.list() if x["auto"]][keep:]:
            try:
                (self.dir / b["name"]).unlink()
            except OSError:
                pass

    def delete(self, name: str):
        self.path(name).unlink()

    # ---------------------------------------------------------------- restore
    @staticmethod
    def check(data: bytes) -> tuple[zipfile.ZipFile, dict]:
        if len(data) > MAX_IMPORT:
            raise ValueError("Datei zu groß für eine Darkroom-Sicherung")
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            man = json.loads(z.read("manifest.json"))
        except Exception:
            raise ValueError("Keine Darkroom-Sicherung (ZIP mit manifest.json erwartet)")
        if man.get("app") != "darkroom-for-immich" or man.get("kind") != "backup":
            raise ValueError("Keine Darkroom-Sicherung")
        if man.get("format", 0) > 1:
            raise ValueError("Sicherung aus einer neueren Darkroom-Version")
        return z, man

    def restore(self, data: bytes, drafts: str = "merge") -> dict:
        """files are replaced; drafts are merged (same photo: the backup's wins) or replaced"""
        z, man = self.check(data)
        files, new_drafts = {}, {}
        for info in z.infolist():
            n = info.filename
            if info.is_dir() or n == "manifest.json":
                continue
            if info.file_size > MAX_MEMBER:
                raise ValueError(f"{n}: zu groß")
            if n in FILES:
                files[n] = z.read(info)
            elif re.fullmatch(r"drafts/[0-9a-f-]{8,64}\.json", n):
                new_drafts[n.split("/", 1)[1]] = z.read(info)
            else:
                continue  # unknown entries (e.g. from a newer version) are left out
        for n, b in {**files, **new_drafts}.items():
            json.loads(b)  # every file is JSON - else nothing is written
        for n, b in files.items():
            tmp = self.data / (n + ".tmp")
            tmp.write_bytes(b)
            tmp.replace(self.data / n)
        dd = self.data / "drafts"
        dd.mkdir(parents=True, exist_ok=True)
        if drafts == "replace":
            for p in dd.glob("*.json"):
                if p.name not in new_drafts:
                    p.unlink()
        for n, b in new_drafts.items():
            (dd / n).write_bytes(b)
        log.info("restored backup of %s: %s, %d drafts", man.get("created"), ", ".join(files), len(new_drafts))
        return {"created": man.get("created"), "files": sorted(files), "drafts": len(new_drafts)}

    # ---------------------------------------------------------------- automatic
    def due(self, now: float | None = None) -> bool:
        c = self.settings()
        return c["enabled"] and (now or time.time()) - (c.get("last") or 0) >= c["days"] * 86400

    async def run_auto(self, run_in_thread) -> dict | None:
        async with self._lock:
            if not self.due():
                return None
            c = self.settings()
            try:
                res = await run_in_thread(self.create, "auto")
                c.update(last=time.time(), lastError=None)
                await run_in_thread(self.prune, c["keep"])
                return res
            except Exception as e:
                log.warning("automatic backup failed: %s", e)
                c["lastError"] = str(e)[:300]  # shown in the settings; tried again within the hour
            finally:
                self._write_cfg(c)

    def start(self, run_in_thread):
        async def loop():
            await asyncio.sleep(60)
            while True:
                try:
                    await self.run_auto(run_in_thread)
                except Exception as e:  # never stop the loop
                    log.warning("backup loop: %s", e)
                await asyncio.sleep(3600)
        if not self._task:
            self._task = asyncio.create_task(loop())
