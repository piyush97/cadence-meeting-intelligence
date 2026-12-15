"""Voice-to-transcript audio pipeline (ffmpeg normalization + Whisper/Multimodal/Gemini)."""

from __future__ import annotations

import base64
import io
import re
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path

import httpx

from app.config import Settings
from app.ingestion.parser import format_timestamp
from app.logging_utils import get_logger
from app.providers.gemini import extract_gemini_text, normalize_gemini_base_url
from app.providers.openai_compat import (
    _extract_choice_text,
    build_openai_headers,
    normalize_openai_base_url,
)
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

_MIME_TO_INPUT_AUDIO_FORMAT: dict[str, str] = {
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "mp4",
    "audio/x-m4a": "m4a",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/webm": "webm",
}

_TRANSCRIBE_PROMPT = (
    "Transcribe this meeting recording accurately. Format every turn on its own line as "
    "'[MM:SS] Speaker N: transcript text'. Distinguish speakers when voices change. "
    "If the audio is silent or contains no speech, output '[00:00] Speaker 1: (No speech detected)'."
)


class TranscriptionConfigError(RuntimeError):
    """Raised when no audio transcription provider key is configured."""


def make_silence_wav_bytes(duration_sec: float = 0.25) -> bytes:
    """Create a tiny valid 16 kHz mono PCM WAV clip for endpoint probes."""
    frames = max(1, int(16000 * duration_sec))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * frames)
    return buf.getvalue()


def _strip_code_fences(text: str) -> str:
    clean = text.strip()
    if clean.startswith("```"):
        clean = re.sub(r"^```[a-zA-Z0-9_-]*\s*|\s*```$", "", clean, flags=re.DOTALL).strip()
    return clean


def _is_chat_audio_model(model: str) -> bool:
    low = (model or "").strip().lower()
    if not low or "whisper" in low or "transcribe" in low:
        return False
    return any(tok in low for tok in ("gemini", "gpt-4o", "audio", "voxtral", "/"))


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
            "Audio transcription requires an OpenAI-compatible (Whisper / Multimodal Chat Audio) or Gemini key in "
            "Settings -> AI Connections (or OPENAI_API_KEY / GEMINI_API_KEY in .env)."
        )

    with tempfile.TemporaryDirectory(prefix="cadence_audio_") as tmpdir:
        tmp = Path(tmpdir)
        raw_path = tmp / f"input{ext}"
        raw_path.write_bytes(audio_bytes)
        upload_bytes, upload_name, upload_mime = _normalize_audio_with_ffmpeg(raw_path, tmp, ext)

    if tr_proto == "openai_chat_audio":
        return await _transcribe_openai_chat_audio(
            upload_bytes,
            upload_mime,
            base_url=tr_base_url,
            api_key=tr_api_key,
            model=tr_model,
        )

    if tr_proto == "openai":
        chat_model = resolved.chat.model
        fallback_model = (
            chat_model
            if chat_model
            and chat_model != "extractive-grounded-v1"
            and "whisper" not in chat_model.lower()
            and "claude" not in chat_model.lower()
            else "gemini-2.5-flash"
        )
        return await _transcribe_openai(
            upload_bytes,
            upload_name,
            upload_mime,
            base_url=tr_base_url,
            api_key=tr_api_key,
            model=tr_model,
            fallback_chat_model=fallback_model,
        )

    return await _transcribe_gemini(
        upload_bytes,
        upload_mime,
        base_url=tr_base_url,
        api_key=tr_api_key,
        model=tr_model,
    )


async def _transcribe_openai_chat_audio(
    audio_bytes: bytes,
    mime_type: str,
    *,
    base_url: str,
    api_key: str,
    model: str,
) -> str:
    b64 = base64.b64encode(audio_bytes).decode("ascii")
    fmt = _MIME_TO_INPUT_AUDIO_FORMAT.get(mime_type.lower(), "wav")
    norm_url = normalize_openai_base_url(base_url)
    url = f"{norm_url}/chat/completions"
    headers = build_openai_headers(norm_url, api_key)
    payload = {
        "model": model or "gemini-2.5-flash",
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": _TRANSCRIBE_PROMPT},
                    {"type": "input_audio", "input_audio": {"data": b64, "format": fmt}},
                ],
            }
        ],
        "temperature": 0.1,
        "max_tokens": 4096,
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()

    choices = data.get("choices") or []
    if not choices:
        raise ValueError("Multimodal audio endpoint returned empty choices")
    text = _strip_code_fences(_extract_choice_text(choices[0]))
    if not text:
        return ""
    if not text.startswith("["):
        return f"[00:00] Speaker 1: {text}"
    return text


async def _transcribe_openai(
    audio_bytes: bytes,
    filename: str,
    mime_type: str,
    *,
    base_url: str,
    api_key: str,
    model: str,
    fallback_chat_model: str = "gemini-2.5-flash",
) -> str:
    if _is_chat_audio_model(model):
        return await _transcribe_openai_chat_audio(
            audio_bytes,
            mime_type,
            base_url=base_url,
            api_key=api_key,
            model=model,
        )

    norm_url = normalize_openai_base_url(base_url)
    url = f"{norm_url}/audio/transcriptions"
    headers: dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if "openrouter.ai" in norm_url.lower():
        headers["HTTP-Referer"] = "https://github.com/piyush97/cadence-meeting-intelligence"
        headers["X-Title"] = "Cadence"

    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            url,
            headers=headers,
            files={"file": (filename, audio_bytes, mime_type)},
            data={"model": model or "whisper-1", "response_format": "verbose_json"},
        )
        if resp.status_code == 400:
            resp = await client.post(
                url,
                headers=headers,
                files={"file": (filename, audio_bytes, mime_type)},
                data={"model": model or "whisper-1", "response_format": "json"},
            )
        if resp.status_code in (404, 405, 501):
            logger.info(
                "Endpoint returned %s on /audio/transcriptions; falling back to multimodal chat audio",
                resp.status_code,
            )
            chosen_model = (
                model if (model and "whisper" not in model.lower()) else fallback_chat_model
            )
            try:
                return await _transcribe_openai_chat_audio(
                    audio_bytes,
                    mime_type,
                    base_url=base_url,
                    api_key=api_key,
                    model=chosen_model,
                )
            except Exception as exc:
                raise RuntimeError(
                    f"/audio/transcriptions returned HTTP {resp.status_code} on {norm_url}, and "
                    f"multimodal chat audio fallback ({chosen_model}) failed: {exc}. "
                    "Switch Audio Transcription to 'Multimodal Chat Audio (/chat/completions)' with an "
                    "audio-capable model (e.g. gemini-2.5-flash) or Google Gemini."
                ) from exc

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
    norm_base = normalize_gemini_base_url(base_url)
    url = f"{norm_base}/v1beta/models/{model or 'gemini-2.5-flash'}:generateContent"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["x-goog-api-key"] = api_key
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": _TRANSCRIBE_PROMPT},
                    {"inlineData": {"mimeType": mime_type, "data": b64}},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.1},
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            url,
            params={"key": api_key} if api_key else None,
            headers=headers,
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()

    text = _strip_code_fences(extract_gemini_text(data))
    if not text:
        return ""
    if not text.startswith("["):
        return f"[00:00] Speaker 1: {text}"
    return text
