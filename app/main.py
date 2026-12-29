"""Darkroom for Immich - web app for developing / editing photos stored in Immich.

Copyright (C) 2026 schgucke87 and contributors.  Free software under the GNU Affero
General Public License v3.0 (see LICENSE); not affiliated with Immich or FUTO."""
from __future__ import annotations

import asyncio
import contextlib
import gc
import hashlib
import io
import json
import re
import logging
import math
import os
import base64
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
import zlib
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import httpx
import numpy as np
from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import engine as E
from . import lens as LZ
from . import dngsize as DS
from . import dngview as DV
from . import merge as MG
from . import denoise as DN
from . import helper as HP
from . import depth as DP
from . import retouch as RT
from . import accel as AC
from . import gpuinfo as GI
from . import scene as SC
from . import rotation as RO
from . import duplicates as DU
from . import albumgaps as AG
from . import memgate as MM
from . import immichpause as IP
from . import aae as AAE
from . import notify as NT
from . import auto as AU
from . import xmpexport as XE
from . import printing as PR
from . import video as VID
from . import fakeraw as FR
from . import importer as IM
from . import xmpimport as XI
from . import backup as BK
from . import upload as UP
from . import eta as ET
from .auth import Auth, safe_next, slow_fail
from .cleanup import Cleanup
from .geotag import DawarichError, Geotagger
from .immich import Immich, ImmichError, from_env

log = logging.getLogger("darkroom")
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))

DATA = Path(os.environ.get("DATA_DIR", "/data"))
PROXY_SIZE = int(os.environ.get("PROXY_SIZE", "2048"))
CACHE_MB = int(os.environ.get("CACHE_MB", "2000"))
PROXY_CACHE_MB = int(os.environ.get("PROXY_CACHE_MB", "1500"))  # ready previews (~5-12 MB each)
MEM_IMAGES = int(os.environ.get("MEM_IMAGES", "2"))  # default; changeable in the settings page
MEM_MAX = 6
APP_PASSWORD = os.environ.get("APP_PASSWORD", "")
META_KEY = "darkroom"
STATIC = Path(__file__).resolve().parent.parent / "static"


def _app_version() -> str:
    """Fingerprint of the shipped code: changes with every new image."""
    h = hashlib.sha256()
    root = Path(__file__).resolve().parent.parent
    for f in sorted([*STATIC.rglob("*"), *(root / "app").glob("*.py")]):
        if f.is_file():
            h.update(str(f.relative_to(root)).encode())
            h.update(f.read_bytes())
    return h.hexdigest()[:12]


APP_VERSION = os.environ.get("APP_VERSION") or _app_version()
# AGPL-3.0 section 13: users of the web app can get its source.  Point this at your own
# repository when you run a modified version for others.
SOURCE_URL = os.environ.get("SOURCE_URL") or "https://github.com/schgucke87/darkroom-for-immich"

(DATA / "originals").mkdir(parents=True, exist_ok=True)
(DATA / "drafts").mkdir(parents=True, exist_ok=True)
(DATA / "proxies").mkdir(parents=True, exist_ok=True)
(DATA / "depth").mkdir(parents=True, exist_ok=True)
(DATA / "erase").mkdir(parents=True, exist_ok=True)
(DATA / "aimask").mkdir(parents=True, exist_ok=True)
KINDS = FR.init(DATA)  # what RAW-named files really hold (fake RAWs)
AC.configure(DATA)
HP.configure(DATA)
SC.configure(DATA)
# backups: BACKUP_DIR, else a folder mounted at /backups (e.g. another disk/share), else DATA/backups
_bdir = os.environ.get("BACKUP_DIR") or ("/backups" if os.path.ismount("/backups") else None)
backups = BK.Backups(DATA, Path(_bdir) if _bdir else None, APP_VERSION)

app = FastAPI(title="Darkroom for Immich")
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=4)
immich: Immich | None = None


@app.on_event("startup")
async def _startup():
    global immich
    immich = from_env()
    geotag.start()
    backups.start(run_in_threadpool)
    pauser.start(immich)
    _bg(_push_loop())
    _bg(_resume_jobs())


_bg_tasks: set = set()

# ------------------------------------------------------------------ jobs that survive a restart / update
# Saving to Immich, "Auto verbessern" for many photos and KI-Entrauschen keep their queues in
# DATA_DIR/jobs; after a restart they go on where they stopped (what was done is not done again).
JOBS_DIR = DATA / "jobs"


CRASHED = os.environ.get("DARKROOM_CRASHED")  # "oom" or "signal N": see serve.py
_started = time.time()


def _jobs_save(name: str, data):
    try:
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        p = JOBS_DIR / f"{name}.json"
        if not data:
            p.unlink(missing_ok=True)
            return
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(p)
    except OSError as e:
        log.warning("jobs %s not kept: %s", name, e)


def _jobs_load(name: str):
    try:
        return json.loads((JOBS_DIR / f"{name}.json").read_text())
    except (OSError, ValueError):
        return None


async def _resume_jobs():
    await asyncio.sleep(2)
    try:
        q = _jobs_load("save-queue") or []
        for e in q:
            if isinstance(e, dict) and isinstance(e.get("id"), str):
                batch.add([e["id"]], {k: v for k, v in e.items() if k != "id"})
        if q:
            log.info("resumed saving: %d photos", len(q))
        for j in (_jobs_load("auto") or {}).values():
            auto_jobs.resume(j)
        for jid, j in (_jobs_load("denoise") or {}).items():
            merges.resume_denoise(jid, j)
    except Exception:  # noqa: BLE001
        log.exception("resuming jobs")


def _bg(coro):
    t = asyncio.create_task(coro)
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)


@app.on_event("shutdown")
async def _shutdown():
    if immich:
        await pauser.close()
        await immich.close()
    if geotag.dawarich:
        await geotag.dawarich.close()


# ------------------------------------------------------------------ auth
auth = Auth(APP_PASSWORD, DATA, float(os.environ.get("SESSION_DAYS", "30") or 30), os.environ.get("APP_USERNAME", ""))
if auth.enabled and not auth.username:
    log.warning("APP_USERNAME ist nicht gesetzt – empfohlen: Benutzername zusätzlich zum Passwort")
if not auth.enabled:
    log.warning("APP_PASSWORD ist nicht gesetzt - die App ist ohne Anmeldung erreichbar")


# Browser protection on every answer (login page, app, API, also refusals): only Darkroom's own
# scripts, no embedding in other sites (clickjacking), no MIME guessing. Images also from the
# OpenStreetMap tiles of the location map; blob: for previews and downloads. CSP replaces the
# policy (CSP=off: none) - e.g. for a modified version that needs more.
CSP = os.environ.get("CSP") or (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' blob: data: https://tile.openstreetmap.org; media-src 'self' blob:; connect-src 'self'; "
    "worker-src 'self'; manifest-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; "
    "form-action 'self'; frame-ancestors 'none'")
SECURITY_HEADERS = {
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",  # (the map tiles want the origin)
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}


def _secure(resp):
    for k, v in SECURITY_HEADERS.items():
        resp.headers.setdefault(k, v)
    if CSP.lower() != "off":
        resp.headers.setdefault("Content-Security-Policy", CSP)
    return resp


@app.middleware("http")
async def auth_guard(request: Request, call_next):
    stop = await auth.guard(request)
    if stop is not None:
        return _secure(stop)
    try:
        resp = await call_next(request)
    except ImmichError as e:
        return _secure(JSONResponse({"error": str(e)}, status_code=502 if e.status >= 500 else e.status))
    _secure(resp)
    # App code must never be served stale from a browser or proxy cache:
    # revalidate every time (cheap 304 thanks to ETag). Icons may be cached.
    path = request.url.path
    if path.startswith("/static/") and not path.startswith("/static/icons/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/login")
async def login_form(next: str = "/"):
    if not auth.enabled:
        return RedirectResponse("/", status_code=303)
    return auth.login_page(safe_next(next))


@app.post("/login")
async def login(request: Request):
    if not auth.enabled:
        return RedirectResponse("/", status_code=303)
    form = await request.form()
    nxt = safe_next(str(form.get("next") or "/"))
    cid = auth.client_id(request)
    wait = auth.locked(cid)
    if wait:
        log.warning("login locked for %s (%ss)", cid, wait)
        return auth.login_page(nxt, f"Zu viele Fehlversuche. Bitte in {max(1, wait // 60)} Minuten erneut versuchen.", 429)
    if not auth.check(str(form.get("username") or ""), str(form.get("password") or "")):
        auth.fail(cid)
        log.warning("failed login from %s", cid)
        await slow_fail()
        return auth.login_page(nxt, "Benutzername oder Passwort falsch." if auth.username else "Falsches Passwort.", 401)
    auth.succeed(cid)
    resp = RedirectResponse(nxt, status_code=303)
    auth.set_cookie(resp, request, remember=form.get("remember") == "1")
    return resp


@app.post("/api/logout")
async def logout():
    resp = JSONResponse({"ok": True})
    auth.clear_cookie(resp)
    return resp


@app.exception_handler(ImmichError)
async def _immich_error(_req, e: ImmichError):
    return JSONResponse({"error": str(e)}, status_code=502 if e.status >= 500 else e.status)


# ------------------------------------------------------------------ image cache
class Loaded:
    def __init__(self, asset: dict, dec: E.Decoded):
        self.asset = asset
        self.img = dec.img
        self.mode = dec.mode
        self.look = dec.look
        self._maps = None
        self._proxy: dict[int, bytes] = {}
        self.lock = asyncio.Lock()
        self._depth = None
        self._lb = None
        self._dlock = threading.Lock()
        self._src = None  # [erase key, patched image, its blur maps or None, {size: proxy}]
        self._elock = threading.Lock()
        self._ai: dict[str, np.ndarray] = {}
        self._alock = threading.Lock()

    @property
    def maps(self):
        if self._maps is None:
            self._maps = E.blur_maps(self.img)
        return self._maps

    def lens_profile(self, recipe: dict, lens_id: str | None = None) -> dict | None:
        """lensfun correction grids for this photo, if the recipe uses them."""
        ln = (recipe or {}).get("lens") or {}
        if not ln.get("profile") and lens_id is None:
            return None
        H, W = self.img.shape[:2]
        return LZ.profile(self.asset.get("exifInfo") or {}, W, H, lens_id or ln.get("lensId"))

    def depth(self) -> np.ndarray:
        """depth map for the lens blur (computed once, kept on disk)"""
        with self._dlock:
            if self._depth is None:
                H, W = self.img.shape[:2]
                lw, lh = DP.lb_size(W, H)
                p = _depth_path(self.asset)
                d = DP.decode(p.read_bytes()) if p.exists() else None
                if d is None or d.shape != (lh, lw):
                    d = DP.estimate(self.img)
                    tmp = p.with_suffix(".tmp")
                    tmp.write_bytes(DP.encode(d))
                    tmp.replace(p)
                self._depth = d
            return self._depth

    def _erase_base(self, recipe: dict) -> str:
        # the lens settings belong to it: strokes are mapped through the correction
        lens = json.dumps((recipe or {}).get("lens") or {}, sort_keys=True)
        return hashlib.sha1(f"{self.asset.get('checksum') or self.asset['id']}|{lens}".encode()).hexdigest()

    def erase_key(self, recipe: dict) -> tuple[str | None, list]:
        """identity of the recipe's removals (None: nothing removed)"""
        ops = RT.clean_ops((recipe or {}).get("erase"))
        if not ops:
            return None, ops
        return hashlib.sha1(f"{self._erase_base(recipe)}|{json.dumps(ops, sort_keys=True)}".encode()).hexdigest(), ops

    def _patched(self, recipe: dict):
        key, ops = self.erase_key(recipe)
        if key is None:
            return None
        with self._elock:
            if self._src is None or self._src[0] != key:
                H, W = self.img.shape[:2]
                lctx = E.lens_ctx(E.merge_recipe(recipe, self.mode), self.lens_profile(recipe), W, H)
                img = RT.apply_erase(self.img, ops, lctx, DATA / "erase", self._erase_base(recipe))
                self._src = [key, img, None, {}]
            return self._src

    def source(self, recipe: dict):
        """(image, blur maps) to develop: the photo with the recipe's removals"""
        s = self._patched(recipe)
        if s is None:
            return self.img, self.maps
        with self._elock:
            if s[2] is None:
                s[2] = E.blur_maps(s[1])
            return s[1], s[2]

    def erase_proxy(self, recipe: dict, size: int) -> bytes:
        """preview payload of the photo with its removals"""
        s = self._patched(recipe)
        if s is None:
            return self.proxy_payload(size)
        with self._elock:
            if size not in s[3]:
                H, W = self.img.shape[:2]
                s[3][size] = build_proxy(s[1], self.mode, W, H, size, self.look)
            return s[3][size]

    def ai_map(self, kind: str) -> np.ndarray:
        """AI mask map (sky / subject), computed once and kept on disk"""
        import cv2

        with self._alock:
            if kind not in self._ai:
                H, W = self.img.shape[:2]
                aw, ah = RT.ai_size(W, H)
                p = _aimask_path(self.asset, kind)
                m = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE) if p.exists() else None
                if m is None or m.shape != (ah, aw):
                    m = RT.KINDS[kind](self.img)
                    tmp = p.with_name(p.stem + ".tmp.png")
                    cv2.imwrite(str(tmp), m)
                    tmp.replace(p)
                self._ai[kind] = m
            return self._ai[kind]

    def ai_maps(self, recipe: dict) -> dict:
        """the AI maps the recipe's masks use (a mask whose model is missing stays empty)"""
        out = {}
        kinds = RT.ai_kinds(recipe)
        inf = RT.info() if kinds else {}
        for k in kinds:
            if inf[k]["available"]:
                try:
                    out[k] = self.ai_map(k)
                except Exception:
                    log.exception("AI mask %s failed", k)
        return out

    def develop(self, recipe: dict) -> dict:
        """keyword arguments for E.render_parallel"""
        img, maps = self.source(recipe)
        return {"img": img, "maps": maps, "mode": self.mode, "recipe": recipe, "lens": self.lens_profile(recipe),
                "lblur": self.lens_blur(recipe), "ai": self.ai_maps(recipe), "look": self.look}

    def lens_blur(self, recipe: dict) -> np.ndarray | None:
        """blur layer for the recipe's lens blur (None when off / no model)"""
        if not E.lens_blur_on(recipe) or not DP.info()["available"]:
            return None
        lb = recipe["lensBlur"]
        key = (lb["amount"], lb["focus"], lb["range"], lb.get("boost", 0), self.erase_key(recipe)[0])
        d = self.depth()
        with self._dlock:
            if self._lb and self._lb[0] == key:
                return self._lb[1]
        img, maps = self.source(recipe)
        lay = E.lens_blur_layer(img, d, recipe, maps)
        with self._dlock:
            self._lb = (key, lay)
        return lay

    def proxy_payload(self, size: int = PROXY_SIZE) -> bytes:
        if size not in self._proxy:
            H, W = self.img.shape[:2]
            self._proxy[size] = build_proxy(self.img, self.mode, W, H, size, self.look)
        return self._proxy[size]


def _pack_plane(a: np.ndarray, ch: int) -> bytes:
    """float16 plane -> row-wise delta (per channel) -> high bytes, low bytes.
    Neighbouring pixels are similar, so this compresses far better."""
    u = np.ascontiguousarray(a, np.float16).view(np.uint16).reshape(a.shape[0], -1)
    d = u.copy()
    d[:, ch:] -= u[:, :-ch]
    by = d.reshape(-1).view(np.uint8).reshape(-1, 2)
    return by[:, 1].tobytes() + by[:, 0].tobytes()


def build_proxy(img: np.ndarray, mode: str, full_w: int, full_h: int, size: int, look: dict | None = None) -> bytes:
    """Preview payload for the browser (format DRK2, gzip-compressed):
    linear RGB + blur maps as float16, delta + byte-split encoded."""
    import cv2
    import zlib

    p = E.resize_long(img, size)
    m = E.blur_maps(p)
    h, w = p.shape[:2]
    qw, qh = max(1, math.ceil(w / 4)), max(1, math.ceil(h / 4))
    c = cv2.resize(m["c"], (qw, qh), interpolation=cv2.INTER_AREA)
    t = m["t"] if m["t"].shape == (h, w) else cv2.resize(m["t"], (w, h), interpolation=cv2.INTER_LINEAR)
    # the edge-aware base keeps its edges: at the size it was computed at (the preview size, at most 2048)
    bh, bw = m["b"].shape
    parts = [_pack_plane(p, 3), _pack_plane(t, 1), _pack_plane(c, 1), _pack_plane(m["b"], 1)]
    header = {"w": w, "h": h, "qw": qw, "qh": qh, "bw": bw, "bh": bh, "mode": mode, "fullW": full_w, "fullH": full_h,
              "enc": "delta-split", "look": look}
    offs, pos = {}, 0
    for name, part in zip(("rgb", "t", "c", "b"), parts):
        offs[name] = pos
        pos += len(part)
    header["offsets"] = offs
    hj = json.dumps(header).encode()
    hj += b" " * ((-len(hj) - 8) % 4)
    body = b"DRK2" + struct.pack("<I", len(hj)) + hj + b"".join(parts)
    return gzip_parallel(body)  # gzip container -> browser decompresses


def gzip_parallel(data: bytes, level: int = 3, chunk: int = 2 << 20) -> bytes:
    """gzip in pieces compressed side by side (like pigz): one ordinary gzip
    stream - each piece ends on a byte boundary (sync flush), so the pieces of
    raw deflate simply follow one another.  About 4x faster on 4 cores."""
    import concurrent.futures as cf
    import zlib

    pieces = [data[i : i + chunk] for i in range(0, len(data), chunk)] or [b""]

    def one(k):
        co = zlib.compressobj(level, zlib.DEFLATED, -15)
        return co.compress(pieces[k]) + co.flush(zlib.Z_FINISH if k == len(pieces) - 1 else zlib.Z_SYNC_FLUSH)

    with cf.ThreadPoolExecutor(min(len(pieces), os.cpu_count() or 2)) as ex:
        body = b"".join(ex.map(one, range(len(pieces))))
    head = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff"
    return head + body + struct.pack("<II", zlib.crc32(data) & 0xFFFFFFFF, len(data) & 0xFFFFFFFF)


def _depth_path(asset: dict) -> Path:
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(f"{key}:depth:2".encode()).hexdigest()[:12]
    return DATA / "depth" / f"{asset['id']}-{name}.png"


def _aimask_path(asset: dict, kind: str) -> Path:
    key = asset.get("checksum") or asset["id"]
    ver = {"sky": 2}.get(kind, 1)  # sky 2: far trees and leaf green no longer sky
    name = hashlib.sha1(f"{key}:{kind}:{RT.AI_EDGE}:{ver}".encode()).hexdigest()[:12]
    return DATA / "aimask" / f"{asset['id']}-{kind}-{name}.png"


def _proxy_cache_path(asset: dict, size: int) -> Path:
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(f"{key}:{size}:5".encode()).hexdigest()[:16]
    return DATA / "proxies" / f"{asset['id']}-{name}.drk"


_proxy_locks: dict[str, asyncio.Lock] = {}


