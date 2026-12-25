"""Minimal Immich v3.4 API mock for end-to-end tests (not a full server).

Usage: MOCK_DIR=/path/with/images uvicorn tests.mock_immich:app --port 2283
"""
import hashlib, io, json, os, uuid, base64
from datetime import datetime, timezone
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException, Form, UploadFile, File
from fastapi.responses import Response, JSONResponse

app = FastAPI()
KEY = os.environ.get("MOCK_KEY", "test-key")
ASSETS, ALBUMS, STACKS, META, TAGS = {}, {}, {}, {}, {}
SIDECARS = {}  # asset id -> size of the XMP sent with the upload
LOG = []

def now(): return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

CAMS = {"jpg": {"make": "Google", "model": "Pixel 10 Pro"},
        "cr2": {"make": "Canon", "model": "EOS 5D", "lensModel": "EF24-105mm f/4L IS USM", "focalLength": 24, "fNumber": 4},
        "nef": {"make": "Nikon", "model": "Z 6", "lensModel": "NIKKOR Z 24-70mm f/4 S", "focalLength": 35, "fNumber": 5.6}}

VIDEO_EXT = (".mp4", ".mov", ".m4v", ".webm")

def add_asset(name, data, created="2023-05-01T10:00:00.000Z", fav=False, hidden=False, live=None):
    aid = str(uuid.uuid4())
    video = name.lower().endswith(VIDEO_EXT)
    ASSETS[aid] = {"id": aid, "originalFileName": name, "data": data, "type": "VIDEO" if video else "IMAGE",
        "duration": _duration(data) if video else "0:00:00.00000", "livePhotoVideoId": live,
        "visibility": "hidden" if hidden else "timeline",
        "checksum": base64.b64encode(hashlib.sha1(data).digest()).decode(), "fileCreatedAt": created,
        "fileModifiedAt": created, "localDateTime": created, "isFavorite": fav, "isTrashed": False,
        "stackId": None, "albums": set(), "tags": set(), "createdAt": now(),
        "exifInfo": {**CAMS.get(name.rsplit(".", 1)[-1].lower(), {"make": "Test", "model": "Cam"}), "description": "", "fileSizeInByte": len(data), "rating": None,
                     "city": None, "country": None,
                     "dateTimeOriginal": created, "latitude": None, "longitude": None,
                     # like Immich: phones write a time zone, many cameras do not
                     "timeZone": "Europe/Berlin" if name.lower().endswith(".jpg") else None}}
    return aid

def _ffprobe(data, entries):
    import subprocess, tempfile
    with tempfile.NamedTemporaryFile(suffix=".mp4") as f:
        f.write(data); f.flush()
        r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", entries, "-of", "json", f.name], capture_output=True)
    return json.loads(r.stdout or b"{}")

def _duration(data):
    """like Immich: H:MM:SS.ffffff"""
    sec = float(_ffprobe(data, "format=duration").get("format", {}).get("duration") or 0)
    return f"{int(sec // 3600)}:{int(sec % 3600 // 60):02d}:{sec % 60:09.6f}"

def _video_frame(data, long_edge):
    import subprocess, tempfile
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "v.mp4"; src.write_bytes(data)
        out = Path(d) / "f.jpg"
        subprocess.run(["ffmpeg", "-v", "error", "-ss", "0.5", "-i", str(src), "-frames:v", "1",
                        "-vf", f"scale='if(gt(iw,ih),{long_edge},-2)':'if(gt(iw,ih),-2,{long_edge})'", str(out)], check=True)
        return out.read_bytes()

def make_videos(d: Path):
    """MOCK_VIDEOS=1: a short clip with sound and a live photo (still + hidden motion part)"""
    import subprocess
    d.mkdir(parents=True, exist_ok=True)
    clip, motion, still = d / "CLIP_0004.mp4", d / "LIVE_0005.mov", d / "LIVE_0005.jpg"
    if not clip.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=4",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-shortest", "-movflags", "+faststart", str(clip)], check=True)
    if not motion.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=360x480:rate=25:duration=1.5",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(motion)], check=True)
    if not still.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "0.7", "-i", str(motion), "-frames:v", "1", "-q:v", "2", str(still)], check=True)
    mid = add_asset(motion.name, motion.read_bytes(), created="2023-05-05T10:00:00.000Z", hidden=True)
    add_asset(still.name, still.read_bytes(), created="2023-05-05T10:00:00.000Z", live=mid)
    add_asset(clip.name, clip.read_bytes(), created="2023-05-04T10:00:00.000Z")

