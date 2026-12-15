#!/usr/bin/env python3
"""Cross-platform smoke test for the frozen cadence-backend Tauri sidecar binary."""

from __future__ import annotations

import glob
import json
import os
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    bins = sorted(glob.glob(str(repo_root / "frontend" / "src-tauri" / "binaries" / "cadence-backend-*")))
    if not bins:
        raise SystemExit("No sidecar binary found in frontend/src-tauri/binaries/")

    sidecar = bins[0]
    db_path = os.path.join(tempfile.gettempdir(), "cadence_ci_sidecar.db")
    if os.path.exists(db_path):
        os.remove(db_path)

    env = {
        **os.environ,
        "CADENCE_HOST": "127.0.0.1",
        "CADENCE_PORT": "18777",
        "CADENCE_DB_PATH": db_path,
        "CADENCE_PROVIDER": "local",
    }
    proc = subprocess.Popen(
        [sidecar],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        for _ in range(100):
            if proc.poll() is not None:
                out, err = proc.communicate(timeout=2)
                raise SystemExit(
                    f"Sidecar exited early ({proc.returncode}):\n{out}\n{err}"
                )
            try:
                with urllib.request.urlopen(
                    "http://127.0.0.1:18777/api/health", timeout=0.5
                ) as resp:
                    data = json.loads(resp.read().decode())
                    assert data["status"] == "ok", data
                    assert data["meetings_count"] == 4, data
                    print("Sidecar smoke test passed:", data)
                    return
            except Exception:
                time.sleep(0.25)
        raise SystemExit("Timed out waiting for sidecar /api/health")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        if os.path.exists(db_path):
            os.remove(db_path)


if __name__ == "__main__":
    main()