async def proxy_bytes(asset_id: str, size: int) -> bytes:
    """Preview payload: disk cache -> photo in memory -> fast preview decode."""
    if asset_id in _mem:
        ld = _mem[asset_id]
        path = _proxy_cache_path(ld.asset, size)
        if path.exists():
            os.utime(path)
            return path.read_bytes()
        data = await run_in_threadpool(ld.proxy_payload, size)
        _write_proxy(path, data)
        return data
    asset = await immich.asset(asset_id)
    if asset.get("type") != "IMAGE":
        raise HTTPException(400, "Nur Fotos können bearbeitet werden")
    path = _proxy_cache_path(asset, size)
    async with _proxy_locks.setdefault(f"{asset_id}:{size}", asyncio.Lock()):
        if path.exists():
            os.utime(path)
            return path.read_bytes()

        def work():
            dec, fw, fh = E.decode_preview(raw, asset.get("originalFileName", ""), size)
            return build_proxy(dec.img, dec.mode, fw, fh, size, dec.look), dec.mode

        async with MM.room_bg(MM.pixels(asset) * 25 / 2**20, "preview"):
            raw = await original_bytes(asset)
            t = time.time()
            data, mode = await run_in_threadpool(work)
            del raw
        log.info("preview %s (%s) in %.1fs, %d KB", asset_id, mode, time.time() - t, len(data) // 1024)
        _write_proxy(path, data)
        return data


def _write_proxy(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    _trim_dir(DATA / "proxies", PROXY_CACHE_MB)


_mem: "OrderedDict[str, Loaded]" = OrderedDict()
# full-size developments (saving, exporting, replacing the original) run one at a
# time: each one uses all cores anyway, and two at once would double the memory peak.
# Waiting is first come, first served: a save from the editor is next after the
# one running, not after the whole background queue.
_heavy = asyncio.Semaphore(1)
_dev = {"now": 0, "max": 0}  # full-size developments running (and the most at once, for the tests)


def _dev_in():
    _dev["now"] += 1
    _dev["max"] = max(_dev["max"], _dev["now"])


@contextlib.asynccontextmanager
async def heavy():
    async with _heavy:
        _dev_in()
        try:
            yield
        finally:
            _dev["now"] -= 1
_loading: dict[str, asyncio.Lock] = {}


def _orig_path(asset: dict) -> Path:
    ext = asset.get("originalFileName", "x.bin").rsplit(".", 1)[-1].lower()[:8]
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(key.encode()).hexdigest()
    return DATA / "originals" / f"{asset['id']}-{name[:12]}.{ext}"


def _trim_disk_cache():
    _trim_dir(DATA / "originals", CACHE_MB)


def _trim_dir(d: Path, mb: int):
    files = sorted(d.glob("*"), key=lambda p: p.stat().st_mtime)
    total = sum(p.stat().st_size for p in files)
    while files and total > mb * 1024 * 1024:
        p = files.pop(0)
        total -= p.stat().st_size
        p.unlink(missing_ok=True)


async def original_bytes(asset: dict) -> bytes:
    path = _orig_path(asset)
    if path.exists():
        os.utime(path)
        return path.read_bytes()
    data = await immich.download_original(asset["id"])
    if E.is_raw_name(asset.get("originalFileName") or ""):
        KINDS.put(asset["id"], FR.classify(data[:FR.HEAD]))
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    _trim_disk_cache()
    return data


async def _sniff(asset: dict, save: bool = True) -> str | None:
    """What a RAW-named file really is (None: not RAW-named or unreadable).
    Reads only the first bytes: from the cached original or a byte range."""
    if not E.is_raw_name(asset.get("originalFileName") or ""):
        return None
    kind = KINDS.get(asset["id"])
    if kind is None:
        try:
            kind = FR.classify(await _head_bytes(asset))
        except Exception as e:
            log.info("file type of %s unknown: %s", asset["id"], e)
            return None
        KINDS.put(asset["id"], kind, save=save)
    return kind


_sniffing: set[str] = set()


def _sniff_later(assets: list[dict]):
    """RAW-named files of a library page not checked yet: in the background, so
    the next listing shows them right (no RAW badge for a JPEG named .CR3)."""
    todo = [a for a in assets if a["id"] not in _sniffing and KINDS.get(a["id"]) is None
            and a.get("type") != "VIDEO" and E.is_raw_name(a.get("originalFileName") or "")]
    if not todo:
        return
    _sniffing.update(a["id"] for a in todo)

    async def run():
        sem = asyncio.Semaphore(4)

        async def one(a):
            async with sem:
                try:
                    await _sniff(a, save=False)
                finally:
                    _sniffing.discard(a["id"])

        await asyncio.gather(*(one(a) for a in todo), return_exceptions=True)
        KINDS.save()

    asyncio.create_task(run())


async def _head_bytes(asset: dict) -> bytes:
    path = _orig_path(asset)
    if path.exists():
        with open(path, "rb") as f:
            return f.read(FR.HEAD)
    return await immich.head_bytes(asset["id"], FR.HEAD)


async def load(asset_id: str, cache: bool = True) -> Loaded:
    """Decoded photo. cache=False (background saves) uses a cached copy if there
    is one but does not push the photo being edited out of memory."""
    if asset_id in _mem:
        _mem.move_to_end(asset_id)
        return _mem[asset_id]
    if MM.background.get():  # (before the lock: the editor must not wait behind it for memory)
        async with MM.room(MM.pixels(await immich.asset(asset_id)) * 45 / 2**20, "develop"):
            return await _load(asset_id, cache)
    return await _load(asset_id, cache)


async def _load(asset_id: str, cache: bool) -> Loaded:
    lock = _loading.setdefault(asset_id, asyncio.Lock())
    async with lock:
        if asset_id in _mem:
            return _mem[asset_id]
        asset = await immich.asset(asset_id)
        if asset.get("type") != "IMAGE":
            raise HTTPException(400, "Nur Fotos können bearbeitet werden")
        data = await original_bytes(asset)
        t = time.time()
        dec = await run_in_threadpool(E.decode_bytes, data, asset.get("originalFileName", ""))
        log.info("decoded %s (%s) in %.1fs", asset_id, dec.mode, time.time() - t)
        ld = Loaded(asset, dec)
        if not cache:
            return ld
        _mem[asset_id] = ld
        _evict_mem()
        return ld


_server_cfg: dict | None = None


def _mem_default() -> int:
    return max(1, min(MEM_MAX, MEM_IMAGES))


AUTO_BLOCKS = (10, 25, 50, 100)


def _auto_cfg(v) -> dict:
    """"Auto verbessern" for a selection: in steps, that many photos per block"""
    if not isinstance(v, dict) or not isinstance(v.get("steps"), bool) or isinstance(v.get("block"), bool) or v.get("block") not in AUTO_BLOCKS:
        raise ValueError("auto")
    return {"steps": v["steps"], "block": v["block"]}


def server_cfg() -> dict:
    """server-side settings from the settings page (DATA/server_settings.json)"""
    global _server_cfg
    if _server_cfg is None:
        c = {"memImages": _mem_default(), "mlUrl": SC.ML_DEFAULT, "auto": {"steps": True, "block": 25}, "pause": IP.DEFAULT, "dng": MG.DNG_MODES[0]}
        p = DATA / "server_settings.json"
        try:
            if p.exists():
                j = json.loads(p.read_text())
                v = j.get("memImages")
                if isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= MEM_MAX:
                    c["memImages"] = v
                if isinstance(j.get("mlUrl"), str):
                    c["mlUrl"] = j["mlUrl"]
                if "auto" in j:
                    c["auto"] = _auto_cfg(j["auto"])
                if "pause" in j:
                    c["pause"] = IP.clean(j["pause"])
                if j.get("dng") in MG.DNG_MODES:
                    c["dng"] = j["dng"]
        except Exception as e:
            log.warning("server settings unreadable: %s", e)
        _server_cfg = c
    return _server_cfg


pauser = IP.Pauser(JOBS_DIR / "immich-pause.json", lambda: server_cfg()["pause"])
pauser.on_change = lambda: _queues_cache.update(t=0.0)


def _evict_mem():
    n = server_cfg()["memImages"]
    dropped = False
    while len(_mem) > n:
        _mem.popitem(last=False)
        dropped = True
    if dropped:
        gc.collect()
        E._trim_heap()


def _rss_mb() -> int | None:
    try:
        for line in open("/proc/self/status"):
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) // 1024
    except Exception:
        pass
    return None


# ------------------------------------------------------------------ drafts / presets
def _draft_path(asset_id: str) -> Path:
    if not all(c in "0123456789abcdef-" for c in asset_id.lower()):
        raise HTTPException(400, "bad id")
    return DATA / "drafts" / f"{asset_id}.json"


def read_draft(asset_id: str) -> dict | None:
    """{recipe, editId}; older drafts were the bare recipe."""
    p = _draft_path(asset_id)
    if not p.exists():
        return None
    d = json.loads(p.read_text())
    return d if d.get("draftV") == 2 else {"draftV": 2, "recipe": d, "editId": None}


# ------------------------------------------------------------------ API
@app.get("/healthz")
async def healthz():
    return {"ok": True}


@app.get("/api/status")
async def status():
    try:
        v = await immich.version()
        me = await immich.me()
        public = os.environ.get("IMMICH_PUBLIC_URL") or os.environ.get("IMMICH_URL", "")
        public = public.rstrip("/").removesuffix("/api")
        return {"ok": True, "immich": v, "user": {"name": me.get("name")}, "publicUrl": public, "auth": auth.enabled, "source": SOURCE_URL}
    except Exception as e:
        return {"ok": False, "error": str(e), "auth": auth.enabled, "source": SOURCE_URL}


# what Immich is working on in the background (thumbnails, machine learning, …): the dot at the top
IMMICH_QUEUES = {"thumbnailGeneration": "Miniaturen", "metadataExtraction": "Metadaten lesen", "videoConversion": "Videos umwandeln",
                 "smartSearch": "Smart Search (KI)", "faceDetection": "Gesichter erkennen", "facialRecognition": "Gesichter zuordnen",
                 "duplicateDetection": "Duplikate suchen", "ocr": "Texterkennung (KI)", "sidecar": "Begleitdateien", "library": "Bibliotheken scannen",
                 "storageTemplateMigration": "Speicherorte", "editor": "Bearbeitungen"}
_queues_cache: dict = {"t": 0.0, "v": None}


@app.get("/api/immich-queues")
async def immich_queues():
    """Immich's job queues with work in them. Needs an API key of an admin with the permission
    queue.read (Immich 2.4+) or job.read (older); otherwise available: false and why."""
    if time.time() - _queues_cache["t"] < 4 and _queues_cache["v"] is not None:
        return _queues_cache["v"]

    def norm(name, st, paused):
        st = st or {}
        return {"name": name, "label": IMMICH_QUEUES[name], "active": int(st.get("active") or 0),
                "waiting": int(st.get("waiting") or 0) + int(st.get("delayed") or 0) + int(st.get("paused") or 0), "paused": bool(paused)}

    out = {"available": False, "queues": [], "byDarkroom": pauser.public()["paused"]}
    try:
        try:
            raw = await immich.queues()
            qs = [norm(q["name"], q.get("statistics"), q.get("isPaused")) for q in raw if q.get("name") in IMMICH_QUEUES]
        except ImmichError as e:
            if e.status not in (404, 405):
                raise
            raw = await immich.legacy_jobs()
            qs = [norm(k, v.get("jobCounts"), (v.get("queueStatus") or {}).get("isPaused")) for k, v in raw.items() if k in IMMICH_QUEUES]
        busy = [q for q in qs if q["active"] or q["waiting"]]
        out |= {"available": True, "queues": busy, "busy": bool(busy), "pending": sum(q["active"] + q["waiting"] for q in busy)}
    except ImmichError as e:
        out["reason"] = ("Der API-Key darf Immichs Aufgaben nicht lesen: er muss einem Admin gehören und die Berechtigung "
                         "„queue.read“ (ältere Immich-Versionen: „job.read“) haben." if e.status in (401, 403) else f"Immich: {e}")
    except Exception as e:  # noqa: BLE001
        out["reason"] = f"Immich nicht erreichbar: {e}"
    _queues_cache.update(t=time.time(), v=out)
    return out


# Immich's search does not report stacks, so the library would show every
# stack member. One GET /stacks gives all of them; cached briefly.
_stacks_cache: dict = {"t": 0.0, "map": {}, "nr": set(), "members": {}}
NR_NAME = re.compile(r"-Enhanced-NR\.dng$", re.I)  # what KI-Entrauschen names its DNG


def stack_has_nr(primary: str | None) -> bool:
    """a KI-entrauschte DNG lies in this stack (the tile then says so, whichever photo is on top)"""
    return bool(primary) and primary in _stacks_cache["nr"]


def stack_members(i: str) -> list[str]:
    """the photos of this one's stack, the one on top first (as of the last stack_map); itself: not stacked"""
    top = _stacks_cache["map"].get(i, (i, 0))[0]
    return [top] + [x for x in _stacks_cache["members"].get(top, []) if x != top]


async def stack_map(force: bool = False) -> dict[str, tuple[str, int]]:
    """asset id -> (primary asset id, number of assets) for every stacked asset."""
    if force or time.time() - _stacks_cache["t"] > 60:
        m: dict[str, tuple[str, int]] = {}
        nr: set[str] = set()
        members: dict[str, list[str]] = {}
        try:
            for st in await immich.stacks():
                live = [x for x in st.get("assets", []) if not x.get("isTrashed")]
                ids = [x["id"] for x in live]
                members[st["primaryAssetId"]] = ids
                for i in ids:
                    m[i] = (st["primaryAssetId"], len(ids))
                if any(NR_NAME.search(x.get("originalFileName") or "") for x in live):
                    nr.add(st["primaryAssetId"])
        except ImmichError as e:
            log.warning("could not read stacks: %s", e)
            return _stacks_cache["map"]
        _stacks_cache.update(t=time.time(), map=m, nr=nr, members=members)
    return _stacks_cache["map"]


def _stacks_changed():
    _stacks_cache["t"] = 0.0


# Immich shows every photo of a stack in an album (only the timeline folds
# stacks), so only the photo on top belongs in albums: when a stack is built,
# the album memberships of the photos below move to the one on top.
async def _move_albums(from_ids, to_id: str, remove: bool = True) -> list[str]:
    from_ids = [i for i in dict.fromkeys(from_ids) if i and i != to_id]
    warnings: list[str] = []
    if not from_ids or not to_id:
        return warnings
    lists = await asyncio.gather(*(immich.albums(i) for i in from_ids), return_exceptions=True)
    by_album: dict[str, list[str]] = {}
    for i, al in zip(from_ids, lists):
        for x in al if isinstance(al, list) else []:
            by_album.setdefault(x["id"], []).append(i)
    for alid, ids in by_album.items():
        try:
            await immich.album_add(alid, [to_id])
            if remove:
                await immich.album_remove(alid, ids)
        except ImmichError as e:  # e.g. someone else's shared album: leave it as it is
            log.warning("albums %s -> %s: %s", ids, to_id, e)
            warnings.append(f"Album: {e}")
    return warnings


async def _stack(ids: list[str], also=()):
    """Stack the photos, the first on top; it takes over the albums of the
    others (and of `also`, e.g. a former top going to the trash)."""
    res = await immich.create_stack(ids)
    if w := await _move_albums([*ids[1:], *also], ids[0]):
        log.warning("stack albums: %s", w)
    return res


def _duration(a: dict) -> float | None:
    """Immich: "H:MM:SS.ffffff" (videos)"""
    d = a.get("duration")
    if a.get("type") != "VIDEO" or not d:
        return None
    try:
        h, m, sec = str(d).split(":")
        return round(int(h) * 3600 + int(m) * 60 + float(sec), 2)
    except ValueError:
        return None


def _slim(a: dict) -> dict:
    dng_views.note(a["id"], a.get("originalFileName"))
    return {
        "video": a.get("type") == "VIDEO" or None,
        "duration": _duration(a),
        "live": a.get("livePhotoVideoId"),
        "id": a["id"],
        "name": a.get("originalFileName"),
        "mime": a.get("originalMimeType"),
        "favorite": a.get("isFavorite"),
        "rating": (a.get("exifInfo") or {}).get("rating"),
        "w": a.get("width"),
        "h": a.get("height"),
        "date": a.get("localDateTime") or a.get("fileCreatedAt"),
        "stack": (a.get("stack") or {}).get("assetCount") if a.get("stack") else None,
        "raw": FR.is_raw(a),
        "fake": KINDS.fake(a),  # a JPEG/HEIC/PNG under a RAW name (iCloud exports)
        "thumbhash": a.get("thumbhash"),
        # None = unknown (no EXIF in the response)
        "gps": (a["exifInfo"].get("latitude") is not None) if a.get("exifInfo") else None,
    }


def _detail(a: dict) -> dict:
    """more about a photo for the list view (columns)"""
    e = a.get("exifInfo") or {}
    return {"size": e.get("fileSizeInByte"), "make": e.get("make"), "model": e.get("model"), "lens": e.get("lensModel"),
            "iso": e.get("iso"), "fNumber": e.get("fNumber"), "exposure": e.get("exposureTime"), "focal": e.get("focalLength"),
            "city": e.get("city"), "country": e.get("country")}


def _not_shown(a: dict) -> bool:
    """The motion part of a live photo (hidden in Immich, played with its still)
    and anything in the locked folder: Immich's search returns them once videos
    are included, its timeline does not show them."""
    return a.get("visibility") in ("hidden", "locked") or a.get("isVisible") is False


def _filters(f: dict, edited: set | frozenset = frozenset()) -> tuple[dict, list, list]:
    """Library filters -> Immich search fields + checks done here (Immich has no field for them).
    A stack is shown when any of its photos passes the first list ("RAW" finds the RAW below a
    saved JPEG); what a photo must NOT have or be is in the second one, for the photo on top:
    otherwise nearly every stack would match through some photo further down.
    edited: see _edited_ids."""
    native, post, top = {}, [], []

    def exif(a, k):
        return (a.get("exifInfo") or {}).get(k)
    gps = f.get("gps")
    if gps == "no":
        native["city"] = None  # narrows the search; exact check below
        top.append(lambda a: not _has_gps(a))
    elif gps == "yes":
        post.append(_has_gps)
    if f.get("media") == "photo":
        native["type"] = "IMAGE"
    elif f.get("media") == "video":
        native["type"] = "VIDEO"
    kind = f.get("kind")
    if kind == "raw":
        post.append(FR.is_raw)
    elif kind == "other":
        post.append(lambda a: not FR.is_raw(a))
    if f.get("rating"):
        n = int(f["rating"])
        native["rating"] = 5 if n == 5 else None
        if n < 5:
            native.pop("rating")
            post.append(lambda a, n=n: ((a.get("exifInfo") or {}).get("rating") or 0) >= n)
    elif f.get("unrated"):
        top.append(lambda a: exif(a, "rating") in (None, 0))
    flag = f.get("flag")
    if flag == "pick":
        native["isFavorite"] = True
    elif flag == "rejected":
        post.append(lambda a: (a.get("exifInfo") or {}).get("rating") == -1)
    elif flag == "notrejected":
        top.append(lambda a: exif(a, "rating") != -1)
    for k in ("make", "model", "lensModel", "country", "city"):
        if f.get(k):
            native[k] = f[k]
    # calendar days in the photo's local time (like Immich's timeline): wide UTC window for
    # Immich's search, exact check on localDateTime
    lo, hi = (str(f.get("day") or f.get(k) or "")[:10] for k in ("from", "to"))
    try:
        if lo:
            native["takenAfter"] = (datetime.fromisoformat(lo) - timedelta(hours=14)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
            post.append(lambda a, d=lo: _local_day(a) >= d)
        if hi:
            native["takenBefore"] = (datetime.fromisoformat(hi) + timedelta(hours=38)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
            post.append(lambda a, d=hi: _local_day(a) <= d)
    except (ValueError, OverflowError):
        raise HTTPException(400, "Datum ungültig")
    if f.get("tag"):
        native["tagIds"] = [f["tag"]]
    if f.get("notInAlbum"):
        native["isNotInAlbum"] = True
    # file size in MB, ISO (Immich has no fields for them)
    for name, field, unit in (("size", "fileSizeInByte", 1e6), ("iso", "iso", 1)):
        try:
            lo, hi = (float(f[name + k]) * unit if f.get(name + k) not in (None, "") else None for k in ("Min", "Max"))
        except (TypeError, ValueError):
            continue
        if lo is not None or hi is not None:
            def between(a, field=field, lo=lo, hi=hi):
                v = exif(a, field)
                return v is not None and (lo is None or v >= lo) and (hi is None or v <= hi)
            post.append(between)
    if f.get("edited") == "yes":
        post.append(lambda a: a["id"] in edited)
    elif f.get("edited") == "no":
        post.append(lambda a: a["id"] not in edited)
    return native, post, top


def _local_day(a: dict) -> str:
    return (a.get("localDateTime") or a.get("fileCreatedAt") or "")[:10]


def _has_gps(a: dict) -> bool:
    e = a.get("exifInfo") or {}
    return e.get("latitude") is not None and e.get("longitude") is not None


_edited_cache = {"t": 0.0, "ids": set(), "src": {}, "new": {}}  # src: file "…_edit…" -> its original ("" = not one of ours)
_edited_lock = asyncio.Lock()


def _edited_add(*ids: str):
    """saved just now: known without looking again (also when a look round is under way)"""
    _edited_cache["ids"].update(ids)
    _edited_cache["new"].update(dict.fromkeys(ids, time.time()))


async def _edited_ids() -> set:
    """Photos edited with Darkroom: originals, their versions, photos with a draft - and everything
    in the same stack with one of them."""
    c = _edited_cache
    async with _edited_lock:
        if time.time() - c["t"] > 120:
            t0, ids, page = time.time(), set(), 1
            sem = asyncio.Semaphore(16)

            async def source(i):
                async with sem:
                    c["src"][i] = (await immich.get_metadata(i, META_KEY) or {}).get("sourceId") or ""

            try:
                while page:
                    res = (await immich.search_metadata({"originalFileName": "_edit", "page": page, "size": 1000}))["assets"]
                    found = [a["id"] for a in res["items"] if not a.get("isTrashed")]
                    await asyncio.gather(*(source(i) for i in found if i not in c["src"]))  # (never changes: asked once)
                    for i in found:
                        if c["src"][i]:
                            ids |= {i, c["src"][i]}
                    page = int(res["nextPage"]) if res.get("nextPage") and res["items"] else 0
            except Exception as e:  # noqa: BLE001
                log.warning("edited scan failed: %s", e)
                if not c["t"]:  # nothing known: better say so than show every photo as not edited
                    raise HTTPException(502, f"Bearbeitete Fotos ließen sich nicht ermitteln: {e}") from e
                ids = c["ids"]
            c["new"] = {i: t for i, t in c["new"].items() if t >= t0 - 5}
            c.update(t=time.time(), ids=ids | set(c["new"]))
    out = c["ids"] | {f.stem for f in (DATA / "drafts").glob("*.json")}
    await stack_map()
    for i in list(out):
        out.update(stack_members(i))
    return out


_replaced: dict[str, str] = {}  # version replaced by a newer one (in the trash now) -> the new one


def _marker():
    """gives a photo as the library shows it: badges for its stack, drafts, start settings"""
    smap = _stacks_cache["map"]
    drafts = {f.stem for f in (DATA / "drafts").glob("*.json")}
    draft_stacks = {smap[d][0] for d in drafts if d in smap}
    preset_shown = dict(presets.ids) | {smap[p][0]: v for p, v in presets.ids.items() if p in smap}

    def tile(a: dict, detail: bool) -> dict:
        it = _slim(a)
        if detail:
            it |= _detail(a)
        primary, count = smap.get(a["id"], (None, 0))
        if primary:
            it["stack"] = count
            if stack_has_nr(primary):
                it["nr"] = True
        if a["id"] in drafts or a["id"] in draft_stacks:
            it["draft"] = True  # unsaved changes waiting in Darkroom
        if a["id"] in preset_shown:
            it["preset"] = preset_shown[a["id"]]  # start settings from an XMP (in the stack)
        return it
    return tile


@app.post("/api/tiles")
async def tiles(body: dict = Body(...)):
    """What the library shows for these photos now (after they were saved, denoised, …): for each
    stack the photo on top with its badges, and every id a tile of it may still have on the page."""
    ids = [i for i in dict.fromkeys(body.get("ids") or []) if isinstance(i, str)][:500]
    await stack_map(force=True)
    tile = _marker()
    older: dict[str, list[str]] = {}
    for old in _replaced:
        new, n = old, 0
        while new in _replaced and n < 50:
            new, n = _replaced[new], n + 1
        older.setdefault(new, []).append(old)
    groups: dict[str, list[str]] = {}
    for i in ids:
        n = 0
        while i in _replaced and n < 50:
            i, n = _replaced[i], n + 1
        m = stack_members(i)
        groups.setdefault(m[0], [*m, *(o for x in m for o in older.get(x, []))])
    sem = asyncio.Semaphore(8)

    async def one(top, members):
        async with sem:
            try:
                a = await immich.asset(top)
            except ImmichError:
                return None  # (not to be read just now: the tile stays)
        gone = a.get("isTrashed") or _not_shown(a)
        return {"members": members, "item": None if gone else tile(a, True)}

    return {"tiles": [x for x in await asyncio.gather(*(one(t, m) for t, m in groups.items())) if x]}


async def _in_album(ids: list[str]) -> bool:
    for i in ids:  # (the one on top first: albums hold that one, see _move_albums)
        try:
            if await immich.albums(i):
                return True
        except ImmichError as e:
            log.warning("albums of %s: %s", i, e)
    return False


@app.post("/api/search")
async def search(body: dict = Body(...)):
    page = int(body.get("page") or 1)
    # the list view loads every photo for sorting: pages of up to 1000 (Immich's maximum)
    size = min(int(body.get("size") or 100), 1000 if body.get("detail") else 250)
    q = (body.get("query") or "").strip()
    order = "asc" if body.get("order") == "asc" else "desc"
    detail = bool(body.get("detail"))
    f = body.get("filters") or {}
    native, post, top_checks = _filters(f, await _edited_ids() if f.get("edited") else frozenset())
    if body.get("drafts"):
        return await _draft_items(native, post + top_checks, q)
    before = str(body.get("before") or "")
    if re.fullmatch(r"\d{4}-\d{2}", before) and order == "desc":
        # the timeline scrubber: photos from this month (local time) on, older ones after it.
        # takenBefore is UTC: a little wider, the exact check on the local date
        y, m = int(before[:4]), int(before[5:])
        end = datetime(y + (m == 12), m % 12 + 1, 1) + timedelta(hours=14)
        tb = end.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        if not native.get("takenBefore") or native["takenBefore"] > tb:
            native["takenBefore"] = tb
        post.append(lambda a, b=before: _local_day(a)[:7] <= b)
    base = {"size": size, "withExif": True, **native}  # photos and videos
    if body.get("albumId"):
        base["albumIds"] = [body["albumId"]]
    if body.get("favorites"):
        base["isFavorite"] = True
    smap = await stack_map(force=page == 1)
    tile = _marker()
    items, next_page = [], page
    # with a filter or search a stack counts when any of its photos matches (a RAW below a saved
    # version, a favourite in the stack …): shown is the stack, i.e. its top photo, once
    filtered = bool(post or top_checks or native or q or body.get("favorites"))
    shown: set[str] = set()  # (across pages the app leaves out what it has already)
    tops: dict[str, dict | None] = {}
    in_album: dict[str, bool] = {}
    alone = bool(f.get("notInAlbum"))  # Immich looks at single photos: a stack is in an album when any of its photos is
    sem = asyncio.Semaphore(8)

    async def read_top(pid: str):
        async with sem:
            try:
                t = await immich.asset(pid)
                tops[pid] = None if t.get("isTrashed") else t
            except ImmichError:
                tops[pid] = None

    async def read_albums(pid: str):
        async with sem:
            in_album[pid] = await _in_album(stack_members(pid))

    # filters checked here can thin out a page: read on until it is reasonably full
    for _ in range(12 if post or top_checks or alone else 1):
        res = None
        b = {**base, "page": next_page}
        if q:
            try:
                res = await immich.search_smart({**b, "query": q})
            except ImmichError:
                res = None  # smart search unavailable (no ML) -> filename search
            if res is None or (next_page == 1 and not res["assets"]["items"]):
                res = await immich.search_metadata({**b, "originalFileName": q, "order": order})
        else:
            res = await immich.search_metadata({**b, "order": order})
        assets = res["assets"]
        _sniff_later(assets["items"])
        found = []  # (matching photo, the photo on top of its stack or None)
        for a in assets["items"]:
            if _not_shown(a):
                continue
            primary = smap.get(a["id"], (None, 0))[0]
            if primary and primary != a["id"] and not filtered:
                continue  # shown as part of its stack (like the Immich timeline)
            if (primary or a["id"]) not in shown and all(ok(a) for ok in post):
                found.append((a, primary))
        if alone:
            await asyncio.gather(*(read_albums(p) for p in {p for _, p in found if p and p not in in_album}))
            found = [(a, p) for a, p in found if not p or not in_album[p]]
        for a, p in found:
            if p == a["id"]:
                tops[p] = a
        await asyncio.gather(*(read_top(p) for p in {p for _, p in found if p and p not in tops}))
        for a, p in found:
            if p:  # this photo matches: its stack is shown
                a = tops[p]
            if not a or a["id"] in shown or _not_shown(a) or not all(ok(a) for ok in top_checks):
                continue
            shown.add(a["id"])
            items.append(tile(a, detail))
        nxt = assets.get("nextPage")
        next_page = int(nxt) if nxt else None
        if not next_page or len(items) >= size // 2:
            break
    return {"items": items, "nextPage": next_page}


# ---------------------------------------------------------------- time left (app/eta.py)
times = ET.Times(DATA / "jobs" / "times.json")
trail = ET.Trail()
one_nr = ET.OnePhoto(times, lambda: DN.info().get("device"))


def _denoise_left(photos: float) -> float | None:
    """seconds for the photo being denoised now and the others of `photos`"""
    if photos <= 0:
        return 0.0
    whole = one_nr.whole()
    if whole is None:
        return None
    return (one_nr.left() if one_nr.cur else whole) + whole * max(0.0, photos - 1)


def _merge_left(j: dict) -> float | None:
    if j["kind"] == "denoise":
        return _denoise_left(j["total"] - j["done"]) if j.get("total") else None
    t = times.get(f"{j['kind']}-photo")
    if t is not None and j.get("t0"):
        return max(3.0, t * len(j["ids"]) - (time.monotonic() - j["t0"]))
    return trail.left(f"merge-{j['id']}", j.get("progress") or 0) if (j.get("progress") or 0) > 0.1 else None


AUTO_SEC = {1: 2.0, 3: 3.0, 4: 2.0}  # per photo, until this server's own times are known


def _auto_left(j: dict) -> float | None:
    if j["stop"]:
        return None
    sec = {k: times.get(f"auto-{k}", v) for k, v in AUTO_SEC.items()}
    denoises = j["prof"].get("nr") in ("detect", "iso")
    share = times.get("auto-noisy", 0.5) if denoises else 0.0
    left = [i for i in j["ids"] if i not in j["processed"]]
    s = j.get("step")
    if not s:  # photo by photo
        at = [i for i in left if i in j["cur"]]
        noted = sum("ntrausch" in (j["notes"].get(i) or "") for i in at)
        if not denoises and len(j["processed"]) >= 2 and (t := trail.left(f"auto-{j['id']}", len(j["processed"]) / len(j["ids"]))) is not None:
            return t
        new = sum(i not in j["notes"] for i in left)  # not yet known whether they are noisy
        nr = _denoise_left(noted + share * new) if denoises else 0.0
        return None if nr is None else nr + sum(sec.values()) * len(left)
    now, k = time.monotonic(), s["n"]
    if s["done"] and k != 2:  # the pace of this step so far
        sec[k] = (s["last"] - s["t0"]) / s["done"]
    if s["checked"] >= 3:  # and how many of these photos are noisy
        share = s["noisy"] / s["checked"] if denoises else 0.0
    todo = s["total"] - s["done"]
    here = _denoise_left(todo) if k == 2 else max(1.0, sec[k] * todo - (now - s["last"])) if todo else 0.0
    if here is None:
        return None
    after = max(0, len(left) - s["alive"])  # photos of the blocks to come
    noisy = share * ((s["alive"] if k == 1 else 0) + after)
    one = one_nr.whole() if noisy else 0.0
    if one is None:
        return None
    return here + one * noisy + sum(sec[x] * ((s["alive"] if x > k else 0) + after) for x in sec)


# ---------------------------------------------------------------- every background task in one list
_task_seen: dict[str, dict] = {}  # key -> {"run": seen running, "end": first seen finished}
_tasks_cleared = {"t": 0.0}
TASK_KEEP = 1800  # finished tasks stay in the list for half an hour


def _task_state(key: str, running: bool, job: bool = False) -> float | None:
    """when a task finished (None while it runs). Tool scans only count once they were seen
    running here (their state lies around from earlier runs); jobs exist only once started."""
    s = _task_seen.setdefault(key, {"run": False, "end": None})
    if running:
        s.update(run=True, end=None)
        return None
    if not (s["run"] or job):
        return 0.0
    if s["end"] is None:
        s["end"] = time.time()
    return s["end"]


def _all_tasks() -> list[dict]:
    out = []

    def add(key, kind, label, running, *, job=False, failed=False, progress=None, text="", **extra):
        end = _task_state(key, running, job)
        if end == 0.0 or (end and (time.time() - end > TASK_KEEP or end <= _tasks_cleared["t"])):
            return
        state = "running" if running else "failed" if failed else "done"
        phase = extra.pop("phase", None)
        if state == "running" and not extra.get("queued"):
            left = extra.pop("eta") if "eta" in extra else trail.left(key, progress, phase) if progress is not None else None
            extra["eta"] = None if left is None else round(max(0.0, left))
            extra["etaStep"] = bool(phase)  # (of this part only: how long the next ones take is not known)
        else:
            extra.pop("eta", None)
        out.append({"key": key, "kind": kind, "label": label, "state": state, "end": end,
                    "progress": None if progress is None else max(0.0, min(1.0, float(progress))), "text": text, **extra})

    def frac(d, t):
        return d / t if t else None

    for j in list(merges.jobs.values()):
        kind = j.get("kind")
        label = {"denoise": "Entrauschen", "hdr": "HDR zusammenfügen", "pano": "Panorama zusammenfügen"}.get(kind, "Zusammenfügen")
        run = j["state"] in ("queued", "running")
        n = j.get("total") or 0
        if run:
            text = (j.get("step") or "") + (f" · {j.get('done', 0)} von {n}" if kind == "denoise" and n > 1 else "")
        else:
            text = j.get("error") or (f"{n} Fotos" if n > 1 else j.get("name") or "")
        opn = [x for x in (j.get("newIds") or ([j["newId"]] if j.get("newId") else [])) if x]
        add(f"merge-{j['id']}", kind or "merge", label, run, job=True, failed=j["state"] == "failed",
            progress=j.get("progress"), photos=n, text=text, open=opn, queued=j["state"] == "queued", assets=j.get("ids") if run else None, eta=_merge_left(j) if j["state"] == "running" else None)
    for j in list(downloads.jobs.values()):
        run = j["state"] in ("queued", "running")
        add(f"dl-{j['id']}", "export", "Drucken" if j.get("print") else "Exportieren", run, job=True, failed=j["state"] in ("failed", "cancelled"),
            progress=frac(j["done"], j["total"]), text=f"{j['done']} von {j['total']}" + (f" · {len(j['errors'])} Fehler" if j.get("errors") else ""),
            file=f"/api/download/{j['id']}/file" if j["state"] == "done" else None, name=j.get("name"))
    for j in list(video_jobs.jobs.values()):
        run = j["state"] in ("queued", "running")
        res = j.get("result") or {}
        add(f"video-{j['id']}", "video", "Video speichern", run, job=True, failed=j["state"] in ("failed", "error"),
            progress=j.get("progress"), text=j.get("error") or j.get("step") or "", open=[x for x in [res.get("editId") if isinstance(res, dict) else None] if x],
            assets=[j["assetId"]] if run else None)
    for j in list(auto_jobs.jobs.values()):
        run = j["state"] in ("queued", "running")
        n, done, bad = len(j["ids"]), len(j["done"]), len(j["failed"])
        s = j.get("step")
        if run:
            cur = ", ".join(x for x in (j["names"].get(i, "") + (f" ({j['notes'][i]})" if j["notes"].get(i) else "") for i in j["cur"]) if x)
            text = (f"Wird nach {'diesem Foto' if len(j['cur']) < 2 else 'diesen Fotos'} beendet …" if j["stop"]
                    else (f"Block {s['block']} von {s['blocks']} · " if s["blocks"] > 1 else "") + f"Schritt {s['n']} von 4: {s['label']} {min(s['done'] + 1, s['total'])} von {s['total']}" + (f" · {cur}" if cur else "")
                    if s and s["total"] else f"{max(1, min(j['i'], n))} von {n}" + (f" · {cur}" if cur else ""))
        else:
            text = (f"{done} {'Foto' if done == 1 else 'Fotos'} {'werden gespeichert' if j['save'] else 'als Entwurf'}"
                    + (f" · {len(j['denoised'])} davon KI-entrauscht" if j["denoised"] else "")
                    + (f" · {bad} nicht möglich ({', '.join(f['name'] for f in j['failed'][:3])}{' …' if bad > 3 else ''})" if bad else "")
                    + (" · abgebrochen" if j["stop"] else ""))
        waiting = [x for x in j["ids"] if x not in j["processed"] and x not in j["cur"]] if run and not j["stop"] else []
        now = sum(j["part"].values()) if run else 0.0  # photos being denoised count in part
        part = done + bad + now
        if run and s:  # within the block: about how long the steps take
            start, span = {1: (0, .05), 2: (.05, .7), 3: (.75, .15), 4: (.9, .1)}[s["n"]]
            part = s["before"] + s["size"] * (start + span * (s["done"] + now) / max(1, s["total"]))
        add(f"auto-{j['id']}", "auto", "Auto verbessern", run, job=True, failed=not done and bad > 0,
            progress=part / n if n else None, photos=n, text=text, queued=j["state"] == "queued",
            assets=list(j["cur"]) if run else None, waiting=waiting if run else None, eta=_auto_left(j) if j["state"] == "running" else None,
            cancel=f"/api/auto/batch/{j['id']}/cancel" if run and not j["stop"] else None,
            drafts=list(j["done"]) if not j["save"] else None, touched=list(j["done"]), saving=j["save"], open=list(j["denoised"]) or None)
    st = rot_scan.state
    add("rot-scan", "scan", "Falsch gedreht: Suche", st["running"], failed=bool(st.get("error")), tool="rotation", phase=st.get("phase"),
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or ((st.get("phase") or "") + (f" · {st['done']} von {st['total']}" if st.get("total") else "") if st["running"] else f"{len(st.get('items') or [])} Vorschläge"))
    add("rot-fix", "fix", "Falsch gedreht: Drehen", _rotfix["running"], failed=bool(_rotfix.get("failed")), tool="rotation",
        progress=frac(_rotfix["done"], _rotfix["total"]), text=f"{_rotfix['done']} von {_rotfix['total']}" + (f" · {len(_rotfix['failed'])} fehlgeschlagen" if _rotfix.get("failed") else ""))
    if CRASHED and time.time() - _started < 6 * 3600:
        add("crash", "server", "Darkroom neu gestartet", False, job=True, failed=True,
            text="Der Arbeitsspeicher war voll. Offene Aufgaben laufen weiter." if CRASHED in ("oom", "signal 9") else f"Unerwartet beendet ({CRASHED}). Offene Aufgaben laufen weiter.")
    st = gap_scan.view()
    add("gap-scan", "scan", "Nicht im Album: Suche", st["running"], failed=bool(st.get("error")), tool="albumgaps", phase=st.get("phase"),
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or ((st.get("phase") or "") + (f" · {st['done']} von {st['total']}" if st.get("total") else "") if st["running"] else f"{len(st.get('items') or [])} Lücken"))
    st = dup_scan.state
    add("dup-scan", "scan", "Doppelte Fotos: Suche", st["running"], failed=bool(st.get("error")), tool="duplicates", phase=st.get("phase"),
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or ((st.get("phase") or "") + (f" · {st['done']} von {st['total']}" if st.get("total") else "") if st["running"] else f"{len(st.get('items') or [])} gefunden"))
    add("dup-fix", "fix", "Doppelte Fotos: Aufräumen", _dupfix["running"], failed=bool(_dupfix.get("failed")), tool="duplicates",
        progress=frac(_dupfix["done"], _dupfix["total"]), text=f"{_dupfix['done']} von {_dupfix['total']}" + (f" · {len(_dupfix['failed'])} nicht möglich" if _dupfix.get("failed") else ""))
    st = fake_scan.state
    add("fake-scan", "scan", "Falsche RAWs: Suche", st["running"], failed=bool(st.get("error")), tool="fakeraw",
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or (f"{st['done']} von {st['total']}" if st["running"] else f"{len(st.get('items') or [])} gefunden"))
    add("fake-fix", "fix", "Falsche RAWs: Korrigieren", _fakefix["running"], failed=bool(_fakefix.get("failed")), tool="fakeraw",
        progress=frac(_fakefix["done"], _fakefix["total"]), text=f"{_fakefix['done']} von {_fakefix['total']}")
    st = dng_scan.state
    add("dng-scan", "scan", "Entrauschte DNGs: Suche", st["running"], failed=bool(st.get("error")), tool="dngsize",
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or (f"{st['done']} von {st['total']}" if st["running"] else f"{len(st.get('items') or [])} gefunden"))
    st = _dngfix
    add("dng-fix", "fix", "Entrauschte DNGs: Umwandeln", st["running"], failed=bool(st["failed"]), tool="dngsize", cancel="/api/dngsize/stop" if st["running"] and not st["stop"] else None,
        progress=frac(st["done"], st["total"]), text=f"{st['done']} von {st['total']}" + (f" · {(st['before'] - st['after']) / 1e9:.1f} GB kleiner".replace(".", ",") if st["converted"] else "")
        + (f" · {len(st['failed'])} nicht möglich" if st["failed"] else ""))
    st = importer.state
    add("imp-scan", "scan", "Import: Ordner prüfen", st["running"], failed=bool(st.get("error")), tool="import", phase=st.get("phase"),
        progress=frac(st.get("done", 0), st.get("total", 0)), text=st.get("error") or ((st.get("phase") or "") + (f" · {st['done']} von {st['total']}" if st.get("total") else "") if st["running"] else f"{len(st.get('items') or [])} Dateien"))
    st = importer.apply_state
    add("imp-apply", "import", "Import nach Immich", st["running"], failed=bool(st.get("failed")), tool="import",
        progress=frac(st.get("done", 0), st.get("total", 0)), text=f"{st.get('done', 0)} von {st.get('total', 0)}" + (f" · {len(st['failed'])} fehlgeschlagen" if st.get("failed") else ""))
    add("presets", "scan", "XMP/AAE neu einlesen", _refresh["running"], tool="import",
        progress=frac(_refresh.get("done", 0), _refresh.get("total", 0)), text=f"{_refresh.get('done', 0)} von {_refresh.get('total', 0)}")
    order = {"running": 0, "failed": 1, "done": 2}
    out.sort(key=lambda t: (order[t["state"]], -(t["end"] or 0)))
    trail.keep({t["key"] for t in out if t["state"] == "running"})
    return out


_TASK_STARTS = {"/api/fakeraw/scan": "fake-scan", "/api/fakeraw/fix": "fake-fix", "/api/import/scan": "imp-scan",
                "/api/import/apply": "imp-apply", "/api/import/refresh-presets": "presets",
                "/api/rotation/scan": "rot-scan", "/api/rotation/fix": "rot-fix",
                "/api/duplicates/scan": "dup-scan", "/api/duplicates/fix": "dup-fix", "/api/gaps/scan": "gap-scan",
                "/api/dngsize/scan": "dng-scan", "/api/dngsize/convert": "dng-fix"}


@app.middleware("http")
async def _note_task_start(request: Request, call_next):
    """a tool's scan or fix started: in the task list even when it ends before anyone asks"""
    resp = await call_next(request)
    key = _TASK_STARTS.get(request.url.path) if request.method == "POST" else None
    if key and resp.status_code < 400:
        _task_seen[key] = {"run": True, "end": None}
    return resp


@app.get("/api/tasks")
async def tasks_list():
    """background tasks besides saving (that is /api/batch): what runs, what just finished"""
    return {"tasks": _all_tasks()}


# ------------------------------------------------------------------ push notifications (app/notify.py)
push = NT.Push(DATA)


async def _push_loop():
    w = NT.Watcher(push, _all_tasks, lambda: {"pending": batch.state()["pending"], "done": batch.done, "failed": len(batch.failed)}, None)
    while True:
        await asyncio.sleep(3)
        try:
            msgs = w.tick()
            if msgs and push.subs() and NT.available():
                for mode, title, body in msgs:
                    await run_in_threadpool(push.send, title, body, mode=mode, tag=f"darkroom-{mode}")
        except Exception:  # noqa: BLE001 - the loop goes on
            log.exception("push loop")


@app.get("/api/push")
async def push_info(endpoint: str = ""):
    """whether push works here, the server's public key, and this device's subscription"""
    if not NT.available():
        return {"available": False, "reason": "pywebpush fehlt auf dem Server"}
    me = push.find(endpoint) if endpoint else None
    return {"available": True, "publicKey": await run_in_threadpool(push.public_key), "mode": me and me["mode"], "devices": len(push.subs())}


@app.post("/api/push/subscribe")
async def push_subscribe(body: dict = Body(...)):
    try:
        e = push.subscribe(body.get("subscription") or {}, str(body.get("mode") or "all"), str(body.get("device") or ""))
    except ValueError as err:
        raise HTTPException(400, str(err)) from None
    return {"ok": True, "mode": e["mode"]}


@app.post("/api/push/unsubscribe")
async def push_unsubscribe(body: dict = Body(...)):
    return {"ok": push.unsubscribe(str(body.get("endpoint") or ""))}


@app.post("/api/push/test")
async def push_test(body: dict = Body(...)):
    ep = str(body.get("endpoint") or "")
    if not push.find(ep):
        raise HTTPException(404, "Dieses Gerät ist nicht angemeldet")
    n = await run_in_threadpool(push.send, "Darkroom", "So sieht eine Benachrichtigung aus – z. B. wenn alle Aufgaben fertig sind.",
                                endpoint=ep, tag="darkroom-test")
    if not n:
        raise HTTPException(502, "Der Push-Dienst des Browsers hat die Nachricht nicht angenommen (siehe Server-Log)")
    return {"ok": True}


@app.post("/api/tasks/clear")
async def tasks_clear():
    """take the finished ones off the list"""
    _tasks_cleared["t"] = time.time()
    return {"tasks": _all_tasks()}


_buckets_cache: dict[str, tuple[float, list]] = {}


@app.post("/api/timeline/months")
async def timeline_months(body: dict = Body(...)):
    """Photos per month for the scrubber at the right of the timeline (from Immich's
    timeline buckets: stacks count once, like in Immich). Filters Immich cannot count
    here make it a rough guide: approx = true."""
    params = {"visibility": "timeline", "withStacked": "true"}
    if body.get("albumId"):
        params["albumId"] = body["albumId"]
    if body.get("favorites"):
        params["isFavorite"] = "true"
    f = body.get("filters") or {}
    key = json.dumps(params, sort_keys=True)
    hit = _buckets_cache.get(key)
    if hit and time.time() - hit[0] < 60:
        rows = hit[1]
    else:
        try:
            res = await immich.time_buckets(params)
        except ImmichError as e:
            raise HTTPException(502, str(e))
        rows = [{"month": str(b.get("timeBucket") or "")[:7], "count": int(b.get("count") or 0)} for b in res or []]
        rows = [r for r in rows if re.fullmatch(r"\d{4}-\d{2}", r["month"]) and r["count"] > 0]
        rows.sort(key=lambda r: r["month"], reverse=True)
        _buckets_cache[key] = (time.time(), rows)
    lo, hi = (f.get("from") or "")[:7], (f.get("to") or "")[:7]
    if f.get("day"):
        lo = hi = f["day"][:7]
    out = [r for r in rows if (not lo or r["month"] >= lo) and (not hi or r["month"] <= hi)]
    other = {k: v for k, v in f.items() if k not in ("from", "to", "day") and v not in (None, "", False)}
    return {"months": out, "approx": bool(other)}


_memories_cache: dict[str, tuple[float, list]] = {}


@app.get("/api/memories")
async def memories(date: str = ""):
    """"Vor … Jahren" (like Immich's memories): photos taken on this calendar
    day in earlier years.  date = the viewer's local today (YYYY-MM-DD)."""
    try:
        today = datetime.fromisoformat(date[:10]) if date else datetime.now()
    except ValueError:
        raise HTTPException(400, "bad date")
    key = today.strftime("%Y-%m-%d")
    hit = _memories_cache.get(key)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    smap = await stack_map()

    async def year(n: int):
        try:
            d = today.replace(year=today.year - n)
        except ValueError:  # 29 February
            return None
        day = d.strftime("%Y-%m-%d")
        native, post, _ = _filters({"day": day})
        try:
            res = await immich.search_metadata({"size": 200, "page": 1, "withExif": True, "order": "desc", **native})
        except ImmichError:
            return None
        items = []
        for a in res["assets"]["items"]:
            if _not_shown(a):
                continue
            primary, count = smap.get(a["id"], (None, 0))
            if primary and primary != a["id"]:
                continue
            if not all(ok(a) for ok in post):
                continue
            it = _slim(a)
            if primary:
                it["stack"] = count
                if stack_has_nr(primary):
                    it["nr"] = True
            items.append(it)
        if not items:
            return None
        # cover: a favourite or the best rated photo, else the first
        cover = max(items, key=lambda it: (bool(it.get("favorite")), it.get("rating") or 0))
        return {"years": n, "day": day, "count": len(items), "cover": cover["id"], "ids": [it["id"] for it in items[:12]]}

    out = []
    for chunk in range(1, 31, 10):
        out += await asyncio.gather(*(year(n) for n in range(chunk, chunk + 10)))
    out = [m for m in out if m]
    _memories_cache[key] = (time.time(), out)
    return out


@app.get("/api/suggestions")
async def suggestions(type: str, make: str = "", model: str = "", country: str = ""):
    if type not in ("country", "state", "city", "camera-make", "camera-model", "camera-lens-model"):
        raise HTTPException(400, "bad type")
    params = {"type": type}
    for k, v in (("make", make), ("model", model), ("country", country)):
        if v:
            params[k] = v
    try:
        res = await immich.suggestions(params)
    except ImmichError:
        return []
    return sorted({x for x in res if x}, key=str.lower)


async def _with_versions(ids: list[str]) -> list[str]:
    """Originals plus their saved Darkroom versions."""
    out = []
    for i in ids:
        out.append(i)
        meta = await immich.get_metadata(i, META_KEY) or {}
        if meta.get("versions"):
            out += [v["editId"] for v in await _live_versions(meta)]
    return list(dict.fromkeys(out))


@app.post("/api/flags")
async def set_flags(body: dict = Body(...)):
    """Stars (1-5, None), rejected (-1) and favourite ("pick") - stored in Immich,
    for the photo and its saved Darkroom versions."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    if not ids:
        raise HTTPException(400, "Keine Fotos")
    upd = {}
    if "rating" in body:
        r = body["rating"]
        r = None if r in (None, 0, "") else int(r)
        if r is not None and not (r == -1 or 1 <= r <= 5):
            raise HTTPException(400, "Bewertung ungültig")
        upd["rating"] = r
    if "favorite" in body:
        upd["isFavorite"] = bool(body["favorite"])
    if not upd:
        raise HTTPException(400, "Nichts zu ändern")
    if body.get("withVersions", True):
        ids = await _with_versions(ids)
    await immich.update_assets(ids, upd)
    return {"ok": True, "count": len(ids), **({"rating": upd["rating"]} if "rating" in upd else {}),
            **({"favorite": upd["isFavorite"]} if "isFavorite" in upd else {})}


@app.get("/api/asset-albums/{asset_id}")
async def asset_albums(asset_id: str):
    al = await immich.albums(asset_id)
    return [{"id": a["id"], "name": a.get("albumName")} for a in al]


@app.post("/api/albums/add")
async def albums_add(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    if not ids:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    for i in ids:
        _draft_path(i)  # validates the id
    if body.get("withVersions"):
        ids = await _with_versions(ids)
    name = (body.get("albumName") or "").strip()
    if name:
        al = await immich.album_create(name, ids)
        return {"ok": True, "albumId": al["id"], "albumName": name, "count": len(ids), "created": True}
    album_id = str(body.get("albumId") or "")
    if not album_id:
        raise HTTPException(400, "Kein Album gewählt")
    res = await immich.album_add(album_id, ids)
    if not isinstance(res, list):
        return {"ok": True, "albumId": album_id, "count": len(ids), "already": 0, "added": ids, "refused": []}
    added = [r["id"] for r in res if r.get("success")]
    dup = [r["id"] for r in res if r.get("error") == "duplicate"]
    return {"ok": True, "albumId": album_id, "count": len(added), "already": len(dup), "added": added,
            "refused": [i for i in ids if i not in {*added, *dup}]}


@app.post("/api/albums/remove")
async def albums_remove(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    album_id = str(body.get("albumId") or "")
    if not ids or not album_id:
        raise HTTPException(400, "Album oder Fotos fehlen")
    if body.get("withStack"):  # the album's tile stands for its stack: every photo of it goes
        more = []
        for i in ids:
            try:
                a = await immich.asset(i)
                if (a.get("stack") or {}).get("id"):
                    more += [m["id"] for m in (await immich.stack(a["stack"]["id"])).get("assets", [])]
            except ImmichError:
                pass
        ids = list(dict.fromkeys(ids + more))
    if body.get("withVersions") or body.get("withStack"):
        ids = await _with_versions(ids)
    await immich.album_remove(album_id, ids)
    return {"ok": True, "count": len(ids)}


async def _stack_album_issues() -> list[dict]:
    """Albums holding photos that lie below the top of their stack."""
    smap = await stack_map(force=True)
    out = []
    for al in await immich.albums():
        below: dict[str, str] = {}
        page = 1
        while page and page <= 100:
            res = await immich.search_metadata({"albumIds": [al["id"]], "size": 1000, "page": page})
            items = (res.get("assets") or {}).get("items") or []
            for x in items:
                top = smap.get(x["id"], (x["id"], 1))[0]
                if top != x["id"]:
                    below[x["id"]] = top
            nxt = (res.get("assets") or {}).get("nextPage")
            page = int(nxt) if nxt and items else None
        if below:
            out.append({"id": al["id"], "name": al.get("albumName"), "below": below})
    return out


@app.get("/api/stack-albums")
async def stack_albums_check():
    """Stacks whose lower photos are also in an album (Immich shows each of them there)."""
    issues = await _stack_album_issues()
    return {"albums": [{"id": x["id"], "name": x["name"], "count": len(x["below"])} for x in issues],
            "count": sum(len(x["below"]) for x in issues)}


@app.post("/api/stack-albums/fix")
async def stack_albums_fix():
    """Only the photo on top of a stack stays in the album (it is added if missing)."""
    moved, failed = 0, []
    for x in await _stack_album_issues():
        try:
            await immich.album_add(x["id"], list(dict.fromkeys(x["below"].values())))
            await immich.album_remove(x["id"], list(x["below"]))
            moved += len(x["below"])
        except ImmichError as e:
            failed.append({"album": x["name"], "error": str(e)[:300]})
    _stacks_changed()
    return {"ok": not failed, "count": moved, "failed": failed}


_my_id: str | None = None


async def _me_id() -> str | None:
    global _my_id
    if _my_id is None:
        try:
            _my_id = (await immich.me()).get("id")
        except (ImmichError, httpx.HTTPError):
            return None
    return _my_id


def _album_people(al: dict, me: str | None) -> list[dict]:
    """who has the album, the owner first (older Immich: the owner apart from albumUsers)"""
    out = {}
    if o := al.get("owner") or ({"id": al["ownerId"]} if al.get("ownerId") else None):
        out[o.get("id")] = {"id": o.get("id"), "name": o.get("name"), "role": "owner"}
    for u in al.get("albumUsers") or []:
        x = u.get("user") or {}
        out.setdefault(x.get("id"), {"id": x.get("id"), "name": x.get("name"), "role": u.get("role") or "viewer"})
    return sorted((p | {"me": bool(me) and p["id"] == me} for p in out.values()), key=lambda p: p["role"] != "owner")


def _album_role(al: dict, me: str | None) -> str | None:
    """the key owner's role: owner, editor or viewer; None: not known (then Immich decides)"""
    return next((p["role"] for p in _album_people(al, me) if p["me"]), None)


@app.get("/api/albums")
async def albums():
    al = await immich.albums()
    me = await _me_id()
    al.sort(key=lambda a: a.get("updatedAt") or "", reverse=True)
    out = []
    for a in al:
        people = _album_people(a, me)
        role = _album_role(a, me)
        out.append({"id": a["id"], "name": a.get("albumName"), "count": a.get("assetCount"), "thumb": a.get("albumThumbnailAssetId"),
                    "start": a.get("startDate"), "end": a.get("endDate"), "updated": a.get("updatedAt"),
                    "shared": len(people) > 1 or bool(a.get("shared") or a.get("hasSharedLink")), "link": bool(a.get("hasSharedLink")),
                    "people": people if len(people) > 1 else [], "role": role, "owned": None if role is None else role == "owner"})
    return out


def _album_error(e: Exception) -> str:
    """what went wrong, with the missing right of the API key in plain words"""
    m = str(e)
    for right in ("album.update", "album.delete", "albumAsset.create", "albumUser.create", "albumUser.update", "albumUser.delete", "user.read"):
        if right in m:
            return f"Dem Immich-API-Schlüssel fehlt das Recht „{right}“ (Immich → Kontoeinstellungen → API-Schlüssel)."
    return m[:300]


def _album_ids(v) -> list[str]:
    ids = list(dict.fromkeys(str(i) for i in v or [] if i))
    for i in ids:
        _draft_path(i)  # validates the id
    return ids


def _album_name(v) -> str:
    name = v.strip() if isinstance(v, str) else ""
    if not name or len(name) > 200:
        raise HTTPException(400, "Bitte einen Namen eingeben (höchstens 200 Zeichen)")
    return name


@app.post("/api/albums/rename")
async def albums_rename(body: dict = Body(...)):
    ids, name = _album_ids([body.get("albumId")]), _album_name(body.get("name"))
    if not ids:
        raise HTTPException(400, "Kein Album gewählt")
    try:
        await immich.album_rename(ids[0], name)
    except ImmichError as e:
        raise HTTPException(e.status if e.status < 500 else 502, _album_error(e))
    return {"ok": True, "name": name}


@app.post("/api/albums/delete")
async def albums_delete(body: dict = Body(...)):
    """Delete albums - never their photos."""
    ids = _album_ids(body.get("ids"))
    if not ids:
        raise HTTPException(400, "Kein Album gewählt")
    names = {a["id"]: a.get("albumName") for a in await immich.albums()}
    deleted, failed = [], []
    for i in ids:
        try:
            await immich.album_delete(i)
            deleted.append(i)
        except (ImmichError, httpx.HTTPError) as e:
            failed.append({"id": i, "name": names.get(i), "error": _album_error(e)})
    return {"ok": not failed, "deleted": deleted, "failed": failed}


async def _album_assets(album_id: str) -> dict[str, bool]:
    """every photo of an album, also below the top of a stack, archived or in the trash: id -> in the trash?"""
    out, page = {}, 1
    while page:
        res = await immich.search_metadata({"albumIds": [album_id], "size": 1000, "page": page, "withDeleted": True})
        items = (res.get("assets") or {}).get("items") or []
        out.update({x["id"]: bool(x.get("isTrashed")) for x in items})
        nxt = (res.get("assets") or {}).get("nextPage")
        page = int(nxt) if nxt and items else None
    return out


# ---- sharing with other users of this Immich (public links stay in Immich)
def _share_role(v) -> str:
    if v not in ("viewer", "editor"):
        raise HTTPException(400, "Unbekannte Berechtigung")
    return v


@app.get("/api/users")
async def users_list():
    """the other people on this Immich (to share albums with)"""
    me = await _me_id()
    try:
        us = await immich.users()
    except ImmichError as e:
        raise HTTPException(e.status if e.status < 500 else 502, _album_error(e))
    return sorted(({"id": u["id"], "name": u.get("name") or u.get("email"), "email": u.get("email")} for u in us if u["id"] != me),
                  key=lambda u: (u["name"] or "").casefold())


@app.post("/api/albums/share")
async def albums_share(body: dict = Body(...)):
    ids, users, role = _album_ids(body.get("ids")), _album_ids(body.get("users")), _share_role(body.get("role"))
    if not ids or not users:
        raise HTTPException(400, "Album oder Personen fehlen")
    names = {a["id"]: a.get("albumName") for a in await immich.albums()}
    shared, failed = [], []
    for i in ids:
        try:
            await immich.album_share(i, users, role)
            shared.append(i)
        except (ImmichError, httpx.HTTPError) as e:
            failed.append({"id": i, "name": names.get(i), "error": _album_error(e)})
    return {"ok": not failed, "shared": shared, "failed": failed}


async def _album_user(body: dict, fn):
    ids = _album_ids([body.get("albumId"), body.get("userId")])
    if len(ids) != 2:
        raise HTTPException(400, "Album oder Person fehlt")
    try:
        await fn(*ids)
    except ImmichError as e:
        raise HTTPException(e.status if e.status < 500 else 502, _album_error(e))
    return {"ok": True}


@app.post("/api/albums/share-role")
async def albums_share_role(body: dict = Body(...)):
    role = _share_role(body.get("role"))
    return await _album_user(body, lambda a, u: immich.album_user_role(a, u, role))


@app.post("/api/albums/unshare")
async def albums_unshare(body: dict = Body(...)):
    """no longer shared with this person (oneself: leave someone else's album)"""
    return await _album_user(body, immich.album_unshare)


_album_merge_lock = asyncio.Lock()


@app.post("/api/albums/merge")
async def albums_merge(body: dict = Body(...)):
    """Photos of the source albums into the target; a source is deleted only after
    reading back that every photo of it is in the target."""
    target = (_album_ids([body.get("target")]) or [None])[0]
    sources = [i for i in _album_ids(body.get("sources")) if i != target]
    if not target or not sources:
        raise HTTPException(400, "Mindestens zwei Alben wählen")
    name = _album_name(body["name"]) if body.get("name") is not None else None
    async with _album_merge_lock:
        known = {a["id"]: a for a in await immich.albums()}
        if target not in known or any(i not in known for i in sources):
            raise HTTPException(404, "Ein Album gibt es nicht mehr – bitte die Liste neu laden")
        me = await _me_id()
        for i in sources:  # it could not be deleted afterwards
            if _album_role(known[i], me) not in (None, "owner"):
                raise HTTPException(400, f"„{known[i].get('albumName')}“ gehört jemand anderem und lässt sich nur als Ziel wählen")
        have = set(await _album_assets(target))
        before, merged, failed = len(have), [], []
        for i in sources:
            al = known[i]
            try:
                src = await _album_assets(i)
                if sum(not trashed for trashed in src.values()) < (al.get("assetCount") or 0):
                    raise RuntimeError("Nicht alle Fotos des Albums waren lesbar")
                todo = [x for x in src if x not in have]
                for k in range(0, len(todo), 500):
                    await immich.album_add(target, todo[k:k + 500])
                if todo:
                    have = set(await _album_assets(target))
                if missing := [x for x in src if x not in have]:
                    raise RuntimeError(f"{len(missing)} Fotos ließen sich nicht übernehmen")
                await immich.album_delete(i)
                merged.append(i)
            except (ImmichError, httpx.HTTPError, RuntimeError) as e:
                log.warning("merge album %s -> %s: %s", i, target, e)
                failed.append({"id": i, "name": al.get("albumName"), "error": _album_error(e)})
        rename_error, old = None, known[target].get("albumName")
        if not merged:
            name = None
        if name and name != old:
            try:
                await immich.album_rename(target, name)
            except (ImmichError, httpx.HTTPError) as e:
                rename_error, name = _album_error(e), None
        return {"ok": not failed and not rename_error, "target": target, "name": name or old, "merged": merged,
                "added": len(have) - before, "failed": failed, "renameError": rename_error}


# ------------------------------------------------------------------ keywords + description
def _tag_list(tags) -> list[dict]:
    return sorted(({"id": t["id"], "value": t.get("value") or t.get("name")} for t in tags or []), key=lambda t: t["value"].lower())


@app.get("/api/tags")
async def tags_list():
    try:
        return _tag_list(await immich.tags())
    except ImmichError as e:
        log.warning("tags: %s", e)
        return []


def _clean_tag(name) -> str:
    parts = [p.strip() for p in str(name).replace("\\", "/").split("/")]
    return "/".join(p for p in parts if p)[:200]


@app.post("/api/meta")
async def set_meta(body: dict = Body(...)):
    """Keywords (Immich tags) and description for photos and their saved versions.
    addTags: names ("Urlaub/Italien" makes a hierarchy), removeTags: tag ids."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    if not ids:
        raise HTTPException(400, "no photos")
    if body.get("withVersions", True):
        ids = await _with_versions(ids)
    out = {"ids": ids, "added": []}
    if isinstance(body.get("description"), str):
        await immich.update_assets(ids, {"description": body["description"][:5000]})
    names = list(dict.fromkeys(n for n in (_clean_tag(x) for x in body.get("addTags") or []) if n))
    if names:
        made = await immich.tags_upsert(names)
        tids = [t["id"] for t in made]
        await immich.tags_assign(tids, ids)
        out["added"] = _tag_list(made)
    for tid in body.get("removeTags") or []:
        await immich.tag_remove(str(tid), ids)
    return out


dng_views = DV.Views(DATA)  # pictures of our own DNGs (Immich brightens dark ones)
LOOK_DIR = DATA / "looks"  # pictures of just saved versions, until Immich has made its own


def _keep_look(new_id: str, out, mime: str):
    """a small picture of the saved file: shown while Immich still works on its thumbnail"""
    if not mime.startswith("image/"):
        return
    try:
        from PIL import Image, ImageOps
        LOOK_DIR.mkdir(parents=True, exist_ok=True)
        for f in LOOK_DIR.iterdir():
            if time.time() - f.stat().st_mtime > 86400:
                f.unlink(missing_ok=True)
        src = io.BytesIO(out) if isinstance(out, (bytes, bytearray)) else str(out)
        with Image.open(src) as im:
            im.draft("RGB", (1440, 1440))
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((1440, 1440))
            tmp = LOOK_DIR / f"{new_id}.part"
            im.save(tmp, "JPEG", quality=85)
            tmp.replace(LOOK_DIR / f"{new_id}.jpg")
    except Exception as e:
        log.info("no look picture for %s: %s", new_id, e)


@app.get("/api/thumb/{asset_id}")
async def thumb(asset_id: str, size: str = "thumbnail"):
    if size not in ("thumbnail", "preview", "fullsize"):
        size = "thumbnail"
    if re.fullmatch(r"[0-9a-fA-F-]{8,64}", asset_id) and await dng_views.known(asset_id, _nr_dngs):
        own = await dng_views.get(asset_id, size, immich.range_bytes)
        if own:
            hd = {"Cache-Control": "private, max-age=86400"}
            return Response(own, media_type="image/jpeg", headers=hd) if isinstance(own, bytes) else FileResponse(own, media_type="image/jpeg", headers=hd)
    look = LOOK_DIR / f"{asset_id}.jpg" if re.fullmatch(r"[0-9a-fA-F-]{8,64}", asset_id) else None
    r = await immich.stream_thumbnail(asset_id, size)
    if r.status_code >= 400:
        await r.aclose()
        if look and look.exists():
            # just saved: Immich has no thumbnail yet – ours, not to be kept by the browser
            return FileResponse(look, media_type="image/jpeg", headers={"Cache-Control": "no-store"})
        raise HTTPException(r.status_code, "thumbnail unavailable")
    if look and look.exists():
        look.unlink(missing_ok=True)  # Immich's own is there
    headers = {"Cache-Control": "private, max-age=86400"}
    return StreamingResponse(
        r.aiter_bytes(), media_type=r.headers.get("content-type", "image/jpeg"), headers=headers,
        background=BackgroundTask(r.aclose),
    )


def _versions(meta: dict) -> list[dict]:
    """Saved versions of an original (oldest first). Older metadata only knew one edit."""
    vs = meta.get("versions")
    if isinstance(vs, list):
        return [v for v in vs if isinstance(v, dict) and v.get("editId")]
    if meta.get("editId"):
        return [{"editId": meta["editId"], "n": 1, "savedAt": meta.get("savedAt"), "recipe": meta.get("recipe")}]
    return []


async def _live_versions(meta: dict) -> list[dict]:
    """Drop versions whose edit was deleted or trashed in Immich."""
    vs = _versions(meta)

    async def alive(v):
        try:
            e = await immich.asset(v["editId"])
            return not e.get("isTrashed")
        except ImmichError as e:
            return e.status not in (400, 404)  # unknown error: keep it

    flags = await asyncio.gather(*(alive(v) for v in vs))
    return [v for v, ok in zip(vs, flags) if ok]


def _vname(v: dict) -> str:
    return f"Version {v.get('n') or 1}"


def _recipe_key(r: dict | None) -> str:
    return json.dumps(E.merge_recipe(r, "raw"), sort_keys=True)


def _same_recipe_version(recipe: dict, versions: list[dict]) -> dict | None:
    """the saved version with exactly these settings, if any"""
    k = _recipe_key(recipe)
    return next((v for v in versions if v and v.get("recipe") and _recipe_key(v["recipe"]) == k), None)


@app.delete("/api/version/{asset_id}/{edit_id}")
async def delete_version(asset_id: str, edit_id: str):
    """Delete a saved version: its file goes to Immich's trash (restorable there),
    the stack and the version list are updated. The original is never touched."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        versions = await _live_versions(meta) if meta else []
        v = next((x for x in versions if x["editId"] == edit_id), None)
        if not v or edit_id == asset_id:
            raise HTTPException(404, "Version nicht gefunden")
        warnings = []

        async def step(name, coro):
            try:
                return await coro
            except Exception as e:  # keep going, report
                log.warning("%s failed: %s", name, e)
                warnings.append(f"{name}: {e}")

        rest = [x for x in versions if x["editId"] != edit_id]
        # stack: rebuild it without the version (newest stacked version on top)
        a = await step("asset read", immich.asset(asset_id)) or {}
        stack = a.get("stack")
        if stack and stack.get("id"):
            st = await step("stack read", immich.stack(stack["id"]))
            if st:
                live = [m["id"] for m in st.get("assets", []) if m["id"] != edit_id and not m.get("isTrashed")]
                was_top = st.get("primaryAssetId") == edit_id
                if len(live) < 2:
                    await step("unstack", immich.delete_stack(stack["id"]))
                    if was_top and live:  # its albums go to the photo left
                        await step("albums", _move_albums([edit_id], live[0]))
                elif was_top:
                    stacked = sorted((x for x in rest if x.get("stacked", True) and x["editId"] in live),
                                     key=lambda x: x.get("savedAt") or "", reverse=True)
                    # no version left on top: the photo that was there before (camera originals
                    # put next to an Immich photo), else the original
                    was = meta.get("importedFor")
                    top = stacked[0]["editId"] if stacked else (was if was in live else asset_id if asset_id in live else live[0])
                    await step("stack", _stack([top] + [i for i in live if i != top], also=[edit_id]))
                _stacks_changed()
        await immich.trash([edit_id])
        latest = max(rest, key=lambda x: x.get("savedAt") or "") if rest else None
        new_meta = {**meta, "versions": rest,
                    "editId": latest["editId"] if latest else None,
                    "recipe": latest.get("recipe") if latest else None,
                    "savedAt": latest.get("savedAt") if latest else None}
        await step("metadata", immich.put_metadata(asset_id, META_KEY, new_meta))
        d = read_draft(asset_id)
        if d and d.get("editId") == edit_id:  # unsaved changes of that version: keep them as a new one
            _draft_path(asset_id).write_text(json.dumps({**d, "editId": None}))
        _edited_cache["ids"].discard(edit_id)
        if not rest:
            _edited_cache["ids"].discard(asset_id)
        log.info("deleted %s of %s", _vname(v), asset_id)
        return {"ok": True, "editId": new_meta["editId"], "versions": [{**x, "name": _vname(x)} for x in rest], "warnings": warnings}


@app.delete("/api/stack-member/{asset_id}")
async def delete_stack_member(asset_id: str, withVersions: int = 0):
    """Delete a photo of a stack that is no Darkroom version (the phone's JPEG, the camera
    original put next to it, an AI denoise result …): into Immich's trash, the stack goes on
    without it. Not a photo that saved versions build on - those go first (a KI-entrauschte DNG:
    withVersions=1 takes its versions along)."""
    _draft_path(asset_id)  # validates the id
    a0 = await immich.asset(asset_id)
    m0 = await immich.get_metadata(asset_id, META_KEY) or {}
    denoised = (m0.get("merged") or {}).get("kind") == "denoise"
    if withVersions and denoised:
        for v in await _own_versions(m0, asset_id):
            await delete_version(asset_id, v["editId"])
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        a = await immich.asset(asset_id)
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        if meta.get("sourceId"):
            raise HTTPException(400, "Das ist eine gespeicherte Version")
        if await _own_versions(meta, asset_id):
            raise HTTPException(409, "Auf diesem Foto bauen gespeicherte Versionen auf – erst die Versionen löschen.")
        warnings, top = [], None
        stack = a.get("stack")
        if stack and stack.get("id"):
            try:
                st = await immich.stack(stack["id"])
                mem = [m for m in st.get("assets", []) if not m.get("isTrashed")]
                live = [m["id"] for m in mem if m["id"] != asset_id]
                top = st.get("primaryAssetId")
                if len(live) < 2:
                    await immich.delete_stack(stack["id"])
                    if top == asset_id and live:
                        await _move_albums([asset_id], live[0])
                    top = live[0] if live else None
                elif top == asset_id:
                    # the newest saved version goes on top, else the next photo of the stack
                    metas = await asyncio.gather(*(immich.get_metadata(i, META_KEY) for i in live), return_exceptions=True)
                    eds = [(m.get("savedAt") or "", i) for i, m in zip(live, metas) if isinstance(m, dict) and m.get("sourceId")]
                    top = max(eds)[1] if eds else live[0]
                    await _stack([top] + [i for i in live if i != top], also=[asset_id])
                _stacks_changed()
            except ImmichError as e:
                log.warning("stack without %s: %s", asset_id, e)
                warnings.append(f"Stapel: {e}")
        await immich.trash([asset_id])
        _draft_path(asset_id).unlink(missing_ok=True)
        log.info("deleted stack member %s (%s)", asset_id, a.get("originalFileName"))
        return {"ok": True, "top": top, "warnings": warnings}


@app.delete("/api/versions/{asset_id}")
async def delete_all_versions(asset_id: str):
    """Delete every saved version at once: only the original stays.  The files go
    to Immich's trash (restorable there), the stack is dissolved, the version list
    and an unsaved draft are cleared.  The original is never touched."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        versions = [x for x in (await _live_versions(meta) if meta else []) if x["editId"] != asset_id]
        ids = [x["editId"] for x in versions]
        warnings = []

        async def step(name, coro):
            try:
                return await coro
            except Exception as e:  # keep going, report
                log.warning("%s failed: %s", name, e)
                warnings.append(f"{name}: {e}")

        a = await step("asset read", immich.asset(asset_id)) or {}
        stack = a.get("stack")
        if stack and stack.get("id") and ids:
            st = await step("stack read", immich.stack(stack["id"]))
            if st:
                live = [m["id"] for m in st.get("assets", []) if m["id"] not in ids and not m.get("isTrashed")]
                await step("unstack", immich.delete_stack(stack["id"]))
                gone_top = [st["primaryAssetId"]] if st.get("primaryAssetId") in ids else []
                was = meta.get("importedFor")
                top = was if was in live else asset_id if asset_id in live else (live[0] if live else None)
                if len(live) >= 2:  # other photos were stacked too: keep them, the original on top
                    await step("stack", _stack([top] + [i for i in live if i != top], also=gone_top))
                elif top and gone_top:  # the version on top had the albums
                    await step("albums", _move_albums(gone_top, top))
                _stacks_changed()
        if ids:
            await immich.trash(ids)
        new_meta = {**meta, "versions": [], "editId": None, "recipe": None, "savedAt": None}
        if meta:
            await step("metadata", immich.put_metadata(asset_id, META_KEY, new_meta))
        _draft_path(asset_id).unlink(missing_ok=True)
        for i in ids:
            _edited_cache["ids"].discard(i)
        _edited_cache["ids"].discard(asset_id)
        log.info("deleted all %d versions of %s", len(ids), asset_id)
        return {"ok": True, "count": len(ids), "editId": None, "versions": [], "warnings": warnings}


# ------------------------------------------------------------------ replace the original
# EXIF orientation codes as 2x2 matrices: stored pixel coordinates (centred, x right,
# y down) -> displayed coordinates
_ORIENT = {1: (1, 0, 0, 1), 2: (-1, 0, 0, 1), 3: (-1, 0, 0, -1), 4: (1, 0, 0, -1),
           5: (0, 1, 1, 0), 6: (0, -1, 1, 0), 7: (0, -1, -1, 0), 8: (0, 1, -1, 0)}
# lossless (only the orientation tag changes): formats whose orientation tag the
# decoders here and in Immich honour
_LOSSLESS_EXT = {"jpg", "jpeg", "tif", "tiff", "dng"}


def _mat_mul(a, b):
    return (a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3])


def _same(a, b) -> bool:
    """recipe values equal (0 == 0.0, lists element-wise)"""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(float(a) - float(b)) < 1e-9
    return a == b


def _rotation_only(recipe: dict, mode: str) -> tuple[int, bool] | None:
    """(quarter turns clockwise, mirrored) when the recipe only rotates / mirrors the
    photo, else None"""
    r = E.merge_recipe(recipe, mode)
    g = r["geometry"]
    plain = {**r, "geometry": {**g, "rot": 0, "flip": False}}
    if not _same(plain, E.merge_recipe(None, mode)):
        return None
    return int(g["rot"]) % 4, bool(g["flip"])


def _new_orientation(old: int, rot: int, flip: bool) -> int:
    """orientation code showing the stored pixels like `old` followed by the edit
    (mirror first, then `rot` quarter turns clockwise - as the engine does)"""
    g = (-1, 0, 0, 1) if flip else (1, 0, 0, 1)
    for _ in range(rot):
        g = _mat_mul((0, -1, 1, 0), g)
    m = _mat_mul(g, _ORIENT.get(old, _ORIENT[1]))
    return next(k for k, v in _ORIENT.items() if v == m)


def _exif_orientation(path: Path) -> int:
    r = subprocess.run(["exiftool", "-s3", "-n", "-Orientation", "--", str(path)], capture_output=True, timeout=60)
    try:
        return int(r.stdout.decode().strip() or 1)
    except ValueError:
        return 1


def _set_orientation(src: bytes, ext: str, code: int) -> bytes:
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / f"in.{ext}"
        p.write_bytes(src)
        r = subprocess.run(["exiftool", "-q", "-q", "-overwrite_original", "-n", f"-Orientation={code}", "--", str(p)],
                           capture_output=True, timeout=120)
        if r.returncode != 0:
            raise RuntimeError("exiftool: " + r.stderr.decode(errors="replace")[:200])
        if _exif_orientation(p) != code:
            raise RuntimeError("Ausrichtung ließ sich nicht schreiben")
        return p.read_bytes()


async def _take_over(a: dict, new_id: str) -> list[str]:
    """The new file takes the old asset's place: albums, favourite, shared links,
    tags, rating, description, location, visibility and the stack.  Problems are
    reported, not raised (the new file exists already)."""
    asset_id = a["id"]
    warnings = []

    async def step(what, coro):
        try:
            return await coro
        except Exception as e:  # keep going, report
            log.warning("%s failed: %s", what, e)
            warnings.append(f"{what}: {e}")

    await step("Alben/Favorit", immich.copy_asset(asset_id, new_id))
    if tids := [t["id"] for t in a.get("tags") or []]:
        await step("Stichwörter", immich.tags_assign(tids, [new_id]))
    fx = a.get("exifInfo") or {}
    upd = {"description": fx["description"]} if fx.get("description") else {}
    if fx.get("rating") is not None:
        upd["rating"] = fx["rating"]
    if fx.get("latitude") is not None and fx.get("longitude") is not None:
        upd |= {"latitude": fx["latitude"], "longitude": fx["longitude"]}
    if a.get("visibility") and a["visibility"] != "timeline":
        upd["visibility"] = a["visibility"]
    if upd:
        await step("Metadaten", immich.update_asset(new_id, upd))
    # stack (e.g. a burst): the new file takes the original's place
    stack = a.get("stack")
    if stack and stack.get("id"):
        st = await step("Stapel lesen", immich.stack(stack["id"]))
        if st:
            ids = [m["id"] for m in st.get("assets", []) if not m.get("isTrashed")]
            primary = st.get("primaryAssetId")
            ids = [new_id if i == asset_id else i for i in ids]
            top = new_id if primary == asset_id else primary
            if top in ids:
                ids = [top] + [i for i in ids if i != top]
            await step("Stapel aufheben", immich.delete_stack(stack["id"]))
            if len(ids) >= 2:
                await step("Stapel", _stack(ids))
        _stacks_changed()
    return warnings


@app.post("/api/replace-original/{asset_id}")
async def replace_original(asset_id: str, body: dict = Body(...)):
    """Replace the original in Immich by the edited photo.  Only rotated / mirrored:
    lossless (the same file, only its orientation tag changes - for JPEG, TIFF, DNG).
    Otherwise rendered at full size like a saved version.  The new file takes over
    albums, favourite, shared links, tags, rating, description, location and the
    stack; the old original goes to Immich's trash (restorable there)."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        ld = await load(asset_id)
        a = await immich.asset(asset_id)
        if a.get("type") == "VIDEO":
            raise HTTPException(400, "Videos lassen sich hier nicht ersetzen")
        if a.get("livePhotoVideoId"):
            raise HTTPException(400, "Bei Live-Fotos nicht möglich (der Videoteil hängt am Original)")
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        if meta.get("sourceId"):
            raise HTTPException(400, "Das ist eine gespeicherte Version, kein Original")
        if meta and await _live_versions(meta):
            raise HTTPException(409, "Das Foto hat gespeicherte Versionen. Original ersetzen geht nur ohne Versionen – "
                                     "lösche sie vorher oder speichere als neue Version.")
        recipe = E.merge_recipe(body.get("recipe"), ld.mode)
        fmt = "tiff" if body.get("format") == "tiff" else "jpeg"
        quality = max(50, min(100, int(body.get("quality") or 95)))
        name = a.get("originalFileName") or "photo.jpg"
        ext0 = name.rsplit(".", 1)[-1].lower() if "." in name else ""
        stem = name.rsplit(".", 1)[0]
        if not _orig_path(a).exists():
            await original_bytes(a)
        src_path = _orig_path(a)
        ro = _rotation_only(recipe, ld.mode)
        if ro == (0, False):
            raise HTTPException(400, "Keine Änderungen – das Original bliebe gleich")
        t0 = time.time()
        uid = uuid.uuid4().hex
        lossless = bool(ro) and ext0 in _LOSSLESS_EXT and shutil.which("exiftool") is not None

        def work():
            if lossless:
                code = _new_orientation(_exif_orientation(src_path), *ro)
                mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "tif": "image/tiff", "tiff": "image/tiff"}.get(ext0, "image/x-adobe-dng")
                return _set_orientation(src_path.read_bytes(), ext0, code), name, mime
            y = E.render_parallel(**ld.develop(recipe), scale=1.0)
            h, w = y.shape[:2]
            if fmt == "tiff":
                out, ext, mime = E.to_tiff16(y), "tif", "image/tiff"
            else:
                out, ext, mime = E.to_jpeg(y, quality, comment=f"darkroom:{uid}"), "jpg", "image/jpeg"
            out = _exiftool_copy(src_path.read_bytes(), name, out, ext, w, h, uid)
            return out, (name if ext == ext0 else f"{stem}.{ext}"), mime

        async with heavy(), ld.lock:
            out, filename, mime = await run_in_threadpool(work)
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        up = await immich.upload(out, filename, mime, file_created_at=a.get("fileCreatedAt") or now,
                                 file_modified_at=a.get("fileModifiedAt") or now,
                                 metadata=[{"key": META_KEY, "value": {"replacedOriginal": asset_id, "replacedAt": now}}])
        new_id = up["id"]
        if up.get("status") == "duplicate" or new_id == asset_id:
            raise HTTPException(409, "Immich hat die Datei als Duplikat abgelehnt – nichts geändert")
        warnings = await _take_over(a, new_id)
        await immich.trash([asset_id])
        _draft_path(asset_id).unlink(missing_ok=True)
        _edited_cache["ids"].discard(asset_id)
        log.info("replaced original %s by %s (%s) in %.1fs", asset_id, new_id, "lossless" if lossless else "rendered", time.time() - t0)
        return {"ok": True, "id": new_id, "lossless": lossless, "filename": filename, "warnings": warnings}


_EXIF_SKIP_GROUPS = {"ExifTool", "System"}  # tool version, paths and permissions inside the container


def _exiftool_dump(path: Path) -> dict | None:
    """Every tag exiftool can read, grouped (IFD0, ExifIFD, Canon, XMP-…, GPS …).
    None when exiftool is not installed."""
    if not shutil.which("exiftool"):
        return None
    r = subprocess.run(["exiftool", "-j", "-G1", "-a", "-q", "-q", "-m", "-c", "%.6f", "--", str(path)],
                       capture_output=True, timeout=90)
    if not r.stdout.strip():
        raise RuntimeError((r.stderr.decode(errors="replace") or "exiftool lieferte nichts")[:200])
    items = json.loads(r.stdout)[0]
    groups: dict[str, dict[str, str]] = {}
    for k, v in items.items():
        if k == "SourceFile":
            continue
        g, _, t = k.partition(":") if ":" in k else ("Sonstige", "", k)
        if g in _EXIF_SKIP_GROUPS:
            continue
        v = json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else str(v)
        groups.setdefault(g, {})[t] = v if len(v) <= 400 else v[:400] + " …"
    return groups


def _ext_label(name: str | None) -> str:
    return (name or "").rsplit(".", 1)[-1].upper() if "." in (name or "") else "Foto"


async def _own_versions(meta: dict, asset_id: str) -> list[dict]:
    """Versions that really exist as their own photo: not trashed or deleted, not the photo
    itself (a version saved over the original). Leftovers of these in the metadata must not
    make a photo the 'original' of its stack."""
    if not [v for v in _versions(meta) if v["editId"] != asset_id]:
        return []
    return [v for v in await _live_versions(meta) if v["editId"] != asset_id]


def _is_raw_n(name) -> bool:
    return E.is_raw_name(name or "")


async def _stack_family(a: dict, family: dict | None) -> dict | None:
    """The viewer's picker also shows the other photos of the stack - e.g. the
    iCloud JPEG and the camera original put next to it by 'Originale zuordnen'.
    Without saved versions, the camera original (or the top photo) is 'original'."""
    sid = (a.get("stack") or {}).get("id")
    if not sid:
        return family
    try:
        st = await immich.stack(sid)
    except ImmichError:
        return family
    mem = [m for m in st.get("assets", []) if not m.get("isTrashed")][:30]
    if len(mem) < 2:
        return family
    top = st.get("primaryAssetId")
    mem.sort(key=lambda m: m["id"] != top)
    metas = await asyncio.gather(*(immich.get_metadata(m["id"], META_KEY) for m in mem), return_exceptions=True)
    mm = {m["id"]: (x if isinstance(x, dict) else {}) for m, x in zip(mem, metas)}
    # the 'original' of the picker is the same whichever photo of the stack is viewed: the one
    # whose version is on top, else the one with the newest version (others with versions of
    # their own, e.g. an older edit of the camera RAW, follow with them)
    own = await asyncio.gather(*(_own_versions(mm[m["id"]], m["id"]) for m in mem))
    ov = {m["id"]: o for m, o in zip(mem, own) if o}
    newest = lambda i: max((v.get("savedAt") or "") for v in ov[i])
    orig = next((i for i in ov if any(v["editId"] == top for v in ov[i])), None) \
        or (max(ov, key=newest) if ov else None)
    if orig:
        family = {"original": orig, "versions": ov[orig]}
    elif not family or family["original"] not in mm:
        orig = next((mm[m["id"]]["sourceId"] for m in mem if mm[m["id"]].get("sourceId") in mm), None) \
            or next((m["id"] for m in mem if mm[m["id"]].get("importedFor")), None)
        family = {"original": orig or top or mem[0]["id"], "versions": await _live_versions(mm[orig]) if orig else []}
        if not orig:  # e.g. a burst: no original among them
            family["originalLabel"] = _ext_label(next((m.get("originalFileName") for m in mem if m["id"] == family["original"]), None))
    known = {family["original"], *(v.get("editId") for v in family["versions"])}
    names = {m["id"]: m.get("originalFileName") for m in mem}
    family["originalExt"] = _ext_label(names.get(family["original"]))
    family["top"] = top

    # photos made from others (AI denoise, HDR, panorama) are no second 'original': named by what they are
    def made(i):
        m = (mm.get(i) or {}).get("merged") or {}
        kind = {"denoise": "Entrauscht", "hdr": "HDR"}.get(m.get("kind"), "Panorama" if m.get("kind") else None)
        srcs = [x for x in (m.get("sources") or []) if x in names]
        return kind, (_ext_label(names[srcs[0]]) if kind and len(srcs) == 1 else None)

    def lab(i):
        return made(i)[0] or _ext_label(names.get(i))
    k, frm = made(family["original"])
    if k:
        family["originalKind"], family["originalFrom"] = k, frm
    dn = {i for i in names if (mm.get(i, {}).get("merged") or {}).get("kind") == "denoise" and _is_raw_n(names[i])}

    def can_del(i, nv):
        """the viewer's 🗑: plain, with its versions (a denoised DNG), or not at all"""
        if i in dn:
            return "withVersions" if nv else "plain"
        return None if nv else "plain"
    family["originalDel"] = can_del(family["original"], len(family["versions"]))
    rest = [m["id"] for m in mem if m["id"] not in known]
    src = {i: mm[i].get("sourceId") for i in rest if mm[i].get("sourceId")}
    order = []
    for i in rest:  # each photo followed by its own versions
        if src.get(i) in rest:
            continue
        order.append(i)
        order += [k for k in rest if src.get(k) == i]

    def entry(i):
        kind, frm = made(i)
        e = {"id": i, "label": kind or _ext_label(names[i]), "name": names[i], "top": i == top, "versions": len(ov.get(i, []))}
        if not mm[i].get("sourceId"):
            e["del"] = can_del(i, e["versions"])
        if kind:
            e["from"] = frm
        if i in src:  # a version of another photo of the stack (or of one outside it)
            e.update(label=f"Version {mm[i].get('version') or 1}", source=src[i], of=lab(src[i]) if src[i] in names else None)
        return e
    family["others"] = [entry(i) for i in order]
    return family


@app.get("/api/exif/{asset_id}")
async def exif_details(asset_id: str, full: int = 0):
    """Metadata of one photo for the viewer and the EXIF dialog: Immich's EXIF
    summary, whether it is a Darkroom edit, and (full=1) every tag of the file."""
    a = await immich.asset(asset_id)
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    dr, family = await _family_for(a, meta)
    await _sniff(a)
    out = {"asset": _slim(a), "exif": a.get("exifInfo") or {}, "darkroom": dr, "family": family}
    if full:
        try:
            await original_bytes(a)  # kept on disk, also used when the photo is edited
            out["tags"] = await run_in_threadpool(_exiftool_dump, _orig_path(a))
        except Exception as e:  # the summary is still useful
            log.warning("exif %s: %s", asset_id, e)
            out["tagsError"] = str(getattr(e, "detail", e))[:200]
    return out


async def _family_for(a: dict, meta: dict) -> tuple[dict | None, dict | None]:
    """whether a photo is a Darkroom edit / has versions, and its family: the
    original, its saved versions and the other photos of its stack"""
    asset_id = a["id"]
    dr = None
    family = None  # the original and its saved versions (the viewer's version picker)
    if meta.get("sourceId"):
        dr = {"edit": True, "sourceId": meta["sourceId"], "version": meta.get("version"), "savedAt": meta.get("savedAt")}
        try:
            om = await immich.get_metadata(meta["sourceId"], META_KEY) or {}
            family = {"original": meta["sourceId"], "versions": await _live_versions(om)}
        except Exception as e:  # the original is gone: no picker
            log.info("original of %s not readable: %s", asset_id, e)
    elif _versions(meta):
        vs = await _live_versions(meta)
        dr = {"versions": len(vs)} if vs else None
        if any(v["editId"] != asset_id for v in vs):  # (only versions saved over it: no picker of its own)
            family = {"original": asset_id, "versions": vs}
    family = await _stack_family(a, family)
    if family:
        vs = sorted((v for v in family["versions"] if v.get("editId") and v["editId"] != family["original"]), key=lambda v: v.get("n") or 1)
        family["versions"] = [{"editId": v["editId"], "n": v.get("n") or 1, "name": _vname(v), "savedAt": v.get("savedAt")} for v in vs]
        if not family["versions"] and not family.get("others"):
            family = None
    return dr, family


# ------------------------------------------------------------------ versions of several photos (overview, tidy up)
@app.post("/api/families")
async def families(body: dict = Body(...)):
    """For selected photos: every photo of their stacks / version families, with what it
    is and whether it may be deleted here. RAW files not one by one (also a second one, e.g.
    the denoised DNG); a camera RAW only with "keep the denoised RAW" (rawWithDenoised);
    nor a photo saved versions build on."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:1000]
    for i in ids:
        _draft_path(i)  # validates the ids
    sem = asyncio.Semaphore(6)
    seen: set[str] = set()

    async def one(sel: str):
        async with sem:
            if sel in seen:
                return None
            try:
                a = await immich.asset(sel)
                meta = await immich.get_metadata(sel, META_KEY) or {}
                _, fam = await _family_for(a, meta)
            except Exception as e:
                return {"sel": sel, "error": str(getattr(e, "detail", e))[:200], "members": []}
            if not fam:
                return {"sel": sel, "key": sel, "members": [{"id": sel, "name": a.get("originalFileName"), "label": _ext_label(a.get("originalFileName")),
                        "type": "single", "raw": E.is_raw_name(a.get("originalFileName") or ""), "deletable": False, "why": "einziges Foto"}],
                        "time": (a.get("exifInfo") or {}).get("dateTimeOriginal") or a.get("fileCreatedAt")}
            mids = [fam["original"], *(v["editId"] for v in fam["versions"]), *(o["id"] for o in fam.get("others") or [])]
            if fam["original"] in seen or any(m in seen for m in mids):
                return None
            seen.update(mids)
            assets = await asyncio.gather(*(immich.asset(m) for m in mids), return_exceptions=True)
            metas = await asyncio.gather(*(immich.get_metadata(m, META_KEY) for m in mids), return_exceptions=True)
            A = {m: (x if isinstance(x, dict) else {}) for m, x in zip(mids, assets)}
            M = {m: (x if isinstance(x, dict) else {}) for m, x in zip(mids, metas)}
            top = fam.get("top")
            out = []
            has_dn = any(E.is_raw_name(A[m].get("originalFileName") or "") and not A[m].get("isTrashed")
                         and (M[m].get("merged") or {}).get("kind") == "denoise" for m in mids)

            def add(i, label, typ, **kw):
                name = A[i].get("originalFileName") or ""
                e = {"id": i, "name": name, "label": label, "type": typ, "raw": E.is_raw_name(name), "top": i == top,
                     "savedAt": M[i].get("savedAt") if M[i].get("sourceId") else None,
                     "time": A[i].get("fileCreatedAt"), "denoised": ((M[i].get("merged") or {}).get("kind") == "denoise")} | kw
                if e["raw"] and e["denoised"]:  # KI-entrauscht: can be made again
                    if (typ == "original" and fam["versions"]) or kw.get("versions"):
                        e |= {"deletable": False, "why": "Grundlage von Versionen"}
                    else:
                        e["deletable"] = True
                elif e["raw"]:
                    e |= {"deletable": False, "why": "RAW bleibt"}
                    if has_dn and not e["denoised"]:
                        e["rawWithDenoised"] = True
                elif typ == "original" and fam["versions"]:
                    e |= {"deletable": False, "why": "Grundlage der Versionen"}
                elif typ == "member" and kw.get("versions"):
                    e |= {"deletable": False, "why": "Grundlage von Versionen"}
                else:
                    e["deletable"] = True
                out.append(e)

            add(fam["original"], fam.get("originalKind") or fam.get("originalLabel") or "Original", "original")
            for v in fam["versions"]:
                add(v["editId"], v["name"], "version", source=fam["original"])
            for o in fam.get("others") or []:
                if o.get("source"):
                    add(o["id"], o["label"] + (f" von {o['of']}" if o.get("of") else ""), "version", source=o["source"])
                else:
                    add(o["id"], o["label"], "member", versions=o.get("versions") or 0)
            first = A[top] if top in A else A[fam["original"]]
            return {"sel": sel, "key": fam["original"], "members": out,
                    "time": (first.get("exifInfo") or {}).get("dateTimeOriginal") or first.get("fileCreatedAt")}

    res = [r for r in await asyncio.gather(*(one(i) for i in ids)) if r]
    # the same family reached from two selected photos: once
    uniq, keys = [], set()
    for r in res:
        if r.get("key") in keys:
            continue
        keys.add(r.get("key"))
        uniq.append(r)
    return {"families": uniq}


async def _delete_plan(ids: list[str]) -> dict:
    """What deleting the selected photos takes: a tile stands for its whole stack (RAW, JPEG,
    versions …) and an original for its saved versions. Photos of external libraries stay
    (deleting them frees nothing, Immich would find them again)."""
    files: dict[str, dict] = {}
    metas: dict[str, dict] = {}
    external, stacks, photos = [], set(), 0
    sem = asyncio.Semaphore(6)

    async def meta_of(i):
        if i not in metas:
            async with sem:
                metas[i] = await immich.get_metadata(i, META_KEY) or {}
        return metas[i]

    for sel in ids:
        _draft_path(sel)  # validates the id
        try:
            a = await immich.asset(sel)
        except ImmichError:
            continue
        if a.get("isTrashed"):
            continue
        if a.get("libraryId"):
            external.append(a.get("originalFileName") or sel)
            continue
        photos += 1
        group = {sel: a}
        sid = (a.get("stack") or {}).get("id")
        if sid:
            try:
                st = await immich.stack(sid)
                stacks.add(sid)
                for m in st.get("assets") or []:
                    if not m.get("isTrashed") and not m.get("libraryId"):
                        group[m["id"]] = m
            except ImmichError:
                pass
        for m in list(group):
            for v in await _live_versions(await meta_of(m)):
                if v["editId"] not in group:
                    try:
                        b = await immich.asset(v["editId"])
                        if not b.get("isTrashed"):
                            group[v["editId"]] = b
                    except ImmichError:
                        pass
        files.update(group)
    # a version whose original stays: deleted as a version (the original's list is updated)
    alone = []
    for i in files:
        src = (await meta_of(i)).get("sourceId")
        if src and src != i and src not in files:
            alone.append((src, i))
    versions = sum(1 for i in files if metas.get(i, {}).get("sourceId"))
    return {"files": files, "alone": alone, "external": external, "stacks": stacks, "photos": photos, "versions": versions}


@app.post("/api/delete/check")
async def delete_check(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:5000]
    p = await _delete_plan(ids)
    fs = p["files"].values()
    return {"photos": p["photos"], "files": len(p["files"]), "raws": sum(1 for a in fs if FR.is_raw(a)),
            "versions": p["versions"],
            "bytes": sum(((a.get("exifInfo") or {}).get("fileSizeInByte") or 0) for a in fs),
            "external": p["external"][:50], "externalCount": len(p["external"])}


@app.post("/api/delete")
async def delete_photos(body: dict = Body(...)):
    """The selected photos into Immich's trash (restorable there), with their stacks and
    saved versions; drafts of them go too."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:5000]
    p = await _delete_plan(ids)
    alone = {e for _, e in p["alone"]}
    bulk = [i for i in p["files"] if i not in alone]
    warnings, done = [], 0
    for src, e in p["alone"]:
        try:
            await delete_version(src, e)
            done += 1
        except Exception as ex:
            warnings.append(f"{p['files'][e].get('originalFileName')}: {getattr(ex, 'detail', ex)}")
    for k in range(0, len(bulk), 200):
        await immich.trash(bulk[k:k + 200])
        done += len(bulk[k:k + 200])
    for i in p["files"]:
        _draft_path(i).unlink(missing_ok=True)
    for sid in p["stacks"]:
        try:
            await immich.delete_stack(sid)
        except Exception:
            pass  # gone with its photos
    _stacks_changed()
    log.info("deleted %d photos (%d files)", p["photos"], done)
    return {"photos": p["photos"], "trashed": done, "external": len(p["external"]), "warnings": warnings}


@app.post("/api/families/delete")
async def families_delete(body: dict = Body(...)):
    """Delete photos picked in the overview: saved versions as versions, other photos of a
    stack as stack members, versions first. RAW files are refused here whatever the client
    sends - except a KI-entrauschte DNG (can be made again), and a camera RAW sent with raw:true whose stack keeps a denoised RAW that is
    not deleted too ("keep only the denoised RAW"); those go last, after their versions."""
    items = [x for x in body.get("items") or [] if isinstance(x, dict) and isinstance(x.get("id"), str)][:2000]
    gone = {x["id"] for x in items}
    items.sort(key=lambda x: (2 if x.get("raw") else 0 if x.get("source") else 1))
    ok, failed = [], []

    async def raw_allowed(i: str, a: dict) -> bool:
        meta = await immich.get_metadata(i, META_KEY) or {}
        if (meta.get("merged") or {}).get("kind") == "denoise":
            return False  # the denoised RAW itself stays
        _, fam = await _family_for(a, meta)
        if not fam:
            return False
        mids = {fam["original"], *(v["editId"] for v in fam["versions"]), *(o["id"] for o in fam.get("others") or [])} - {i} - gone
        for m in mids:
            try:
                b = await immich.asset(m)
                if b.get("isTrashed") or not E.is_raw_name(b.get("originalFileName") or ""):
                    continue
                if ((await immich.get_metadata(m, META_KEY) or {}).get("merged") or {}).get("kind") == "denoise":
                    return True
            except Exception:
                continue
        return False

    for x in items:
        i, src = x["id"], x.get("source")
        try:
            _draft_path(i)
            a = await immich.asset(i)
            denoised = ((await immich.get_metadata(i, META_KEY) or {}).get("merged") or {}).get("kind") == "denoise"
            if E.is_raw_name(a.get("originalFileName") or "") and not denoised:
                if not (x.get("raw") is True and not src and await raw_allowed(i, a)):
                    raise HTTPException(400, "RAW-Dateien werden hier nicht gelöscht (Kamera-RAW nur, wenn ein entrauschtes RAW bleibt)")
            if isinstance(src, str) and src and src != i:
                _draft_path(src)
                r = await delete_version(src, i)
            else:
                r = await delete_stack_member(i)
            ok.append({"id": i, "warnings": r.get("warnings") or []})
        except Exception as e:
            failed.append({"id": i, "error": str(getattr(e, "detail", e))[:200]})
    return {"ok": ok, "failed": failed}


@app.get("/api/asset/{asset_id}")
async def asset_info(asset_id: str):
    a = await immich.asset(asset_id)
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    source_id = meta.get("sourceId")
    note = None
    if source_id:  # this is an edit we produced -> open the source instead
        try:
            src = await immich.asset(source_id)
        except ImmichError:
            src = None
        if src and not src.get("isTrashed"):
            return {"redirect": source_id, "editOf": source_id, "version": asset_id}
        note = "Das Original wurde gelöscht – die Bearbeitung wird als eigenständiges Foto geöffnet."
        meta = {}
    draft = read_draft(asset_id)
    exif = a.get("exifInfo") or {}
    versions = await _live_versions(meta) if meta else []
    cur = next((v for v in versions if v["editId"] == meta.get("editId")), versions[-1] if versions else None)
    await _sniff(a)
    return {
        "asset": _slim(a),
        "exif": {k: exif.get(k) for k in ("make", "model", "lensModel", "fNumber", "exposureTime", "iso", "focalLength", "dateTimeOriginal",
                                          "latitude", "longitude", "city", "state", "country", "timeZone",
                                          "fileSizeInByte", "exifImageWidth", "exifImageHeight", "lensMake")},
        "geotag": bool(geotag.dawarich),
        "description": exif.get("description") or "",
        "merged": meta.get("merged"),
        "tags": _tag_list(a.get("tags")),
        "versions": [{**v, "name": _vname(v)} for v in versions],
        "saved": cur.get("recipe") if cur else None,
        "editId": cur["editId"] if cur else None,
        "note": note,
        "savedAt": cur.get("savedAt") if cur else None,
        "draft": draft and draft.get("recipe"),
        "draftEditId": draft and draft.get("editId"),
        # start settings from an XMP sidecar (Originale zuordnen): until a version is saved
        "preset": meta.get("presetRecipe") if not versions else None,
        "presetNotes": meta.get("presetNotes") if not versions else None,
        "presetFrom": meta.get("presetFrom") if not versions else None,
        "presetKind": (meta.get("presetKind") or "XMP") if not versions and meta.get("presetRecipe") else None,
    }


@app.get("/api/proxy/{asset_id}")
async def proxy(asset_id: str, size: int = 0):
    # Smaller previews for phones: snap to 256 px steps so the cache stays small.
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))
    data = await proxy_bytes(asset_id, size)
    return Response(data, media_type="application/octet-stream", headers={"Cache-Control": "no-store", "Content-Encoding": "gzip"})


