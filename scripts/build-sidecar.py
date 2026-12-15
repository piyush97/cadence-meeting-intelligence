#!/usr/bin/env python3
"""Build the frozen cadence-backend sidecar binary and place it in frontend/src-tauri/binaries/."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path


def detect_rust_target() -> str:
    out = subprocess.check_output(["rustc", "-vV"], text=True)
    for line in out.splitlines():
        if line.startswith("host:"):
            return line.split(":", 1)[1].strip()
    raise RuntimeError("Could not detect host target triple from `rustc -vV`")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Cadence Tauri sidecar binary")
    parser.add_argument("--target", help="Rust target triple (defaults to host `rustc -vV`)")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    backend_dir = repo_root / "backend"
    binaries_dir = repo_root / "frontend" / "src-tauri" / "binaries"
    binaries_dir.mkdir(parents=True, exist_ok=True)

    target_triple = args.target or detect_rust_target()
    is_windows = "windows" in target_triple or sys.platform.startswith("win")
    ext = ".exe" if is_windows else ""
    data_sep = ";" if sys.platform.startswith("win") else ":"

    cmd = [
        "uv",
        "run",
        "--with",
        "pyinstaller",
        "pyinstaller",
        "--onefile",
        "--clean",
        "--noconfirm",
        "--name",
        "cadence-backend",
        "--add-data",
        f"sample_data{data_sep}sample_data",
        "--collect-submodules",
        "app",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "run_server.py",
    ]
    print(f"Building cadence-backend sidecar for {target_triple}...")
    subprocess.run(cmd, cwd=backend_dir, check=True)

    built = backend_dir / "dist" / f"cadence-backend{ext}"
    if not built.exists():
        raise FileNotFoundError(f"Expected PyInstaller output not found at {built}")

    dest = binaries_dir / f"cadence-backend-{target_triple}{ext}"
    shutil.copy2(built, dest)
    if not is_windows:
        os.chmod(dest, 0o755)
    print(f"Sidecar ready: {dest} ({dest.stat().st_size / (1024 * 1024):.1f} MB)")


if __name__ == "__main__":
    main()
