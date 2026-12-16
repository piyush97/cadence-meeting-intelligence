"""OpenAI-compatible LLM & Embedding provider (OpenAI, OpenRouter, CLIProxyAPI, 9Router, Ollama /v1)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx
import numpy as np

from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse, LLMStreamChunk

_OPENAI_SUFFIXES = (
    "/chat/completions",
    "/embeddings",
    "/audio/transcriptions",
    "/models",
)


def normalize_openai_base_url(base_url: str) -> str:
    """Trim trailing slashes and accidental endpoint suffixes while preserving version/path prefixes."""
    clean = base_url.strip().rstrip("/")
    for suffix in _OPENAI_SUFFIXES:
        if clean.endswith(suffix):
            clean = clean[: -len(suffix)].rstrip("/")
            break
    return clean


def build_openai_headers(base_url: str, api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if "openrouter.ai" in base_url.lower():
        headers["HTTP-Referer"] = "https://github.com/piyush97/cadence-meeting-intelligence"
        headers["X-Title"] = "Cadence"
    return headers


def _extract_text_parts(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") in (None, "text", "output_text"):
                parts.append(str(item.get("text") or ""))
            elif isinstance(item, str):
                parts.append(item)
        return "".join(parts)
    return str(content or "")


def _extract_choice_text(choice: dict) -> str:
    content = (choice.get("message") or {}).get("content", "")
    return _extract_text_parts(content).strip()


class OpenAICompatLLMProvider(LLMProvider):
    def __init__(
        self,
        *,
        provider_name: str,
        base_url: str,
        api_key: str,
        model_name: str,
        timeout: float = 45.0,
    ) -> None:
        self.provider_name = provider_name
        self.base_url = normalize_openai_base_url(base_url)
        self.api_key = api_key
        self.model_name = model_name
        self.timeout = timeout

    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        headers = build_openai_headers(self.base_url, self.api_key)

        payload = {
            "model": self.model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(
                f"{self.base_url}/chat/completions",
                headers=headers,
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()

        choices = data.get("choices") or []
        if not choices:
            raise ValueError(f"{self.provider_name} returned empty choices")
        text = _extract_choice_text(choices[0])
        usage = data.get("usage") or {}
        return LLMResponse(
            text=text,
            prompt_tokens=int(usage.get("prompt_tokens") or 0),
            completion_tokens=int(usage.get("completion_tokens") or 0),
            model=self.model_name,
            provider=self.provider_name,
        )

    async def chat_stream(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> AsyncIterator[LLMStreamChunk]:
        headers = build_openai_headers(self.base_url, self.api_key)
        payload = {
            "model": self.model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": True,
            # Ask for a final usage chunk so traces carry real token counts.
            "stream_options": {"include_usage": True},
        }
        stream_timeout = httpx.Timeout(connect=15.0, read=max(self.timeout, 90.0), write=30.0, pool=15.0)
        prompt_tokens = 0
        completion_tokens = 0
        accumulated_chars = 0

        async with httpx.AsyncClient(timeout=stream_timeout) as client:
            plain_payload = {k: v for k, v in payload.items() if k != "stream_options"}
            for attempt_payload in (payload, plain_payload):
                async with client.stream(
                    "POST",
                    f"{self.base_url}/chat/completions",
                    headers=headers,
                    json=attempt_payload,
                ) as resp:
                    if attempt_payload is not plain_payload and resp.status_code in (400, 422):
                        # Some OpenAI-compatible servers reject stream_options; retry without it.
                        await resp.aread()
                        continue
                    resp.raise_for_status()
                    async for raw_line in resp.aiter_lines():
                        line = raw_line.strip()
                        if not line or not line.startswith("data:"):
                            continue
                        payload_str = line[5:].strip()
                        if payload_str == "[DONE]":
                            break
                        try:
                            chunk_data = json.loads(payload_str)
                        except json.JSONDecodeError:
                            continue
                        if isinstance(chunk_data.get("error"), dict):
                            err_msg = chunk_data["error"].get("message") or "Upstream stream error"
                            raise ValueError(str(err_msg))
                        usage = chunk_data.get("usage") or {}
                        if usage:
                            prompt_tokens = int(usage.get("prompt_tokens") or prompt_tokens)
                            completion_tokens = int(usage.get("completion_tokens") or completion_tokens)
                        choices = chunk_data.get("choices") or []
                        if not choices:
                            continue
                        delta_obj = choices[0].get("delta") or {}
                        delta_text = _extract_text_parts(delta_obj.get("content", ""))
                        if delta_text:
                            accumulated_chars += len(delta_text)
                            yield LLMStreamChunk(delta=delta_text)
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


class OpenAICompatEmbeddingProvider(EmbeddingProvider):
    def __init__(
        self,
        *,
        provider_name: str,
        base_url: str,
        api_key: str,
        model_name: str,
        timeout: float = 30.0,
    ) -> None:
        self.provider_name = provider_name
        self.base_url = normalize_openai_base_url(base_url)
        self.api_key = api_key
        self.model_name = model_name
        self.timeout = timeout

    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        if not texts:
            return []
        headers = build_openai_headers(self.base_url, self.api_key)

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(
                f"{self.base_url}/embeddings",
                headers=headers,
                json={"model": self.model_name, "input": texts},
            )
            resp.raise_for_status()
            data = resp.json()

        items = sorted(data.get("data", []), key=lambda x: x.get("index", 0))
        vectors: list[np.ndarray] = []
        for item in items:
            arr = np.asarray(item["embedding"], dtype=np.float32)
            norm = float(np.linalg.norm(arr))
            if norm > 1e-8:
                arr = arr / norm
            vectors.append(arr)
        return vectors