_prefetch_tasks: set = set()


@app.post("/api/prefetch/{asset_id}")
async def prefetch(asset_id: str, size: int = 0, full: int = 0):
    """Prepare the next photo in the background (download, decode, preview)
    so that switching to it is quick. Returns immediately."""
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))

    async def work():
        try:
            target = asset_id
            meta = await immich.get_metadata(asset_id, META_KEY) or {}
            if meta.get("sourceId"):  # a saved edit opens its original
                src = await immich.asset(meta["sourceId"])
                if not src.get("isTrashed"):
                    target = meta["sourceId"]
            if full:  # the photo is open with Immich's preview: load the original for zooming
                await load(target)
            else:
                await proxy_bytes(target, size)
            log.info("prefetched %s%s", target, " (full)" if full else "")
        except Exception as e:  # only a hint, never an error for the user
            log.info("prefetch %s failed: %s", asset_id, e)

    t = asyncio.create_task(work())
    _prefetch_tasks.add(t)
    t.add_done_callback(_prefetch_tasks.discard)
    return {"ok": True, "ready": False}


@app.post("/api/tile/{asset_id}")
async def tile(asset_id: str, body: dict = Body(...)):
    """Render part of the output at (close to) full resolution - used for the
    100% view.  region = [x0,y0,x1,y1] in output-normalised coords, scale =
    output pixels per full-res pixel (<=1)."""
    ld = await load(asset_id)
    recipe = E.merge_recipe(body.get("recipe"), ld.mode)
    scale = float(min(1.0, max(0.05, body.get("scale", 1.0))))
    H, W = ld.img.shape[:2]
    ow, oh = E.output_size(W, H, recipe["geometry"], scale)
    x0, y0, x1, y1 = body["region"]
    reg = (
        max(0, int(math.floor(x0 * ow))), max(0, int(math.floor(y0 * oh))),
        min(ow, int(math.ceil(x1 * ow))), min(oh, int(math.ceil(y1 * oh))),
    )
    if (reg[2] - reg[0]) * (reg[3] - reg[1]) > 9_000_000 or reg[2] <= reg[0] or reg[3] <= reg[1]:
        raise HTTPException(400, "region too large")

    def work():
        y = E.render_parallel(**ld.develop(recipe), scale=scale, region=reg)
        return E.to_jpeg(y, 92)

    async with ld.lock:
        jpg = await run_in_threadpool(work)
    return Response(
        jpg, media_type="image/jpeg",
        headers={"X-Region": json.dumps([reg[0] / ow, reg[1] / oh, reg[2] / ow, reg[3] / oh]), "Cache-Control": "no-store"},
    )


