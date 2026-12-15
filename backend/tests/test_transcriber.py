"""Tests for runtime BYOK audio transcription and ffmpeg-absent MIME preservation."""

from __future__ import annotations

import shutil

import httpx
import pytest

from app.config import Settings
from app.ingestion.transcriber import TranscriptionConfigError, transcribe_audio_bytes
from app.services.provider_config import (
    ChatProviderConfig,
    EmbeddingProviderConfig,
    RuntimeProviderConfig,
    TranscriptionProviderConfig,
)


def _patch_async_client(monkeypatch: pytest.MonkeyPatch, handler):
    transport = httpx.MockTransport(handler)
    real_client = httpx.AsyncClient

    class _MockAsyncClient(real_client):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _MockAsyncClient)


@pytest.mark.anyio
async def test_transcribe_preserves_wav_and_mp4_mime_when_ffmpeg_absent(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body_bytes = request.content
        captured.append(
            {
                "url": str(request.url),
                "auth": request.headers.get("authorization"),
                "body": body_bytes,
            }
        )
        return httpx.Response(
            200,
            json={
                "segments": [
                    {"start": 0.0, "text": "Hello from runtime whisper."},
                ]
            },
        )

    _patch_async_client(monkeypatch, handler)

    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(
            preset="anthropic",
            protocol="anthropic",
            base_url="https://api.anthropic.com",
            api_key="sk-ant-chat",
            model="claude-sonnet-4-20250514",
        ),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="openai",
            base_url="https://api.groq.com/openai/v1",
            api_key="gsk_test_whisper_key",
            model="whisper-large-v3-turbo",
        ),
    )

    out_wav = await transcribe_audio_bytes(
        b"RIFF0000WAVEfmt ",
        "recording.wav",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert "[00:00] Speaker 1: Hello from runtime whisper." in out_wav
    assert captured[0]["url"] == "https://api.groq.com/openai/v1/audio/transcriptions"
    assert captured[0]["auth"] == "Bearer gsk_test_whisper_key"
    assert b'filename="recording.wav"' in captured[0]["body"]
    assert b"Content-Type: audio/wav" in captured[0]["body"]

    # Safari/WKWebView recordings often use audio/mp4 (.mp4)
    out_mp4 = await transcribe_audio_bytes(
        b"ftypisom",
        "voice.mp4",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert "Hello from runtime whisper." in out_mp4
    assert b'filename="recording.mp4"' in captured[1]["body"]
    assert b"Content-Type: audio/mp4" in captured[1]["body"]


@pytest.mark.anyio
async def test_transcribe_raises_clear_error_when_unconfigured():
    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(
            preset="anthropic",
            protocol="anthropic",
            base_url="https://api.anthropic.com",
            api_key="sk-ant-123",
            model="claude-sonnet-4-20250514",
        ),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(mode="none"),
    )
    with pytest.raises(TranscriptionConfigError) as exc:
        await transcribe_audio_bytes(
            b"RIFF0000WAVEfmt ",
            "clip.wav",
            Settings(cadence_provider="local"),
            provider_config=cfg,
        )
    msg = str(exc.value)
    assert "OPENAI_API_KEY" in msg
    assert "Settings" in msg