@app.middleware("http")
async def auth(request: Request, call_next):
    if request.headers.get("x-api-key") != KEY:
        return JSONResponse({"message": "Invalid API key"}, status_code=401)
    LOG.append(f"{request.method} {request.url.path}")
    return await call_next(request)

def dto(a, with_stack=True):
    # like Immich: search results carry no stack information
    st = STACKS.get(a["stackId"]) if a["stackId"] and with_stack else None
    return {k: v for k, v in a.items() if k not in ("data", "albums", "stackId", "tags", "dims")} | {
        "tags": [tag_dto(TAGS[t]) for t in sorted(a["tags"])],
        "originalMimeType": "video/mp4" if a["type"] == "VIDEO" else "image/jpeg", "width": _dims(a)[0], "height": _dims(a)[1], "ownerId": "u1", "thumbhash": None,
        "stack": {"id": st["id"], "primaryAssetId": st["primaryAssetId"], "assetCount": len(st["assets"])} if st else None}

def _dims(a):
    """like Immich: the photo's pixel size"""
    if "dims" not in a:
        w = h = 100
        try:
            if a["type"] == "VIDEO":
                st = (_ffprobe(a["data"], "stream=width,height").get("streams") or [{}])[0]
                w, h = st.get("width", 100), st.get("height", 100)
            elif a["originalFileName"].lower().endswith((".jpg", ".jpeg", ".png")) or a["data"][:3] == b"\xff\xd8\xff":
                from PIL import Image
                w, h = Image.open(io.BytesIO(a["data"])).size
            else:
                import rawpy
                with rawpy.imread(io.BytesIO(a["data"])) as r:
                    w, h = r.sizes.width, r.sizes.height
        except Exception:
            pass
        a["dims"] = (w, h)
    return a["dims"]

def make_bulk(n, d):
    """MOCK_BULK=n: n more small photos for paging, every 10th a RAW (the CR2 in
    MOCK_DIR), older than the normal test photos"""
    raw = next((f.read_bytes() for f in sorted(d.iterdir()) if f.suffix.lower() == ".cr2"), None)
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (64, 48), (90, 120, 150)).save(buf, "JPEG"); jpg = buf.getvalue()
    first = {}
    for i in range(n):
        t = f"2022-{1 + i // 280 % 12:02d}-{1 + i // 10 % 28:02d}T{10 + i % 10:02d}:00:00.000Z"
        if os.environ.get("MOCK_BULK_YEARS"):  # spread over several years, one month after the other
            mo = i * 12 * int(os.environ["MOCK_BULK_YEARS"]) // n
            t = f"{2022 - mo // 12}-{12 - mo % 12:02d}-{1 + i % 28:02d}T10:00:00.000Z"
        # MOCK_BULK_RAWS=k: only k RAWs, all among the oldest photos (rare RAWs, far down)
        k = int(os.environ.get("MOCK_BULK_RAWS") or 0)
        ext = "CR2" if raw and i % 10 == 0 and (not k or i < k * 10) else "jpg"
        aid = add_asset(f"BULK_{i:04d}.{ext}", raw if ext == "CR2" else jpg, created=t)  # same bytes, no copies
        ASSETS[aid]["checksum"] = base64.b64encode(hashlib.sha1(aid.encode()).digest()).decode()
        ASSETS[aid]["thumbOf"] = first.setdefault(ext, aid)  # one thumbnail per kind