@app.get("/api/lens/{asset_id}")
async def lens_info(asset_id: str, w: int, h: int, lensId: str = ""):
    """Lens profile (lensfun) for a photo: correction grids for the preview.
    w/h: full size of the (oriented) photo, from the preview header."""
    a = await immich.asset(asset_id)
    exif = a.get("exifInfo") or {}
    cam, auto = (None, None)
    if LZ.available():
        cam, auto = await run_in_threadpool(LZ.find, exif)
    prof = await run_in_threadpool(LZ.profile, exif, w, h, lensId or None)
    return {
        "available": LZ.available(),
        "exifLens": exif.get("lensModel"),
        "camera": (cam.model if cam.model.lower().startswith(cam.maker.lower()) else f"{cam.maker} {cam.model}") if cam else None,
        "autoLens": f"{auto.maker}|{auto.model}" if auto else None,
        "profile": LZ.public(prof),
    }


@app.get("/api/depth/{asset_id}")
async def depth_map(asset_id: str):
    """Depth map for the lens blur preview: 8-bit PNG (255 = near), at the
    blur's working size, in source orientation."""
    inf = DP.info()
    if not inf["available"]:
        raise HTTPException(503, inf["reason"])
    if asset_id not in _mem:  # worked out before: straight from the disk
        p = _depth_path(await immich.asset(asset_id))
        if p.exists():
            return Response(p.read_bytes(), media_type="image/png", headers={"Cache-Control": "no-store"})
    ld = await load(asset_id)
    d = await run_in_threadpool(ld.depth)
    return Response(DP.encode(d), media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/ai")
async def ai_info():
    """which AI tools work here (models present)"""
    return RT.info()


_CG = Path("/sys/fs/cgroup")
_load_prev: dict = {}


def _read(p: Path) -> str | None:
    try:
        return p.read_text()
    except Exception:
        return None


def _cpu_cores() -> float:
    """cores Darkroom may use: a container CPU limit, else the CPUs it may run on"""
    try:
        n = float(len(os.sched_getaffinity(0)))
    except Exception:
        n = float(os.cpu_count() or 1)
    q = (_read(_CG / "cpu.max") or "").split()
    if len(q) == 2 and q[0] != "max":
        try:
            n = min(n, int(q[0]) / int(q[1]))
        except Exception:
            pass
    return max(n, 0.1)


def _cpu_usage() -> float:
    """CPU seconds used so far: the whole container (cgroup) or this process and its children"""
    st = _read(_CG / "cpu.stat")
    if st:
        for line in st.splitlines():
            if line.startswith("usage_usec "):
                return int(line.split()[1]) / 1e6
    t = os.times()
    return t.user + t.system + t.children_user + t.children_system


def _host_cpu() -> tuple[int, int] | None:
    """(busy, total) jiffies of the whole machine (in Docker: the host)"""
    try:
        with open("/proc/stat") as f:
            v = [int(x) for x in f.readline().split()[1:]]
        idle = v[3] + (v[4] if len(v) > 4 else 0)
        return sum(v[:8]) - idle, sum(v[:8])
    except Exception:
        return None


def _meminfo() -> dict:
    out = {}
    try:
        for line in open("/proc/meminfo"):
            k, v = line.split(":", 1)
            out[k] = int(v.split()[0]) // 1024
    except Exception:
        pass
    return out


def _sample() -> dict:
    return {"t": time.monotonic(), "cpu": _cpu_usage(), "host": _host_cpu()}


def server_load(prev: dict, cur: dict) -> dict:
    dt = max(cur["t"] - prev["t"], 1e-3)
    cores = _cpu_cores()
    cpu = max(0.0, min(100.0, (cur["cpu"] - prev["cpu"]) / dt / cores * 100))
    host = None
    if cur["host"] and prev["host"] and cur["host"][1] > prev["host"][1]:
        host = (cur["host"][0] - prev["host"][0]) / (cur["host"][1] - prev["host"][1]) * 100
    mi = _meminfo()
    total = mi.get("MemTotal")
    lim = (_read(_CG / "memory.max") or "").strip()
    if lim.isdigit():
        total = min(total or 1 << 40, int(lim) // 2**20)
    return {"cpu": round(cpu, 1), "cores": round(cores, 1), "hostCpu": None if host is None else round(host, 1),
            "rssMb": _rss_mb(), "memTotalMb": total,
            "hostMemUsedMb": (mi["MemTotal"] - mi["MemAvailable"]) if "MemAvailable" in mi else None,
            "hostMemTotalMb": mi.get("MemTotal"), "gpu": _gpu_load(),
            "developing": _dev["now"], "maxDeveloping": _dev["max"], "saveQueue": len(batch.queue)}


def _gpu_load() -> dict | None:
    g = GI.read()
    if g is None:
        return None
    return {**g, "models": AC.on_gpu_now(), "keep": AC.keep()}


@app.get("/api/server/load")
async def server_load_now():
    """CPU and memory use for the small meter in the top bar (CPU since the last call)"""
    global _load_prev
    prev = _load_prev
    if not prev or time.monotonic() - prev["t"] > 30:
        prev = _sample()
        await asyncio.sleep(0.25)
    cur = _sample()
    _load_prev = cur
    return server_load(prev, cur)


def _server_public() -> dict:
    return {**server_cfg(), "memDefault": _mem_default(), "memMax": MEM_MAX, "memLoaded": len(_mem),
            "megapixels": [round(ld.img.shape[0] * ld.img.shape[1] / 1e6, 1) for ld in _mem.values()],
            "rssMb": _rss_mb(), "ml": SC.status(), "autoBlocks": AUTO_BLOCKS,
            "pauseQueues": [{"id": k, "label": v} for k, v in IP.QUEUES.items()], "pauseState": pauser.public()}


@app.get("/api/server/settings")
async def server_settings():
    """server-side settings: how many developed photos stay in memory"""
    return _server_public()


def _ml_url_ok(u: str) -> bool:
    return u == "" or (re.match(r"^https?://[A-Za-z0-9.\-_\[\]:]+(:\d+)?/?$", u) is not None and len(u) < 200)


@app.put("/api/server/settings")
async def server_settings_put(body: dict = Body(...)):
    global _server_cfg
    c = dict(server_cfg())
    if "memImages" in body:
        v = body.get("memImages")
        if not isinstance(v, int) or isinstance(v, bool) or not 1 <= v <= MEM_MAX:
            raise HTTPException(400, f"memImages: 1 bis {MEM_MAX}")
        c["memImages"] = v
    if "mlUrl" in body:
        u = str(body.get("mlUrl") or "").strip().rstrip("/")
        if not _ml_url_ok(u):
            raise HTTPException(400, "Adresse wie http://192.168.1.20:3003")
        c["mlUrl"] = u
    if "auto" in body:
        try:
            c["auto"] = _auto_cfg(body["auto"])
        except ValueError:
            raise HTTPException(400, f"auto: {{steps, block: {', '.join(map(str, AUTO_BLOCKS))}}}")
    if "pause" in body:
        try:
            c["pause"] = IP.clean(body["pause"])
        except ValueError:
            raise HTTPException(400, "pause: {on, when: denoise | all, queues}")
    if "dng" in body:  # how denoised DNGs are packed
        if body["dng"] not in MG.DNG_MODES:
            raise HTTPException(400, f"dng: {', '.join(MG.DNG_MODES)}")
        c["dng"] = body["dng"]
    p = DATA / "server_settings.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(c))
    tmp.replace(p)
    _server_cfg = c
    _evict_mem()
    if "pause" in body:
        if c["pause"]["on"]:
            await pauser.check()
        else:
            pauser.error = None
        await pauser.sync()  # (also while something runs)
    return _server_public()


@app.post("/api/scene/test")
async def scene_test(body: dict = Body(...)):
    """is Immich's machine learning service reachable at this address?"""
    u = str(body.get("url") or "").strip().rstrip("/")
    if not _ml_url_ok(u) or not u:
        raise HTTPException(400, "Adresse wie http://192.168.1.20:3003")
    ok, msg = await SC.ping(u)
    model = await SC.model_name(immich) if ok else None
    return {"ok": ok, "message": msg, "model": model, "modelFrom": SC.status().get("modelFrom")}


@app.get("/api/scene/{asset_id}")
async def scene(asset_id: str):
    """what the photo shows (Immich ML), its faces and EXIF - for the KI-Automatik profile"""
    try:
        # a saved edit stands for its original (one result per photo, also when prefetched)
        return await SC.analyse(immich, await _original_of(asset_id), server_cfg().get("mlUrl", ""))
    except ImmichError as e:
        raise HTTPException(e.status, str(e))


@app.get("/api/ai/settings")
async def ai_settings():
    """graphics card / processor per AI task, CPU fallback, what was used last"""
    return AC.public()


@app.put("/api/ai/settings")
async def ai_settings_put(body: dict = Body(...)):
    keep = body.get("gpuKeep")
    if keep is not None and (not isinstance(keep, int) or isinstance(keep, bool) or keep not in AC.KEEP_CHOICES):
        raise HTTPException(400, "gpuKeep: " + ", ".join(map(str, AC.KEEP_CHOICES)))
    tasks = body.get("tasks") if isinstance(body.get("tasks"), dict) else {k: v for k, v in body.items() if k in AC.TASKS}
    AC.put(tasks, gpu_keep=keep)
    return AC.public()


@app.get("/api/helper")
async def helper_settings():
    """a computer in the network that lends its graphics card (app/helper.py)"""
    i = await run_in_threadpool(HP.ready, 3)
    return {**HP.public(), "ready": i and {"name": i.get("name"), "gpu": i.get("gpu"), "old": int(i.get("version") or 1) < HP.VERSION}, "error": HP.error() if HP.cfg()["on"] else ""}


@app.put("/api/helper")
async def helper_settings_put(body: dict = Body(...)):
    try:
        await run_in_threadpool(HP.put, body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return await helper_settings()


@app.post("/api/helper/test")
async def helper_test(body: dict = Body(...)):
    try:
        return {"ok": True, **await run_in_threadpool(HP.test, DN.MODEL, body.get("url"), str(body.get("key") or ""))}
    except (HP.HelperError, ValueError) as e:
        return {"ok": False, "error": str(e)}


@app.post("/api/ai/release")
async def ai_release():
    """drop the AI models from the graphics card now (running ones stay)"""
    n = await run_in_threadpool(AC.release_all)
    return {"released": n, **AC.public()}


@app.get("/api/aimask/{asset_id}/{kind}")
async def ai_mask(asset_id: str, kind: str):
    """AI mask map (sky / subject): 8-bit PNG (255 = inside) in source orientation"""
    import cv2

    if kind not in RT.KINDS:
        raise HTTPException(404, "unknown mask")
    inf = RT.info()[kind]
    if not inf["available"]:
        raise HTTPException(503, inf["reason"])
    # worked out before (e.g. by Auto verbessern): straight from the disk, without developing the photo
    if asset_id not in _mem:
        p = _aimask_path(await immich.asset(asset_id), kind)
        if p.exists():
            return Response(p.read_bytes(), media_type="image/png", headers={"Cache-Control": "no-store"})
    ld = await load(asset_id)
    m = await run_in_threadpool(ld.ai_map, kind)
    png = cv2.imencode(".png", m)[1].tobytes()
    return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.post("/api/erase-proxy/{asset_id}")
async def erase_proxy(asset_id: str, body: dict = Body(...)):
    """preview payload (like /api/proxy) of the photo with its removals.
    body: {erase, lens, size}"""
    ops = RT.clean_ops(body.get("erase"))
    inf = RT.info()["erase"]
    if ops and not inf["available"]:
        raise HTTPException(503, inf["reason"])
    size = int(body.get("size") or 0)
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))
    ld = await load(asset_id)
    recipe = {"erase": ops, "lens": body.get("lens") or {}}
    try:
        data = await run_in_threadpool(ld.erase_proxy, recipe, size)
    except RuntimeError as e:
        raise HTTPException(503, str(e))
    return Response(data, media_type="application/octet-stream", headers={"Cache-Control": "no-store", "Content-Encoding": "gzip"})


@app.get("/api/lens-search")
async def lens_search(q: str = ""):
    return await run_in_threadpool(LZ.search, q)


@app.post("/api/upright/{asset_id}")
async def upright(asset_id: str, body: dict = Body(...)):
    """Automatic perspective: finds straight lines and
    returns the transform that makes them vertical / horizontal."""
    ld = await load(asset_id)
    recipe = E.merge_recipe(body.get("recipe"), ld.mode)
    mode = body.get("mode", "auto")

    def work():
        g = recipe["geometry"]
        probe = E.default_recipe(ld.mode)
        probe["lens"] = recipe["lens"]
        probe["geometry"] = {**probe["geometry"], "rot": g["rot"], "flip": g["flip"]}
        H, W = ld.img.shape[:2]
        sc = min(1.0, 1200 / max(W, H))
        small = E.resize_long(ld.img, 1200)
        y = E.render(small, E.blur_maps(small), ld.mode, probe, spatial=False, lens=ld.lens_profile(recipe),
                     ref_long_edge=max(W, H))
        return E.upright(y, mode)

    async with ld.lock:
        res = await run_in_threadpool(work)
    if res is None:
        raise HTTPException(422, "Keine geraden Linien gefunden")
    return res


@app.put("/api/draft/{asset_id}")
async def put_draft(asset_id: str, body: dict = Body(...)):
    p = _draft_path(asset_id)
    if body.get("recipe") is None:
        p.unlink(missing_ok=True)
    else:
        p.write_text(json.dumps({"draftV": 2, "recipe": body["recipe"], "editId": body.get("editId")}))
    return {"ok": True}


@app.get("/api/presets")
async def get_presets():
    p = DATA / "presets.json"
    d = json.loads(p.read_text()) if p.exists() else []
    return [x for x in d if isinstance(x, dict)] if isinstance(d, list) else []  # (older files also held asset ids)


@app.put("/api/presets")
async def put_presets(body: list = Body(...)):
    (DATA / "presets.json").write_text(json.dumps(body))
    return {"ok": True}


@app.get("/api/auto-presets")
async def get_auto_presets():
    """profiles for the automatic tones: {"active": id | None, "presets": [{id, name, ev, contrast, ...}], "hidden": [id], "order": [id]}"""
    p = DATA / "auto-presets.json"
    try:
        d = json.loads(p.read_text()) if p.exists() else {}
    except ValueError:
        d = {}
    return {"active": d.get("active"), "presets": d.get("presets") or [], "hidden": d.get("hidden") or [], "order": d.get("order") or []}


@app.put("/api/auto-presets")
async def put_auto_presets(body: dict = Body(...)):
    presets = body.get("presets")
    if not isinstance(presets, list) or not all(isinstance(x, dict) and str(x.get("name", "")).strip() for x in presets):
        raise HTTPException(400, "Ungültige Auto-Profile")
    active = body.get("active")
    old = await get_auto_presets()  # (an app version that does not know hidden / order: they stay)
    lists = {k: [x for x in (body[k] if isinstance(body.get(k), list) else old[k]) if isinstance(x, str)] for k in ("hidden", "order")}
    (DATA / "auto-presets.json").write_text(json.dumps({"active": active if isinstance(active, str) else None, "presets": presets, **lists}))
    return {"ok": True}


# ------------------------------------------------------------------ drafts: list, sync, batch save
def _draft_ids() -> list[str]:
    files = sorted((DATA / "drafts").glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    return [f.stem for f in files]


async def _draft_items(native: dict, checks: list, q: str = "") -> dict:
    """Library collection "Entwürfe": every photo with unsaved changes (that passes the filters:
    native is what Immich's search would check, see _filters)."""
    n = dict(native)
    alone, tag = n.pop("isNotInAlbum", False), (n.pop("tagIds", None) or [None])[0]
    lo, hi = n.pop("takenAfter", None), n.pop("takenBefore", None)  # (the exact days are among the checks)
    if tag:
        tag = next((t.get("value") or t.get("name") for t in await immich.tags() if t["id"] == tag), "\0")
    if alone:
        await stack_map()

    def matches(a):
        for k, v in n.items():
            if (a.get(k) if k in ("type", "isFavorite") else (a.get("exifInfo") or {}).get(k)) != v:
                return False
        if tag and not any((v := t.get("value") or t.get("name") or "") == tag or v.startswith(tag + "/") for t in a.get("tags") or []):
            return False
        return q.lower() in (a.get("originalFileName") or "").lower() and all(ok(a) for ok in checks)

    sem = asyncio.Semaphore(8)

    async def one(i):
        async with sem:
            try:
                a = await immich.asset(i)
            except ImmichError:
                return None
            if a.get("isTrashed") or not matches(a) or (alone and await _in_album(stack_members(i))):
                return None
            it = _slim(a) | _detail(a)  # few: with the list view's columns
            it["draft"] = True
            return it

    items = [x for x in await asyncio.gather(*(one(i) for i in _draft_ids())) if x]
    return {"items": items, "nextPage": None}


@app.get("/api/drafts")
async def drafts_list():
    ids = _draft_ids()
    return {"count": len(ids), "ids": ids}


async def _same_photo(asset_id: str) -> str:
    """The photo a saved version or a denoised DNG was made from (itself for any other)."""
    for _ in range(4):
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        m = meta.get("merged") or {}
        src = meta.get("sourceId") or ((m.get("sources") or [None])[0] if m.get("kind") == "denoise" else None)
        if not src or src == asset_id:
            break
        asset_id = src
    return asset_id


async def _marks(a: dict, *more: str | None) -> dict:
    """What a new version of photo `a` takes over: favourite, rating, description, location, tags.
    Immich puts these only on the picture on top of the stack - a saved version, not the original.
    So the top counts too if it is the same photo (not another one of a burst), and so do `more`."""
    top = (a.get("stack") or {}).get("primaryAssetId")
    if top == a["id"] or (top and top not in more and await _same_photo(top) != await _same_photo(a["id"])):
        top = None
    seen = []
    for i in dict.fromkeys(i for i in (top, *more) if i and i != a["id"]):
        try:
            seen.append(await immich.asset(i))
        except ImmichError as e:
            if e.status not in (400, 404):
                raise
    seen.append(a)
    fx = [x.get("exifInfo") or {} for x in seen]
    upd = {}
    if any(x.get("isFavorite") for x in seen):
        upd["isFavorite"] = True
    if text := next((x["description"] for x in fx if (x.get("description") or "").strip()), None):
        upd["description"] = text
    if rating := next((x["rating"] for x in fx if x.get("rating")), None):
        upd["rating"] = rating
    if place := next((x for x in fx if x.get("latitude") is not None and x.get("longitude") is not None), None):
        upd |= {"latitude": place["latitude"], "longitude": place["longitude"]}
    return {"update": upd, "tags": list(dict.fromkeys(t["id"] for x in seen for t in x.get("tags") or []))}


async def _original_of(asset_id: str) -> str:
    """A saved edit stands for its original (drafts and recipes live there)."""
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    src = meta.get("sourceId")
    if src:
        try:
            if not (await immich.asset(src)).get("isTrashed"):
                return src
        except ImmichError:
            pass
    return asset_id


@app.post("/api/sync")
async def sync_settings(body: dict = Body(...)):
    """Apply settings ("Einstellungen übertragen") to several photos.
    They become drafts; crop/rotation of each photo is kept."""
    ids = [str(i) for i in body.get("ids") or []]
    part = body.get("recipe")
    if not ids or not isinstance(part, dict):
        raise HTTPException(400, "Keine Fotos oder Einstellungen")
    part = {k: v for k, v in part.items() if k not in ("geometry", "erase")}  # both belong to one photo
    replace = body.get("replace", True)  # True: like "paste" (other settings back to default)
    done, originals = [], []
    for i in ids:
        oid = await _original_of(i)
        if oid in originals:
            continue
        originals.append(oid)
        d = read_draft(oid)
        if d:
            base, edit_id = d.get("recipe") or {}, d.get("editId")
        else:
            meta = await immich.get_metadata(oid, META_KEY) or {}
            vs = await _live_versions(meta) if meta else []
            cur = next((v for v in vs if v["editId"] == meta.get("editId")), vs[-1] if vs else None)
            base, edit_id = (cur.get("recipe") or {}) if cur else {}, cur["editId"] if cur else None
        rec = dict(part) if replace else _deep_merge(json.loads(json.dumps(base)), part)
        if base.get("geometry"):
            rec["geometry"] = base["geometry"]
        if base.get("erase"):
            rec["erase"] = base["erase"]
        _draft_path(oid).write_text(json.dumps({"draftV": 2, "recipe": rec, "editId": edit_id}))
        done.append(oid)
    return {"ok": True, "count": len(done), "ids": done}


def _deep_merge(d: dict, s: dict) -> dict:
    for k, v in s.items():
        if isinstance(v, dict) and isinstance(d.get(k), dict):
            _deep_merge(d[k], v)
        else:
            d[k] = v
    return d


class Batch:
    """Background queue that saves drafts to Immich one after the other."""

    def __init__(self):
        self.queue: list[dict] = []
        self.running: dict | None = None
        self.done = 0
        self.failed: list[dict] = []
        self.saved: list[str] = []
        self.task: asyncio.Task | None = None
        self.seq = 0  # changes whenever something finished
        self.since = 0.0  # when the running one was started
        self.names: dict[str, str] = {}  # file names for the queue window

    async def _name(self, i: str):
        if i in self.names:
            return
        self.names[i] = ""
        try:
            self.names[i] = (await immich.asset(i)).get("originalFileName") or ""
        except Exception:
            pass

    def state(self) -> dict:
        return {
            "queue": [j["id"] for j in self.queue],
            "running": self.running and self.running["id"],
            "done": self.done,
            "failed": self.failed[-20:],
            "saved": self.saved[-200:],
            "pending": len(self.queue) + (1 if self.running else 0),
            "eta": self.left(),
            "seq": self.seq,
            "names": {i: self.names.get(i, "") for i in [j["id"] for j in self.queue] + self.saved[-12:]
                      + ([self.running["id"]] if self.running else [])},
        }

    def left(self) -> int | None:
        """seconds until all are saved"""
        t = times.get("save")
        if t is None or not (self.queue or self.running):
            return None
        return round(t * len(self.queue) + (max(1.0, t - (time.monotonic() - self.since)) if self.running else 0))

    def _persist(self):
        _jobs_save("save-queue", ([self.running] if self.running else []) + self.queue)

    def remove(self, i: str) -> bool:
        """take a waiting photo out of the queue (its draft stays)"""
        n = len(self.queue)
        self.queue = [j for j in self.queue if j["id"] != i]
        if len(self.queue) != n:
            self.seq += 1
            self._persist()
            return True
        return False

    def add(self, ids: list[str], opts: dict):
        known = {j["id"] for j in self.queue} | ({self.running["id"]} if self.running else set())
        if not self.queue and not self.running:
            self.done, self.failed, self.saved = 0, [], []
        for i in ids:
            if i not in known:
                self.queue.append({"id": i, **opts})
                known.add(i)
                asyncio.create_task(self._name(i))
        self._persist()
        if not self.task or self.task.done():
            self.task = asyncio.create_task(self.run())

    async def run(self):
        while self.queue:
            job = self.running = self.queue.pop(0)
            self.since = time.monotonic()
            try:
                if await self.save(job):
                    times.learn("save", time.monotonic() - self.since)
                self.done += 1
            except Exception as e:
                log.exception("background save %s failed", job["id"])
                name = job["id"]
                try:
                    name = (await immich.asset(job["id"])).get("originalFileName") or name
                except Exception:
                    pass
                self.failed.append({"id": job["id"], "name": name, "error": str(getattr(e, "detail", e))[:300]})
            finally:
                self.running = None
                self.seq += 1
                self._persist()

    async def save(self, job: dict):
        oid = await _original_of(job["id"])
        d = read_draft(oid)
        if not d or not d.get("recipe"):
            return  # nothing to save (already saved meanwhile)
        meta = await immich.get_metadata(oid, META_KEY) or {}
        vs = await _live_versions(meta) if meta else []
        cur = next((v for v in vs if v["editId"] == d.get("editId")), None)
        # the same settings are saved already (e.g. the photo was reopened with a
        # stale draft while it was being saved): nothing to do
        same = _same_recipe_version(d["recipe"], [cur] if cur else vs)
        if same:
            log.info("background save %s: identical to %s, skipped", oid, _vname(same))
            if read_draft(oid) == d:
                _draft_path(oid).unlink(missing_ok=True)
            self.saved.append(oid)
            return
        body = {
            "recipe": d["recipe"],
            "format": job.get("format", "jpeg"),
            "quality": job.get("quality", 95),
            "mode": "replace" if cur else "duplicate",
            "editId": cur["editId"] if cur else None,
            "stack": cur.get("stacked", True) if cur else job.get("stack", True),
        }
        async with _export_locks.setdefault(oid, asyncio.Lock()):
            await _export(oid, body, cache=False, draft=d)
        self.saved.append(oid)
        return True


batch = Batch()


# ------------------------------------------------------------------ Auto for many photos (on the server)
def _save_opts(body: dict) -> dict:
    return {
        "format": "tiff" if body.get("format") == "tiff" else "jpeg",
        "quality": max(50, min(100, int(body.get("quality") or 95))),
        "stack": bool(body.get("stack", True)),
    }


NR_NET = 0.85  # of the work on one photo's denoising: the network; then the DNG is written and sent


async def _auto_one(asset_id: str, prof: dict, size: int, save: bool, opts: dict, note=None, pre: dict | None = None, upto: str | None = None) -> dict | None:
    """The automatic for one photo, as the editor does it when "Auto" is pressed (app.js
    autoTone): opens what the editor would open (draft, saved version, XMP start settings),
    measures on the same preview, keeps the result as a draft and, if wanted, saves it.
    In steps (many photos): upto "check" | "denoise" | "masks" stops after that part and leaves
    what was found out in pre, for the next call."""
    pre = {} if pre is None else pre
    info = await asset_info(asset_id)
    wanted_id = None
    if info.get("redirect"):  # a saved version in the library: its original, with that version
        asset_id, wanted_id = info["redirect"], info.get("version")
        info = await asset_info(asset_id)
    if info["asset"].get("video"):
        raise ValueError("Video")
    vs = info.get("versions") or []
    wanted = next((v for v in vs if v["editId"] == wanted_id), None)
    target = info.get("editId")
    draft = info.get("draft")
    recipe = None
    if draft:
        recipe = draft
        target = info.get("draftEditId") if any(v["editId"] == info.get("draftEditId") for v in vs) else None
    elif wanted:
        recipe, target = wanted["recipe"], wanted["editId"]
    elif info.get("saved"):
        recipe = info["saved"]
    elif info.get("preset"):
        recipe = info["preset"]
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))
    ld = None
    if RT.clean_ops((recipe or {}).get("erase")):  # removals: the patched preview, as the editor gets it
        ld = await load(asset_id)
        payload = await run_in_threadpool(ld.erase_proxy, recipe, size)
    else:
        payload = await proxy_bytes(asset_id, size)
    ctx = await run_in_threadpool(AU.Ctx, payload)
    mode = ctx.mode
    rec = E.merge_recipe(recipe, mode)
    if draft:  # a draft equal to a version is that version (nothing unsaved)
        same = next((v for v in vs if v["editId"] == target and E.merge_recipe(v["recipe"], mode) == rec), None)
        if not same and not target:
            same = next((v for v in reversed(vs) if E.merge_recipe(v["recipe"], mode) == rec), None)
        if same:
            target = same["editId"]
    ctx.iso = AU.num((info.get("exif") or {}).get("iso"))
    a = await immich.asset(asset_id)
    ctx.denoised = bool(NR_NAME.search(a.get("originalFileName") or ""))
    if rec["lens"].get("profile"):
        ctx.lens = await run_in_threadpool(LZ.profile, a.get("exifInfo") or {}, ctx.full_w, ctx.full_h, rec["lens"].get("lensId") or None)
    p = AU.full(prof)
    found = None
    if prof.get("smart"):
        if "scene" not in pre:
            try:
                pre["scene"] = await SC.analyse(immich, await _original_of(asset_id), server_cfg().get("mlUrl", ""))
            except Exception as e:
                log.info("auto: scene %s: %s", asset_id, e)
                pre["scene"] = None
        sc = pre["scene"]
        p = AU.smart_profile(prof, sc)
        found = p.get("found")
    if p.get("nr") in ("detect", "iso"):  # KI-Entrauschen first, the automatic then on the new DNG
        chk = pre["nr"] = pre.get("nr") or await _nr_check(asset_id, a, ctx, rec, p)
        if chk["want"] and (chk["have"] or DN.info()["available"]):
            new_id = chk["have"] or pre.get("made")
            pre["denoise"] = not new_id
            if upto == "check":
                return None
            if not new_id:
                if note:
                    note("wartet aufs Entrauschen …")
                async with merges.lock:  # one denoise / merge at a time (memory, graphics card)
                    new_id, _ = await _denoise_photo(a, {"strength": max(0.0, min(100.0, AU.num(p.get("nrStrength")) or 50.0)), "stack": True},
                                                     lambda f, t="": note and note(f"Entrauschen {round(float(f) * 100)} %", NR_NET * float(f)))
                pre["made"], pre["denoise"] = new_id, False
            if note:
                note("")
            if upto == "denoise":
                return None
            # (the profile as found for this photo: the new file is not recognised again)
            res = await _auto_one(new_id, {**p, "nr": "off", "smart": False}, size, save, opts, note, pre.setdefault("new", {}), upto)
            if upto:
                return None
            return {**res, "found": found, "denoised": {"from": asset_id, "id": new_id, "new": not chk["have"], "why": chk["why"]}}
        if chk["want"]:
            log.info("auto %s: %s, but KI-Entrauschen is not available", asset_id, chk["why"])
    if upto in ("check", "denoise"):
        return None
    ai = RT.info()
    avail = {k for k in ("sky", "subject", "depth") if (ai.get(k) or {}).get("available")}
    ctx.ai_ok = avail
    need = AU.ai_needs(p, avail) | {k for k in RT.ai_kinds(rec) if k in avail}
    if "maps" in pre:  # (packed: a block of photos has many)
        for k, (shape, z) in pre["maps"].items():
            if k == "depth":
                ctx.depth = DP.decode(z)
            else:
                ctx.ai[k] = np.frombuffer(zlib.decompress(z), np.uint8).reshape(shape).copy()
    elif need:
        async with _auto_ai_lock:  # the AI models one photo at a time (memory, also on the graphics card)
            ld = ld or await load(asset_id)
            for k in ("sky", "subject"):
                if k in need:
                    try:
                        ctx.ai[k] = await run_in_threadpool(ld.ai_map, k)
                    except Exception:
                        log.exception("auto: AI mask %s", k)
            if "depth" in need:
                try:
                    d = await run_in_threadpool(ld.depth)
                    ctx.depth = DP.decode(DP.encode(d))  # 8-bit, as the editor gets it
                    if upto:
                        pre.setdefault("packed", {})["depth"] = (None, DP.encode(d))
                except Exception:
                    log.exception("auto: depth")
    ld = None
    if upto:
        pre["maps"] = {**pre.pop("packed", {}), **{k: (m.shape, zlib.compress(np.ascontiguousarray(m), 1)) for k, m in ctx.ai.items() if k in need}}
        return None
    t0 = time.time()
    out, res = await run_in_threadpool(AU.run, ctx, rec, p)
    base = next((v["recipe"] for v in vs if v["editId"] == target), None) or (info.get("preset") if not vs else None)
    unchanged = out == (E.merge_recipe(base, mode) if base else E.default_recipe(mode))
    pth = _draft_path(asset_id)
    if unchanged:
        pth.unlink(missing_ok=True)
    else:
        pth.write_text(json.dumps({"draftV": 2, "recipe": out, "editId": target}))
        if save:
            batch.add([asset_id], opts)
    log.info("auto %s: %.1fs, %s%s", asset_id, time.time() - t0, res["scene"], f", KI: {', '.join(res['ai'])}" if res["ai"] else "")
    return {"id": asset_id, "found": found, "unchanged": unchanged, **res}


