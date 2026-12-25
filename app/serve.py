"""Starts the web server and starts it again when it was killed (memory full, crash in a native library).

The container's first process: small (standard library only), so that the system's out-of-memory
killer takes the server and not this one. A normal end (docker stop, a wrong setting) ends the
container as before. The new server knows that there was a crash (DARKROOM_CRASHED) and goes on
with the interrupted jobs more carefully.
"""
import os
import signal
import subprocess
import sys
import time

DEFAULT = ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]
MOST = 5  # restarts within an hour, then the container ends


def say(text: str):
    print(f"WARNING:darkroom.serve:{text}", flush=True)


def oom_kills() -> int:
    """processes of this container killed because memory was full (cgroup v2)"""
    try:
        with open("/sys/fs/cgroup/memory.events") as f:
            return next(int(line.split()[1]) for line in f if line.startswith("oom_kill "))
    except (OSError, StopIteration, ValueError):
        return 0


def main() -> int:
    cmd, env = sys.argv[1:] or DEFAULT, dict(os.environ, PYTHONFAULTHANDLER="1")
    env.pop("DARKROOM_CRASHED", None)
    child, stopping, crashes = None, False, []

    def stop(sig, _frame):
        nonlocal stopping
        stopping = True
        if child is not None:
            try:
                os.kill(child.pid, sig)
            except ProcessLookupError:
                pass

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    while True:
        before = oom_kills()
        child = subprocess.Popen(cmd, env=env)
        if stopping:
            child.terminate()
        while True:  # (as first process also the end of orphaned helpers)
            pid, status = os.wait()
            if pid == child.pid:
                break
        code = os.waitstatus_to_exitcode(status)
        child.returncode = code
        if stopping:
            return 0
        if code >= 0:
            return code
        full = oom_kills() > before
        why = "oom" if full else f"signal {-code}"
        text = "Arbeitsspeicher voll – vom System beendet" if full else f"unerwartet beendet (Signal {-code}{', vermutlich Arbeitsspeicher voll' if code == -9 else ''})"
        now = time.time()
        crashes = [t for t in crashes if now - t < 3600] + [now]
        if len(crashes) > MOST:
            say(f"Server {text}, zu oft in einer Stunde – Ende")
            return 128 - code
        say(f"Server {text} – neuer Start ({len(crashes)} von {MOST} in einer Stunde)")
        env["DARKROOM_CRASHED"] = why
        time.sleep(float(os.environ.get("SERVE_PAUSE") or 3))


if __name__ == "__main__":
    sys.exit(main())