@app.on_event("startup")
def load():
    d = Path(os.environ.get("MOCK_DIR", "."))
    for i, f in enumerate(sorted(d.iterdir())):
        if f.is_file():
            add_asset(f.name, f.read_bytes(), created=f"2023-05-{i+1:02d}T10:00:00.000Z", fav=(i == 0))
    ids = list(ASSETS)
    if os.environ.get("MOCK_BULK"):
        make_bulk(int(os.environ["MOCK_BULK"]), d)
    if os.environ.get("MOCK_VIDEOS"):
        make_videos(Path(os.environ.get("MOCK_VIDEO_DIR") or "/tmp/mock-videos"))
    ALBUMS["a1"] = {"id": str(uuid.uuid4()), "albumName": "Urlaub", "assets": set(ids[:1])}
    for aid in ids[:1]: ASSETS[aid]["albums"].add(ALBUMS["a1"]["id"])

@app.get("/api/server/version")
def version(): return {"major": 4, "minor": 0, "patch": 0} if V4 else {"major": 3, "minor": 4, "patch": 2}

# Immich's job queues: mode "new" (/queues, 2.4+), "legacy" (/jobs only) or "forbidden" (no admin key)
QUEUES = {"mode": "new", "counts": {}, "paused": [], "log": [], "fail": False}
_QN = ["thumbnailGeneration", "metadataExtraction", "videoConversion", "faceDetection", "facialRecognition", "smartSearch",
       "duplicateDetection", "backgroundTask", "storageTemplateMigration", "migration", "search", "sidecar", "library", "notifications", "ocr"]

def _qstat(n):
    c = QUEUES["counts"].get(n, {})
    return {"active": c.get("active", 0), "completed": 0, "failed": 0, "delayed": 0, "waiting": c.get("waiting", 0), "paused": 0}

@app.get("/api/queues")
def queues():
    if QUEUES["mode"] == "forbidden": return JSONResponse({"message": "Forbidden"}, status_code=403)
    if QUEUES["mode"] == "legacy": return JSONResponse({"message": "Cannot GET /api/queues"}, status_code=404)
    return [{"name": n, "isPaused": n in QUEUES["paused"], "statistics": _qstat(n)} for n in _QN]

@app.put("/api/queues/{name}")
async def queue_update(name: str, req: Request):
    if QUEUES["mode"] == "forbidden": return JSONResponse({"message": "Forbidden"}, status_code=403)
    if QUEUES["fail"]: return JSONResponse({"message": "down"}, status_code=503)
    if name not in _QN: return JSONResponse({"message": "name must be one of ..."}, status_code=400)
    p = (await req.json()).get("isPaused")
    if p is not None:
        QUEUES["paused"] = [q for q in QUEUES["paused"] if q != name] + ([name] if p else [])
        QUEUES["log"].append(("pause " if p else "resume ") + name)
    return {"name": name, "isPaused": name in QUEUES["paused"], "statistics": _qstat(name)}

@app.get("/api/jobs")
def jobs_legacy():
    if QUEUES["mode"] == "forbidden": return JSONResponse({"message": "Forbidden"}, status_code=403)
    return {n: {"jobCounts": _qstat(n), "queueStatus": {"isActive": _qstat(n)["active"] > 0, "isPaused": False}} for n in _QN}

@app.put("/mock/queues")
async def mock_queues(req: Request):
    """test helper: {"mode": ..., "counts": {"thumbnailGeneration": {"active": 2, "waiting": 40}}}"""
    QUEUES.update(await req.json())
    return QUEUES

@app.get("/api/users/me")
def me(): return {"id": "u1", "name": "Test", "email": "t@example.com"}

@app.post("/api/search/smart")
def smart(): return JSONResponse({"message": "Smart search is not enabled"}, status_code=400)

