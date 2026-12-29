"""Thin async client for the parts of the Immich API (v3.x) we need."""
from __future__ import annotations

import json
import os
import uuid

import httpx


class ImmichError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(f"Immich {status}: {message}")
        self.status = status


class Immich:
    def __init__(self, base_url: str, api_key: str):
        base = base_url.rstrip("/")
        if not base.endswith("/api"):
            base += "/api"
        self.base = base
        self.client = httpx.AsyncClient(
            base_url=base,
            headers={"x-api-key": api_key, "Accept": "application/json"},
            timeout=httpx.Timeout(30.0, read=300.0, write=300.0),
            follow_redirects=True,
        )

    async def close(self):
        await self.client.aclose()

    async def _req(self, method: str, path: str, **kw):
        r = await self.client.request(method, path, **kw)
        if r.status_code >= 400:
            try:
                msg = r.json().get("message", r.text)
            except Exception:
                msg = r.text
            raise ImmichError(r.status_code, str(msg)[:500])
        if r.status_code == 204 or not r.content:
            return None
        if r.headers.get("content-type", "").startswith("application/json"):
            return r.json()
        return r.content

    # ------------------------------------------------------------- reads
    async def version(self):
        return await self._req("GET", "/server/version")

    async def queues(self):
        """Immich's job queues (admin, queue.read; from 2.4 on) - older servers: legacy_jobs()"""
        return await self._req("GET", "/queues")

    async def queue_update(self, name: str, body: dict):
        """{"isPaused": bool}, {} changes nothing (admin, queue.update; from 2.4 on)"""
        return await self._req("PUT", f"/queues/{name}", json=body)

    async def legacy_jobs(self):
        return await self._req("GET", "/jobs")

    async def me(self):
        return await self._req("GET", "/users/me")

    async def asset(self, asset_id: str):
        return await self._req("GET", f"/assets/{asset_id}")

    async def albums(self, asset_id: str | None = None):
        params = {"assetId": asset_id} if asset_id else None
        return await self._req("GET", "/albums", params=params)

    async def suggestions(self, params: dict):
        return await self._req("GET", "/search/suggestions", params=params)

    async def album_add(self, album_id: str, ids: list[str]):
        return await self._req("PUT", f"/albums/{album_id}/assets", json={"ids": ids})

    async def album_remove(self, album_id: str, ids: list[str]):
        return await self._req("DELETE", f"/albums/{album_id}/assets", json={"ids": ids})

    async def album_create(self, name: str, ids: list[str]):
        return await self._req("POST", "/albums", json={"albumName": name, "assetIds": ids})

    async def album_rename(self, album_id: str, name: str):
        return await self._req("PATCH", f"/albums/{album_id}", json={"albumName": name})

    async def album_delete(self, album_id: str):
        """the album only - its photos stay in the library"""
        return await self._req("DELETE", f"/albums/{album_id}")

    async def users(self):
        return await self._req("GET", "/users")

    async def album_share(self, album_id: str, user_ids: list[str], role: str):
        return await self._req("PUT", f"/albums/{album_id}/users", json={"albumUsers": [{"userId": u, "role": role} for u in user_ids]})

    async def album_user_role(self, album_id: str, user_id: str, role: str):
        return await self._req("PUT", f"/albums/{album_id}/user/{user_id}", json={"role": role})

    async def album_unshare(self, album_id: str, user_id: str):
        return await self._req("DELETE", f"/albums/{album_id}/user/{user_id}")

    async def time_buckets(self, params: dict):
        """[{timeBucket: 'YYYY-MM-DD', count}] per month, newest first (Immich's timeline scrubber)"""
        return await self._req("GET", "/timeline/buckets", params=params)

    async def search_metadata(self, body: dict):
        return await self._req("POST", "/search/metadata", json=body)

    async def search_smart(self, body: dict):
        return await self._req("POST", "/search/smart", json=body)

    async def stack(self, stack_id: str):
        return await self._req("GET", f"/stacks/{stack_id}")

    async def download_original(self, asset_id: str) -> bytes:
        return await self._req("GET", f"/assets/{asset_id}/original")

    async def head_bytes(self, asset_id: str, n: int = 64) -> bytes:
        return await self.range_bytes(asset_id, 0, n)

    async def range_bytes(self, asset_id: str, at: int, n: int) -> bytes:
        """n bytes of the original from `at` on (a byte range: the whole file is not sent)"""
        req = self.client.build_request("GET", f"/assets/{asset_id}/original", headers={"Range": f"bytes={at}-{at + n - 1}"})
        r = await self.client.send(req, stream=True)
        try:
            if r.status_code >= 400:
                await r.aread()
                raise ImmichError(r.status_code, r.text[:300])
            skip = 0 if r.status_code == 206 else at  # (range ignored: the file from its beginning)
            buf = bytearray()
            async for chunk in r.aiter_bytes():
                if skip:
                    skip, chunk = max(0, skip - len(chunk)), chunk[skip:]
                buf += chunk
                if len(buf) >= n:
                    break
            return bytes(buf[:n])
        finally:
            await r.aclose()

    async def download_to(self, asset_id: str, path) -> None:
        """original file streamed to disk (videos can be large)"""
        async with self.client.stream("GET", f"/assets/{asset_id}/original") as r:
            if r.status_code >= 400:
                await r.aread()
                raise ImmichError(r.status_code, r.text[:300])
            with open(path, "wb") as f:
                async for chunk in r.aiter_bytes(1 << 20):
                    f.write(chunk)

    async def stream_video(self, asset_id: str, range_header: str | None):
        headers = {"Range": range_header} if range_header else {}
        req = self.client.build_request("GET", f"/assets/{asset_id}/video/playback", headers=headers)
        return await self.client.send(req, stream=True)

    async def stream_original(self, asset_id: str):
        req = self.client.build_request("GET", f"/assets/{asset_id}/original")
        return await self.client.send(req, stream=True)

    async def stream_thumbnail(self, asset_id: str, size: str):
        req = self.client.build_request("GET", f"/assets/{asset_id}/thumbnail", params={"size": size})
        return await self.client.send(req, stream=True)

    async def get_metadata(self, asset_id: str, key: str):
        try:
            res = await self._req("GET", f"/assets/{asset_id}/metadata/{key}")
            return res.get("value") if res else None
        except ImmichError as e:
            if e.status in (400, 404):
                return None
            raise

    # ------------------------------------------------------------- writes
    async def put_metadata(self, asset_id: str, key: str, value: dict):
        return await self._req("PUT", f"/assets/{asset_id}/metadata", json={"items": [{"key": key, "value": value}]})

    async def upload(
        self,
        data,  # bytes or a path (large files are sent from disk)
        filename: str,
        mime: str,
        file_created_at: str,
        file_modified_at: str,
        metadata: list | None = None,
        sidecar: bytes | None = None,  # an XMP sidecar: Immich reads rating, keywords, description, GPS from it
    ) -> dict:
        form = {
            "deviceAssetId": f"darkroom-{uuid.uuid4()}",
            "deviceId": "immich-darkroom",
            "fileCreatedAt": file_created_at,
            "fileModifiedAt": file_modified_at,
            "filename": filename,
        }
        if sidecar:
            # Immich checks every uploaded part against the "filename" field if it is
            # set - the .xmp would count as a CR2 ("Unsupported file type"): the
            # parts carry their names themselves
            del form["filename"]
        if metadata:
            form["metadata"] = json.dumps(metadata)
        extra = {"sidecarData": (filename.rsplit(".", 1)[0] + ".xmp", sidecar, "application/rdf+xml")} if sidecar else {}
        if isinstance(data, (bytes, bytearray)):
            return await self._req("POST", "/assets", data=form, files={"assetData": (filename, data, mime), **extra})
        with open(data, "rb") as f:
            return await self._req("POST", "/assets", data=form, files={"assetData": (filename, f, mime), **extra})

    async def copy_asset(self, source_id: str, target_id: str, favorite: bool = True):
        body = {
            "sourceId": source_id,
            "targetId": target_id,
            "albums": True,
            "sharedLinks": True,
            "favorite": favorite,
            "stack": False,
            "sidecar": False,
        }
        return await self._req("PUT", "/assets/copy", json=body)

    _update_method: str | None = None  # Immich 4 changes assets with PATCH, 3.x with PUT

    async def _update(self, path: str, body: dict):
        """change assets: PATCH (Immich 4), else PUT (Immich 3) - the one that worked is kept"""
        if self._update_method:
            return await self._req(self._update_method, path, json=body)
        try:
            res = await self._req("PATCH", path, json=body)
            self._update_method = "PATCH"
            return res
        except ImmichError as e:
            if e.status not in (404, 405):
                raise
        res = await self._req("PUT", path, json=body)
        self._update_method = "PUT"
        return res

    async def update_asset(self, asset_id: str, body: dict):
        return await self._update(f"/assets/{asset_id}", body)

    async def update_assets(self, ids: list[str], body: dict):
        return await self._update("/assets", {"ids": ids, **body})

    async def tags(self):
        return await self._req("GET", "/tags")

    async def tags_upsert(self, names: list[str]):
        return await self._req("PUT", "/tags", json={"tags": names})

    async def tags_assign(self, tag_ids: list[str], asset_ids: list[str]):
        return await self._req("PUT", "/tags/assets", json={"tagIds": tag_ids, "assetIds": asset_ids})

    async def tag_remove(self, tag_id: str, asset_ids: list[str]):
        return await self._req("DELETE", f"/tags/{tag_id}/assets", json={"ids": asset_ids})

    async def stacks(self):
        return await self._req("GET", "/stacks")

    async def delete_stack(self, stack_id: str):
        return await self._req("DELETE", f"/stacks/{stack_id}")

    async def create_stack(self, asset_ids: list[str]):
        return await self._req("POST", "/stacks", json={"assetIds": asset_ids})

    async def trash(self, asset_ids: list[str]):
        return await self._req("DELETE", "/assets", json={"ids": asset_ids, "force": False})


def from_env() -> Immich:
    url = os.environ.get("IMMICH_URL", "").strip()
    key = os.environ.get("IMMICH_API_KEY", "").strip()
    if not url or not key:
        raise SystemExit("IMMICH_URL and IMMICH_API_KEY must be set")
    return Immich(url, key)
