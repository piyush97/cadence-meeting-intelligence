"""OpenAI-compatible LLM & Embedding provider (OpenAI, OpenRouter, CLIProxyAPI, 9Router, Ollama /v1)."""

from __future__ import annotations

import httpx
import numpy as np

from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse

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


def _extract_choice_text(choice: dict) -> str:
    content = (choice.get("message") or {}).get("content", "")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") in (None, "text", "output_text"):
                parts.append(str(item.get("text") or ""))
            elif isinstance(item, str):
                parts.append(item)
        return "".join(parts).strip()
    return str(content or "").strip()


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