@app.post("/api/search/metadata")
async def search(req: Request):
    b = await req.json()
    # like Immich: hidden assets (live photo motion parts) come back unless a visibility is asked for
    items = [a for a in ASSETS.values() if (b.get("withDeleted") or not a["isTrashed"]) and (not b.get("visibility") or a["visibility"] == b["visibility"])]
    if b.get("type"): items = [a for a in items if a["type"] == b["type"]]
    if b.get("originalFileName"): items = [a for a in items if b["originalFileName"].lower() in a["originalFileName"].lower()]
    if b.get("albumIds"): items = [a for a in items if set(b["albumIds"]) & {al["id"] for al in ALBUMS.values() if a["id"] in al["assets"]}]
    if b.get("isFavorite"): items = [a for a in items if a["isFavorite"]]
    if b.get("takenAfter"): items = [a for a in items if a["fileCreatedAt"] >= b["takenAfter"][:19]]
    if b.get("takenBefore"): items = [a for a in items if a["fileCreatedAt"] <= b["takenBefore"][:19] + "Z"]
    if b.get("createdAfter"): items = [a for a in items if a["createdAt"] >= b["createdAfter"][:19]]
    for k in ("make", "model", "lensModel", "city", "country"):
        if k in b: items = [a for a in items if a["exifInfo"].get(k) == b[k]]
    if "rating" in b: items = [a for a in items if a["exifInfo"].get("rating") == b["rating"]]
    if b.get("tagIds"): items = [a for a in items if set(b["tagIds"]) <= a["tags"]]
    if b.get("description"): items = [a for a in items if b["description"].lower() in (a["exifInfo"].get("description") or "").lower()]
    if b.get("isNotInAlbum"): items = [a for a in items if not any(a["id"] in al["assets"] for al in ALBUMS.values())]
    items.sort(key=lambda a: a["fileCreatedAt"], reverse=b.get("order") != "asc")
    page, size = b.get("page", 1), b.get("size", 100)
    chunk = items[(page - 1) * size: page * size]
    return {"albums": {"items": [], "count": 0, "total": 0, "facets": []}, "assets": {"items": [dto(a, with_stack=False) for a in chunk], "count": len(chunk), "total": len(items), "facets": [], "nextPage": str(page + 1) if page * size < len(items) else None, "nextCursor": None}}

@app.get("/api/timeline/buckets")
def buckets(albumId: str = None, isFavorite: str = None, visibility: str = None, withStacked: str = None):
    """like Immich: photos per month (local time), newest first; a stack counts once"""
    al = next((x for x in ALBUMS.values() if x["id"] == albumId), None) if albumId else None
    n = {}
    for a in ASSETS.values():
        if a["isTrashed"] or (visibility and a["visibility"] != visibility): continue
        if al is not None and a["id"] not in al["assets"]: continue
        if isFavorite == "true" and not a["isFavorite"]: continue
        if withStacked == "true" and a["stackId"] and STACKS.get(a["stackId"], {}).get("primaryAssetId", a["id"]) != a["id"]: continue
        m = a["localDateTime"][:7] + "-01"
        n[m] = n.get(m, 0) + 1
    return [{"timeBucket": k, "count": v} for k, v in sorted(n.items(), reverse=True)]

@app.get("/api/search/suggestions")
def suggestions(type: str, make: str = None, model: str = None, country: str = None):
    key = {"camera-make": "make", "camera-model": "model", "camera-lens-model": "lensModel", "country": "country", "city": "city", "state": "state"}[type]
    vals = {a["exifInfo"].get(key) for a in ASSETS.values() if not a["isTrashed"] and (not make or a["exifInfo"].get("make") == make)}
    return sorted(v for v in vals if v)

@app.put("/api/albums/{alid}/assets")
async def album_add(alid: str, req: Request):
    b = await req.json()
    al = next(x for x in ALBUMS.values() if x["id"] == alid)
    out = []
    for i in b["ids"]:
        if i in ALB["skip"]:
            out.append({"id": i, "success": False, "error": "no_permission"})
            continue
        out.append({"id": i, "success": i not in al["assets"], **({} if i not in al["assets"] else {"error": "duplicate"})})
        al["assets"].add(i)
    return out

@app.delete("/api/albums/{alid}/assets")
async def album_remove(alid: str, req: Request):
    b = await req.json()
    al = next(x for x in ALBUMS.values() if x["id"] == alid)
    for i in b["ids"]: al["assets"].discard(i)
    return [{"id": i, "success": True} for i in b["ids"]]

