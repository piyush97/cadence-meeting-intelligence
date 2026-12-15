"""Voice-to-transcript audio pipeline (ffmpeg normalization + Whisper/Gemini transcription)."""

from __future__ import annotations

import base64
import shutil
import subprocess
import tempfile
from pathlib import Path

import httpx

from app.config import Settings
from app.ingestion.parser import format_timestamp
from app.logging_utils import get_logger

logger = get_logger("transcriber")

SUPPORTED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".webm", ".ogg", ".flac"}


class TranscriptionConfigError(RuntimeError):
    """Raised when no audio transcription provider key is configured."""


def _normalize_audio_with_ffmpeg(src_path: Path, dst_path: Path) -> None:
    """Convert uploaded audio to mono 16kHz MP3 using ffmpeg when available."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        shutil.copyfile(src_path, dst_path)
        return

    cmd = [
        ffmpeg_bin,
        "-y",
        "-i",
        str(src_path),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        str(dst_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        logger.warning(
            "ffmpeg normalization failed; forwarding raw uploaded audio",
            extra={"extra_data": {"stderr": proc.stderr[:300]}},
        )
        shutil.copyfile(src_path, dst_path)


async def transcribe_audio_bytes(
    audio_bytes: bytes,
    filename: str,
    settings: Settings,
) -> str:
    """Transcribe an audio file into `[MM:SS] Speaker: text` transcript lines."""
    ext = Path(filename).suffix.lower() or ".wav"
    if ext not in SUPPORTED_AUDIO_EXTENSIONS:
        raise ValueError(
            f"Unsupported audio format '{ext}'. Supported: {', '.join(sorted(SUPPORTED_AUDIO_EXTENSIONS))}"
        )

    if not settings.openai_api_key and not settings.gemini_api_key:
        raise TranscriptionConfigError(
            "Audio transcription requires OPENAI_API_KEY (Whisper) or GEMINI_API_KEY to be set."
        )

    with tempfile.TemporaryDirectory(prefix="cadence_audio_") as tmpdir:
        tmp = Path(tmpdir)
        raw_path = tmp / f"input{ext}"
        norm_path = tmp / "normalized.mp3"
        raw_path.write_bytes(audio_bytes)
        _normalize_audio_with_ffmpeg(raw_path, norm_path)
        upload_bytes = norm_path.read_bytes()

    if settings.openai_api_key:
        return await _transcribe_openai(upload_bytes, "audio.mp3", settings)
    return await _transcribe_gemini(upload_bytes, "audio/mp3", settings)


async def _transcribe_openai(audio_bytes: bytes, filename: str, settings: Settings) -> str:
    url = f"{settings.openai_base_url.rstrip('/')}/audio/transcriptions"
    headers = {"Authorization": f"Bearer {settings.openai_api_key}"}
    files = {"file": (filename, audio_bytes, "audio/mpeg")}
    data = {
        "model": settings.openai_transcribe_model,
        "response_format": "verbose_json",
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(url, headers=headers, files=files, data=data)
        resp.raise_for_status()
        payload = resp.json()

    segments = payload.get("segments") or []
    if not segments:
        text = (payload.get("text") or "").strip()
        return f"[00:00] Speaker 1: {text}" if text else ""

    lines: list[str] = []
    for seg in segments:
        start = int(float(seg.get("start", 0)))
        text = str(seg.get("text", "")).strip()
        if text:
            lines.append(f"[{format_timestamp(start)}] Speaker 1: {text}")
    return "\n".join(lines)


async def _transcribe_gemini(audio_bytes: bytes, mime_type: str, settings: Settings) -> str:
    b64 = base64.b64encode(audio_bytes).decode("ascii")
    url = (
        f"{settings.google_gemini_base_url.rstrip('/')}/v1beta/models/"
        f"{settings.gemini_chat_model}:generateContent"
    )
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "Transcribe this meeting recording accurately. Format every turn on its own line as "
                            "'[MM:SS] Speaker N: transcript text'. Distinguish speakers when voices change."
                        )
                    },
                    {"inlineData": {"mimeType": mime_type, "data": b64}},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.1},
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            url,
            params={"key": settings.gemini_api_key},
            headers={"Content-Type": "application/json"},
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()

    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    return "".join(p.get("text", "") for p in parts).strip()
