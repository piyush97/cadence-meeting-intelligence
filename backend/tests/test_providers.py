"""Unit tests for Anthropic-compatible and OpenAI-compatible provider adapters."""

from __future__ import annotations

import json

import httpx
import pytest

from app.providers.anthropic_compat import (
    AnthropicCompatLLMProvider,
    build_anthropic_endpoint,
)
from app.providers.openai_compat import OpenAICompatLLMProvider


def _patch_async_client(monkeypatch: pytest.MonkeyPatch, handler):
    transport = httpx.MockTransport(handler)
    real_client = httpx.AsyncClient

    class _MockAsyncClient(real_client):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _MockAsyncClient)


@pytest.mark.parametrize(
    ("raw_base", "expected_url"),
    [
        ("https://api.anthropic.com", "https://api.anthropic.com/v1/messages"),
        ("https://api.anthropic.com/v1", "https://api.anthropic.com/v1/messages"),
        ("https://api.anthropic.com/v1/", "https://api.anthropic.com/v1/messages"),
        ("http://127.0.0.1:8317", "http://127.0.0.1:8317/v1/messages"),
        ("http://127.0.0.1:8317/v1/messages", "http://127.0.0.1:8317/v1/messages"),
    ],
)
@pytest.mark.anyio
async def test_anthropic_compat_url_headers_and_messages(
    monkeypatch: pytest.MonkeyPatch, raw_base: str, expected_url: str
):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content.decode())
        return httpx.Response(
            200,
            json={
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "Decision locked."},
                    {"type": "text", "text": " [C1]"},
                ],
                "usage": {"input_tokens": 120, "output_tokens": 14},
            },
        )

    _patch_async_client(monkeypatch, handler)

    provider = AnthropicCompatLLMProvider(
        provider_name="anthropic",
        base_url=raw_base,
        api_key="sk-ant-test-key",
        model_name="claude-sonnet-4-20250514",
    )
    resp = await provider.chat(
        [
            {"role": "system", "content": "System A"},
            {"role": "system", "content": "System B"},
            {"role": "user", "content": "First user"},
            {"role": "user", "content": "Second user"},
            {"role": "assistant", "content": "First reply"},
            {"role": "user", "content": "Final question"},
        ],
        temperature=0.2,
        max_tokens=500,
    )

    assert captured["url"] == expected_url
    assert captured["headers"]["x-api-key"] == "sk-ant-test-key"
    assert captured["headers"]["anthropic-version"] == "2023-06-01"
    assert captured["body"]["system"] == "System A\n\nSystem B"
    assert [m["role"] for m in captured["body"]["messages"]] == [
        "user",
        "assistant",
        "user",
    ]
    assert captured["body"]["messages"][0]["content"] == "First user\n\nSecond user"
    assert resp.text == "Decision locked. [C1]"
    assert resp.prompt_tokens == 120
    assert resp.completion_tokens == 14
    assert resp.provider == "anthropic"


@pytest.mark.parametrize(
    ("raw_base", "expected_url"),
    [
        ("https://api.openai.com/v1", "https://api.openai.com/v1/chat/completions"),
        ("https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/chat/completions"),
        ("https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1/chat/completions"),
        ("http://127.0.0.1:8317/v1/", "http://127.0.0.1:8317/v1/chat/completions"),
    ],
)
@pytest.mark.anyio
async def test_openai_compat_url_openrouter_headers_and_list_content(
    monkeypatch: pytest.MonkeyPatch, raw_base: str, expected_url: str
):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["headers"] = dict(request.headers)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": [
                                {"type": "text", "text": "Part 1"},
                                {"type": "text", "text": " Part 2"},
                            ]
                        }
                    }
                ],
                "usage": {"prompt_tokens": 50, "completion_tokens": 8},
            },
        )

    _patch_async_client(monkeypatch, handler)

    provider = OpenAICompatLLMProvider(
        provider_name="openrouter",
        base_url=raw_base,
        api_key="sk-or-test-key",
        model_name="openai/gpt-4o-mini",
    )
    resp = await provider.chat([{"role": "user", "content": "Hello"}])

    assert captured["url"] == expected_url
    assert captured["headers"]["authorization"] == "Bearer sk-or-test-key"
    if "openrouter.ai" in raw_base:
        assert captured["headers"]["http-referer"]
        assert captured["headers"]["x-title"] == "Cadence"
    assert resp.text == "Part 1 Part 2"
    assert resp.prompt_tokens == 50
    assert resp.completion_tokens == 8


def test_anthropic_endpoint_strips_messages_when_building_models():
    assert (
        build_anthropic_endpoint("https://api.anthropic.com/v1/messages", "models")
        == "https://api.anthropic.com/v1/models"
    )
    assert (
        build_anthropic_endpoint("https://api.anthropic.com/v1/models", "messages")
        == "https://api.anthropic.com/v1/messages"
    )