@app.post("/api/albums")
async def album_create(req: Request):
    b = await req.json()
    aid = str(uuid.uuid4())
    ALBUMS[aid] = {"id": aid, "albumName": b["albumName"], "assets": set(b.get("assetIds") or [])}
    return {"id": aid, "albumName": b["albumName"], "assetCount": len(ALBUMS[aid]["assets"])}

# test helper: refuse = a permission the key lacks ("album.delete"), or skip = ids Immich silently does not add
ALB = {"refuse": None, "skip": []}

@app.put("/mock/albums")
async def mock_albums(req: Request):
    ALB.update(await req.json())
    return ALB

def alb_own(alid, right):
    if ALB["refuse"] == right: raise HTTPException(403, f"Missing required permission: {right}")
    k = next((k for k, x in ALBUMS.items() if x["id"] == alid), None)
    if not k: raise HTTPException(400, "Not found or no access")
    if right == "album.delete" and ALBUMS[k].get("owner", "u1") != "u1": raise HTTPException(400, f"Not found or no {right} access")
    return k

@app.patch("/api/albums/{alid}")
async def album_update(alid: str, req: Request):
    al = ALBUMS[alb_own(alid, "album.update")]
    al["albumName"] = (await req.json())["albumName"]
    return {"id": alid, "albumName": al["albumName"]}

@app.delete("/api/albums/{alid}", status_code=204)
def album_delete(alid: str):
    del ALBUMS[alb_own(alid, "album.delete")]
    return Response(status_code=204)

@app.put("/mock/album-owner/{alid}/{owner}")
def mock_album_owner(alid: str, owner: str):
    al = next(x for x in ALBUMS.values() if x["id"] == alid)
    al["owner"] = owner
    al["users"] = {} if owner == "u1" else {"u1": "editor"}
    return {"ok": True}

USERS = {"u1": "Test", "aaaa1111-0000-4000-8000-000000000001": "Anna", "bbbb2222-0000-4000-8000-000000000002": "Ben"}

@app.get("/api/users")
def users():
    if ALB["refuse"] == "user.read": raise HTTPException(403, "Missing required permission: user.read")
    return [{"id": k, "name": v, "email": f"{v.lower()}@example.com"} for k, v in USERS.items()]

@app.put("/api/albums/{alid}/users")
async def album_users(alid: str, req: Request):
    al = ALBUMS[alb_own(alid, "albumUser.create")]
    for u in (await req.json())["albumUsers"]: al.setdefault("users", {}).setdefault(u["userId"], u["role"])
    return {"id": alid}

@app.put("/api/albums/{alid}/user/{uid}", status_code=204)
async def album_user_role(alid: str, uid: str, req: Request):
    ALBUMS[alb_own(alid, "albumUser.update")]["users"][uid] = (await req.json())["role"]
    return Response(status_code=204)

@app.delete("/api/albums/{alid}/user/{uid}", status_code=204)
def album_user_del(alid: str, uid: str):
    ALBUMS[alb_own(alid, "albumUser.delete")]["users"].pop(uid)
    return Response(status_code=204)

@app.post("/api/trash/restore/assets")
async def trash_restore(req: Request):
    for i in (await req.json())["ids"]: ASSETS[i]["isTrashed"] = False
    return {"count": 1}

def alb_users(al):
    o = al.get("owner", "u1")
    return [{"user": {"id": u, "name": USERS.get(u, u)}, "role": r} for u, r in [(o, "owner"), *al.get("users", {}).items()]]

def alb_dates(al):
    d = sorted(ASSETS[x]["fileCreatedAt"] for x in al["assets"] if x in ASSETS and not ASSETS[x]["isTrashed"])
    return {"startDate": d[0], "endDate": d[-1]} if d else {}

@app.get("/api/albums")
def albums(assetId: str | None = None):
    # like Immich: photos in the trash do not count
    return [{"id": al["id"], "albumName": al["albumName"], "assetCount": sum(1 for x in al["assets"] if x in ASSETS and not ASSETS[x]["isTrashed"]), "updatedAt": now(), "albumThumbnailAssetId": next(iter(sorted(al["assets"])), None),
             "shared": bool(al.get("users")), "hasSharedLink": False, "albumUsers": alb_users(al), **alb_dates(al)}
            for al in ALBUMS.values() if not assetId or assetId in al["assets"]]