_auto_ai_lock = asyncio.Lock()


def auto_workers() -> int:
    """photos worked on at the same time (each one mostly keeps one CPU core busy)"""
    try:
        n = int(os.environ.get("AUTO_WORKERS") or 0)
    except ValueError:
        n = 0
    return max(1, min(8, n or (os.cpu_count() or 2) // 2))


async def _denoised_of(a: dict) -> str | None:
    """the KI-entrauschte DNG of this photo in its stack, if there is one"""
    sid = (a.get("stack") or {}).get("id")
    if not sid:
        return None
    try:
        st = await immich.stack(sid)
    except ImmichError:
        return None
    for m in st.get("assets", []):
        if m["id"] == a["id"] or m.get("isTrashed"):
            continue
        mm = (await immich.get_metadata(m["id"], META_KEY) or {}).get("merged") or {}
        if mm.get("kind") == "denoise" and a["id"] in (mm.get("sources") or []):
            return m["id"]
    return None


async def _nr_check(asset_id: str, a: dict, ctx, rec: dict, p: dict) -> dict:
    """does the profile want this photo denoised first (ISO or the noise measured after the
    automatic's brightening)? have: its denoised DNG, if there is one already"""
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    if (meta.get("merged") or {}).get("kind") == "denoise":
        return {"want": False, "why": "ist schon entrauscht", "noise": None, "have": None, "self": True}
    if not FR.is_raw(a):  # a JPEG is already denoised by the camera / phone: not worth a DNG
        return {"want": False, "why": "kein RAW", "noise": None, "have": None}
    noise = None
    if p.get("nr") == "detect":
        probe = await run_in_threadpool(AU.auto_tone_core, ctx, rec, p)
        noise = await run_in_threadpool(AU.noise_level, ctx.img, 2 ** max(0.0, AU.num(probe.get("exposure"))))
    want, why = AU.wants_denoise(p, ctx.iso, noise)
    return {"want": want, "why": why, "noise": noise, "have": await _denoised_of(a) if want else None}


@app.post("/api/noise/{asset_id}")
async def noise_check(asset_id: str, body: dict = Body(...)):
    """for the editor: would this profile denoise the photo first? ev: the exposure the
    automatic chose there (the noise is measured as it shows after brightening)"""
    prof = body.get("profile") if isinstance(body.get("profile"), dict) else {}
    p = AU.full({k: v for k, v in prof.items() if k in AU.AUTO_DEF})
    a = await immich.asset(asset_id)
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    if (meta.get("merged") or {}).get("kind") == "denoise":
        return {"want": False, "why": "ist schon entrauscht", "self": True}
    if not FR.is_raw(a):
        return {"want": False, "why": "kein RAW", "raw": False}
    ctx = await run_in_threadpool(AU.Ctx, await proxy_bytes(asset_id, int(body.get("size") or PROXY_SIZE)))
    ctx.iso = AU.num((a.get("exifInfo") or {}).get("iso"))
    noise = await run_in_threadpool(AU.noise_level, ctx.img, 2 ** max(0.0, AU.num(body.get("ev"))))
    want, why = AU.wants_denoise(p, ctx.iso, noise)
    return {"want": want, "why": why, "noise": noise, "iso": ctx.iso or None, "have": await _denoised_of(a) if want else None,
            "available": DN.info()["available"]}


class AutoJobs:
    """"Auto verbessern" for many photos: several photos at a time (AUTO_WORKERS, half the CPU cores),
    one job at a time"""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()
        self._tasks: set = set()

    def start(self, ids: list[str], names: dict, prof: dict, save: bool, size: int, opts: dict) -> dict:
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200 and j["state"] not in ("queued", "running")]:
            del self.jobs[k]
        jid = uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "state": "queued", "ids": ids, "names": names, "i": 0, "cur": [], "done": [], "failed": [],
                              "stop": False, "save": save, "t": time.time(), "results": {}, "notes": {}, "part": {}, "denoised": [],
                              "processed": [], "begun": [], "tries": {}, "calm": False, "made": [], "step": None, "prof": prof, "size": size, "opts": opts}
        self._go(j)
        return self.public(j)

    def _go(self, j: dict):
        self.persist()
        t = asyncio.create_task(self.run(j, j["prof"], j["size"], j["opts"]))
        self._tasks.add(t)
        t.add_done_callback(self._tasks.discard)

    KEEP = ("id", "ids", "names", "done", "failed", "stop", "save", "t", "denoised", "processed", "prof", "size", "opts", "begun", "tries", "calm", "made")

    def persist(self):
        _jobs_save("auto", {k: {f: j[f] for f in self.KEEP} for k, j in self.jobs.items() if j["state"] in ("queued", "running") and not j["stop"]})

    def resume(self, saved: dict):
        """after a restart: the photos not yet worked on (a photo cut off mid-way comes again;
        its denoised DNG, if it got to Immich, is used again)"""
        if saved.get("stop") or not saved.get("ids") or saved.get("id") in self.jobs:
            return
        j = self.jobs[saved["id"]] = {**{f: saved.get(f) for f in self.KEEP}, "state": "queued", "i": 0, "cur": [], "results": {}, "notes": {}, "part": {}, "step": None}
        for f in ("done", "failed", "denoised", "processed", "made"):
            j[f] = list(j.get(f) or [])
        j["names"] = j.get("names") or {}
        tries, j["begun"] = dict(j.get("tries") or {}), []
        if CRASHED and saved.get("begun"):  # one of these may have been too much: now one at a time, and not for ever
            j["calm"] = True
            for aid in saved["begun"]:
                tries[aid] = tries.get(aid, 0) + 1
                if tries[aid] >= 2 and aid not in j["processed"]:
                    j["processed"].append(aid)
                    j["failed"].append({"id": aid, "name": j["names"].get(aid) or aid, "error": "Übersprungen: Der Server ist bei diesem Foto zweimal abgestürzt"})
        j["tries"] = tries
        log.info("resumed Auto verbessern %s: %d of %d photos left", j["id"], len(set(j["ids"]) - set(j["processed"])), len(j["ids"]))
        self._go(j)

    async def run(self, j: dict, prof: dict, size: int, opts: dict):
        async with self.lock:
            j["state"] = "running"
            todo = [i for i in j["ids"] if i not in j["processed"]]  # (the others: done before a restart)
            steps = server_cfg()["auto"]
            p = AU.full(prof)
            async with pauser.hold("all"):
                if steps["steps"] and len(todo) > 1 and (p.get("smart") or p.get("nr") in ("detect", "iso") or AU.ai_needs(p, {"sky", "subject", "depth"})):
                    await self._in_steps(j, todo, steps["block"])
                else:
                    await self._each(j, todo, lambda aid: self._finish(j, aid, {}))
            j["state"] = "done"
            self.persist()

    async def _each(self, j: dict, ids: list[str], fn, parallel: bool = True):
        """fn for each photo, several at a time; one that fails is noted and takes no further part"""
        left = iter(ids)

        async def worker():
            MM.background.set(True)
            for aid in left:
                if j["stop"]:
                    return
                j["i"] = max(j["i"], j["ids"].index(aid) + 1)
                j["cur"].append(aid)
                j["begun"].append(aid)
                self.persist()
                try:
                    await fn(aid)
                except Exception as e:
                    log.exception("auto %s failed", aid)
                    j["failed"].append({"id": aid, "name": j["names"].get(aid) or aid, "error": str(getattr(e, "detail", e))[:200]})
                    j["processed"].append(aid)
                finally:
                    j["cur"].remove(aid)
                    j["notes"].pop(aid, None)
                    j["part"].pop(aid, None)
                    j["begun"].remove(aid)
                    if j.get("step"):
                        j["step"]["done"] += 1
                        j["step"]["last"] = time.monotonic()
                    self.persist()

        await asyncio.gather(*(worker() for _ in range(1 if j.get("calm") or not parallel else min(auto_workers(), len(ids)))))

    async def _finish(self, j: dict, aid: str, pre: dict):
        r = j["results"][aid] = await self._one(j, aid, pre)
        j["done"].append(r["id"])
        if (r.get("denoised") or {}).get("new") or aid in j["made"]:
            j["denoised"].append(r["id"])
        j["processed"].append(aid)

    def _one(self, j: dict, aid: str, pre: dict, upto: str | None = None):
        def note(t, part=None):  # part: how far this photo is, 0..1
            j["notes"][aid] = t
            if part is not None:
                j["part"][aid] = part

        return _auto_one(aid, j["prof"], j["size"], j["save"], j["opts"], note, pre, upto)

    async def _in_steps(self, j: dict, todo: list[str], size: int):
        """one kind of work after the other for a block of photos: Immich's machine learning, the
        denoise network and the mask networks do not push each other off a small graphics card"""
        blocks = [todo[i:i + size] for i in range(0, len(todo), size)]
        seen = {"n": 0, "noisy": 0}

        def took():  # for the time left of later jobs
            s = j["step"]
            if s["done"] and not j["stop"]:
                times.learn(f"auto-{s['n']}", (s["last"] - s["t0"]) / s["done"])

        for n, block in enumerate(blocks):
            pre: dict[str, dict] = {i: {} for i in block}  # what the steps found out, by photo

            def live() -> list[str]:
                return [] if j["stop"] else [i for i in block if i not in j["processed"]]

            def step(k: int, label: str, ids: list[str]) -> list[str]:
                j["step"] = {"n": k, "label": label, "done": 0, "total": len(ids), "block": n + 1, "blocks": len(blocks), "size": len(block), "before": sum(map(len, blocks[:n])),
                             "t0": time.monotonic(), "last": time.monotonic(), "alive": len(live()), "checked": seen["n"], "noisy": seen["noisy"]}
                if ids:
                    log.info("auto %s: block %d of %d, %s: %d photos", j["id"], n + 1, len(blocks), label, len(ids))
                return ids

            await self._each(j, step(1, "Prüfen", live()), lambda aid: self._one(j, aid, pre[aid], "check"))
            took()
            seen["n"] += len(live())
            seen["noisy"] += sum(bool(pre[i].get("denoise")) for i in live())
            if j["prof"].get("nr") in ("detect", "iso") and live():
                times.learn("auto-noisy", seen["noisy"] / seen["n"])
            noisy = step(2, "Entrauschen", [i for i in live() if pre[i].get("denoise")])
            if noisy:
                async def denoise(aid):
                    await self._one(j, aid, pre[aid], "denoise")
                    if pre[aid].get("made") and aid not in j["made"]:
                        j["made"].append(aid)

                await run_in_threadpool(AC.release_all)
                async with _nr_hold():
                    keep = DN.stay()  # on the card also while a DNG is written and sent
                    await run_in_threadpool(keep.__enter__)
                    try:
                        await self._each(j, noisy, denoise, parallel=False)
                    finally:
                        await run_in_threadpool(keep.__exit__, None, None, None)
                await run_in_threadpool(AC.release_all)
            await self._each(j, step(3, "Masken", live()), lambda aid: self._one(j, aid, pre[aid], "masks"), parallel=False)
            took()
            await self._each(j, step(4, "Regler", live()), lambda aid: self._finish(j, aid, pre[aid]))
            took()
        j["step"] = None

    def public(self, j: dict) -> dict:
        return {k: j[k] for k in ("id", "state", "ids", "i", "cur", "done", "failed", "stop", "save")}


auto_jobs = AutoJobs()


@app.post("/api/auto/batch")
async def auto_batch(body: dict = Body(...)):
    """run the automatic on these photos on the server (the app may be closed meanwhile).
    profile: the auto profile as the app has it (KI-Automatik: smart, the scene is asked here)"""
    ids = [str(i) for i in body.get("ids") or []]
    if not ids:
        raise HTTPException(400, "Keine Fotos")
    for i in ids:
        _draft_path(i)  # validates the id
    prof = body.get("profile") if isinstance(body.get("profile"), dict) else {}
    prof = {k: v for k, v in prof.items() if k in AU.AUTO_DEF or k in ("smart", "name", "id")}
    names = {str(k): str(v)[:200] for k, v in (body.get("names") or {}).items()} if isinstance(body.get("names"), dict) else {}
    return auto_jobs.start(ids, names, prof, bool(body.get("save")), int(body.get("size") or 0), _save_opts(body))


@app.post("/api/auto/batch/{job_id}/cancel")
async def auto_batch_cancel(job_id: str):
    """stop after the photo being worked on"""
    j = auto_jobs.jobs.get(job_id)
    if not j:
        raise HTTPException(404, "Unbekannter Auftrag")
    j["stop"] = True
    auto_jobs.persist()  # (a restart now does not take it up again)
    return auto_jobs.public(j)


@app.get("/api/auto/constants")
async def auto_constants():
    """the automatic's tables (tests keep them equal to app.js)"""
    return AU.constants()


@app.post("/api/auto/test/{asset_id}")
async def auto_test(asset_id: str, body: dict = Body(...)):
    """the server automatic for one photo, result only (nothing stored) - for the comparison test and to try a profile"""
    payload = await proxy_bytes(asset_id, int(body.get("size") or PROXY_SIZE))
    ctx = await run_in_threadpool(AU.Ctx, payload)
    rec = E.merge_recipe(body.get("recipe"), ctx.mode)
    ctx.iso = AU.num(body.get("iso"))
    ctx.denoised = bool(NR_NAME.search((await immich.asset(asset_id)).get("originalFileName") or ""))
    p = AU.full(body.get("profile") or {})
    if p.get("smart"):
        p = AU.smart_profile(p, body.get("scene"))
    ai = RT.info()
    ctx.ai_ok = {k for k in ("sky", "subject", "depth") if (ai.get(k) or {}).get("available")}
    need = AU.ai_needs(p, ctx.ai_ok)
    if need:
        ld = await load(asset_id)
        for k in ("sky", "subject"):
            if k in need:
                ctx.ai[k] = await run_in_threadpool(ld.ai_map, k)
        if "depth" in need:
            ctx.depth = DP.decode(DP.encode(await run_in_threadpool(ld.depth)))
    out, res = await run_in_threadpool(AU.run, ctx, rec, p)
    return {"recipe": out, **res, "profile": p}


@app.post("/api/batch")
async def batch_add(body: dict = Body(...)):
    """Save drafts in the background. ids: photos (or "all" for every draft)."""
    ids = body.get("ids")
    ids = _draft_ids() if ids == "all" else [str(i) for i in ids or []]
    for i in ids:
        _draft_path(i)  # validates the id
    opts = {
        "format": "tiff" if body.get("format") == "tiff" else "jpeg",
        "quality": max(50, min(100, int(body.get("quality") or 95))),
        "stack": bool(body.get("stack", True)),
    }
    batch.add(ids, opts)
    return batch.state()


@app.get("/api/batch")
async def batch_state():
    return batch.state()


@app.delete("/api/batch/{asset_id}")
async def batch_remove(asset_id: str):
    """take a photo out of the save queue (only while it waits; the draft stays)"""
    if not batch.remove(asset_id):
        raise HTTPException(409, "Wird schon gespeichert oder ist nicht in der Warteschlange")
    return batch.state()


# ------------------------------------------------------------------ export
def _exiftool_copy(src: bytes, src_name: str, dst: bytes, dst_ext: str, w: int, h: int, uid: str,
                   extra: list[str] | None = None) -> bytes:
    """Copy EXIF/XMP/GPS from the original into the rendered file."""
    if not shutil.which("exiftool"):
        return dst
    with tempfile.TemporaryDirectory() as td:
        sp = Path(td) / ("src." + src_name.rsplit(".", 1)[-1].lower())
        dp = Path(td) / ("out." + dst_ext)
        sp.write_bytes(src)
        dp.write_bytes(dst)
        cmd = [
            "exiftool", "-q", "-q", "-overwrite_original", "-m",
            "-TagsFromFile", str(sp),
            "-all:all", "--ICC_Profile:all", "--ThumbnailImage", "--PreviewImage", "--JpgFromRaw",
            "--OtherImage", "--MakerNotes", "--MakerNotes:all", "--Orientation",
            "-Orientation=1", "-n",
            f"-ExifImageWidth={w}", f"-ExifImageHeight={h}",
            "-Software=Darkroom for Immich",
            f"-ImageUniqueID={uid}",
            *(extra or []),
            str(dp),
        ]
        r = subprocess.run(cmd, capture_output=True, timeout=120)
        if r.returncode != 0:
            log.warning("exiftool failed: %s", r.stderr.decode()[:300])
            return dst
        return dp.read_bytes()


_export_locks: dict[str, asyncio.Lock] = {}


@app.post("/api/export/{asset_id}")
async def export(asset_id: str, body: dict = Body(...)):
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        return await _export(asset_id, body)


async def _export(asset_id: str, body: dict, cache: bool = True, draft: dict | None = None) -> dict:
    """Render at full size, upload, stack and record the version.
    draft: the draft this export was made from (background save) - it is only
    removed if it has not been changed in the meantime."""
    await _heavy.acquire()
    _dev_in()
    try:
        ld = await load(asset_id, cache=cache)
        a = ld.asset
        recipe = E.merge_recipe(body.get("recipe"), ld.mode)
        fmt = body.get("format", "jpeg")
        quality = int(body.get("quality", 95))
        t0 = time.time()

        # unique per export: Immich de-duplicates by checksum, and an identical
        # re-export could otherwise resolve to an earlier (trashed) edit
        uid = uuid.uuid4().hex

        def work():
            y = E.render_parallel(**ld.develop(recipe), scale=1.0)
            h, w = y.shape[:2]
            if fmt == "tiff":
                out, ext, mime = E.to_tiff16(y), "tif", "image/tiff"
            else:
                out, ext, mime = E.to_jpeg(y, quality, comment=f"darkroom:{uid}"), "jpg", "image/jpeg"
            src = _orig_path(a).read_bytes() if _orig_path(a).exists() else None
            if src:
                out = _exiftool_copy(src, a.get("originalFileName", "x.jpg"), out, ext, w, h, uid)
            return out, ext, mime, w, h

        async with ld.lock:
            if not _orig_path(a).exists():
                await original_bytes(a)
            out, ext, mime, w, h = await run_in_threadpool(work)
    finally:
        _dev["now"] -= 1
        _heavy.release()  # the upload to Immich can run next to the next development
    ld = None  # (a background save's photo is not kept in memory during the upload)
    log.info("rendered %s %dx%d in %.1fs", asset_id, w, h, time.time() - t0)
    res = await _save_version(asset_id, a, out, ext, mime, recipe, body)
    if draft is None or read_draft(asset_id) == draft:
        _draft_path(asset_id).unlink(missing_ok=True)
    presets.discard(asset_id)  # a saved version replaces the start settings (badge)
    return {**res, "width": w, "height": h, "seconds": round(time.time() - t0, 1)}


async def _save_version(asset_id: str, a: dict, out, ext: str, mime: str, recipe: dict, body: dict) -> dict:
    """Upload an edit (bytes or a file) as a version of asset_id: metadata from the
    original, stack, version list. Photos and videos."""
    stack_it = bool(body.get("stack", True))
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    prev = (await immich.get_metadata(asset_id, META_KEY)) or {}
    versions = await _live_versions(prev)
    # "replace": overwrite the version being edited (its old file goes to the
    # trash); "duplicate": keep it and add a new version next to it.
    mode = body.get("mode") or ("replace" if body.get("replacePrevious", True) else "duplicate")
    target = body.get("editId", prev.get("editId"))
    old = next((v for v in versions if v["editId"] == target), None) if mode == "replace" else None
    n = old["n"] if old and old.get("n") else max([v.get("n") or 1 for v in versions] + [0]) + 1

    stem = (a.get("originalFileName") or ("video" if a.get("type") == "VIDEO" else "photo")).rsplit(".", 1)[0]
    filename = f"{stem}_edit{'' if n == 1 else n}.{ext}"
    up = await immich.upload(
        out, filename, mime,
        file_created_at=a.get("fileCreatedAt") or now,
        file_modified_at=now,
        metadata=[{"key": META_KEY, "value": {"sourceId": asset_id, "savedAt": now, "version": n}}],
    )
    new_id = up["id"]
    if up.get("status") == "duplicate":
        log.info("upload was a duplicate of %s", new_id)
    await run_in_threadpool(_keep_look, new_id, out, mime)

    warnings = []

    async def step(name, coro):
        try:
            return await coro
        except Exception as e:  # keep going, report
            log.warning("%s failed: %s", name, e)
            warnings.append(f"{name}: {e}")

    # albums, shared links from the original
    await step("copy", immich.copy_asset(asset_id, new_id, favorite=False))
    # favourite, rating, tags, description and location set in Immich are not in the original file
    cur_a = await step("asset read", immich.asset(asset_id)) or a
    marks = await step("marks", _marks(cur_a, old["editId"] if old else None)) or {}
    if marks.get("tags"):
        await step("tags", immich.tags_assign(marks["tags"], [new_id]))
    if marks.get("update"):
        await step("metadata copy", immich.update_asset(new_id, marks["update"]))

    # stack: newest stacked version on top, original, other stacked versions and
    # former stack mates below. Versions saved "unstacked" stay separate photos.
    prev_edit = old["editId"] if old and old["editId"] != new_id else None
    others = [v for v in versions if v["editId"] not in (new_id, prev_edit)]
    stacked = sorted((v for v in others if v.get("stacked", True)), key=lambda v: v.get("savedAt") or "", reverse=True)
    loose = {v["editId"] for v in others if not v.get("stacked", True)}
    fresh = await step("asset read", immich.asset(asset_id))  # cached copy may predate earlier saves
    stack = (fresh or a).get("stack")
    mates, primary = [], None
    if stack and stack.get("id"):
        primary = stack.get("primaryAssetId")
        st = await step("stack read", immich.stack(stack["id"]))
        if st:
            primary = st.get("primaryAssetId", primary)
            known = {asset_id, new_id, prev_edit, *loose, *(v["editId"] for v in stacked)}
            mates = [m["id"] for m in st.get("assets", []) if m["id"] not in known and not m.get("isTrashed")]
    rest = [v["editId"] for v in stacked] + mates
    if stack_it:
        await step("stack", _stack([new_id, asset_id] + rest, also=[primary, prev_edit]))
    else:
        if primary and primary != asset_id and primary != prev_edit:
            # a separate version of a photo below the top of its stack: the stack's albums
            await step("albums", _move_albums([primary], new_id, remove=False))
        if prev_edit and stack and primary == prev_edit:
            # the replaced version was on top of the stack: rebuild it without it
            if rest:
                await step("stack", _stack([rest[0], asset_id] + rest[1:], also=[prev_edit]))
            else:
                await step("unstack", immich.delete_stack(stack["id"]))
                await step("albums", _move_albums([prev_edit], asset_id))
    _stacks_changed()
    if prev_edit:
        await step("trash previous edit", immich.trash([prev_edit]))

    entry = {"editId": new_id, "n": n, "savedAt": now, "recipe": recipe, "stacked": stack_it}
    versions = [v for v in versions if v["editId"] not in (new_id, prev_edit)]
    versions.append(entry)
    versions.sort(key=lambda v: v.get("n") or 1)
    await step(
        "metadata",
        immich.put_metadata(asset_id, META_KEY, {**prev, "recipe": recipe, "editId": new_id, "savedAt": now, "versions": versions}),
    )
    _edited_add(asset_id, new_id)  # "bearbeitet" filter, without a new scan
    if prev_edit:
        _replaced[prev_edit] = new_id
    return {"ok": True, "editId": new_id, "version": n, "versions": [{**v, "name": _vname(v)} for v in versions], "warnings": warnings}


