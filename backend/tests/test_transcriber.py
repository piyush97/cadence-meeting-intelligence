"""Tests for runtime BYOK audio transcription and ffmpeg-absent MIME preservation."""

from __future__ import annotations

import shutil
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.ingestion.transcriber import TranscriptionConfigError, transcribe_audio_bytes
from app.main import create_app
from app.services.provider_config import (
    ChatProviderConfig,
    EmbeddingProviderConfig,
    RuntimeProviderConfig,
    TranscriptionProviderConfig,
    resolve_effective_transcription,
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


def test_upload_audio_502_redacts_gemini_api_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    secret = "AIzaSyGeminiLeakTest999888777"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, request=request, json={"error": f"bad {secret}"})

    _patch_async_client(monkeypatch, handler)

    settings = Settings(
        cadence_db_path=str(tmp_path / "redact_test.db"),
        cadence_provider="local",
        openai_api_key="",
        gemini_api_key=secret,
        ninerouter_key="",
    )
    with TestClient(create_app(settings)) as client:
        res = client.post(
            "/api/meetings/upload-audio",
            files={"file": ("clip.wav", b"RIFF0000WAVEfmt ", "audio/wav")},
            data={"title": "Leak Check"},
        )
        assert res.status_code == 502
        assert secret not in res.json()["detail"]


@pytest.mark.anyio
async def test_openai_transcribe_falls_back_to_chat_input_audio_on_404(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if request.url.path.endswith("/audio/transcriptions"):
            return httpx.Response(404, request=request)
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(
                200,
                request=request,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": "[00:00] Speaker 1: Fallback multimodal transcript."
                            }
                        }
                    ]
                },
            )
        return httpx.Response(404, request=request)

    _patch_async_client(monkeypatch, handler)

    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(
            preset="cliproxyapi",
            protocol="openai",
            base_url="http://192.168.0.45:8317/v1",
            api_key="proxy-key",
            model="gemini-2.5-flash",
        ),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="openai",
            base_url="http://192.168.0.45:8317/v1",
            api_key="proxy-key",
            model="whisper-1",
        ),
    )
    out = await transcribe_audio_bytes(
        b"RIFF0000WAVEfmt ",
        "recording.wav",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert "Fallback multimodal transcript." in out
    assert seen_urls == [
        "http://192.168.0.45:8317/v1/audio/transcriptions",
        "http://192.168.0.45:8317/v1/chat/completions",
    ]


@pytest.mark.anyio
async def test_openai_transcribe_retries_json_when_verbose_json_rejected_400(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(
                400,
                request=request,
                json={"error": {"message": "response_format verbose_json not supported"}},
            )
        return httpx.Response(200, request=request, json={"text": "Recovered transcript"})

    _patch_async_client(monkeypatch, handler)

    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(preset="local"),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="openai",
            base_url="https://api.openai.com/v1",
            api_key="sk-test-1234",
            model="gpt-4o-mini-transcribe",
        ),
    )
    out = await transcribe_audio_bytes(
        b"RIFF0000WAVEfmt ",
        "recording.wav",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert out == "[00:00] Speaker 1: Recovered transcript"
    assert calls == 2


@pytest.mark.anyio
async def test_openai_chat_audio_mode_sends_input_audio_directly(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append({"url": str(request.url), "body": request.content.decode()})
        return httpx.Response(
            200,
            request=request,
            json={"choices": [{"message": {"content": "[00:00] Speaker 1: Direct LAN audio."}}]},
        )

    _patch_async_client(monkeypatch, handler)

    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(preset="local"),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="openai_chat_audio",
            base_url="http://192.168.0.45:8317/v1",
            api_key="",
            model="gemini-2.5-flash",
        ),
    )
    out = await transcribe_audio_bytes(
        b"RIFF0000WAVEfmt ",
        "recording.wav",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert "Direct LAN audio." in out
    assert len(captured) == 1
    assert captured[0]["url"] == "http://192.168.0.45:8317/v1/chat/completions"
    assert '"input_audio"' in captured[0]["body"]


@pytest.mark.anyio
async def test_gemini_transcribe_normalizes_v1_url_and_skips_thought_parts(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    seen_url = ""

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal seen_url
        seen_url = str(request.url)
        return httpx.Response(
            200,
            request=request,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"thought": True, "text": "internal chain of thought"},
                                {"text": "[00:00] Speaker 1: Actual spoken words"},
                            ]
                        }
                    }
                ]
            },
        )

    _patch_async_client(monkeypatch, handler)

    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(preset="local"),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="gemini",
            base_url="http://192.168.0.45:8317/v1",
            api_key="proxy-key",
            model="gemini-2.5-flash",
        ),
    )
    out = await transcribe_audio_bytes(
        b"RIFF0000WAVEfmt ",
        "recording.wav",
        Settings(cadence_provider="local"),
        provider_config=cfg,
    )
    assert seen_url.startswith("http://192.168.0.45:8317/v1beta/models/gemini-2.5-flash:generateContent")
    assert "internal chain" not in out
    assert out == "[00:00] Speaker 1: Actual spoken words"


def test_transcription_reuses_chat_key_on_same_host_even_when_chat_is_anthropic():
    cfg = RuntimeProviderConfig(
        chat=ChatProviderConfig(
            preset="cliproxyapi",
            protocol="anthropic",
            base_url="http://192.168.0.45:8317",
            api_key="shared-proxy-key",
            model="claude-sonnet-4-6",
        ),
        embeddings=EmbeddingProviderConfig(mode="local"),
        transcription=TranscriptionProviderConfig(
            mode="openai_chat_audio",
            base_url="http://192.168.0.45:8317/v1",
            api_key="",
            model="gemini-2.5-flash",
        ),
    )
    proto, url, key, model = resolve_effective_transcription(cfg)
    assert proto == "openai_chat_audio"
    assert url == "http://192.168.0.45:8317/v1"
    assert key == "shared-proxy-key"
    assert model == "gemini-2.5-flash"