def get(aid):
    if aid not in ASSETS: raise HTTPException(404, "not found")
    return ASSETS[aid]

@app.get("/api/assets/{aid}")
def asset(aid: str): return dto(get(aid))

@app.get("/api/assets/{aid}/original")
def original(aid: str, request: Request):
    """like Immich: the file, with byte ranges"""
    data = get(aid)["data"]
    rng = request.headers.get("range")
    if rng and rng.startswith("bytes="):
        lo, _, hi = rng[6:].partition("-")
        lo = int(lo or 0); hi = min(int(hi) if hi else len(data) - 1, len(data) - 1)
        return Response(data[lo:hi + 1], status_code=206, media_type="application/octet-stream",
                        headers={"Content-Range": f"bytes {lo}-{hi}/{len(data)}"})
    return Response(data, media_type="application/octet-stream")

THUMBS = {}
NO_THUMB = {"since": None}  # like Immich right after an upload: no thumbnail yet for new assets

@app.post("/mock/thumbs")
async def mock_thumbs(req: Request):
    """{"missing": true}: assets uploaded from now on have no thumbnail until {"missing": false}"""
    NO_THUMB["since"] = now() if (await req.json()).get("missing") else None
    return NO_THUMB

@app.get("/api/assets/{aid}/thumbnail")
def thumbnail(aid: str, size: str = "thumbnail"):
    a = get(aid)
    if NO_THUMB["since"] and a["createdAt"] >= NO_THUMB["since"]:
        return JSONResponse({"message": "Asset media not found"}, status_code=404)
    key = (a.get("thumbOf", aid), size == "preview")
    if key not in THUMBS and a["type"] == "VIDEO":
        THUMBS[key] = _video_frame(a["data"], 1440 if size == "preview" else 400)
    if key not in THUMBS:
        import sys; sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from app import engine as E
        dec = E.decode_bytes(a["data"], a["originalFileName"])
        # like Immich: thumbnail 250 px (here 400), preview 1440 px
        p = E.resize_long(dec.img, 1440 if size == "preview" else 400)
        THUMBS[key] = E.to_jpeg(E.render(p, E.blur_maps(p), dec.mode, E.default_recipe(dec.mode), spatial=False, look=dec.look), 90 if size == "preview" else 80)
    return Response(THUMBS[key], media_type="image/jpeg")

@app.get("/api/assets/{aid}/video/playback")
def playback(aid: str, request: Request):
    """like Immich: the video file, with byte ranges (seeking)"""
    a = get(aid)
    if a["type"] != "VIDEO": raise HTTPException(400, "not a video")
    data, n = a["data"], len(a["data"])
    rng = request.headers.get("range")
    if rng and rng.startswith("bytes="):
        lo, _, hi = rng[6:].partition("-")
        lo = int(lo or 0); hi = min(int(hi) if hi else n - 1, n - 1)
        return Response(data[lo:hi + 1], status_code=206, media_type="video/mp4",
                        headers={"Content-Range": f"bytes {lo}-{hi}/{n}", "Accept-Ranges": "bytes"})
    return Response(data, media_type="video/mp4", headers={"Accept-Ranges": "bytes"})

@app.post("/api/assets")
async def upload(assetData: UploadFile = File(...), fileCreatedAt: str = Form(...), fileModifiedAt: str = Form(...),
                 filename: str = Form(None), metadata: str = Form(None), deviceAssetId: str = Form(None), deviceId: str = Form(None),
                 sidecarData: UploadFile = File(None)):
    # like Immich: each part is checked against the "filename" field when it is given
    if sidecarData is not None and not (filename or sidecarData.filename or "").lower().endswith(".xmp"):
        raise HTTPException(400, f"Unsupported file type {filename or sidecarData.filename}")
    data = await assetData.read()
    # like Immich: a file it already has (same checksum, also in the trash) is not added again
    ck = base64.b64encode(hashlib.sha1(data).digest()).decode()
    if dup := next((a["id"] for a in ASSETS.values() if a.get("checksum") == ck), None):
        return JSONResponse({"id": dup, "status": "duplicate"}, status_code=200)
    aid = add_asset(filename or assetData.filename, data, created=fileCreatedAt)
    if sidecarData is not None:
        SIDECARS[aid] = len(await sidecarData.read())
    try:  # like Immich: the camera from the file's EXIF
        from PIL import Image
        ex = Image.open(io.BytesIO(data)).getexif()
        if ex.get(271) or ex.get(272):
            ASSETS[aid]["exifInfo"] |= {"make": ex.get(271), "model": ex.get(272)}
    except Exception:
        pass
    if metadata:
        for it in json.loads(metadata): META[(aid, it["key"])] = it["value"]
    return JSONResponse({"id": aid, "status": "created"}, status_code=201)

