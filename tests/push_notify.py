"""Push notifications (app/notify.py): the server's key, subscriptions, an encrypted message a
browser can read (decrypted here with the subscription's own key), gone devices dropped, and
the task watcher (each task / all done / saving). No push service needed.
Usage: python tests/push_notify.py"""
import base64
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import http_ece  # noqa: E402
import requests  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402

from app import notify as NT  # noqa: E402

fails = 0


def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    fails += not c


b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
d = Path(tempfile.mkdtemp())
p = NT.Push(d)
ok(NT.available(), "pywebpush there")
pk = p.public_key()
ok(len(base64.urlsafe_b64decode(pk + "==")) == 65 and (d / "push" / "vapid.pem").exists(), "VAPID key pair made, public key 65 bytes")
ok(oct((d / "push" / "vapid.pem").stat().st_mode)[-3:] == "600", "private key only readable by the server")
ok(NT.Push(d).public_key() == pk, "kept across restarts")

# a browser: its key pair and auth secret
priv = ec.generate_private_key(ec.SECP256R1())
pub = priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
auth = os.urandom(16)
sub = {"endpoint": "https://push.example.org/send/abc", "keys": {"p256dh": b64(pub), "auth": b64(auth)}}
for bad in ({"endpoint": "http://x/y", "keys": sub["keys"]}, {"endpoint": sub["endpoint"], "keys": {}}):
    try:
        p.subscribe(bad, "all")
        ok(False, "bad subscription refused")
    except ValueError:
        ok(True, "bad subscription refused")
p.subscribe(sub, "all", "Linux")
p.subscribe({**sub, "endpoint": "https://push.example.org/send/gone"}, "all")
p.subscribe({**sub, "endpoint": "https://push.example.org/send/each"}, "each")
ok(len(p.subs()) == 3 and p.find(sub["endpoint"])["mode"] == "all", "three devices, modes kept")

sent = []


class Resp:
    def __init__(self, code):
        self.status_code, self.text, self.content, self.headers, self.reason = code, "", b"", {}, "Gone" if code == 410 else "Created"


def fake_post(url, data=None, headers=None, timeout=None, **kw):
    sent.append((url, data, headers))
    return Resp(410 if url.endswith("/gone") else 201)


requests.post = fake_post
import pywebpush  # noqa: E402

pywebpush.requests.post = fake_post
n = p.send("Alle Aufgaben fertig", "Auto verbessern: 3 Fotos", mode="all")
ok(n == 1 and len(sent) == 2, f"sent to the 'all' devices ({n} delivered, {len(sent)} tried)")
url, body, hdr = next(s for s in sent if s[0] == sub["endpoint"])
ok(hdr.get("content-encoding") == "aes128gcm" and "vapid" in (hdr.get("authorization") or "").lower(), "encrypted (aes128gcm) and signed (VAPID)")
plain = http_ece.decrypt(body, private_key=priv, auth_secret=auth, version="aes128gcm")
msg = json.loads(plain)
ok(msg["title"] == "Alle Aufgaben fertig" and msg["body"] == "Auto verbessern: 3 Fotos", "the browser can read it: " + plain.decode())
ok(not p.find("https://push.example.org/send/gone") and len(p.subs()) == 2, "a device that is gone (410) is dropped")
ok(p.unsubscribe(sub["endpoint"]) and len(p.subs()) == 1, "unsubscribe")

# the watcher
tasks, save = [], {"pending": 0, "done": 0, "failed": 0}
w = NT.Watcher(p, lambda: tasks, lambda: save, None)
ok(w.tick() == [], "idle: nothing")
tasks[:] = [{"key": "auto-1", "label": "Auto verbessern", "state": "running", "text": "1 von 3"},
            {"key": "dn-1", "label": "Entrauschen", "state": "running", "text": ""}]
ok(w.tick() == [], "running: nothing yet")
tasks[0] = {**tasks[0], "state": "done", "text": "3 Fotos als Entwurf"}
m = w.tick()
ok(m == [("each", "Auto verbessern: fertig", "3 Fotos als Entwurf")], f"one finished: 'each' only {m}")
save.update(pending=2)
tasks[1] = {**tasks[1], "state": "failed", "text": "kein Speicher"}
m = w.tick()
ok(("each", "Entrauschen: fehlgeschlagen", "kein Speicher") in m and not any(x[0] == "all" for x in m), "failed one; saving still runs: not all done yet")
save.update(pending=0, done=2)
m = w.tick()
allm = [x for x in m if x[0] == "all"]
ok(("each", "Speichern in Immich: fertig", "2 Fotos gespeichert") in m, "saving done: " + str(m))
ok(len(allm) == 1 and "1 fehlgeschlagen" in allm[0][1] and "Auto verbessern: 3 Fotos als Entwurf" in allm[0][2] and "Speichern in Immich" in allm[0][2],
   "all done: one summary " + json.dumps(allm, ensure_ascii=False))
ok(w.tick() == [], "and then quiet")
tasks[:] = []
w.tick()
tasks[:] = [{"key": "x", "label": "HDR zusammenfügen", "state": "running", "text": ""}]
w.tick()
tasks[:] = []  # (taken off the list meanwhile)
m = w.tick()
ok(("all", "HDR zusammenfügen: fertig", "") in m, "a single task: named in the title " + str(m))
sys.exit(1 if fails else 0)
