"""Push notifications (Web Push): a message on the phone or computer when Darkroom's background
tasks are done - also with the app closed. Each device subscribes in the settings (the browser
asks for permission; it needs HTTPS) and chooses: when all tasks are done, or for each one.

The server keeps its own VAPID key pair (DATA_DIR/push/vapid.json, made on first use) and the
devices' subscriptions (DATA_DIR/push/subscriptions.json). The messages go out through the
browser maker's push service (Google, Apple, Mozilla), end-to-end encrypted.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import threading
import time
from pathlib import Path

log = logging.getLogger("darkroom.notify")

MODES = ("all", "each")
# the VAPID "sub" claim the push services ask for: a contact for whoever sends (mailto: or an
# https site without path). PUSH_CONTACT if set, else a neutral one (no personal address)
CONTACT = os.environ.get("PUSH_CONTACT") or "https://github.com"


def available() -> bool:
    try:
        import pywebpush  # noqa: F401
        import py_vapid  # noqa: F401
    except ImportError:
        return False
    return True


class Push:
    def __init__(self, data_dir: Path):
        self.dir = data_dir / "push"
        self._lock = threading.Lock()
        self._vapid = None
        self._public = None

    # ---------------------------------------------------------------- keys
    def _keys(self):
        """(Vapid object, public key as the browser wants it: base64url of the raw point)"""
        if self._vapid is not None:
            return self._vapid, self._public
        from cryptography.hazmat.primitives import serialization
        from py_vapid import Vapid02

        self.dir.mkdir(parents=True, exist_ok=True)
        p = self.dir / "vapid.pem"
        with self._lock:
            if p.exists():
                v = Vapid02.from_file(str(p))
            else:
                v = Vapid02()
                v.generate_keys()
                v.save_key(str(p))
                p.chmod(0o600)
            raw = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
            self._vapid, self._public = v, base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
        return self._vapid, self._public

    def public_key(self) -> str:
        return self._keys()[1]

    # ---------------------------------------------------------------- subscriptions
    def _file(self) -> Path:
        return self.dir / "subscriptions.json"

    def subs(self) -> list[dict]:
        try:
            return json.loads(self._file().read_text())
        except (OSError, ValueError):
            return []

    def _store(self, subs: list[dict]):
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self._file().with_suffix(".tmp")
        tmp.write_text(json.dumps(subs))
        tmp.chmod(0o600)
        tmp.replace(self._file())

    def subscribe(self, sub: dict, mode: str, device: str = "") -> dict:
        ep = str(sub.get("endpoint") or "")
        keys = sub.get("keys") or {}
        if not ep.startswith("https://") or not keys.get("p256dh") or not keys.get("auth"):
            raise ValueError("ungültiges Abo")
        if mode not in MODES:
            raise ValueError("unbekannte Art")
        entry = {"endpoint": ep, "keys": {"p256dh": str(keys["p256dh"]), "auth": str(keys["auth"])}, "mode": mode,
                 "device": str(device)[:80], "since": time.time()}
        with self._lock:
            subs = [s for s in self.subs() if s["endpoint"] != ep] + [entry]
            self._store(subs[-50:])
        return entry

    def unsubscribe(self, endpoint: str) -> bool:
        with self._lock:
            subs = self.subs()
            rest = [s for s in subs if s["endpoint"] != endpoint]
            self._store(rest)
        return len(rest) < len(subs)

    def find(self, endpoint: str) -> dict | None:
        return next((s for s in self.subs() if s["endpoint"] == endpoint), None)

    # ---------------------------------------------------------------- sending (blocking: run in a thread)
    def send(self, title: str, body: str, *, mode: str | None = None, endpoint: str | None = None, tag: str = "darkroom",
             url: str = "/") -> int:
        """to every subscription of this mode (or the one endpoint); gone ones are dropped.
        Returns how many got it."""
        if not available():
            return 0
        from pywebpush import WebPushException, webpush

        vapid, _ = self._keys()
        payload = json.dumps({"title": title, "body": body, "tag": tag, "url": url})
        targets = [s for s in self.subs() if (endpoint and s["endpoint"] == endpoint) or (not endpoint and s["mode"] == mode)]
        sent, gone = 0, []
        for s in targets:
            try:
                webpush({"endpoint": s["endpoint"], "keys": s["keys"]}, payload, vapid_private_key=vapid,
                        vapid_claims={"sub": CONTACT}, ttl=6 * 3600, timeout=15)
                sent += 1
            except WebPushException as e:
                code = getattr(e.response, "status_code", None)
                if code in (404, 410):  # the device unsubscribed / the browser data was cleared
                    gone.append(s["endpoint"])
                else:
                    log.warning("push to %s…: %s", s["endpoint"][:40], e)
            except Exception as e:  # noqa: BLE001 - one device must not stop the others
                log.warning("push to %s…: %s", s["endpoint"][:40], e)
        for ep in gone:
            self.unsubscribe(ep)
        return sent


class Watcher:
    """Looks at the task list every few seconds: a task that finished (mode 'each'), and the
    moment the last running one is done (mode 'all': one message with what was done)."""

    def __init__(self, push: Push, tasks, saving, send):
        self.push, self.tasks, self.saving, self.send = push, tasks, saving, send
        self.running: dict[str, dict] = {}  # key -> the task while it ran
        self.session: list[dict] = []  # finished since everything was last idle
        self.save0: dict | None = None  # the save queue's counters when it started

    def tick(self) -> list[tuple[str, str, str]]:
        """-> messages (mode, title, body) to send now"""
        out = []
        now = {t["key"]: t for t in self.tasks()}
        run = {k: t for k, t in now.items() if t["state"] == "running"}
        for k, t in self.running.items():
            if k in run or k == "_save":
                continue
            fin = now.get(k) or {**t, "state": "done", "text": ""}
            self.session.append(fin)
            ok = fin["state"] != "failed"
            out.append(("each", f"{fin['label']}: {'fertig' if ok else 'fehlgeschlagen'}", fin.get("text") or ""))
        # saving to Immich (its own queue)
        sv = self.saving()
        if sv["pending"] and self.save0 is None:
            self.save0 = {"done": sv["done"], "failed": sv["failed"]}
            run["_save"] = {"key": "_save"}
        elif sv["pending"]:
            run["_save"] = {"key": "_save"}
        elif self.save0 is not None:
            d, f = sv["done"] - self.save0["done"], sv["failed"] - self.save0["failed"]
            self.save0 = None
            text = f"{d} {'Foto' if d == 1 else 'Fotos'} gespeichert" + (f" · {f} fehlgeschlagen" if f > 0 else "")
            self.session.append({"key": "_save", "label": "Speichern in Immich", "state": "failed" if f > 0 and not d else "done", "text": text})
            out.append(("each", "Speichern in Immich: fertig", text))
        if self.running and not run and self.session:
            out.append(("all", *self.summary()))
            self.session = []
        self.running = run
        return out

    def summary(self) -> tuple[str, str]:
        bad = [t for t in self.session if t["state"] == "failed"]
        n = len(self.session)
        title = ("Alle Aufgaben fertig" if n > 1 else f"{self.session[0]['label']}: fertig") if not bad else \
            f"Aufgaben fertig – {len(bad)} fehlgeschlagen"
        if n == 1 and not bad:
            return title, self.session[0].get("text") or ""
        lines = [f"{t['label']}{' (fehlgeschlagen)' if t['state'] == 'failed' else ''}{': ' + t['text'] if t.get('text') else ''}"
                 for t in self.session[:6]]
        if n > 6:
            lines.append(f"… und {n - 6} weitere")
        return title, "\n".join(lines)
