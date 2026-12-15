"""Standalone entrypoint for the frozen Cadence FastAPI sidecar binary."""

from __future__ import annotations

import os
from multiprocessing import freeze_support

import uvicorn

from app.main import app


def main() -> None:
    freeze_support()
    host = os.environ.get("CADENCE_HOST", "127.0.0.1")
    port = int(os.environ.get("CADENCE_PORT", "8000"))
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