# ------------------------------------------------------------------ download (export to files)
DL_DIR = DATA / "downloads"


def _meta_args(a: dict, strip_gps: bool) -> list[str]:
    """Immich metadata (set in Immich, not in the original file) for exiftool."""
    x = a.get("exifInfo") or {}
    out = []
    if strip_gps:
        out += ["-gps:all=", "-XMP:GPS*=", "-XMP-exif:GPS*="]
    elif x.get("latitude") is not None and x.get("longitude") is not None:
        lat, lon = float(x["latitude"]), float(x["longitude"])
        out += [f"-GPSLatitude={abs(lat)}", f"-GPSLatitudeRef={'N' if lat >= 0 else 'S'}",
                f"-GPSLongitude={abs(lon)}", f"-GPSLongitudeRef={'E' if lon >= 0 else 'W'}"]
    if x.get("description"):
        d = x["description"].replace("\n", " ")
        out += [f"-ImageDescription={d}", f"-XMP-dc:Description={d}"]
    if x.get("rating") is not None and x["rating"] >= 0:
        out.append(f"-XMP-xmp:Rating={x['rating']}")
    for t in a.get("tags") or []:
        v = t.get("value") or t.get("name")
        out += [f"-XMP-dc:Subject+={v.rsplit('/', 1)[-1]}", f"-XMP-lr:HierarchicalSubject+={v.replace('/', '|')}"]
    return out


