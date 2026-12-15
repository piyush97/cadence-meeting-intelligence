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
from app.providers.openai_compat import normalize_openai_base_url
from app.services.provider_config import (
    RuntimeProviderConfig,
    derive_config_from_settings,
    resolve_effective_transcription,
)

logger = get_logger("transcriber")

AUDIO_MIME_TYPES: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
}
SUPPORTED_AUDIO_EXTENSIONS = set(AUDIO_MIME_TYPES.keys())


class TranscriptionConfigError(RuntimeError):
    """Raised when no audio transcription provider key is configured."""


def _normalize_audio_with_ffmpeg(
    src_path: Path, tmp_dir: Path, ext: str
) -> tuple[bytes, str, str]:
    """Convert uploaded audio to mono 16kHz MP3 using ffmpeg when available; else keep original MIME."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        dst_path = tmp_dir / "normalized.mp3"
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
        if proc.returncode == 0 and dst_path.is_file() and dst_path.stat().st_size > 0:
            return dst_path.read_bytes(), "audio.mp3", "audio/mpeg"
        logger.warning(
            "ffmpeg normalization failed; forwarding raw uploaded audio",
            extra={"extra_data": {"stderr": proc.stderr[:300]}},
        )

    mime = AUDIO_MIME_TYPES.get(ext, "audio/wav")
    return src_path.read_bytes(), f"recording{ext}", mime


async def transcribe_audio_bytes(
    audio_bytes: bytes,
    filename: str,
    settings: Settings,
    provider_config: RuntimeProviderConfig | None = None,
) -> str:
    """Transcribe an audio file into `[MM:SS] Speaker: text` transcript lines."""
    ext = Path(filename).suffix.lower() or ".wav"
    if ext not in SUPPORTED_AUDIO_EXTENSIONS:
        raise ValueError(
            f"Unsupported audio format '{ext}'. Supported: {', '.join(sorted(SUPPORTED_AUDIO_EXTENSIONS))}"
        )

    resolved = provider_config or derive_config_from_settings(settings)
    tr_proto, tr_base_url, tr_api_key, tr_model = resolve_effective_transcription(resolved)
    if not tr_proto:
        raise TranscriptionConfigError(
            "Audio transcription requires an OpenAI-compatible (Whisper) or Gemini key in "
            "Settings -> AI Connections (or OPENAI_API_KEY / GEMINI_API_KEY in .env)."
        )

    with tempfile.TemporaryDirectory(prefix="cadence_audio_") as tmpdir:
        tmp = Path(tmpdir)
        raw_path = tmp / f"input{ext}"
        raw_path.write_bytes(audio_bytes)
        upload_bytes, upload_name, upload_mime = _normalize_audio_with_ffmpeg(raw_path, tmp, ext)

    if tr_proto == "openai":
        return await _transcribe_openai(
            upload_bytes,
            upload_name,
            upload_mime,
            base_url=tr_base_url,
            api_key=tr_api_key,
            model=tr_model,
        )
    return await _transcribe_gemini(
        upload_bytes,
        upload_mime,
        base_url=tr_base_url,
        api_key=tr_api_key,
        model=tr_model,
    )


async def _transcribe_openai(
    audio_bytes: bytes,
    filename: str,
    mime_type: str,
    *,
    base_url: str,
    api_key: str,
    model: str,
) -> str:
    url = f"{normalize_openai_base_url(base_url)}/audio/transcriptions"
    headers: dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    files = {"file": (filename, audio_bytes, mime_type)}
    data = {
        "model": model or "whisper-1",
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


async def _transcribe_gemini(
    audio_bytes: bytes,
    mime_type: str,
    *,
    base_url: str,
    api_key: str,
    model: str,
) -> str:
    b64 = base64.b64encode(audio_bytes).decode("ascii")
    url = (
        f"{base_url.rstrip('/')}/v1beta/models/"
        f"{model or 'gemini-2.5-flash'}:generateContent"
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
            params={"key": api_key},
            headers={"Content-Type": "application/json"},
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()

    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    return "".join(p.get("text", "") for p in parts).strip()
