"""Anthropic-compatible Messages API LLM provider (Anthropic, CLIProxyAPI, custom proxies)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx

from app.providers.base import LLMProvider, LLMResponse, LLMStreamChunk

_ANTHROPIC_SUFFIXES = ("/messages", "/models")


def build_anthropic_endpoint(base_url: str, path: str) -> str:
    """Normalize an Anthropic-compatible base URL into `/v1/<path>` without double `/v1`."""
    clean = base_url.strip().rstrip("/")
    clean_path = path.lstrip("/")
    for suffix in _ANTHROPIC_SUFFIXES:
        if clean.endswith(suffix):
            clean = clean[: -len(suffix)].rstrip("/")
            break

    if clean.endswith("/v1"):
        return f"{clean}/{clean_path}"
    return f"{clean}/v1/{clean_path}"


def build_anthropic_headers(
    api_key: str,
    anthropic_version: str = "2023-06-01",
) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "anthropic-version": anthropic_version,
    }
    if api_key:
        headers["x-api-key"] = api_key
    return headers


def _prepare_anthropic_messages(
    messages: list[dict[str, str]],
) -> tuple[str | None, list[dict[str, str]]]:
    system_parts: list[str] = []
    turns: list[dict[str, str]] = []

    for msg in messages:
        role = (msg.get("role") or "user").strip().lower()
        content = (msg.get("content") or "").strip()
        if not content:
            continue
        if role == "system":
            system_parts.append(content)
            continue
        norm_role = "assistant" if role == "assistant" else "user"
        if turns and turns[-1]["role"] == norm_role:
            turns[-1]["content"] = f"{turns[-1]['content']}\n\n{content}"
        else:
            turns.append({"role": norm_role, "content": content})

    if not turns:
        turns = [{"role": "user", "content": "Hello"}]
    elif turns[0]["role"] != "user":
        turns.insert(0, {"role": "user", "content": "Continue."})

    system_text = "\n\n".join(system_parts) if system_parts else None
    return system_text, turns


class AnthropicCompatLLMProvider(LLMProvider):
    """Calls any Anthropic Messages-compatible `/v1/messages` endpoint."""

    def __init__(
        self,
        *,
        provider_name: str,
        base_url: str,
        api_key: str,
        model_name: str,
        timeout: float = 45.0,
        anthropic_version: str = "2023-06-01",
    ) -> None:
        self.provider_name = provider_name
        self.base_url = base_url.strip().rstrip("/")
        self.api_key = api_key
        self.model_name = model_name
        self.timeout = timeout
        self.anthropic_version = anthropic_version

    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        system_text, turns = _prepare_anthropic_messages(messages)
        headers = build_anthropic_headers(self.api_key, self.anthropic_version)

        payload: dict = {
            "model": self.model_name,
            "messages": turns,
            "max_tokens": max_tokens,
            "temperature": temperature,
        }
        if system_text:
            payload["system"] = system_text

        url = build_anthropic_endpoint(self.base_url, "messages")
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()

        blocks = data.get("content") or []
        text_parts: list[str] = []
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "text":
                text_parts.append(str(block.get("text") or ""))
            elif isinstance(block, str):
                text_parts.append(block)
        text = "".join(text_parts).strip()
        if not text:
            raise ValueError(f"{self.provider_name} returned empty content")

        usage = data.get("usage") or {}
        return LLMResponse(
            text=text,
            prompt_tokens=int(usage.get("input_tokens") or 0),
            completion_tokens=int(usage.get("output_tokens") or 0),
            model=self.model_name,
            provider=self.provider_name,
        )

    async def chat_stream(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> AsyncIterator[LLMStreamChunk]:
        system_text, turns = _prepare_anthropic_messages(messages)
        headers = build_anthropic_headers(self.api_key, self.anthropic_version)
        payload: dict = {
            "model": self.model_name,
            "messages": turns,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": True,
        }
        if system_text:
            payload["system"] = system_text

        url = build_anthropic_endpoint(self.base_url, "messages")
        stream_timeout = httpx.Timeout(connect=15.0, read=max(self.timeout, 90.0), write=30.0, pool=15.0)
        prompt_tokens = 0
        completion_tokens = 0
        accumulated_chars = 0

        async with httpx.AsyncClient(timeout=stream_timeout) as client:
            async with client.stream("POST", url, headers=headers, json=payload) as resp:
                resp.raise_for_status()
                async for raw_line in resp.aiter_lines():
                    line = raw_line.strip()
                    if not line or not line.startswith("data:"):
                        continue
                    payload_str = line[5:].strip()
                    if not payload_str or payload_str == "[DONE]":
                        continue
                    try:
                        ev = json.loads(payload_str)
                    except json.JSONDecodeError:
                        continue

                    ev_type = ev.get("type")
                    if ev_type == "error":
                        err_obj = ev.get("error") or {}
                        raise ValueError(str(err_obj.get("message") or "Anthropic stream error"))
                    if ev_type == "message_start":
                        msg_usage = (ev.get("message") or {}).get("usage") or {}
                        prompt_tokens = (
                            int(msg_usage.get("input_tokens") or 0)
                            + int(msg_usage.get("cache_creation_input_tokens") or 0)
                            + int(msg_usage.get("cache_read_input_tokens") or 0)
                        )
                    elif ev_type == "content_block_delta":
                        delta_obj = ev.get("delta") or {}
                        if delta_obj.get("type") == "text_delta":
                            text_piece = str(delta_obj.get("text") or "")
                            if text_piece:
                                accumulated_chars += len(text_piece)
                                yield LLMStreamChunk(delta=text_piece)
                    elif ev_type == "message_delta":
                        delta_usage = ev.get("usage") or {}
                        if delta_usage.get("output_tokens") is not None:
                            completion_tokens = int(delta_usage.get("output_tokens") or 0)
                        if delta_usage.get("input_tokens") is not None:
                            prompt_tokens = (
                                int(delta_usage.get("input_tokens") or 0)
                                + int(delta_usage.get("cache_creation_input_tokens") or 0)
                                + int(delta_usage.get("cache_read_input_tokens") or 0)
                            )
                    elif ev_type == "message_stop":
                        break

        if prompt_tokens == 0:
            prompt_tokens = max(1, sum(len(m.get("content", "").split()) for m in messages))
        if completion_tokens == 0 and accumulated_chars > 0:
            completion_tokens = max(1, accumulated_chars // 4)
        yield LLMStreamChunk(
            delta="",
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            done=True,
        )