class Downloads:
    """Render photos to files (JPEG/TIFF, size, watermark) and hand them out as
    one file or a ZIP. One job at a time; files are kept for two hours."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()

    def public(self, j: dict) -> dict:
        return {k: j[k] for k in ("id", "state", "done", "total", "current", "errors", "name", "size", "pages")}

    def start(self, ids: list[str], opts: dict) -> dict:
        DL_DIR.mkdir(parents=True, exist_ok=True)
        for f in DL_DIR.iterdir():
            if time.time() - f.stat().st_mtime > 7200:
                f.unlink(missing_ok=True)
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200]:
            del self.jobs[k]
        jid = uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "state": "queued", "done": 0, "total": len(ids), "current": None, "errors": [],
                              "name": None, "size": 0, "path": None, "t": time.time(), "cancel": False, "pages": 0, "print": "print" in opts}
        j["task"] = asyncio.create_task(self.run(j, ids, opts))
        return self.public(j)

    async def recipe_for(self, aid: str, use_drafts: bool) -> tuple[str, dict | None]:
        oid = await _original_of(aid)
        d = read_draft(oid) if use_drafts else None
        if d and d.get("recipe"):
            return oid, d["recipe"]
        meta = await immich.get_metadata(oid, META_KEY) or {}
        if aid != oid:
            v = next((v for v in meta.get("versions") or [] if v.get("editId") == aid), None)
            if v and v.get("recipe"):
                return oid, v["recipe"]
        return oid, meta.get("recipe")

    async def one(self, aid: str, opts: dict) -> tuple[str, bytes]:
        fmt = opts["format"]
        if fmt == "original":
            a = await immich.asset(aid)
            return a.get("originalFileName") or f"{aid}.bin", await original_bytes(a)
        oid, recipe = await self.recipe_for(aid, opts["drafts"])
        if "print" in opts and not opts["current"] and not (opts["drafts"] and (read_draft(oid) or {}).get("recipe")):
            pa = await immich.asset(aid)
            if not E.is_raw_name(pa.get("originalFileName") or ""):
                oid, recipe = aid, None  # the picture as shown: the saved file itself
        ld = await load(oid, cache=False)
        a = await immich.asset(oid)  # fresh: tags, description, location
        recipe = E.merge_recipe(recipe, ld.mode)
        uid = uuid.uuid4().hex

        def work():
            y = E.render_parallel(**ld.develop(recipe), scale=1.0)
            if opts["long"]:
                y = E.resize_long(y, opts["long"])
            wm = opts.get("watermark") or {}
            if wm.get("text"):
                y = E.watermark(y, wm["text"], float(wm.get("size") or 4), wm.get("pos") or "br", float(wm.get("opacity") or 0.6))
            h, w = y.shape[:2]
            if fmt == "tiff":
                out, ext = E.to_tiff16(y), "tif"
            else:
                out, ext = E.to_jpeg(y, opts["quality"]), "jpg"
            src = _orig_path(a)
            if src.exists():
                out = _exiftool_copy(src.read_bytes(), a.get("originalFileName", "x.jpg"), out, ext, w, h, uid,
                                     extra=_meta_args(a, opts["stripGps"]))
            return out, ext

        if not _orig_path(a).exists():
            await original_bytes(a)
        async with heavy(), ld.lock:
            out, ext = await run_in_threadpool(work)
        stem = (a.get("originalFileName") or "photo").rsplit(".", 1)[0]
        return f"{stem}{opts['suffix']}.{ext}", out

    async def caption(self, aid: str, kind: str | None) -> str:
        if not kind:
            return ""
        a = await immich.asset(aid)
        if kind == "name":
            return a.get("originalFileName") or ""
        if kind == "text":
            return (a.get("exifInfo") or {}).get("description") or ""
        d = str(a.get("localDateTime") or a.get("fileCreatedAt") or "")[:10].split("-")
        return ".".join(reversed(d)) if len(d) == 3 else ""

    async def sidecar(self, aid: str, opts: dict) -> bytes:
        """the XMP next to an exported file: Immich's metadata; for an exported camera
        original (not a saved version) also the Darkroom settings, for raw converters"""
        oid = await _original_of(aid)
        a = await immich.asset(aid if opts["format"] == "original" else oid)
        x = a.get("exifInfo") or {}
        meta = {"description": x.get("description") or None,
                "keywords": [t.get("value") or t.get("name") for t in a.get("tags") or [] if t.get("value") or t.get("name")]}
        if x.get("rating") is not None and x["rating"] >= -1:
            meta["rating"] = x["rating"]
        if not opts["stripGps"] and x.get("latitude") is not None and x.get("longitude") is not None:
            meta |= {"lat": x["latitude"], "lon": x["longitude"]}
        crs = None
        if opts.get("xmpDevelop") and aid == oid:
            d = read_draft(oid) if opts["drafts"] else None
            m = await immich.get_metadata(oid, META_KEY) or {}
            recipe = (d or {}).get("recipe") or m.get("recipe") or m.get("presetRecipe")
            if recipe:
                src = _orig_path(a)
                if not src.exists():
                    await original_bytes(a)
                orient, kelvin = await run_in_threadpool(_orient_kelvin, src)
                mode = "raw" if E.is_raw_name(a.get("originalFileName") or "") else "display"
                crs, _ = XE.recipe_to_crs(E.merge_recipe(recipe, mode), orient, kelvin)
        return await run_in_threadpool(XE.build, meta, crs)

    async def run(self, j: dict, ids: list[str], opts: dict):
        import zipfile

        async with self.lock:  # one job at a time (memory)
            j["state"] = "running"
            files: list[tuple[str, Path]] = []
            tmp = DL_DIR / f"{j['id']}.parts"
            tmp.mkdir(exist_ok=True)
            used: set[str] = set()
            captions: list[str] = []
            try:
                for aid in ids:
                    if j["cancel"]:
                        break
                    j["current"] = aid
                    try:
                        name, data = await self.one(aid, opts)
                        if "print" in opts:
                            captions.append(await self.caption(aid, opts["print"]["caption"]))
                    except Exception as e:
                        log.warning("download %s failed: %s", aid, e)
                        j["errors"].append({"id": aid, "error": str(getattr(e, "detail", e))[:200]})
                        j["done"] += 1
                        continue
                    base, ext = name.rsplit(".", 1) if "." in name else (name, "")
                    k, n = name, 2
                    while k.lower() in used:
                        k, n = f"{base}-{n}.{ext}", n + 1
                    used.add(k.lower())
                    p = tmp / f"{len(files):05d}"
                    await run_in_threadpool(p.write_bytes, data)
                    files.append((k, p))
                    if opts.get("xmp"):  # IMG_1.CR2 -> IMG_1.xmp, as converters look for it
                        try:
                            xb = await self.sidecar(aid, opts)
                            xk, n = k.rsplit(".", 1)[0] + ".xmp", 2
                            while xk.lower() in used:
                                xk, n = f"{k.rsplit('.', 1)[0]}-{n}.xmp", n + 1
                            used.add(xk.lower())
                            xp = tmp / f"{len(files):05d}"
                            await run_in_threadpool(xp.write_bytes, xb)
                            files.append((xk, xp))
                        except Exception as e:
                            log.warning("download %s: xmp failed: %s", aid, e)
                            j["errors"].append({"id": aid, "error": f"XMP: {str(getattr(e, 'detail', e))[:180]}"})
                    j["done"] += 1
                if j["cancel"]:
                    j["state"] = "cancelled"
                    return
                if not files:
                    j["state"] = "failed"
                    return
                if "print" in opts:
                    o = opts["print"]
                    name, dest = f"Druck-{datetime.now().strftime('%Y%m%d-%H%M')}.pdf", DL_DIR / f"{j['id']}.pdf"

                    def sheets():
                        ps = PR.pages([(p, c) for (_, p), c in zip(files, captions)], o, lambda n: DL_DIR / f"{j['id']}.p{n}")
                        PR.pdf(ps, o["paper"], dest)
                        return len(ps)
                    j["pages"] = await run_in_threadpool(sheets)
                elif len(files) == 1:
                    name, p = files[0]
                    dest = DL_DIR / f"{j['id']}.file"
                    p.replace(dest)
                else:
                    name = f"darkroom-export-{datetime.now().strftime('%Y%m%d-%H%M')}.zip"
                    dest = DL_DIR / f"{j['id']}.zip"

                    def zipit():
                        with zipfile.ZipFile(dest, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
                            for k, p in files:
                                z.write(p, k)
                    await run_in_threadpool(zipit)
                j.update(state="done", name=name, path=str(dest), size=dest.stat().st_size, current=None)
            except Exception as e:
                log.exception("download job failed")
                j["state"] = "failed"
                j["errors"].append({"id": None, "error": str(e)[:200]})
            finally:
                shutil.rmtree(tmp, ignore_errors=True)


downloads = Downloads()


@app.post("/api/download")
async def download_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:2000]
    if not ids:
        raise HTTPException(400, "no photos")
    fmt = body.get("format") if body.get("format") in ("jpeg", "tiff", "original") else "jpeg"
    wm = body.get("watermark") or {}
    opts = {
        "format": fmt,
        "quality": max(30, min(100, int(body.get("quality") or 90))),
        "long": max(0, min(20000, int(body.get("long") or 0))),
        "watermark": {"text": str(wm.get("text") or "")[:200], "size": wm.get("size"), "pos": wm.get("pos") if wm.get("pos") in ("tl", "tr", "bl", "br", "c") else "br",
                      "opacity": wm.get("opacity")},
        "stripGps": bool(body.get("stripGps")),
        "drafts": bool(body.get("drafts", True)),
        "suffix": "".join(c for c in str(body.get("suffix") or "") if c.isalnum() or c in "-_ ")[:40],
        "xmp": bool(body.get("xmp")),
        "xmpDevelop": bool(body.get("xmpDevelop")) and fmt == "original",
    }
    return downloads.start(ids, opts)


@app.post("/api/print")
async def print_start(body: dict = Body(...)):
    """finished print pages (JPEG, 300 dpi) and a PDF of them; the job is one of /api/download"""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:2000]
    if not ids:
        raise HTTPException(400, "Keine Fotos")
    try:
        layout = PR.clean(body)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, "Seitenaufteilung ungültig") from e
    if len(ids) * layout["copies"] > PR.MAX_PAGES * len(layout["cells"]):
        raise HTTPException(400, f"Höchstens {PR.MAX_PAGES} Seiten auf einmal")
    # (enough pixels for the largest cell, also when a part is cut off)
    long = PR.px(max(max(c[2], c[3]) for c in layout["cells"]) * (1.8 if layout["fill"] else 1.05))
    return downloads.start(ids, {"format": "jpeg", "quality": 97, "long": long, "watermark": {}, "stripGps": True, "suffix": "", "drafts": bool(body.get("drafts")),
                                 "current": bool(body.get("current")), "print": layout})


@app.get("/api/print/{jid}/page/{n}")
async def print_page(jid: str, n: int):
    j = _dl_job(jid)
    p = DL_DIR / f"{j['id']}.p{n}"
    if j["state"] != "done" or not 0 <= n < j["pages"] or not p.exists():
        raise HTTPException(404, "Seite nicht gefunden (abgelaufen?)")
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/file/{asset_id}")
async def asset_file(asset_id: str):
    """one photo, version or video as it is stored in Immich, as a download"""
    a = await immich.asset(asset_id)
    r = await immich.stream_original(asset_id)
    if r.status_code >= 400:
        await r.aclose()
        raise HTTPException(r.status_code, "Datei nicht verfügbar")
    name = a.get("originalFileName") or f"{asset_id}.bin"
    plain = re.sub(r'[^A-Za-z0-9 ._()+-]', "_", name)
    headers = {"Content-Disposition": f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(name, safe='')}", "Cache-Control": "no-store"}
    if "content-length" in r.headers and "content-encoding" not in r.headers:
        headers["Content-Length"] = r.headers["content-length"]
    return StreamingResponse(r.aiter_bytes(), media_type=a.get("originalMimeType") or r.headers.get("content-type") or "application/octet-stream",
                             headers=headers, background=BackgroundTask(r.aclose))


def _dl_job(jid: str) -> dict:
    j = downloads.jobs.get(jid)
    if not j:
        raise HTTPException(404, "Export nicht gefunden (abgelaufen?)")
    return j


@app.get("/api/download/{jid}")
async def download_state(jid: str):
    return downloads.public(_dl_job(jid))


@app.delete("/api/download/{jid}")
async def download_cancel(jid: str):
    j = _dl_job(jid)
    j["cancel"] = True
    return downloads.public(j)


@app.get("/api/download/{jid}/file")
async def download_file(jid: str):
    j = _dl_job(jid)
    if j["state"] != "done" or not j["path"] or not Path(j["path"]).exists():
        raise HTTPException(409, "Export noch nicht fertig")
    ext = j["name"].rsplit(".", 1)[-1].lower()
    mime = {"jpg": "image/jpeg", "tif": "image/tiff", "zip": "application/zip", "pdf": "application/pdf"}.get(ext, "application/octet-stream")
    return FileResponse(j["path"], media_type=mime, filename=j["name"])


# ------------------------------------------------------------------ photo merge (HDR / panorama)
_DNG_TAGS = ("UniqueCameraModel", "LocalizedCameraModel", "DNGVersion", "DNGBackwardVersion", "ColorMatrix1", "ColorMatrix2",
             "ColorMatrix3", "CameraCalibration1", "CameraCalibration2", "ForwardMatrix1", "ForwardMatrix2", "ReductionMatrix1",
             "ReductionMatrix2", "AnalogBalance", "AsShotNeutral", "AsShotWhiteXY", "BaselineExposure", "BaselineNoise",
             "BaselineSharpness", "LinearResponseLimit", "CalibrationIlluminant1", "CalibrationIlluminant2", "BlackLevel",
             "BlackLevelRepeatDim", "BlackLevelDeltaH", "BlackLevelDeltaV", "WhiteLevel", "DefaultScale", "DefaultCropOrigin",
             "DefaultCropSize", "BestQualityScale", "LinearizationTable", "ActiveArea", "MaskedAreas", "OpcodeList1", "OpcodeList2",
             "OpcodeList3", "ProfileName", "ProfileCalibrationSignature", "ProfileHueSatMapData1", "ProfileHueSatMapData2",
             "ProfileLookTableData", "ProfileToneCurve", "ProfileEmbedPolicy", "DefaultBlackRender", "NewRawImageDigest",
             "RawDataUniqueID", "OriginalRawFileName", "CameraCalibrationSig", "AsShotProfileName", "NoiseProfile",
             "BaselineExposureOffset", "DefaultUserCrop", "CFAPattern", "CFARepeatPatternDim", "CFAPlaneColor", "CFALayout")


def _exif_into_dng(src: bytes, src_name: str, dng: bytes, w: int, h: int, keep_lens: bool, extra: list[str]) -> bytes:
    """Camera, date, GPS etc. from the source photo into a merged DNG (without
    touching the DNG's own colour tags)."""
    if not shutil.which("exiftool"):
        return dng
    with tempfile.TemporaryDirectory() as td:
        sp = Path(td) / ("src." + src_name.rsplit(".", 1)[-1].lower())
        dp = Path(td) / "out.dng"
        sp.write_bytes(src)
        dp.write_bytes(dng)
        lens = [] if keep_lens else [f"--{t}" for t in ("LensModel", "Lens", "LensInfo", "LensMake", "LensSerialNumber", "LensID", "LensType", "XMP-aux:Lens", "XMP-aux:LensID", "XMP-aux:LensInfo")]
        cmd = [
            "exiftool", "-q", "-q", "-overwrite_original", "-m",
            "-TagsFromFile", str(sp),
            "-EXIF:all", "-XMP:all", "-IPTC:all", "-GPS:all",
            "--MakerNotes", "--MakerNotes:all", "--Orientation", "--ImageWidth", "--ImageHeight", "--ExifImageWidth", "--ExifImageHeight",
            "--Software", "--ThumbnailImage", "--PreviewImage", "--JpgFromRaw", "--OtherImage",
            *[f"--{t}" for t in _DNG_TAGS],
            "-Orientation=1", "-n", f"-ExifImageWidth={w}", f"-ExifImageHeight={h}",
            *lens, *extra,
            str(dp),
        ]
        r = subprocess.run(cmd, capture_output=True, timeout=180)
        if r.returncode != 0:
            log.warning("exiftool (dng) failed: %s", r.stderr.decode()[:300])
            return dng
        out = dp.read_bytes()
        back = MG.read_dng(out)  # our colour tags must have survived
        if back is None or back.shape[:2] != (h, w):
            log.warning("exiftool changed the DNG structure - keeping it without camera metadata")
            return dng
        return out


class Merges:
    """HDR and panorama merges in the background; the result is uploaded to
    Immich as a new linear DNG (the sources stay untouched)."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()

    def public(self, j: dict) -> dict:
        return {k: j.get(k) for k in ("id", "kind", "state", "progress", "step", "error", "newId", "name", "newIds", "done", "total", "device", "fellBack")}

    def start(self, kind: str, ids: list[str], opts: dict, jid: str | None = None, extra: dict | None = None) -> dict:
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200]:
            del self.jobs[k]
        jid = jid or uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "kind": kind, "state": "queued", "progress": 0.0, "step": "Wartet…", "error": None,
                              "newId": None, "name": None, "t": time.time(), "ids": list(ids), "opts": opts, **(extra or {})}
        self.persist()
        asyncio.create_task(self.run(j, ids, opts))
        return self.public(j)

    def persist(self):
        """KI-Entrauschen jobs go on after a restart (HDR / panorama are started again by hand)"""
        _jobs_save("denoise", {k: {"ids": j["ids"], "opts": j["opts"], "doneSrc": j.get("doneSrc") or [], "newIds": j.get("newIds") or []}
                               for k, j in self.jobs.items() if j["kind"] == "denoise" and j["state"] in ("queued", "running")})

    def resume_denoise(self, jid: str, saved: dict):
        if jid in self.jobs or not saved.get("ids"):
            return
        log.info("resumed KI-Entrauschen %s: %d done before", jid, len(saved.get("doneSrc") or []))
        self.start("denoise", saved["ids"], saved.get("opts") or {}, jid=jid,
                   extra={"resumed": True, "doneSrc": list(saved.get("doneSrc") or []), "newIds0": list(saved.get("newIds") or [])})

    async def run(self, j: dict, ids: list[str], opts: dict):
        async with self.lock:  # one merge at a time (memory)
            j["state"] = "running"
            j["t0"] = time.monotonic()
            try:
                async with (_nr_hold() if j["kind"] == "denoise" else pauser.hold("all")):
                    await (self._denoise(j, ids, opts) if j["kind"] == "denoise" else self._run(j, ids, opts))
                j.update(state="done", progress=1.0, step="Fertig")
                if j["kind"] != "denoise":
                    times.learn(f"{j['kind']}-photo", (time.monotonic() - j["t0"]) / len(ids))
            except Exception as e:
                log.exception("merge failed")
                j.update(state="failed", error=str(getattr(e, "detail", e))[:300])
            self.persist()

    async def _run(self, j: dict, ids: list[str], opts: dict):
        kind = j["kind"]
        src_ids = list(dict.fromkeys([await _original_of(i) for i in ids]))
        if len(src_ids) < 2:
            raise ValueError("Mindestens zwei verschiedene Fotos auswählen")
        assets = [await immich.asset(i) for i in src_ids]
        n = len(assets)
        j["step"] = "Fotos werden geladen…"
        cache: dict[int, np.ndarray] = {}
        keep_all = n <= 4
        use_lens = bool(opts.get("lens", True))

        async def decode(i: int) -> np.ndarray:
            if i in cache:
                return cache[i]
            a = assets[i]
            data = await original_bytes(a)
            dec = await run_in_threadpool(E.decode_bytes, data, a.get("originalFileName", ""))
            img = dec.img
            if use_lens:
                H, W = img.shape[:2]
                prof = LZ.profile(a.get("exifInfo") or {}, W, H)
                if prof:
                    img = await run_in_threadpool(MG.lens_correct, img, prof)
            if keep_all:
                cache[i] = img
            return img

        loop = asyncio.get_running_loop()

        def prog(f, t=""):
            j["progress"] = round(0.1 + 0.75 * float(f), 3)
            if t:
                j["step"] = t

        if kind == "hdr":
            frames = []
            for i in range(n):
                frames.append(await decode(i))
                j["progress"] = round(0.1 * (i + 1) / n, 3)
            out = await run_in_threadpool(MG.hdr_merge, frames, bool(opts.get("align", True)), int(opts.get("deghost", 0)), prog)
            del frames
        else:
            # the stitcher calls load() from its worker thread
            def load_sync(i):
                return asyncio.run_coroutine_threadsafe(decode(i), loop).result()

            out = await run_in_threadpool(MG.pano_merge, load_sync, n, opts.get("projection", "spherical"), bool(opts.get("autoCrop", True)), prog)
        cache.clear()
        h, w = out.shape[:2]
        j["step"] = "DNG wird geschrieben…"
        j["progress"] = 0.88
        dng = await run_in_threadpool(MG.write_dng, out)
        del out
        # metadata from the middle photo (by time)
        assets_t = sorted(assets, key=lambda a: a.get("fileCreatedAt") or "")
        ref = assets_t[len(assets_t) // 2]
        src = _orig_path(ref)
        if not src.exists():
            await original_bytes(ref)
        label = "HDR" if kind == "hdr" else "Panorama"
        rx = ref.get("exifInfo") or {}
        extra = [f"-XMP-dc:Description=Darkroom {label} aus {n} Fotos"] if not rx.get("description") else []
        if kind == "hdr" and rx.get("lensModel"):  # often only in the maker notes, which are not copied
            extra.append(f"-EXIF:LensModel={rx['lensModel']}")
        dng = await run_in_threadpool(_exif_into_dng, src.read_bytes(), ref.get("originalFileName", "x.jpg"), dng, w, h, kind == "hdr", extra)
        stem = (assets_t[0].get("originalFileName") or "photo").rsplit(".", 1)[0]
        name = f"{stem}-{'HDR' if kind == 'hdr' else 'Pano'}.dng"
        j["step"] = "Wird zu Immich hochgeladen…"
        j["progress"] = 0.93
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        up = await immich.upload(dng, name, "image/x-adobe-dng", file_created_at=ref.get("fileCreatedAt") or now, file_modified_at=now,
                                 metadata=[{"key": META_KEY, "value": {"merged": {"kind": kind, "sources": src_ids, "savedAt": now, "options": opts}}}])
        new_id = up["id"]
        j.update(newId=new_id, name=name)
        try:
            await immich.copy_asset(ref["id"], new_id, favorite=False)  # albums, shared links
            if any(a.get("isFavorite") for a in assets):
                await immich.update_asset(new_id, {"isFavorite": True})
            tids = list(dict.fromkeys(t["id"] for a in assets for t in a.get("tags") or []))
            if tids:
                await immich.tags_assign(tids, [new_id])
            x = ref.get("exifInfo") or {}
            if x.get("latitude") is not None and x.get("longitude") is not None:
                await immich.update_asset(new_id, {"latitude": x["latitude"], "longitude": x["longitude"]})
            if opts.get("stack", kind == "hdr"):
                await _stack([new_id] + src_ids)
                _stacks_changed()
        except ImmichError as e:
            log.warning("merge post-processing: %s", e)


    async def _denoise(self, j: dict, ids: list[str], opts: dict):
        """One new DNG per photo ("…-Enhanced-NR.dng"), stacked with it; the
        photo's develop settings are carried over as a draft."""
        src_ids = list(dict.fromkeys([await _original_of(i) for i in ids]))
        j.update(total=len(src_ids), done=0, newIds=list(j.get("newIds0") or []), device=DN.info().get("device"))
        j.setdefault("doneSrc", [])
        for n, sid in enumerate(src_ids):
            if sid in j["doneSrc"]:  # (before a restart)
                j["done"] = n + 1
                continue
            a = await immich.asset(sid)
            if j.get("resumed") and (have := await _denoised_of(a)):  # cut off after its DNG reached Immich
                j["newIds"].append(have)
                j["doneSrc"].append(sid)
                j["done"] = n + 1
                self.persist()
                continue
            base = n / len(src_ids)
            span = 1 / len(src_ids)

            def prog(f, t="", base=base, span=span, n=n):
                j["progress"] = round(base + span * (0.1 + 0.75 * float(f)), 5)
                j["step"] = f"Foto {n + 1} von {len(src_ids)}: {t or 'Entrauschen…'}" + (f" {round(float(f) * 100)} %" if len(src_ids) > 1 and 0 < f < 1 else "")
                j["device"] = DN.info().get("device")
                if DN.info().get("fellBack"):
                    j["fellBack"] = True

            new_id, name = await _denoise_photo(a, opts, prog)
            j["device"] = DN.info().get("device")
            j["newIds"].append(new_id)
            j.update(newId=new_id, name=name)
            j["done"] = n + 1
            j["doneSrc"].append(sid)
            self.persist()


@contextlib.asynccontextmanager
async def _nr_hold():
    """Immich's queues wait while this machine denoises - not while a helper does"""
    if await run_in_threadpool(HP.ready_for, "denoise"):
        yield
    else:
        async with pauser.hold("denoise"):
            yield


async def _denoise_photo(a: dict, opts: dict, prog) -> tuple[str, str]:
    """_denoise_photo_ with its time taken (for the time left)"""
    def noted(f, t=""):
        one_nr.at(f)
        prog(f, t)

    good = False
    try:
        r = await _denoise_photo_(a, opts, noted, one_nr.begin)
        good = True
        return r
    finally:
        one_nr.end(good)


async def _denoise_photo_(a: dict, opts: dict, prog, begin) -> tuple[str, str]:
    """KI-Entrauschen of one photo: a new DNG "…-Enhanced-NR.dng" in Immich, stacked on top of
    it; the photo's develop settings go along as the new file's draft. Returns (new id, name)."""
    sid = a["id"]
    prog(0, "wird geladen…")
    async with _nr_hold(), MM.room(MM.pixels(a) * 65 / 2**20, "denoise"):
        begin()
        data = await original_bytes(a)
        dec = await run_in_threadpool(E.decode_bytes, data, a.get("originalFileName", ""))
        del data
        out = await run_in_threadpool(DN.denoise, dec.img, float(opts.get("strength", 50)), prog)
        look = dec.look
        del dec
        h, w = out.shape[:2]
        prog(1, "DNG wird geschrieben…")
        dng = await run_in_threadpool(MG.write_dng, out, look=look, mode=server_cfg()["dng"])
        del out
        await run_in_threadpool(E._trim_heap)
    src = _orig_path(a)
    if not src.exists():
        await original_bytes(a)
    rx = a.get("exifInfo") or {}
    extra = [f"-EXIF:LensModel={rx['lensModel']}"] if rx.get("lensModel") else []
    dng = await run_in_threadpool(_exif_into_dng, src.read_bytes(), a.get("originalFileName", "x.jpg"), dng, w, h, True, extra)
    stem = (a.get("originalFileName") or "photo").rsplit(".", 1)[0]
    name = f"{stem}-Enhanced-NR.dng"
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    up = await immich.upload(dng, name, "image/x-adobe-dng", file_created_at=a.get("fileCreatedAt") or now, file_modified_at=now,
                             metadata=[{"key": META_KEY, "value": {"merged": {"kind": "denoise", "sources": [sid], "savedAt": now, "options": opts}}}])
    new_id = up["id"]
    dng_views.note(new_id, name)
    try:
        await immich.copy_asset(sid, new_id, favorite=False)
        marks = await _marks(await immich.asset(sid))
        if marks["tags"]:
            await immich.tags_assign(marks["tags"], [new_id])
        if marks["update"]:
            await immich.update_asset(new_id, marks["update"])
        if opts.get("stack", True):
            # on top of the photo's stack, keeping what is already in it
            mates = []
            if (a.get("stack") or {}).get("id"):
                st = await immich.stack(a["stack"]["id"])
                mates = [m["id"] for m in st.get("assets", []) if m["id"] not in (sid, new_id) and not m.get("isTrashed")]
            await _stack([new_id, sid] + mates)
            _stacks_changed()
    except ImmichError as e:
        log.warning("denoise post-processing: %s", e)
    # development continues on the new file: the photo's settings (raw
    # sources), with the manual noise reduction off
    rec = None
    if FR.is_raw(a):
        d = read_draft(sid)
        meta = await immich.get_metadata(sid, META_KEY) or {}
        rec = (d or {}).get("recipe") or meta.get("recipe")
    rec = E.merge_recipe(rec, "raw")
    rec["nr"] = {"luma": 0, "color": 0}
    _draft_path(new_id).write_text(json.dumps({"draftV": 2, "recipe": rec, "editId": None}))
    return new_id, name


merges = Merges()


@app.post("/api/merge")
async def merge_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    kind = body.get("kind")
    if kind not in ("hdr", "pano"):
        raise HTTPException(400, "kind: hdr oder pano")
    if not 2 <= len(ids) <= (9 if kind == "hdr" else 60):
        raise HTTPException(400, "HDR: 2–9 Fotos, Panorama: 2–60 Fotos")
    o = body.get("options") or {}
    opts = {"lens": bool(o.get("lens", kind == "pano")), "stack": bool(o.get("stack", kind == "hdr")),
            "autoTone": bool(o.get("autoTone", kind == "hdr"))}
    if kind == "hdr":
        opts |= {"align": bool(o.get("align", True)), "deghost": max(0, min(3, int(o.get("deghost") or 0)))}
    else:
        opts |= {"projection": o.get("projection") if o.get("projection") in ("spherical", "cylindrical", "perspective") else "spherical",
                 "autoCrop": bool(o.get("autoCrop", True))}
    return merges.start(kind, ids, opts)


# ------------------------------------------------------------------ videos
@app.get("/api/video/{asset_id}/play")
async def video_play(asset_id: str, request: Request):
    """Immich's playable version of a video (also the motion part of a live photo), with seeking."""
    r = await immich.stream_video(asset_id, request.headers.get("range"))
    if r.status_code >= 400:
        await r.aclose()
        raise HTTPException(r.status_code, "Video nicht verfügbar")
    headers = {k: r.headers[k] for k in ("content-length", "content-range", "accept-ranges") if k in r.headers}
    headers["Cache-Control"] = "private, max-age=3600"
    return StreamingResponse(r.aiter_bytes(), status_code=r.status_code, headers=headers,
                             media_type=r.headers.get("content-type", "video/mp4"), background=BackgroundTask(r.aclose))


@app.get("/api/video/{asset_id}")
async def video_info(asset_id: str):
    """for the video editor: the video, its saved versions (a saved version opens its original)"""
    a = await immich.asset(asset_id)
    if a.get("type") != "VIDEO":
        raise HTTPException(400, "Kein Video")
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    if meta.get("sourceId"):
        try:
            src = await immich.asset(meta["sourceId"])
        except ImmichError:
            src = None
        if src and not src.get("isTrashed"):
            return {"redirect": meta["sourceId"], "version": asset_id}
        meta = {}
    versions = await _live_versions(meta) if meta else []
    cur = next((v for v in versions if v["editId"] == meta.get("editId")), versions[-1] if versions else None)
    return {"asset": _slim(a), "versions": [{**v, "name": _vname(v)} for v in versions],
            "editId": cur["editId"] if cur else None, "saved": cur.get("recipe") if cur else None,
            "ffmpeg": VID.available(), "aspects": list(VID.ASPECTS), "speeds": list(VID.SPEEDS)}


class VideoJobs:
    """Video edits are rendered with ffmpeg in the background (one at a time)."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()

    def public(self, j: dict) -> dict:
        return {k: j.get(k) for k in ("id", "assetId", "state", "progress", "step", "error", "result")}

    def start(self, asset_id: str, body: dict) -> dict:
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200]:
            del self.jobs[k]
        jid = uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "assetId": asset_id, "state": "queued", "progress": 0.0, "step": "Wartet…",
                              "error": None, "result": None, "t": time.time()}
        asyncio.create_task(self.run(j, asset_id, body))
        return self.public(j)

    async def run(self, j: dict, asset_id: str, body: dict):
        async with self.lock:
            j["state"] = "running"
            tmp = Path(tempfile.mkdtemp(prefix="video-", dir=DATA))
            try:
                async with _export_locks.setdefault(asset_id, asyncio.Lock()):
                    a = await immich.asset(asset_id)
                    if a.get("type") != "VIDEO":
                        raise RuntimeError("Kein Video")
                    j["step"] = "Original wird geladen…"
                    src = _orig_path(a)
                    if not src.exists():
                        src.parent.mkdir(parents=True, exist_ok=True)
                        part = src.with_suffix(".part")
                        await immich.download_to(asset_id, part)
                        part.replace(src)
                    else:
                        os.utime(src)
                    info = await run_in_threadpool(VID.probe, src)
                    recipe = VID.clean(body.get("recipe"), info["duration"])
                    ext = VID.out_ext(a.get("originalFileName") or "video.mp4", recipe)
                    out = tmp / f"out.{ext}"
                    cmd = VID.command(src, out, recipe, info)
                    j["step"] = "Wird berechnet…" if VID.needs_encode(recipe) else "Wird geschnitten…"
                    secs = (recipe["end"] - recipe["start"]) / recipe["speed"]
                    t0 = time.time()
                    await run_in_threadpool(VID.run, cmd, secs, lambda f: j.update(progress=round(f * 0.9, 3)))
                    log.info("video %s rendered in %.1fs (%s)", asset_id, time.time() - t0, " ".join(cmd[cmd.index("-i") + 2:])[:300])
                    j.update(step="Wird in Immich gespeichert…", progress=0.92)
                    mime = {"mov": "video/quicktime", "m4v": "video/x-m4v"}.get(ext, "video/mp4")
                    res = await _save_version(asset_id, a, out, ext, mime, recipe, body)
                    _trim_disk_cache()
                    j.update(state="done", progress=1.0, step="Fertig", result={**res, "seconds": round(time.time() - t0, 1)})
            except Exception as e:
                log.exception("video edit %s failed", asset_id)
                j.update(state="error", error=str(getattr(e, "detail", e))[:400])
            finally:
                shutil.rmtree(tmp, ignore_errors=True)


video_jobs = VideoJobs()


@app.post("/api/video/{asset_id}/export")
async def video_export(asset_id: str, body: dict = Body(...)):
    if not VID.available():
        raise HTTPException(503, "ffmpeg ist nicht installiert")
    try:
        VID.clean(body.get("recipe"), 1e9)  # values only; the length is checked once the file is there
    except (ValueError, TypeError, AttributeError) as e:
        raise HTTPException(400, f"Ungültige Einstellungen: {e}") from None
    return video_jobs.start(asset_id, body)


@app.get("/api/video-job/{jid}")
async def video_job(jid: str):
    j = video_jobs.jobs.get(jid)
    if not j:
        raise HTTPException(404, "nicht gefunden")
    return video_jobs.public(j)


@app.get("/api/denoise")
async def denoise_info():
    i = await run_in_threadpool(HP.ready_for, "denoise")
    return {**DN.info(), **({"helper": i.get("name")} if i else {})}


@app.post("/api/denoise")
async def denoise_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:500]
    if not ids:
        raise HTTPException(400, "no photos")
    inf = DN.info()
    if not inf["available"]:
        raise HTTPException(503, inf["reason"])
    opts = {"strength": max(0, min(100, float(body.get("strength", 50)))), "stack": bool(body.get("stack", True))}
    return merges.start("denoise", ids, opts)


@app.get("/api/merge/{jid}")
async def merge_state(jid: str):
    j = merges.jobs.get(jid)
    if not j:
        raise HTTPException(404, "nicht gefunden")
    return merges.public(j)


# ------------------------------------------------------------------ fake RAWs
fake_scan = FR.Scan(lambda: immich, KINDS, DATA)
_fakefix: dict = {"running": False, "done": 0, "total": 0, "fixed": [], "failed": []}


def _mark_file(data: bytes, ext: str, old_name: str) -> bytes:
    """Immich refuses a file it already has (same checksum, also in the trash):
    note the old file name in the XMP (xmpMM:PreservedFileName).  exiftool only
    rewrites the metadata, the image data stays as it is."""
    if not shutil.which("exiftool"):
        raise RuntimeError("exiftool fehlt")
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / f"in.{ext}"
        p.write_bytes(data)
        r = subprocess.run(["exiftool", "-q", "-q", "-overwrite_original", "-m",
                            f"-XMP-xmpMM:PreservedFileName={old_name}", "--", str(p)], capture_output=True, timeout=120)
        out = p.read_bytes()
        if r.returncode != 0 or out == data:
            raise RuntimeError("exiftool: " + (r.stderr.decode(errors="replace")[:200] or "Datei unverändert"))
        return out


async def _take_place(a: dict, new_id: str, meta: dict) -> list[str]:
    """the same photo as another file: _take_over, then its versions and draft; the old one goes to the trash"""
    asset_id = a["id"]
    warnings = await _take_over(a, new_id)
    for v in (await _live_versions(meta)) if meta else []:
        try:
            vm = await immich.get_metadata(v["editId"], META_KEY) or {}
            await immich.put_metadata(v["editId"], META_KEY, {**vm, "sourceId": new_id})
        except Exception as e:
            warnings.append(f"Version {v.get('n') or 1}: {e}")
    await immich.trash([asset_id])
    old = _draft_path(asset_id)
    if old.exists():
        old.replace(_draft_path(new_id))
    if asset_id in _edited_cache["ids"]:
        _edited_cache["ids"].discard(asset_id)
        _edited_add(new_id)
    if meta:
        cleanup.result = None  # pairs point at the old id
    _orig_path(a).unlink(missing_ok=True)
    KINDS.forget(asset_id)
    _mem.pop(asset_id, None)
    return warnings


async def _fix_fake(asset_id: str) -> dict:
    """Upload the file under its real extension (same image data, nothing is
    recompressed); it takes the old asset's place, which goes to the trash."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        a = await immich.asset(asset_id)
        name = a.get("originalFileName") or ""
        if a.get("isTrashed"):
            raise HTTPException(409, "liegt schon im Papierkorb")
        if a.get("type") == "VIDEO" or not E.is_raw_name(name):
            raise HTTPException(400, "keine RAW-Datei")
        if a.get("livePhotoVideoId"):
            raise HTTPException(400, "Live-Foto (der Videoteil hängt an der Datei)")
        if a.get("libraryId"):
            raise HTTPException(400, "externe Bibliothek – die Datei liegt außerhalb von Immich")
        data = await immich.download_original(asset_id)
        kind = FR.classify(data[:FR.HEAD])
        KINDS.put(asset_id, kind)
        if kind not in FR.FAKE:
            raise HTTPException(400, "ist eine echte RAW-Datei")
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        if meta.get("sourceId"):
            raise HTTPException(400, "ist eine gespeicherte Version")
        ext, mime = FR.EXT[kind]
        filename = f"{name.rsplit('.', 1)[0]}.{ext}"
        out = await run_in_threadpool(_mark_file, data, ext, name)
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        # the Darkroom settings and saved versions move along
        value = {**meta, "replacedFakeRaw": asset_id, "replacedName": name, "replacedAt": now}
        up = await immich.upload(out, filename, mime, file_created_at=a.get("fileCreatedAt") or now,
                                 file_modified_at=a.get("fileModifiedAt") or now,
                                 metadata=[{"key": META_KEY, "value": value}])
        new_id = up["id"]
        if up.get("status") == "duplicate" or new_id == asset_id:
            raise HTTPException(409, "Immich hat die Datei als Duplikat abgelehnt – nichts geändert")
        warnings = await _take_place(a, new_id, meta)
        log.info("fake RAW %s (%s) -> %s %s", asset_id, kind, new_id, filename)
        return {"id": asset_id, "newId": new_id, "filename": filename, "warnings": warnings}


async def _fix_fakes(ids: list[str]):
    j = _fakefix
    try:
        for aid in ids:
            try:
                j["fixed"].append(await _fix_fake(aid))
                fake_scan.drop([aid])
            except Exception as e:
                msg = getattr(e, "detail", None) or str(e)
                log.warning("fake RAW %s: %s", aid, msg)
                j["failed"].append({"id": aid, "error": str(msg)[:300]})
            j["done"] += 1
    finally:
        j["running"] = False


@app.get("/api/fakeraw")
async def fakeraw_state():
    return {"scan": fake_scan.state, "fix": _fakefix}


@app.post("/api/fakeraw/scan")
async def fakeraw_scan():
    fake_scan.start(_head_bytes)
    return {"scan": fake_scan.state, "fix": _fakefix}


@app.post("/api/fakeraw/fix")
async def fakeraw_fix(body: dict = Body(...)):
    ids = body.get("ids")
    if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
        raise HTTPException(400, "ids fehlen")
    if _fakefix["running"]:
        raise HTTPException(409, "Die Korrektur läuft schon")
    ids = list(dict.fromkeys(ids))
    for i in ids:
        _draft_path(i)  # checks the id
    _fakefix.update(running=True, done=0, total=len(ids), fixed=[], failed=[])
    asyncio.create_task(_fix_fakes(ids))
    return {"scan": fake_scan.state, "fix": _fakefix}


# ------------------------------------------------------------------ tool "Entrauschte DNGs"
dng_scan = DS.Scan(DATA)
_dngfix: dict = {"running": False, "stop": False, "done": 0, "total": 0, "mode": None, "before": 0, "after": 0, "converted": 0, "failed": [], "warnings": []}
DNG_FAR = {"lossless": 0.01, "compact": 0.5, "small": 6.0}  # mean difference (of 255) that is still all right


async def _nr_dngs() -> list[dict]:
    me, out, page = await _me_id(), [], 1
    while page:
        res = (await immich.search_metadata({"originalFileName": "-Enhanced-NR", "type": "IMAGE", "withExif": True, "page": page, "size": 1000})).get("assets") or {}
        out += [a for a in res.get("items") or [] if (a.get("originalFileName") or "").lower().endswith(".dng") and not a.get("isTrashed")
                and not (me and a.get("ownerId") not in (None, me))]
        page = page + 1 if res.get("nextPage") else None
    return out


async def _nr_ours(asset_id: str) -> bool:
    return ((await immich.get_metadata(asset_id, META_KEY) or {}).get("merged") or {}).get("kind") == "denoise"


async def _repack_dng(asset_id: str, mode: str) -> dict:
    """The same DNG packed smaller takes the old one's place (albums, stack, versions, draft …),
    which goes to Immich's trash.  Nothing is changed before the new file has proven itself."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        a = await immich.asset(asset_id)
        name = a.get("originalFileName") or ""
        if a.get("isTrashed"):
            raise HTTPException(409, "liegt schon im Papierkorb")
        if a.get("libraryId"):
            raise HTTPException(400, "externe Bibliothek – die Datei liegt außerhalb von Immich")
        meta = await immich.get_metadata(asset_id, META_KEY) or {}

        def work(data):
            had = DS.packing(data[:DS.HEAD])[0]
            new, far, w, h = MG.repack(data, mode)
            if far > DNG_FAR[mode]:
                raise ValueError(f"Die neue Datei weicht zu stark ab ({far:.1f}) – nichts geändert")
            out = _exif_into_dng(data, name, new, w, h, True, [])
            if out is new:
                raise ValueError("Die Kameradaten ließen sich nicht übernehmen – nichts geändert")
            if len(out) >= len(data) and mode != had:
                raise ValueError("Die neue Datei wäre nicht kleiner – nichts geändert")
            E._trim_heap()
            return out, len(data)

        async with MM.room(MM.pixels(a) * 50 / 2**20, "dng"):
            out, before = await run_in_threadpool(work, await immich.download_original(asset_id))
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        up = await immich.upload(out, name, "image/x-adobe-dng", file_created_at=a.get("fileCreatedAt") or now,
                                 file_modified_at=a.get("fileModifiedAt") or now,
                                 metadata=[{"key": META_KEY, "value": {**meta, "repacked": {"from": asset_id, "mode": mode, "at": now}}}])
        new_id = up["id"]
        dng_views.note(new_id, name)
        if up.get("status") == "duplicate" or new_id == asset_id:
            raise HTTPException(409, "Immich hat die Datei als Duplikat abgelehnt – nichts geändert")
        warnings = await _take_place(a, new_id, meta)
        log.info("DNG %s -> %s %s: %.1f -> %.1f MB", asset_id, new_id, mode, before / 1e6, len(out) / 1e6)
        return {"id": new_id, "size": len(out), "mode": mode, "before": before, "warnings": warnings}


@app.get("/api/dngsize")
async def dngsize_state():
    return {"scan": dng_scan.state, "fix": _dngfix, "default": server_cfg()["dng"]}


@app.post("/api/dngsize/scan")
async def dngsize_scan():
    if _dngfix["running"]:
        raise HTTPException(409, "Es wird gerade umgewandelt")
    dng_scan.start(_nr_dngs, immich.head_bytes, _nr_ours)
    return await dngsize_state()


@app.post("/api/dngsize/stop")
async def dngsize_stop():
    _dngfix["stop"] = True
    return await dngsize_state()


@app.post("/api/dngsize/convert")
async def dngsize_convert(body: dict = Body(...)):
    mode, ids = body.get("mode"), _ids_body(body)
    if mode not in MG.DNG_MODES:
        raise HTTPException(400, f"mode: {', '.join(MG.DNG_MODES)}")
    if _dngfix["running"] or dng_scan.state["running"]:
        raise HTTPException(409, "Läuft schon")
    have = {it["id"]: it for it in dng_scan.state["items"]}
    if any(i not in have for i in ids):
        raise HTTPException(400, "Diese Dateien wurden nicht gefunden – bitte neu suchen")
    # already as small or smaller: stays packed as it is and only gets its preview
    into = {i: mode if DS.RANK[have[i]["mode"]] < DS.RANK[mode] else have[i]["mode"] for i in ids}
    if any(into[i] == have[i]["mode"] and have[i]["preview"] for i in ids):
        raise HTTPException(400, "Umwandeln geht nur in eine kleinere Stufe")
    _dngfix.update(running=True, stop=False, done=0, total=len(ids), mode=mode, before=0, after=0, converted=0, failed=[], warnings=[])

    async def run():
        j = _dngfix
        try:
            for i in ids:
                if j["stop"]:
                    break
                try:
                    r = await _repack_dng(i, into[i])
                    j["before"] += r["before"]
                    j["after"] += r["size"]
                    j["converted"] += 1
                    j["warnings"] += [f"{have[i]['name']}: {w}" for w in r["warnings"]]
                    dng_scan.replaced(i, {**{k: r[k] for k in ("id", "size", "mode")}, "preview": True})
                except Exception as e:
                    log.warning("DNG %s: %s", i, getattr(e, "detail", None) or repr(e))
                    j["failed"].append({"id": i, "name": have[i]["name"], "error": str(getattr(e, "detail", None) or e)[:300]})
                j["done"] += 1
        finally:
            j["running"] = False

    asyncio.create_task(run())
    return await dngsize_state()


# ------------------------------------------------------------------ cleanup
cleanup = Cleanup(lambda: immich, DATA)


@app.get("/api/cleanup")
async def cleanup_list(refresh: bool = False):
    if refresh or cleanup.result is None:
        return await cleanup.scan()
    return cleanup.result


@app.post("/api/cleanup/trash")
async def cleanup_trash(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    if not ids:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    try:
        res = await cleanup.trash(ids)
    except ValueError as e:
        raise HTTPException(400, str(e))
    for oid in res["trashed"]:
        _draft_path(oid).unlink(missing_ok=True)
        _mem.pop(oid, None)
    _stacks_changed()
    return res


# ------------------------------------------------------------------ delete originals (selection)
async def _original_check(sel_id: str) -> dict:
    """A selected photo (an original or one of its saved versions) -> its
    original, and whether that may go: only when at least one saved Darkroom
    version exists in Immich (not trashed) whose metadata points back at it."""
    a = await immich.asset(sel_id)
    meta = await immich.get_metadata(sel_id, META_KEY) or {}
    oid = sel_id
    if meta.get("sourceId"):  # a saved version was selected: its original
        oid = meta["sourceId"]
        try:
            a = await immich.asset(oid)
        except ImmichError:
            return {"sel": sel_id, "ok": False, "reason": "Original nicht mehr vorhanden"}
        meta = await immich.get_metadata(oid, META_KEY) or {}
    out = {"sel": sel_id, "id": oid, "name": a.get("originalFileName"), "video": a.get("type") == "VIDEO",
           "size": (a.get("exifInfo") or {}).get("fileSizeInByte"), "raw": FR.is_raw(a), "ok": False}
    if a.get("isTrashed"):
        return out | {"reason": "Original liegt schon im Papierkorb"}
    if a.get("libraryId"):
        return out | {"reason": "Externe Bibliothek – Löschen gibt keinen Speicher frei"}
    versions = []
    for v in _versions(meta):
        try:
            e = await immich.asset(v["editId"])
            em = await immich.get_metadata(v["editId"], META_KEY) or {}
        except ImmichError:
            continue
        if not e.get("isTrashed") and em.get("sourceId") == oid:
            versions.append(v["editId"])
    if not versions:
        return out | {"reason": "Keine gespeicherte Version vorhanden"}
    return out | {"ok": True, "versions": len(versions)}


async def _originals_check(ids: list[str]) -> list[dict]:
    async def one(i):
        try:
            return await _original_check(i)
        except Exception as e:
            log.warning("original check %s: %s", i, e)
            return {"sel": i, "ok": False, "reason": "Prüfung fehlgeschlagen"}

    sem = asyncio.Semaphore(8)

    async def lim(i):
        async with sem:
            return await one(i)

    res = await asyncio.gather(*(lim(i) for i in ids))
    seen, out = set(), []
    for r in res:  # an original and its version selected: once
        key = r.get("id") or r["sel"]
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


def _ids_body(body: dict) -> list[str]:
    ids = body.get("ids")
    if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
        raise HTTPException(400, "Keine Fotos ausgewählt")
    ids = list(dict.fromkeys(ids))[:5000]
    for i in ids:
        _draft_path(i)  # checks the id
    return ids


@app.post("/api/originals/check")
async def originals_check(body: dict = Body(...)):
    """What 'Originale löschen' would do with the selection (nothing is changed)."""
    items = await _originals_check(_ids_body(body))
    return {"ok": [i for i in items if i["ok"]], "skipped": [i for i in items if not i["ok"]]}


@app.post("/api/originals/trash")
async def originals_trash(body: dict = Body(...)):
    """Move originals to the Immich trash - each one checked again right before."""
    items = await _originals_check(_ids_body(body))
    ok = [i for i in items if i["ok"]]
    ids = [i["id"] for i in ok]
    for k in range(0, len(ids), 200):
        await immich.trash(ids[k:k + 200])
    for oid in ids:
        _draft_path(oid).unlink(missing_ok=True)
        _mem.pop(oid, None)
        _edited_cache["ids"].discard(oid)
    if ids and cleanup.result:
        gone = set(ids)
        cleanup.result["items"] = [it for it in cleanup.result["items"] if it["original"]["id"] not in gone]
    _stacks_changed()
    log.info("originals to trash: %d, skipped %d", len(ids), len(items) - len(ok))
    return {"trashed": ids, "bytes": sum(i.get("size") or 0 for i in ok), "skipped": [i for i in items if not i["ok"]]}


# ------------------------------------------------------------------ import originals into stacks
importer = IM.Importer(lambda: immich, DATA, Path(os.environ.get("IMPORT_DIR", "/import")))
_DERIVED = re.compile(r"(_edit\d*|-HDR|-Pano|-Enhanced-NR)$", re.I)


def _is_derived(a: dict) -> bool:
    """Darkroom's own results (versions, HDR, panorama, denoise): no partners for originals"""
    return bool(_DERIVED.search((a.get("originalFileName") or "").rsplit(".", 1)[0]))


class _Presets:
    """Originals with start settings from an XMP / AAE sidecar (for the badge in
    the library; the settings themselves are in the Immich metadata):
    asset id -> "XMP" | "AAE" | "XMP+AAE"."""

    def __init__(self, path: Path, old: Path | None = None):
        self.path = path
        self.ids: dict[str, str] = {}
        try:
            d = json.loads(path.read_text())
            self.ids = {str(k): str(v) for k, v in d.items()} if isinstance(d, dict) else {str(i): "XMP" for i in d}
        except Exception:
            pass
        # before 2026-12 the ids went into presets.json - the file of the editor's presets:
        # move them out again, the presets (objects) stay
        try:
            if old and old.exists():
                d = json.loads(old.read_text())
                if isinstance(d, list) and any(isinstance(x, str) for x in d):
                    self.ids |= {x: self.ids.get(x, "XMP") for x in d if isinstance(x, str)}
                    self._save()
                    old.write_text(json.dumps([x for x in d if not isinstance(x, str)]))
        except Exception as e:
            log.warning("presets: %s", e)

    def _save(self):
        self.path.write_text(json.dumps(self.ids, sort_keys=True))

    def add(self, i: str, label: str = "XMP"):
        self.ids[i] = label
        self._save()

    def discard(self, i: str):
        if i in self.ids:
            self.ids.pop(i)
            self._save()


presets = _Presets(DATA / "start_presets.json", DATA / "presets.json")


def _orient_kelvin(path: Path) -> tuple[int, float | None]:
    """EXIF orientation and the camera's as-shot colour temperature"""
    r = subprocess.run(["exiftool", "-n", "-j", "-Orientation", "-ColorTempAsShot", "--", str(path)], capture_output=True, timeout=60)
    try:
        row = json.loads(r.stdout)[0]
    except Exception:
        row = {}
    o = row.get("Orientation")
    k = row.get("ColorTempAsShot")
    return (int(o) if isinstance(o, (int, float)) and int(o) in (1, 3, 6, 8) else 1), (float(k) if isinstance(k, (int, float)) else None)


def _as_shot_kelvin(path: Path) -> float | None:
    r = subprocess.run(["exiftool", "-n", "-s3", "-ColorTempAsShot", "--", str(path)], capture_output=True, timeout=60)
    try:
        return float(r.stdout.split()[0])
    except (ValueError, IndexError):
        return None


async def _sidecar_value(rel: str, path: Path, value: dict, xmp_meta: bool, xmp_develop: bool) -> tuple[dict, bytes | None, dict]:
    """What the XMP / AAE next to a file of the import folder brings: the Darkroom
    metadata value with start settings, the XMP to send along, its metadata."""
    cached = importer.exif.get(rel) or {}
    xp = importer.resolve(cached["xmp"]["file"]) if cached.get("xmp") else None
    ap = importer.resolve(cached["aae"]["file"]) if cached.get("aae") else None
    return await _side_value(path, xp, ap, cached.get("orient") or 1, value, xmp_meta, xmp_develop)


async def _side_value(path: Path, xp: Path | None, ap: Path | None, orient: int, value: dict, xmp_meta: bool,
                      xmp_develop: bool) -> tuple[dict, bytes | None, dict]:
    """the same for given sidecar files (xp: XMP, ap: AAE) of the photo at path"""
    tags, sidecar, xm = {}, None, {}
    if xp and (xmp_meta or xmp_develop):
        tags = (await run_in_threadpool(XI.read_tags, [xp])).get(str(xp)) or {}
        if xmp_meta:
            sidecar = xp.read_bytes()
            xm = XI.meta(tags)
        if xmp_develop and tags:
            wb_custom = str(tags.get("WhiteBalance") or "As Shot") != "As Shot"
            kelvin = await run_in_threadpool(_as_shot_kelvin, path) if wb_custom else None
            rec, notes = XI.to_recipe(tags, orient, kelvin)
            masks, mnotes = await run_in_threadpool(XI.mask_corrections, xp.read_bytes())
            if masks:
                rec["masks"] = masks
            notes += mnotes
            if notes:
                value |= {"presetRecipe": rec, "presetNotes": notes, "presetFrom": xp.name, "presetKind": "XMP"}
    if ap and xmp_develop:
        # edits from Apple Photos: over what an XMP brought (they are the later edit)
        kelvin = await run_in_threadpool(_as_shot_kelvin, path)
        rec, notes = AAE.to_recipe(await run_in_threadpool(AAE.read, ap), orient, kelvin)
        if rec:
            base = value.get("presetRecipe") or {}
            merged = {**base, **rec}
            for k in ("geometry", "sharpen", "nr"):
                if isinstance(base.get(k), dict) and isinstance(rec.get(k), dict):
                    merged[k] = {**base[k], **rec[k]}
            value |= {"presetRecipe": merged,
                      "presetNotes": (value.get("presetNotes") or []) + notes,
                      "presetFrom": " + ".join(filter(None, [value.get("presetFrom"), ap.name])),
                      "presetKind": "XMP+AAE" if value.get("presetKind") else "AAE"}
    return value, sidecar, xm


async def _xmp_meta_to(xm: dict, ids: list[str], step):
    """rating / description / keywords of an XMP onto photos"""
    upd = {k: xm[k] for k in ("rating", "description") if k in xm}
    for i in ids if upd else []:
        await step("Bewertung/Beschreibung", immich.update_asset(i, upd))
    if xm.get("keywords"):
        made = await step("Stichwörter (XMP)", immich.tags_upsert([n for n in (_clean_tag(k) for k in xm["keywords"]) if n]))
        if made:
            await step("Stichwörter zuweisen", immich.tags_assign([t["id"] for t in made], ids))


async def _import_single(rel: str, xmp_meta: bool = True, xmp_develop: bool = True, partner: str | None = None) -> dict:
    """Upload a file of the import folder as a photo of its own (no partner in
    Immich).  With partner: a RAW below the JPEG of the same name uploaded just
    before (RAW + JPEG in a stack, the JPEG on top)."""
    path = importer.resolve(rel)
    name = path.name
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    st_ = path.stat()
    when = datetime.fromtimestamp(st_.st_mtime, timezone.utc).isoformat().replace("+00:00", "Z")  # Immich takes the EXIF date
    value = {"importedAt": now, "importedFrom": rel} | ({"importedFor": partner} if partner else {})
    value, sidecar, xm = await _sidecar_value(rel, path, value, xmp_meta, xmp_develop)
    try:
        up = await immich.upload(path, name, IM.mime_of(name), file_created_at=when, file_modified_at=when,
                                 metadata=[{"key": META_KEY, "value": value}], sidecar=sidecar)
    except ImmichError as e:
        raise HTTPException(422, f"Immich: {e}")
    new_id = up["id"]
    dup = up.get("status") == "duplicate"
    if dup and not await _alive(new_id):
        raise HTTPException(409, "Die Datei liegt schon in Immich – im Papierkorb")
    if dup and "presetRecipe" in value:
        old = await immich.get_metadata(new_id, META_KEY) or {}
        if not _versions(old):
            await immich.put_metadata(new_id, META_KEY, {**old, **value})
    if "presetRecipe" in value:
        presets.add(new_id, value.get("presetKind") or "XMP")
    warnings = []

    async def step(what, coro):
        try:
            return await coro
        except Exception as e:
            log.warning("import %s: %s failed: %s", rel, what, e)
            warnings.append(f"{what}: {e}")

    if xm:
        await _xmp_meta_to(xm, [new_id], step)
    if E.is_raw_name(name):
        KINDS.put(new_id, "raw")
    top = new_id
    if partner and partner != new_id:
        await step("Stapel", _stack([partner, new_id]))
        if not warnings:
            top = partner
            _stacks_changed()
    log.info("imported %s -> %s (own photo%s)", rel, new_id, ", below " + partner if partner else "")
    return {"file": rel, "id": new_id, "target": None, "top": top, "single": True, "duplicate": dup, "warnings": warnings,
            "preset": value.get("presetKind") or False, "xmpMeta": bool(xm)}


async def _import_one(rel: str, target_id: str, xmp_meta: bool = True, xmp_develop: bool = True) -> dict:
    """Upload a file of the import folder into the stack of an Immich photo.
    The photo stays on top of the stack; the original gets its albums,
    favourite, tags and visibility.  An XMP sidecar next to the file: uploaded
    with it (Immich reads it), rating / description / keywords also on the
    photo on top, develop settings as the original's start settings."""
    path = importer.resolve(rel)
    async with _export_locks.setdefault(target_id, asyncio.Lock()):
        a = await immich.asset(target_id)
        if a.get("isTrashed"):
            raise HTTPException(409, "Das Foto in Immich liegt im Papierkorb")
        name = path.name
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        value = {"importedFor": target_id, "importedAt": now}
        value, sidecar, xm = await _sidecar_value(rel, path, value, xmp_meta, xmp_develop)
        up = await immich.upload(path, name, IM.mime_of(name), file_created_at=a.get("fileCreatedAt") or now,
                                 file_modified_at=a.get("fileModifiedAt") or now,
                                 metadata=[{"key": META_KEY, "value": value}], sidecar=sidecar)
        new_id = up["id"]
        if new_id == target_id:
            raise HTTPException(409, "Das ist dieselbe Datei wie das Foto in Immich")
        if up.get("status") == "duplicate":
            dup = await immich.asset(new_id)
            if dup.get("isTrashed"):
                raise HTTPException(409, "Die Datei liegt schon in Immich – im Papierkorb")
            if "presetRecipe" in value:  # the file was there already: add the start settings
                old = await immich.get_metadata(new_id, META_KEY) or {}
                if not _versions(old):
                    await immich.put_metadata(new_id, META_KEY, {**old, **value})
        if "presetRecipe" in value:
            presets.add(new_id, value.get("presetKind") or "XMP")
        warnings = []

        async def step(what, coro):
            try:
                return await coro
            except Exception as e:
                log.warning("import %s: %s failed: %s", rel, what, e)
                warnings.append(f"{what}: {e}")

        await step("Alben/Favorit", immich.copy_asset(target_id, new_id))
        if tids := [t["id"] for t in a.get("tags") or []]:
            await step("Stichwörter", immich.tags_assign(tids, [new_id]))
        if a.get("visibility") and a["visibility"] != "timeline":
            await step("Sichtbarkeit", immich.update_asset(new_id, {"visibility": a["visibility"]}))
        # the stack: the photo shown in Immich stays on top
        ids = [target_id, new_id]
        stack = a.get("stack")
        if stack and stack.get("id"):
            st = await step("Stapel lesen", immich.stack(stack["id"]))
            if st:
                members = [m["id"] for m in st.get("assets", []) if not m.get("isTrashed")]
                primary = st.get("primaryAssetId") or target_id
                ids = [primary] + [i for i in members if i != primary] + [new_id]
                ids = list(dict.fromkeys(ids))
                await step("Stapel aufheben", immich.delete_stack(stack["id"]))
        await step("Stapel", _stack(ids))
        _stacks_changed()
        # XMP metadata: on the original and on the photo on top (without overwriting what it has)
        if xm:
            tx = a.get("exifInfo") or {}
            upd = {k: xm[k] for k in ("rating", "description") if k in xm}
            if upd:
                await step("Bewertung/Beschreibung", immich.update_asset(new_id, upd))
                top = {k: v for k, v in upd.items() if not tx.get(k)}
                if top:
                    await step("Bewertung/Beschreibung (Foto)", immich.update_asset(target_id, top))
            if xm.get("keywords"):
                await _xmp_meta_to({"keywords": xm["keywords"]}, [new_id, target_id], step)
        if E.is_raw_name(name):
            KINDS.put(new_id, "raw")
        log.info("imported %s -> %s (stack of %s)", rel, new_id, target_id)
        return {"file": rel, "id": new_id, "target": target_id, "top": ids[0], "duplicate": up.get("status") == "duplicate", "warnings": warnings,
                "preset": value.get("presetKind") or False, "xmpMeta": bool(xm)}


async def _album_for(name: str, ids: list[str]) -> dict:
    """Put photos into the album with this name (created if there is none)."""
    key = name.strip().casefold()
    found = next((a for a in await immich.albums() if (a.get("albumName") or "").strip().casefold() == key), None)
    if found:
        for k in range(0, len(ids), 500):
            await immich.album_add(found["id"], ids[k:k + 500])
        return {"name": found.get("albumName"), "id": found["id"], "created": False, "added": len(ids)}
    al = await immich.album_create(name.strip(), ids[:500])
    for k in range(500, len(ids), 500):
        await immich.album_add(al["id"], ids[k:k + 500])
    return {"name": name.strip(), "id": al["id"], "created": True, "added": len(ids)}


async def _import_many(pairs: list[tuple[str, str]], album: str | None = None, xmp_meta: bool = True, xmp_develop: bool = True,
                       per_file: dict[str, str] | None = None):
    j = importer.apply_state
    try:
        # own photos: per folder and name, the JPEG/HEIC first - a RAW of the same name goes below it
        def key(rel):
            d, _, n = rel.rpartition("/")
            return d, n.rsplit(".", 1)[0].casefold()
        pairs = sorted(pairs, key=lambda p: (p[1] is not None, *key(p[0]), E.is_raw_name(p[0]))) if any(t is None for _, t in pairs) else pairs
        lead: dict[tuple, str] = {}
        for rel, tid in pairs:
            try:
                if tid is None:
                    k = key(rel)
                    partner = lead.get(k) if E.is_raw_name(rel) else None
                    r = await _import_single(rel, xmp_meta, xmp_develop, partner)
                    if not E.is_raw_name(rel):
                        lead.setdefault(k, r["id"])
                    j["ok"].append(r)
                else:
                    j["ok"].append(await _import_one(rel, tid, xmp_meta, xmp_develop))
                importer.drop([rel])
            except Exception as e:
                msg = getattr(e, "detail", None) or str(e)
                log.warning("import %s: %s", rel, msg)
                j["failed"].append({"file": rel, "error": str(msg)[:300]})
            j["done"] += 1
        # the photos on top of the stacks into the album (Immich shows every stack member there)
        ids = list(dict.fromkeys(x.get("top") or x["target"] for x in j["ok"]))  # own photos: the top of RAW + JPEG
        if album and ids:
            try:
                j["album"] = await _album_for(album, ids)
            except Exception as e:
                log.warning("import album %s: %s", album, e)
                j["album"] = {"name": album, "error": str(getattr(e, "detail", e))[:300]}
        # one album per folder (names chosen in the dialog; the same name twice is one album)
        groups: dict[str, list[str]] = {}
        for x in j["ok"]:
            if n := (per_file or {}).get(x["file"]):
                groups.setdefault(n.strip().casefold(), [n.strip()]).append(x.get("top") or x["target"])
        for name, *gids in groups.values():
            try:
                j["albums"].append(await _album_for(name, list(dict.fromkeys(gids))))
            except Exception as e:
                log.warning("import album %s: %s", name, e)
                j["albums"].append({"name": name, "error": str(getattr(e, "detail", e))[:300]})
    finally:
        j["running"] = False


def _import_view():
    return {"scan": importer.state, "apply": importer.apply_state, "available": importer.available(), "dir": str(importer.dir)}


@app.get("/api/import")
async def import_state():
    return _import_view()


@app.post("/api/import/scan")
async def import_scan(body: dict | None = Body(None)):
    """Scan the import folder, or one of its subfolders (body.path)."""
    if not importer.available():
        raise HTTPException(400, f"Import-Ordner {importer.dir} nicht gefunden – in Unraid den Pfad /import einbinden")
    rel = (body or {}).get("path") or ""
    if not isinstance(rel, str):
        raise HTTPException(400, "Ungültiger Ordner")
    try:
        importer.start(run_in_threadpool, _is_derived, KINDS.fake, rel)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return _import_view()


@app.get("/api/import/dirs")
async def import_dirs(path: str = ""):
    """Folder picker: the subfolders of a folder inside the import folder."""
    if not importer.available():
        raise HTTPException(400, f"Import-Ordner {importer.dir} nicht gefunden")
    try:
        return await run_in_threadpool(importer.list_dirs, path)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/import/apply")
async def import_apply(body: dict = Body(...)):
    pairs = body.get("items")
    if not isinstance(pairs, list) or not pairs:
        raise HTTPException(400, "Nichts ausgewählt")
    if importer.apply_state["running"]:
        raise HTTPException(409, "Das Zuordnen läuft schon")
    known = {it["file"]: it for it in importer.state.get("items") or []}
    todo, per_file = [], {}
    for p in pairs:
        f, t = (p or {}).get("file"), (p or {}).get("target")
        it = known.get(f)
        if (p or {}).get("single"):  # as a photo of its own: only unsure ones and those without a partner
            if not it or it["status"] not in ("unsure", "none"):
                raise HTTPException(400, f"Nicht einzeln hochladbar: {f}")
            todo.append((f, None))
        # only pairs the scan proposed
        elif not it or not it.get("target") or it["target"]["id"] != t or it["status"] not in ("sure", "unsure"):
            raise HTTPException(400, f"Unbekannte Zuordnung: {f}")
        else:
            todo.append((f, t))
        fa = p.get("album")
        if fa is not None and (not isinstance(fa, str) or len(fa.strip()) > 200):
            raise HTTPException(400, "Ungültiger Albumname")
        if fa and fa.strip():
            per_file[f] = fa.strip()
    album = body.get("album")
    if album is not None and (not isinstance(album, str) or len(album.strip()) > 200):
        raise HTTPException(400, "Ungültiger Albumname")
    album = (album or "").strip() or None
    importer.apply_state.update(running=True, done=0, total=len(todo), ok=[], failed=[], album=None, albums=[])
    asyncio.create_task(_import_many(todo, album, body.get("xmpMeta") is not False, body.get("xmpDevelop") is not False, per_file))
    return _import_view()


# start settings from XMP / AAE read again (e.g. after a fix in the translation)
_refresh = {"running": False, "done": 0, "total": 0, "result": None}


async def _refresh_presets():
    st = _refresh
    res = {"changed": [], "same": 0, "versions": 0, "missing": 0, "failed": 0}
    try:
        # the import folder's files with a sidecar, by name and size (as Immich has them)
        by = {}
        for rel, ex in importer.exif.items():
            if ex.get("xmp") or ex.get("aae"):
                by.setdefault((rel.rsplit("/", 1)[-1].lower(), ex.get("size")), rel)
        ids = list(presets.ids)
        st["total"] = len(ids)
        sem = asyncio.Semaphore(4)

        async def one(aid):
            async with sem:
                try:
                    a = await immich.asset(aid)
                    if a.get("isTrashed"):
                        return
                    meta = await immich.get_metadata(aid, META_KEY) or {}
                    if _versions(meta):
                        res["versions"] += 1  # a saved version: start settings no longer used
                        return
                    size = (a.get("exifInfo") or {}).get("fileSizeInByte")
                    rel = by.get(((a.get("originalFileName") or "").lower(), size))
                    if not rel:
                        res["missing"] += 1
                        return
                    path = importer.resolve(rel)
                    value, _, _ = await _sidecar_value(rel, path, {}, False, True)
                    if not value.get("presetRecipe"):
                        res["missing"] += 1
                        return
                    keys = ("presetRecipe", "presetNotes", "presetFrom", "presetKind")
                    if all(meta.get(k) == value.get(k) for k in keys):
                        res["same"] += 1
                        return
                    old = meta.get("presetRecipe") or {}
                    diff = sorted(k for k in set(old) | set(value["presetRecipe"]) if old.get(k) != value["presetRecipe"].get(k))
                    await immich.put_metadata(aid, META_KEY, {**meta, **{k: value[k] for k in keys if k in value}})
                    presets.add(aid, value.get("presetKind") or "XMP")
                    res["changed"].append({"id": aid, "name": a.get("originalFileName"), "keys": diff})
                except Exception as e:
                    log.warning("refresh presets %s: %s", aid, e)
                    res["failed"] += 1
                finally:
                    st["done"] += 1
        await asyncio.gather(*(one(i) for i in ids))
    finally:
        st |= {"running": False, "result": res}


@app.post("/api/import/refresh-presets")
async def refresh_presets_start():
    if not _refresh["running"]:
        _refresh.update(running=True, done=0, total=0, result=None)
        asyncio.create_task(_refresh_presets())
    return _refresh


@app.get("/api/import/refresh-presets")
async def refresh_presets_state():
    return _refresh


@app.post("/api/import/choose")
async def import_choose(body: dict = Body(...)):
    """another candidate as the partner (for unsure ones with several photos of that name)"""
    try:
        it = importer.choose(str(body.get("file")), str(body.get("target")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"item": it}


@app.get("/api/import/thumb")
async def import_thumb(f: str, size: str = ""):
    try:
        data = await run_in_threadpool(importer.thumb, f, size == "large")
    except ValueError:
        raise HTTPException(404, "nicht gefunden")
    if not data:
        raise HTTPException(404, "keine Vorschau")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


# ------------------------------------------------------------------ geotagging (Dawarich)
geotag = Geotagger(lambda: immich, DATA, os.environ.get("DAWARICH_URL", ""), os.environ.get("DAWARICH_API_KEY", ""))


# ------------------------------------------------------------ import from the browser (memory card, folder)
uploads = UP.Uploads(DATA)
_upload_locks: dict[str, asyncio.Lock] = {}


async def _alive(asset_id: str) -> bool:
    try:
        return not (await immich.asset(asset_id)).get("isTrashed")
    except ImmichError:
        return False


@app.post("/api/upload/start")
async def upload_start(body: dict = Body(...)):
    """The chosen files: for each its key, how much arrived already and whether it is in Immich."""
    files = body.get("files")
    if not isinstance(files, list) or not files or len(files) > 20000:
        raise HTTPException(400, "Keine Dateien")
    pairs = []
    for f in files:
        f = f if isinstance(f, dict) else {}
        try:
            pairs.append((f, await run_in_threadpool(uploads.begin, f)))
        except (ValueError, TypeError) as e:
            pairs.append((f, {"name": str(f.get("name") or "")[:200], "skip": str(e)}))
    # uploaded before: still in Immich? (else it goes again)
    sem = asyncio.Semaphore(8)

    async def check(f, it):
        async with sem:
            if not await _alive(it["done"]["id"]):
                uploads.forget(it["key"])
                it.clear()
                it.update(await run_in_threadpool(uploads.begin, f))
    await asyncio.gather(*(check(f, it) for f, it in pairs if it.get("done")))
    out = [it for _, it in pairs]
    return {"files": out, "chunk": 8 * 1024 * 1024}


@app.put("/api/upload/{key}")
async def upload_piece(key: str, request: Request, offset: int = 0):
    data = bytearray()
    async for c in request.stream():
        data += c
        if len(data) > UP.MAX_CHUNK:
            raise HTTPException(413, "Stück zu groß")
    try:
        n = await run_in_threadpool(uploads.append, key, offset, bytes(data))
    except UP.OffsetError as e:  # a piece twice or one missing: the client goes on from here
        return JSONResponse({"error": "offset", "offset": e.have}, status_code=409)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"offset": n}


@app.post("/api/upload/{key}/finish")
async def upload_finish(key: str, body: dict | None = Body(None)):
    """The file is complete: into Immich. A RAW with its JPEG (pair: the JPEG's key) goes
    into the JPEG's stack, below it - as with "Originale zuordnen" the RAW is the original."""
    body = body or {}
    async with _upload_locks.setdefault(key, asyncio.Lock()):
        if d := uploads.done.get(key):
            return d
        try:
            path, m = await run_in_threadpool(uploads.complete, key)
        except UP.OffsetError as e:
            return JSONResponse({"error": "offset", "offset": e.have}, status_code=409)
        except ValueError as e:
            raise HTTPException(400, str(e))
        name = m["name"]
        when = datetime.fromtimestamp(m["mtime"] / 1000 if m["mtime"] else time.time(), timezone.utc).isoformat().replace("+00:00", "Z")
        partner = None
        pk = body.get("pair")
        if isinstance(pk, str) and (pd := uploads.done.get(pk)) and pd.get("id"):
            partner = pd["id"]
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        value = {"importedFor": partner, "importedAt": now} if partner else {}
        # XMP / AAE chosen with the photo: metadata and start settings (each optional)
        side_meta, side_dev = body.get("sideMeta") is not False, body.get("sideDevelop") is not False
        sidecar, xm, side_dir = None, {}, None
        xmp_txt, aae_b64 = body.get("xmp"), body.get("aae")
        if (isinstance(xmp_txt, str) and xmp_txt and (side_meta or side_dev)) or (isinstance(aae_b64, str) and aae_b64 and side_dev):
            side_dir = Path(tempfile.mkdtemp(prefix="side-", dir=DATA))
            try:
                xp = ap = None
                if isinstance(xmp_txt, str) and xmp_txt and len(xmp_txt) <= 4 << 20:
                    xp = side_dir / (Path(name).stem + ".xmp")
                    xp.write_text(xmp_txt, encoding="utf-8")
                if isinstance(aae_b64, str) and aae_b64 and side_dev and len(aae_b64) <= 6 << 20:
                    ap = side_dir / (Path(name).stem + ".AAE")
                    ap.write_bytes(base64.b64decode(aae_b64, validate=False))
                orient, _ = await run_in_threadpool(_orient_kelvin, path)
                value, sidecar, xm = await _side_value(path, xp, ap, orient, value, side_meta, side_dev)
            except Exception as e:
                log.warning("upload %s: sidecar: %s", name, e)
            finally:
                shutil.rmtree(side_dir, ignore_errors=True)
        meta = [{"key": META_KEY, "value": value}] if value else None
        try:
            up = await immich.upload(path, name, IM.mime_of(name), file_created_at=when, file_modified_at=when, metadata=meta, sidecar=sidecar)
        except ImmichError as e:  # e.g. a file type Immich does not take: no retry
            raise HTTPException(422, f"Immich: {e}")
        new_id = up["id"]
        dup = up.get("status") == "duplicate"
        info = {"id": new_id, "duplicate": dup, "top": new_id}
        if dup and not await _alive(new_id):
            info["trashed"] = True
        warnings = []
        if E.is_raw_name(name):
            KINDS.put(new_id, "raw")
        if not info.get("trashed") and "presetRecipe" in value:
            if dup:
                old = await immich.get_metadata(new_id, META_KEY) or {}
                if not _versions(old):
                    await immich.put_metadata(new_id, META_KEY, {**old, **value})
            presets.add(new_id, value.get("presetKind") or "XMP")
            info["preset"] = value.get("presetKind") or "XMP"
        if xm and not info.get("trashed"):
            async def step(what, coro):
                try:
                    return await coro
                except Exception as e:
                    log.warning("upload %s: %s failed: %s", name, what, e)
                    warnings.append(f"{what}: {e}")
            # on the photo and the JPEG it goes below (that one shows in Immich)
            await _xmp_meta_to(xm, [new_id] + ([partner] if partner and partner != new_id else []), step)
            info["xmpMeta"] = True
        if partner and partner != new_id and not info.get("trashed"):
            try:
                a = await immich.asset(partner)
                ids = [partner, new_id]
                stack = a.get("stack")
                if stack and stack.get("id"):
                    st = await immich.stack(stack["id"])
                    members = [x["id"] for x in st.get("assets", []) if not x.get("isTrashed")]
                    primary = st.get("primaryAssetId") or partner
                    ids = list(dict.fromkeys([primary, *members, new_id]))
                    if new_id in members:
                        ids = None  # stacked already
                    else:
                        await immich.delete_stack(stack["id"])
                if ids:
                    if dup:  # in Immich before: mark it as the original of the JPEG
                        old = await immich.get_metadata(new_id, META_KEY) or {}
                        if not old.get("importedFor") and not _versions(old):
                            await immich.put_metadata(new_id, META_KEY, {**old, "importedFor": partner, "importedAt": now})
                    await _stack(ids)
                    _stacks_changed()
                    info["top"] = ids[0]
                else:
                    info["top"] = (st.get("primaryAssetId") or partner)
            except Exception as e:
                log.warning("upload %s: stack with %s failed: %s", name, partner, e)
                warnings.append(f"Stapel: {e}")
        if warnings:
            info["warnings"] = warnings
        if info.get("trashed"):  # do not remember: after restoring / emptying, again
            for q in (path, path.with_suffix(".json")):
                q.unlink(missing_ok=True)
        else:
            await run_in_threadpool(uploads.finished, key, info)
        log.info("upload %s -> %s%s", name, new_id, " (duplicate)" if dup else "")
        return info


@app.post("/api/upload/album")
async def upload_album(body: dict = Body(...)):
    name = body.get("album")
    ids = [str(i) for i in body.get("ids") or [] if isinstance(i, str)]
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 200 or not ids:
        raise HTTPException(400, "Kein Album oder keine Fotos")
    for i in ids:
        _draft_path(i)  # validates the id
    return await _album_for(name, list(dict.fromkeys(ids)))


# ---------------------------------------------------------------- backup of what only Darkroom keeps
def _backup_view():
    return {"settings": backups.settings(), "backups": backups.list(), "dir": str(backups.dir)}


@app.get("/api/backup")
async def backup_state():
    return _backup_view()


@app.put("/api/backup/settings")
async def backup_settings(body: dict = Body(...)):
    try:
        backups.set_settings(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return _backup_view()


@app.post("/api/backup")
async def backup_now():
    res = await run_in_threadpool(backups.create)
    return {**_backup_view(), "made": res}


@app.get("/api/backup/export")
async def backup_export():
    """a fresh backup straight to the browser (not kept on the server)"""
    data, _ = await run_in_threadpool(backups.build)
    name = f"darkroom-backup-{datetime.now():%Y%m%d-%H%M%S}.zip"
    return Response(data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}"', **_NO_STORE})


@app.get("/api/backup/file/{name}")
async def backup_file(name: str):
    try:
        p = backups.path(name)
    except (ValueError, FileNotFoundError):
        raise HTTPException(404, "Sicherung nicht gefunden")
    return FileResponse(p, media_type="application/zip", filename=name)


@app.delete("/api/backup/file/{name}")
async def backup_delete(name: str):
    try:
        backups.delete(name)
    except (ValueError, FileNotFoundError):
        raise HTTPException(404, "Sicherung nicht gefunden")
    return _backup_view()


async def _restore(data: bytes, drafts: str):
    global _server_cfg
    try:
        await run_in_threadpool(backups.check, data)
    except ValueError as e:
        raise HTTPException(400, str(e))
    before = await run_in_threadpool(backups.create, "vor-import")  # the state before, to go back
    try:
        res = await run_in_threadpool(backups.restore, data, "replace" if drafts == "replace" else "merge")
    except ValueError as e:
        raise HTTPException(400, str(e))
    _server_cfg = None
    AC.configure(DATA)
    HP.configure(DATA)
    _evict_mem()
    _edited_cache["t"] = 0.0  # the drafts changed: list them again
    client = None
    try:
        client = json.loads((DATA / "client_settings.json").read_text()) if "client_settings.json" in res["files"] else None
    except Exception:
        pass
    return {**_backup_view(), "restored": res, "before": before["name"], "client": client}


@app.post("/api/backup/import")
async def backup_import(request: Request, drafts: str = "merge"):
    data = await request.body()
    return await _restore(data, drafts)


@app.post("/api/backup/restore/{name}")
async def backup_restore(name: str, drafts: str = "merge"):
    try:
        data = backups.path(name).read_bytes()
    except (ValueError, FileNotFoundError):
        raise HTTPException(404, "Sicherung nicht gefunden")
    return await _restore(data, drafts)


# ---------------------------------------------------------------- tool "Doppelte Fotos"
dup_scan = DU.Scan(DATA)
_dupfix: dict = {"running": False, "done": 0, "total": 0, "trashed": 0, "failed": []}


_dup_stacks: dict = {}  # as read at the start of the search


async def _dup_photos() -> list[dict]:
    global _dup_stacks
    _dup_stacks = await stack_map(force=True)
    me, out, page = await _me_id(), [], 1
    while page:
        res = (await immich.search_metadata({"type": "IMAGE", "withExif": True, "page": page, "size": 1000})).get("assets") or {}
        for a in res.get("items") or []:
            if a.get("isTrashed") or a.get("visibility") == "hidden" or _is_derived(a) or (me and a.get("ownerId") not in (None, me)):
                continue
            x, n = a.get("exifInfo") or {}, a.get("originalFileName") or ""
            out.append({"id": a["id"], "name": n, "ext": n.rsplit(".", 1)[-1].lower() if "." in n else "", "raw": FR.is_raw(a),
                        "time": a.get("localDateTime") or a.get("fileCreatedAt"), "size": x.get("fileSizeInByte"),
                        "w": a.get("width") or x.get("exifImageWidth"), "h": a.get("height") or x.get("exifImageHeight"),
                        "camera": " ".join(v for v in (x.get("make"), x.get("model")) if v) or None, "live": bool(a.get("livePhotoVideoId")),
                        "fav": bool(a.get("isFavorite")), "rating": x.get("rating"), "external": bool(a.get("libraryId")), "archived": a.get("visibility") == "archive"})
        page = page + 1 if res.get("nextPage") else None
    return out


async def _dup_preview(asset_id: str) -> bytes:
    r = await immich.stream_thumbnail(asset_id, "preview")
    try:
        if r.status_code >= 400:
            raise RuntimeError(f"Vorschau {r.status_code}")
        return await r.aread()
    finally:
        await r.aclose()


def _in_stack(n: int) -> str:
    return f"liegt in einem Stapel mit {n} {'weiteren Foto' if n == 1 else 'weiteren Fotos'}"


async def _dup_lock(asset_id: str, a: dict) -> str | None:
    """why this file must not go (None: it may; for stacks see _dup_merge)"""
    if a.get("libraryId"):
        return "liegt in einer externen Bibliothek"
    if await _live_versions(await immich.get_metadata(asset_id, META_KEY) or {}):
        return "hat gespeicherte Darkroom-Versionen"
    if _draft_path(asset_id).exists():
        return "hat ungespeicherte Änderungen (Entwurf)"
    return None


async def _dup_details(x: dict):
    """as few questions to Immich as possible: there can be thousands of files (before anything
    goes to the trash, _dup_lock looks again closely)"""
    meta, albums = await asyncio.gather(immich.get_metadata(x["id"], META_KEY), immich.albums(x["id"]))
    if (meta or {}).get("sourceId"):
        x["skip"] = True  # a version saved by Darkroom
        return
    x["albums"] = [al.get("albumName") for al in albums]
    x["stackId"], n = _dup_stacks.get(x["id"], (None, 1))
    if x["external"]:
        x["lock"] = "liegt in einer externen Bibliothek"
    elif _versions(meta or {}) and await _live_versions(meta):
        x["lock"] = "hat gespeicherte Darkroom-Versionen"
    elif _draft_path(x["id"]).exists():
        x["lock"] = "hat ungespeicherte Änderungen (Entwurf)"
    elif n > 1:
        x["lock"], x["swap"] = _in_stack(n - 1), True  # goes only if the one that stays can take its place
    if x["ext"] in ("jpg", "jpeg"):
        if x["id"] not in dup_scan.facts:
            dup_scan.facts[x["id"]] = await asyncio.to_thread(DU.file_facts, await immich.head_bytes(x["id"], DU.HEAD))
        x |= dup_scan.facts[x["id"]]


@app.get("/api/duplicates")
async def duplicates_state():
    return {"scan": dup_scan.state, "fix": _dupfix}


@app.post("/api/duplicates/scan")
async def duplicates_scan():
    if _dupfix["running"]:
        raise HTTPException(409, "Es wird gerade aufgeräumt")
    dup_scan.start(_dup_photos, _dup_preview, _dup_details)
    return await duplicates_state()


@app.post("/api/duplicates/stop")
async def duplicates_stop():
    dup_scan.state["stop"] = True
    return await duplicates_state()


@app.post("/api/duplicates/ignore")
async def duplicates_ignore(body: dict = Body(...)):
    """no duplicates: remembered, not suggested again"""
    ids = _album_ids(body.get("ids"))
    if len(ids) < 2:
        raise HTTPException(400, "Fotos fehlen")
    dup_scan.ignore(ids)
    return await duplicates_state()


async def _dup_merge(keep: str, src: str):
    """what the copy has goes to the one that stays; only then the copy goes to the trash"""
    k, s = await asyncio.gather(immich.asset(keep), immich.asset(src))
    if k.get("isTrashed"):
        raise HTTPException(409, "Das Foto, das bleiben soll, liegt im Papierkorb")
    if s.get("isTrashed"):
        return
    if why := await _dup_lock(src, s):
        raise HTTPException(409, f"„{s.get('originalFileName')}“ {why}")
    # in a stack with others: the one that stays takes its place there
    order, sid = [], (s.get("stack") or {}).get("id")
    if sid:
        st = await immich.stack(sid)
        rest = [m["id"] for m in st.get("assets") or [] if m["id"] != src and not m.get("isTrashed")]
        if rest:
            if (k.get("stack") or {}).get("id"):
                raise HTTPException(409, f"„{s.get('originalFileName')}“ {_in_stack(len(rest))}, das bleibende Foto ebenfalls")
            top = st.get("primaryAssetId")
            order = [top, keep, *(i for i in rest if i != top), src] if top in rest else [keep, *rest, src]
    await immich.copy_asset(src, keep, favorite=False)  # albums, shared links (a favourite would be switched off by one that is none)
    kx, sx = k.get("exifInfo") or {}, s.get("exifInfo") or {}
    upd = {}
    if s.get("isFavorite") and not k.get("isFavorite"):
        upd["isFavorite"] = True
    if sx.get("rating") and not kx.get("rating"):
        upd["rating"] = sx["rating"]
    if (sx.get("description") or "").strip() and not (kx.get("description") or "").strip():
        upd["description"] = sx["description"]
    if sx.get("latitude") is not None and sx.get("longitude") is not None and kx.get("latitude") is None:
        upd |= {"latitude": sx["latitude"], "longitude": sx["longitude"]}
    if k.get("visibility") == "archive" and s.get("visibility") == "timeline":
        upd["visibility"] = "timeline"  # else the photo would vanish from the timeline
    if upd:
        await immich.update_asset(keep, upd)
    tags = {t["id"] for t in s.get("tags") or []} - {t["id"] for t in k.get("tags") or []}
    if tags:
        await immich.tags_assign(sorted(tags), [keep])
    # read back: is every album there?
    want, have = ({al["id"] for al in x} for x in await asyncio.gather(immich.albums(src), immich.albums(keep)))
    if want - have:
        raise HTTPException(502, "Nicht alle Alben ließen sich übernehmen")
    sid = (k.get("stack") or {}).get("id")
    if sid and have:  # in a stack only the photo on top is in albums
        await _move_albums([keep], (await immich.stack(sid)).get("primaryAssetId"))
    if order:
        # one step for Immich: the old stack (its top photo is among them) becomes the new one; the
        # copy stays in it, so it returns there when restored from the trash
        new = await immich.create_stack(order)
        got = await immich.stack(new["id"])
        if got.get("primaryAssetId") != order[0] or not set(order) <= {m["id"] for m in got.get("assets") or []}:
            raise HTTPException(502, "Der Stapel ließ sich nicht umbauen")
        if order[0] != keep:
            await _move_albums([keep], order[0])
    await immich.trash([src])


@app.post("/api/duplicates/fix")
async def duplicates_fix(body: dict = Body(...)):
    """groups: [{keep, trash: [ids]}] - only photos found together; in the background"""
    if _dupfix["running"] or dup_scan.state["running"]:
        raise HTTPException(409, "Läuft schon")
    known = [{x["id"] for x in it["assets"]} for it in dup_scan.state["items"]]
    jobs = []
    for g in body.get("groups") or []:
        keep, trash = (_album_ids([g.get("keep")]) or [None])[0], _album_ids(g.get("trash"))
        if not keep or not trash or keep in trash or not any({keep, *trash} <= ids for ids in known):
            raise HTTPException(400, "Diese Fotos wurden nicht zusammen gefunden – bitte neu suchen")
        jobs += [(keep, i) for i in trash]
    keeps, going = {k for k, _ in jobs}, {i for _, i in jobs}
    if not jobs or keeps & going:
        raise HTTPException(400, "Ein Foto kann nicht zugleich bleiben und gelöscht werden" if jobs else "Keine Fotos gewählt")
    _dupfix.update(running=True, done=0, total=len(jobs), trashed=0, failed=[])

    async def run():
        gone = []
        try:
            for keep, src in jobs:
                try:
                    await _dup_merge(keep, src)
                    gone.append(src)
                    _dupfix["trashed"] += 1
                except HTTPException as e:
                    _dupfix["failed"].append({"id": src, "error": str(e.detail)})
                except Exception as e:
                    log.exception("duplicate %s", src)
                    _dupfix["failed"].append({"id": src, "error": str(e)[:200]})
                _dupfix["done"] += 1
        finally:
            _stacks_changed()
            dup_scan.drop(gone)
            _dupfix["running"] = False

    asyncio.create_task(run())
    return await duplicates_state()


# ---------------------------------------------------------------- tool "Nicht im Album"
gap_scan = AG.Scan(DATA)


async def _gap_photos() -> tuple[list[dict], dict[str, str]]:
    """the own timeline, one photo per stack (the one on top), oldest first"""
    smap = await stack_map(force=True)
    me, out, page = await _me_id(), [], 1
    while page:
        res = (await immich.search_metadata({"withExif": True, "page": page, "size": 1000})).get("assets") or {}
        for a in res.get("items") or []:
            x, t = a.get("exifInfo") or {}, AG.stamp(a.get("localDateTime") or a.get("fileCreatedAt"))
            if (t is None or a.get("isTrashed") or a.get("visibility") not in (None, "timeline") or x.get("rating") == -1
                    or (me and a.get("ownerId") not in (None, me)) or smap.get(a["id"], (a["id"],))[0] != a["id"]):
                continue
            out.append({"id": a["id"], "t": t, "name": a.get("originalFileName") or "", "camera": " ".join(v for v in (x.get("make"), x.get("model")) if v) or None,
                        "video": a.get("type") == "VIDEO"})
        page = page + 1 if res.get("nextPage") else None
    out.sort(key=lambda p: (p["t"], p["name"]))
    return out, {i: v[0] for i, v in smap.items()}


async def _gap_albums() -> list[dict]:
    me = await _me_id()
    return [{"id": a["id"], "name": a.get("albumName"), "look": _album_role(a, me) != "viewer" and a["assetCount"] >= AG.SMALL}
            for a in await immich.albums() if a.get("assetCount")]


async def _gap_ids(album: str) -> list[str]:
    out, page = [], 1
    while page:
        res = (await immich.search_metadata({"albumIds": [album], "page": page, "size": 1000})).get("assets") or {}
        out += [a["id"] for a in res.get("items") or []]
        page = page + 1 if res.get("nextPage") else None
    return out


@app.get("/api/gaps")
async def gaps_state():
    return {"scan": gap_scan.view()}


@app.post("/api/gaps/scan")
async def gaps_scan():
    gap_scan.start(_gap_photos, _gap_albums, _gap_ids)
    return await gaps_state()


@app.post("/api/gaps/stop")
async def gaps_stop():
    gap_scan.state["stop"] = True
    return await gaps_state()


def _gap_args(body: dict) -> tuple[str, list[str]]:
    album = (_album_ids([body.get("album")]) or [None])[0]
    if not album:
        raise HTTPException(400, "Kein Album gewählt")
    return album, _album_ids(body.get("ids"))


@app.post("/api/gaps/ignore")
async def gaps_ignore(body: dict = Body(...)):
    """left out of the album on purpose: remembered"""
    album, ids = _gap_args(body)
    if gap_scan.state["running"]:
        raise HTTPException(409, "Die Suche läuft noch")
    gap_scan.ignore(album, ids)
    return await gaps_state()


@app.post("/api/gaps/skip")
async def gaps_skip(body: dict = Body(...)):
    """{album, name, on}: hides an album (e.g. one that is only a selection) or shows it again"""
    album, _ = _gap_args(body)
    gap_scan.skip(album, str(body.get("name") or "")[:200], bool(body.get("on", True)))
    return await gaps_state()


@app.post("/api/gaps/add")
async def gaps_add(body: dict = Body(...)):
    """groups: [{album, ids}] - puts the found photos into their albums"""
    if gap_scan.state["running"]:
        raise HTTPException(409, "Die Suche läuft noch")
    groups = [_gap_args(g) for g in body.get("groups") or []]
    if not groups or any(not ids or not set(ids) <= gap_scan.known(album) for album, ids in groups):
        raise HTTPException(400, "Diese Fotos stehen nicht (mehr) in der Liste – bitte neu suchen")
    before, added, failed = list(gap_scan.state["items"]), {}, []
    for album, ids in groups:
        for k in range(0, len(ids), 500):
            part = ids[k:k + 500]
            try:
                res = await immich.album_add(album, part)
            except (ImmichError, httpx.HTTPError) as e:
                failed.append({"album": album, "count": len(part), "error": _album_error(e)})
                continue
            ok = [r["id"] for r in res if r.get("success")] if isinstance(res, list) else part
            there = [r["id"] for r in res if r.get("error") == "duplicate"] if isinstance(res, list) else []
            if n := len(part) - len(ok) - len(there):
                failed.append({"album": album, "count": n, "error": "von Immich abgelehnt"})
            added.setdefault(album, []).extend(ok)
            gap_scan.drop(album, ok + there)
    gap_scan.undo = (added, before)
    return await gaps_state() | {"added": sum(map(len, added.values())), "failed": failed}


@app.post("/api/gaps/undo")
async def gaps_undo():
    """takes out exactly what the last adding put in"""
    if not gap_scan.undo or gap_scan.state["running"]:
        raise HTTPException(409, "Nichts rückgängig zu machen")
    added, before = gap_scan.undo
    for album, ids in added.items():
        for k in range(0, len(ids), 500):
            await immich.album_remove(album, ids[k:k + 500])
    gap_scan.undo = None
    gap_scan.state["items"] = before
    gap_scan.save()
    return await gaps_state()


# ---------------------------------------------------------------- tool "Falsch gedreht"
rot_scan = RO.RotationScan(DATA)
_rotfix: dict = {"running": False, "done": 0, "total": 0, "fixed": [], "failed": []}


async def _rot_assets(album: str | None) -> list[dict]:
    out, page = [], 1
    while page:
        b = {"type": "IMAGE", "page": page, "size": 1000}
        if album:
            b["albumIds"] = [album]
        res = (await immich.search_metadata(b)).get("assets") or {}
        out += [a for a in res.get("items") or [] if not a.get("isTrashed") and not _is_derived(a)]
        page = page + 1 if res.get("nextPage") else None
    return out


@app.get("/api/rotation")
async def rotation_state():
    return {"scan": rot_scan.state, "fix": _rotfix, "ml": bool(server_cfg().get("mlUrl"))}


@app.post("/api/rotation/scan")
async def rotation_scan(body: dict = Body(default={})):
    try:
        rot_scan.start(_rot_assets, server_cfg().get("mlUrl"), immich, body.get("album") or None)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return await rotation_state()


@app.post("/api/rotation/stop")
async def rotation_stop():
    rot_scan.state["stop"] = True
    return await rotation_state()


@app.post("/api/rotation/mark")
async def rotation_mark(body: dict = Body(...)):
    rot = int(body.get("rot") or 0)
    if rot not in (0, 1, 2, 3):
        raise HTTPException(400, "rot: 0-3")
    rot_scan.mark(str(body["id"]), rot)
    return await rotation_state()


@app.post("/api/rotation/fix")
async def rotation_fix(body: dict = Body(...)):
    """turn the chosen photos for good (lossless, the original is replaced) - in the background"""
    if _rotfix["running"]:
        raise HTTPException(409, "Läuft schon")
    items = [(str(it["id"]), int(it["rot"])) for it in body.get("items") or [] if int(it.get("rot") or 0) in (1, 2, 3)]
    if not items:
        raise HTTPException(400, "Keine Fotos gewählt")
    names = {it["id"]: it for it in rot_scan.state.get("items") or []}
    _rotfix.update(running=True, done=0, total=len(items), fixed=[], failed=[])

    async def run():
        try:
            for aid, rot in items:
                try:
                    ext = (names.get(aid) or {}).get("ext")
                    if ext is None:
                        n = (await immich.asset(aid)).get("originalFileName") or ""
                        ext = n.rsplit(".", 1)[-1].lower() if "." in n else ""
                    if ext not in _LOSSLESS_EXT or not shutil.which("exiftool"):
                        raise HTTPException(400, "Nicht verlustfrei drehbar (RAW/HEIC): im Editor drehen und als Version speichern")
                    r = await replace_original(aid, {"recipe": {"geometry": {"rot": rot}}})
                    _rotfix["fixed"].append({"id": aid, "newId": r.get("id") if isinstance(r, dict) else None})
                    rot_scan.drop([aid])
                except HTTPException as e:
                    _rotfix["failed"].append({"id": aid, "error": str(e.detail)})
                except Exception as e:
                    log.exception("rotation fix %s", aid)
                    _rotfix["failed"].append({"id": aid, "error": str(e)[:200]})
                _rotfix["done"] += 1
        finally:
            _rotfix["running"] = False

    asyncio.create_task(run())
    return await rotation_state()


@app.get("/api/shared-settings")
async def shared_settings_get():
    """settings for every device (editing, effects, saving) - the browser keeps the rest"""
    try:
        return json.loads((DATA / "shared_settings.json").read_text())
    except Exception:
        return {}


@app.put("/api/shared-settings")
async def shared_settings_put(body: dict = Body(...)):
    raw = json.dumps(body)
    if len(raw) > 64 << 10:
        raise HTTPException(413, "zu groß")
    p = DATA / "shared_settings.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(raw)
    tmp.replace(p)
    return {"ok": True}


@app.put("/api/client-settings")
async def client_settings(body: dict = Body(...)):
    """the browser's settings, kept so that backups have them too"""
    raw = json.dumps(body)
    if len(raw) > 256 << 10:
        raise HTTPException(413, "zu groß")
    p = DATA / "client_settings.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(raw)
    tmp.replace(p)
    return {"ok": True}


@app.get("/api/geotag")
async def geotag_info(check: bool = False):
    info = geotag.info()
    if check and geotag.dawarich:
        try:
            info["dawarich"] = await geotag.dawarich.health()
        except DawarichError as e:
            info["dawarich"] = {"ok": False, "error": str(e)}
    return info


@app.put("/api/geotag/settings")
async def geotag_settings(body: dict = Body(...)):
    try:
        geotag.update_settings(body)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))
    return geotag.info()