@app.put("/api/assets/copy")
async def copy(req: Request):
    b = await req.json()
    s, t = get(b["sourceId"]), get(b["targetId"])
    if b.get("albums", True):
        for al in ALBUMS.values():
            if s["id"] in al["assets"]: al["assets"].add(t["id"])
    if b.get("favorite", True): t["isFavorite"] = s["isFavorite"]
    return Response(status_code=204)

# MOCK_V4=1: like Immich 4 - assets are changed with PATCH; PUT is gone for Darkroom (python
# httpx), the test scripts may still use it to set things up
V4 = bool(os.environ.get("MOCK_V4"))


def _v4_put(req: Request):
    if V4 and req.method == "PUT" and req.headers.get("user-agent", "").startswith("python-httpx"):
        raise HTTPException(404, f"Cannot PUT {req.url.path}")


@app.api_route("/api/assets/{aid}", methods=["PATCH", "PUT"] if V4 else ["PUT"])
async def update(aid: str, req: Request):
    _v4_put(req)
    b = await req.json(); a = get(aid)
    if "description" in b: a["exifInfo"]["description"] = b["description"]
    if "isFavorite" in b: a["isFavorite"] = b["isFavorite"]
    if "rating" in b: a["exifInfo"]["rating"] = b["rating"]
    if "latitude" in b: a["exifInfo"]["latitude"], a["exifInfo"]["longitude"] = b["latitude"], b["longitude"]
    if "visibility" in b: a["visibility"] = b["visibility"]
    return dto(a)

@app.api_route("/api/assets", methods=["PATCH", "PUT"] if V4 else ["PUT"])
async def bulk_update(req: Request):
    _v4_put(req)
    b = await req.json()
    for i in b["ids"]:
        a = get(i)
        if "isFavorite" in b: a["isFavorite"] = b["isFavorite"]
        if "rating" in b: a["exifInfo"]["rating"] = b["rating"]
        if "description" in b: a["exifInfo"]["description"] = b["description"]
    return Response(status_code=204)

@app.post("/api/stacks")
async def stack(req: Request):
    ids = (await req.json())["assetIds"]
    assert len(ids) >= 2
    for st in list(STACKS.values()):
        if st["primaryAssetId"] in ids:
            ids += [x for x in st["assets"] if x not in ids]; del STACKS[st["id"]]
    sid = str(uuid.uuid4())
    STACKS[sid] = {"id": sid, "primaryAssetId": ids[0], "assets": ids}
    for st in STACKS.values():
        if st["id"] != sid: st["assets"] = [x for x in st["assets"] if x not in ids]
    for i in ids: get(i)["stackId"] = sid
    return JSONResponse({"id": sid, "primaryAssetId": ids[0], "assets": [dto(get(i)) for i in ids]}, status_code=201)

@app.get("/api/stacks")
def list_stacks():
    return [{"id": st["id"], "primaryAssetId": st["primaryAssetId"], "assets": [dto(get(i)) for i in st["assets"]]} for st in STACKS.values()]

@app.delete("/api/stacks/{sid}")
def delete_stack(sid: str):
    for i in STACKS.pop(sid)["assets"]: get(i)["stackId"] = None
    return Response(status_code=204)

@app.get("/api/stacks/{sid}")
def get_stack(sid: str):
    st = STACKS[sid]
    return {"id": sid, "primaryAssetId": st["primaryAssetId"], "assets": [dto(get(i)) for i in st["assets"]]}

