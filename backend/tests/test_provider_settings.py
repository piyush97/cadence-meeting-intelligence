"""Integration tests for persistent BYOK provider settings, connection test, and model listing."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path, **setting_overrides) -> TestClient:
    defaults = dict(
        cadence_db_path=str(tmp_path / "settings_test.db"),
        cadence_provider="local",
        openai_api_key="",
        gemini_api_key="",
        ninerouter_key="",
    )
    defaults.update(setting_overrides)
    return TestClient(create_app(Settings(**defaults)))


def _patch_async_client(monkeypatch: pytest.MonkeyPatch, handler):
    transport = httpx.MockTransport(handler)
    real_client = httpx.AsyncClient

    class _MockAsyncClient(real_client):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _MockAsyncClient)


def test_get_provider_settings_defaults_and_presets(tmp_path: Path):
    with _make_client(tmp_path) as client:
        resp = client.get("/api/settings/providers")
        assert resp.status_code == 200
        data = resp.json()
        assert data["chat"]["protocol"] == "local"
        assert data["chat"]["has_api_key"] is False
        assert data["chat"]["api_key_preview"] == ""
        assert data["embeddings"]["mode"] == "local"
        assert data["transcription"]["mode"] == "none"

        preset_ids = {p["id"] for p in data["presets"]}
        for expected in (
            "local",
            "openai",
            "anthropic",
            "openrouter",
            "cliproxyapi",
            "gemini",
            "ollama",
        ):
            assert expected in preset_ids


def test_put_anthropic_persists_across_restart_and_masks_secret(tmp_path: Path):
    secret = "sk-ant-api03-supersecretvalue9876"
    with _make_client(tmp_path) as client:
        put_res = client.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "anthropic",
                    "protocol": "anthropic",
                    "base_url": "https://api.anthropic.com",
                    "api_key": secret,
                    "model": "claude-sonnet-4-20250514",
                },
                "embeddings": {
                    "mode": "local",
                    "base_url": "",
                    "model": "hash-ngram-256",
                },
                "transcription": {
                    "mode": "none",
                    "base_url": "",
                    "model": "",
                },
            },
        )
        assert put_res.status_code == 200
        body = put_res.json()
        assert secret not in json.dumps(body)
        assert body["settings"]["chat"]["has_api_key"] is True
        assert body["settings"]["chat"]["api_key_preview"].endswith("9876")
        assert body["settings"]["chat"]["protocol"] == "anthropic"

        # Health should reflect the hot-swapped provider immediately
        health = client.get("/api/health").json()
        assert health["llm_provider"] == "anthropic"
        assert health["llm_model"] == "claude-sonnet-4-20250514"
        assert health["embedding_provider"] == "local"

    # Second app instance reading the same SQLite DB must retain the config
    with _make_client(tmp_path) as client2:
        got = client2.get("/api/settings/providers").json()
        assert got["chat"]["preset"] == "anthropic"
        assert got["chat"]["protocol"] == "anthropic"
        assert got["chat"]["has_api_key"] is True
        assert secret not in json.dumps(got)
        assert client2.get("/api/health").json()["llm_provider"] == "anthropic"

        # Updating model with api_key=None preserves the stored secret
        update_model = client2.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "anthropic",
                    "protocol": "anthropic",
                    "base_url": "https://api.anthropic.com",
                    "api_key": None,
                    "model": "claude-haiku-4-5",
                }
            },
        )
        assert update_model.status_code == 200
        assert update_model.json()["settings"]["chat"]["has_api_key"] is True
        assert update_model.json()["settings"]["chat"]["model"] == "claude-haiku-4-5"

        # Passing clear_api_key=True clears it
        cleared = client2.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "anthropic",
                    "protocol": "anthropic",
                    "base_url": "https://api.anthropic.com",
                    "clear_api_key": True,
                    "model": "claude-haiku-4-5",
                }
            },
        )
        assert cleared.status_code == 200
        assert cleared.json()["settings"]["chat"]["has_api_key"] is False


def test_openrouter_and_cliproxyapi_configs_with_local_embeddings(tmp_path: Path):
    with _make_client(tmp_path) as client:
        or_res = client.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "openrouter",
                    "protocol": "openai",
                    "base_url": "https://openrouter.ai/api/v1",
                    "api_key": "sk-or-v1-abc123456789",
                    "model": "anthropic/claude-3.5-sonnet",
                },
                "embeddings": {"mode": "local"},
                "transcription": {"mode": "none"},
            },
        )
        assert or_res.status_code == 200
        h1 = client.get("/api/health").json()
        assert h1["llm_provider"] == "openrouter"
        assert h1["llm_model"] == "anthropic/claude-3.5-sonnet"
        assert h1["embedding_provider"] == "local"

        cli_res = client.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "cliproxyapi",
                    "protocol": "anthropic",
                    "base_url": "http://127.0.0.1:8317",
                    "api_key": "cliproxy-local-key-1234",
                    "model": "claude-sonnet-4-20250514",
                },
                "embeddings": {"mode": "local"},
                "transcription": {"mode": "none"},
            },
        )
        assert cli_res.status_code == 200
        h2 = client.get("/api/health").json()
        assert h2["llm_provider"] == "cliproxyapi"
        assert h2["embedding_provider"] == "local"


def test_provider_connection_test_and_redaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    secret = "sk-secret-token-never-leak-9999"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.headers.get("x-api-key") == secret:
            return httpx.Response(
                401,
                json={"error": {"message": f"Invalid key {secret}"}},
            )
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "ok"}}],
                    "usage": {"prompt_tokens": 3, "completion_tokens": 1},
                },
            )
        return httpx.Response(404)

    _patch_async_client(monkeypatch, handler)

    with _make_client(tmp_path) as client:
        local_test = client.post("/api/settings/providers/test", json={"target": "chat"})
        assert local_test.status_code == 200
        assert local_test.json()["ok"] is True

        ok_test = client.post(
            "/api/settings/providers/test",
            json={
                "target": "chat",
                "chat": {
                    "preset": "openai",
                    "protocol": "openai",
                    "base_url": "https://api.openai.com/v1",
                    "api_key": "sk-good-key-123456",
                    "model": "gpt-4o-mini",
                },
            },
        )
        assert ok_test.status_code == 200
        assert ok_test.json()["ok"] is True

        fail_test = client.post(
            "/api/settings/providers/test",
            json={
                "target": "chat",
                "chat": {
                    "preset": "anthropic",
                    "protocol": "anthropic",
                    "base_url": "https://api.anthropic.com",
                    "api_key": secret,
                    "model": "claude-sonnet-4-20250514",
                },
            },
        )
        assert fail_test.status_code == 200
        fail_body = fail_test.json()
        assert fail_body["ok"] is False
        assert secret not in json.dumps(fail_body)


def test_provider_models_discovery_for_openai_anthropic_gemini(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "openrouter.ai" in url and url.endswith("/models"):
            return httpx.Response(
                200,
                json={"data": [{"id": "openai/gpt-4o-mini"}, {"id": "anthropic/claude-3.5-sonnet"}]},
            )
        if "anthropic.com" in url and url.endswith("/v1/models"):
            return httpx.Response(
                200,
                json={"data": [{"id": "claude-sonnet-4-20250514"}, {"id": "claude-haiku-4-5"}]},
            )
        if "generativelanguage.googleapis.com" in url and "/v1beta/models" in url:
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-2.5-flash",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/text-embedding-004",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                    ]
                },
            )
        return httpx.Response(404)

    _patch_async_client(monkeypatch, handler)

    with _make_client(tmp_path) as client:
        r_or = client.post(
            "/api/settings/providers/models",
            json={
                "protocol": "openai",
                "base_url": "https://openrouter.ai/api/v1",
                "api_key": "sk-or-test-1234",
                "section": "chat",
            },
        )
        assert r_or.status_code == 200
        assert r_or.json()["ok"] is True
        assert "openai/gpt-4o-mini" in r_or.json()["models"]

        r_ant = client.post(
            "/api/settings/providers/models",
            json={
                "protocol": "anthropic",
                "base_url": "https://api.anthropic.com",
                "api_key": "sk-ant-test-1234",
                "section": "chat",
            },
        )
        assert r_ant.status_code == 200
        assert r_ant.json()["ok"] is True
        assert "claude-sonnet-4-20250514" in r_ant.json()["models"]

        r_gem = client.post(
            "/api/settings/providers/models",
            json={
                "protocol": "gemini",
                "base_url": "https://generativelanguage.googleapis.com",
                "api_key": "AIzaSyTest123456",
                "section": "chat",
            },
        )
        assert r_gem.status_code == 200
        assert r_gem.json()["ok"] is True
        assert "gemini-2.5-flash" in r_gem.json()["models"]
        assert "text-embedding-004" not in r_gem.json()["models"]


def test_models_endpoint_does_not_forward_saved_key_to_different_host(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    saved_openai_key = "sk-saved-openai-key-5555"
    seen_headers: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(dict(request.headers))
        return httpx.Response(200, json={"data": [{"id": "custom/model"}]})

    _patch_async_client(monkeypatch, handler)

    with _make_client(tmp_path) as client:
        client.put(
            "/api/settings/providers",
            json={
                "chat": {
                    "preset": "openai",
                    "protocol": "openai",
                    "base_url": "https://api.openai.com/v1",
                    "api_key": saved_openai_key,
                    "model": "gpt-4o-mini",
                }
            },
        )
        res = client.post(
            "/api/settings/providers/models",
            json={
                "protocol": "openai",
                "base_url": "https://openrouter.ai/api/v1",
                "api_key": None,
                "section": "chat",
            },
        )
        assert res.status_code == 200
        assert seen_headers
        assert "authorization" not in seen_headers[-1]
