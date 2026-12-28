#!/usr/bin/env python3
"""Run disposable Angel macOS QA in a private directory and process group."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time


def stop_group(pid):
    try:
        os.killpg(pid, signal.SIGTERM)
        for _ in range(50):
            os.killpg(pid, 0)
            time.sleep(0.1)
    except ProcessLookupError:
        return
    raise RuntimeError(f"QA group {pid} still running")


def cleanup(root):
    volume = root / "volume"
    if volume.is_mount():
        subprocess.run(["hdiutil", "detach", str(volume)], check=True)
    for parent, dirs, _ in os.walk(root):
        if any(os.path.ismount(os.path.join(parent, d)) for d in dirs):
            raise RuntimeError("QA mount still present")
    # Detached helpers can outlive the original group.
    files = subprocess.run(["lsof", "-nP", "-Fn"], capture_output=True, check=True).stdout
    prefix = b"n" + os.fsencode(root)
    if any(line == prefix or line.startswith(prefix + b"/") for line in files.splitlines()):
        raise RuntimeError("QA files still open")
    shutil.rmtree(root)


def interrupted(sig, frame):
    raise SystemExit(128 + sig)


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: angel-air-qa.py COMMAND [ARG ...]")
    base = Path.home() / ".angel" / "air-qa"
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="run-", dir=base)).resolve()
    print(f"Angel QA: {root}", flush=True)
    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    for sig in signals:
        signal.signal(sig, interrupted)
    child = None
    try:
        (root / "volume").mkdir()
        env = dict(os.environ, ANGEL_QA_DIR=str(root), TMPDIR=str(root))
        child = subprocess.Popen(sys.argv[1:], env=env, cwd=root, start_new_session=True)
        return child.wait()
    finally:
        for sig in signals:
            signal.signal(sig, signal.SIG_IGN)
        try:
            if child is not None:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=5)
                stop_group(child.pid)
            cleanup(root)
        except Exception:
            print(f"Inspect retained QA directory: {root}", file=sys.stderr)
            raise


if __name__ == "__main__":
    sys.exit(main())