@app.delete("/api/assets")
async def delete(req: Request):
    for i in (await req.json())["ids"]: get(i)["isTrashed"] = True
    return Response(status_code=204)

@app.get("/api/assets/{aid}/metadata/{key}")
def meta_get(aid: str, key: str):
    if (aid, key) not in META: raise HTTPException(404, "Asset metadata not found")
    return {"key": key, "value": META[(aid, key)], "updatedAt": now()}

@app.put("/api/assets/{aid}/metadata")
async def meta_put(aid: str, req: Request):
    for it in (await req.json())["items"]: META[(aid, it["key"])] = it["value"]
    return [{"key": k[1], "value": v, "updatedAt": now()} for k, v in META.items() if k[0] == aid]

def tag_dto(t): return {"id": t["id"], "name": t["value"].rsplit("/", 1)[-1], "value": t["value"], "parentId": t.get("parentId"), "createdAt": now(), "updatedAt": now()}

@app.get("/api/tags")
def tags(): return [tag_dto(t) for t in TAGS.values()]

@app.put("/api/tags")
async def tags_upsert(req: Request):
    out = []
    for name in (await req.json())["tags"]:
        parent = None
        parts = [p for p in name.split("/") if p]
        for i in range(len(parts)):
            v = "/".join(parts[:i + 1])
            t = next((x for x in TAGS.values() if x["value"] == v), None)
            if not t:
                tid = str(uuid.uuid4()); t = TAGS[tid] = {"id": tid, "value": v, "parentId": parent}
            parent = t["id"]
        out.append(tag_dto(t))
    return out

@app.put("/api/tags/assets")
async def tags_bulk(req: Request):
    b = await req.json(); n = 0
    for aid in b["assetIds"]:
        for tid in b["tagIds"]:
            if tid not in TAGS: raise HTTPException(400, "bad tag")
            if tid not in get(aid)["tags"]: get(aid)["tags"].add(tid); n += 1
    return {"count": n}

@app.delete("/api/tags/{tid}/assets")
async def tag_untag(tid: str, req: Request):
    ids = (await req.json())["ids"]
    for i in ids: get(i)["tags"].discard(tid)
    return [{"id": i, "success": True} for i in ids]

@app.get("/mock/state")
def state():
    return {"assets": {k: dto(v) | {"albums": [al["albumName"] for al in ALBUMS.values() if k in al["assets"]], "size": len(v["data"])} for k, v in ASSETS.items()},
            "stacks": STACKS, "sidecars": SIDECARS, "tags": {t["id"]: t["value"] for t in TAGS.values()}, "meta": {f"{a}:{k}": v for (a, k), v in META.items()}, "log": LOG[-50:]}

# ---- faces (like Immich's face detection) and the settings with the CLIP model
FACES: dict = {}

@app.get("/api/faces")
def faces(id: str):
    get(id)
    return FACES.get(id, [])

@app.put("/mock/exif/{aid}")
async def mock_exif(aid: str, req: Request):
    """test helper: more EXIF values of a photo (e.g. {"iso": 6400})"""
    get(aid)["exifInfo"] |= await req.json()
    return {"ok": True}


@app.put("/mock/faces/{aid}")
async def mock_faces(aid: str, req: Request):
    """test helper: faces of a photo, [{x1, y1, x2, y2}] as fractions of the picture"""
    a = get(aid); w, h = _dims(a)
    FACES[aid] = [{"id": f"f{i}", "imageWidth": w, "imageHeight": h, "boundingBoxX1": int(f["x1"] * w), "boundingBoxY1": int(f["y1"] * h),
                   "boundingBoxX2": int(f["x2"] * w), "boundingBoxY2": int(f["y2"] * h), "person": None, "sourceType": "machine-learning"}
                  for i, f in enumerate(await req.json())]
    return {"count": len(FACES[aid])}

@app.get("/api/system-config")
def system_config():
    return {"machineLearning": {"enabled": True, "clip": {"enabled": True, "modelName": "ViT-B-32__openai"}}}
