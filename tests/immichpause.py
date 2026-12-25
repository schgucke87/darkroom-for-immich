"""Immich's queues are paused while Darkroom computes: only the chosen ones, never touching what the
user paused, and they always go on again (errors, crash, end of the app).  python tests/immichpause.py"""
import asyncio
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import immichpause as IP  # noqa: E402

IP.LINGER = IP.RETRY = 0.1
fails = 0


def ok(c, m):
    global fails
    fails += not c
    print(("PASS " if c else "FAIL ") + m)


class Err(Exception):
    def __init__(self, status):
        super().__init__(f"HTTP {status}")
        self.status = status


class Immich:
    def __init__(self):
        self.paused, self.status, self.unknown = set(), 0, set()

    async def queue_update(self, name, body):
        if self.status:
            raise Err(self.status)
        if name in self.unknown:
            raise Err(400)
        if body.get("isPaused") is True:
            self.paused.add(name)
        elif body.get("isPaused") is False:
            self.paused.discard(name)
        return {"isPaused": name in self.paused}


async def main():
    f = Path(tempfile.mkdtemp()) / "p.json"
    im, cfg = Immich(), {"on": True, "when": "denoise", "queues": ["smartSearch", "ocr", "videoConversion"]}

    def new():
        p = IP.Pauser(f, lambda: cfg)
        p.start(im)
        return p

    p = new()
    im.paused, im.unknown = {"videoConversion"}, {"ocr"}
    async with p.hold("denoise"):
        ok(im.paused == {"smartSearch", "videoConversion"} and p.ours == ["smartSearch"], "paused; one unknown to this Immich left out")
        async with p.hold("denoise"):
            pass
        ok("smartSearch" in im.paused, "still needed by the first")
    ok("smartSearch" in im.paused, "not at once (the next photo may follow)")
    async with p.hold("denoise"):
        await asyncio.sleep(0.25)
        ok("smartSearch" in im.paused, "the next photo within the pause: stays paused")
    await asyncio.sleep(0.25)
    ok(im.paused == {"videoConversion"} and not f.exists(), "goes on; what the user paused stays paused")
    im.paused, im.unknown = set(), set()
    async with p.hold("all"):
        ok(not im.paused, "other jobs: not with \"only denoise\"")
        cfg["when"] = "all"
        await p.sync()
        ok(im.paused == set(cfg["queues"]), "setting changed meanwhile: at once")
        cfg["queues"] = ["ocr"]
        await p.sync()
        ok(im.paused == {"ocr"}, "a queue taken off the list goes on")
        cfg["on"] = False
        await p.sync()
        ok(not im.paused, "switched off: all go on")
        cfg["on"] = True
    async with p.hold("denoise"):
        im.status = 503
    await asyncio.sleep(0.25)
    ok(im.paused == {"ocr"} and f.exists() and p.error, "Immich away when it should go on: remembered")
    im.status = 0
    await asyncio.sleep(0.25)
    ok(not im.paused and not f.exists(), "and tried again until it worked")
    try:
        async with p.hold("denoise"):
            raise ValueError
    except ValueError:
        pass
    await asyncio.sleep(0.25)
    ok(not im.paused, "job failed: goes on")
    im.status = 403
    async with p.hold("denoise"):
        ok("queue.update" in (p.error or ""), "no permission: says so, the job runs")
    ok("queue.update" in (await p.check() or ""), "check without changing anything")
    im.status = 0
    ok(await p.check() is None and not im.paused, "check with the permission")
    # crash: a new process finds what is left
    p.held["denoise"] = 1
    await p.sync()
    q = new()
    ok(q.ours == ["ocr"] and im.paused == {"ocr"}, "after a crash: known")
    await asyncio.sleep(0.25)
    ok(not im.paused and not f.exists(), "and goes on")
    q.held["denoise"] = 1
    await q.sync()
    ok(im.paused == {"ocr"}, "(paused again)")
    await q.close()
    ok(not im.paused and not f.exists(), "Darkroom is stopped in the middle: goes on")


asyncio.run(main())
sys.exit(bool(fails))