@app.post("/api/geotag/scan")
async def geotag_scan(body: dict = Body(...)):
    try:
        return await geotag.scan(body.get("start") or None, body.get("end") or None)
    except DawarichError as e:
        raise HTTPException(502, str(e))


@app.post("/api/geotag/apply")
async def geotag_apply(body: dict = Body(...)):
    items = body.get("items") or []
    if not items:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    return await geotag.apply(items)


@app.get("/api/geotag/suggest/{asset_id}")
async def geotag_suggest(asset_id: str):
    """Where was I when this photo was taken? (develop view)"""
    if not geotag.dawarich:
        raise HTTPException(400, "Dawarich ist nicht eingerichtet")
    a = await immich.asset(asset_id)
    try:
        return await geotag.suggest(a)
    except DawarichError as e:
        raise HTTPException(502, str(e))


@app.put("/api/geotag/asset/{asset_id}")
async def geotag_set(asset_id: str, body: dict = Body(...)):
    """Set the location of a photo and of its saved versions."""
    try:
        lat, lon = float(body["lat"]), float(body["lon"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "lat/lon fehlen")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise HTTPException(400, "ungültige Koordinaten")
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    ids = [asset_id] + [v["editId"] for v in await _live_versions(meta)] if meta else [asset_id]
    res = await geotag.apply([{"id": i, "lat": lat, "lon": lon} for i in ids])
    if asset_id not in res["tagged"]:
        raise HTTPException(502, res["failed"][0]["error"] if res["failed"] else "fehlgeschlagen")
    return {"ok": True, "tagged": res["tagged"], "lat": lat, "lon": lon}


@app.post("/api/geotag/run")
async def geotag_run():
    if not geotag.dawarich:
        raise HTTPException(400, "Dawarich ist nicht eingerichtet")
    res = await geotag.run_auto(force=True)
    if res is None:
        raise HTTPException(409, "Läuft bereits")
    return {**geotag.info(), "result": res}


# ------------------------------------------------------------------ static
_NO_STORE = {"Cache-Control": "no-cache, no-store, must-revalidate"}


@app.get("/")
async def index():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    html = html.replace("{{VERSION}}", APP_VERSION)
    return Response(html, media_type="text/html; charset=utf-8", headers=_NO_STORE)


@app.get("/favicon.ico")
async def favicon():
    return FileResponse(STATIC / "icons" / "icon-192.png", media_type="image/png")


@app.get("/version.json")
async def version():
    return JSONResponse({"version": APP_VERSION}, headers=_NO_STORE)


@app.get("/sw.js")
async def service_worker():
    js = (STATIC / "sw.js").read_text(encoding="utf-8").replace("{{VERSION}}", APP_VERSION)
    return Response(js, media_type="text/javascript", headers={**_NO_STORE, "Service-Worker-Allowed": "/"})


@app.get("/manifest.webmanifest")
async def manifest():
    return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")
