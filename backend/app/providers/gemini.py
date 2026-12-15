"""Google Gemini LLM & Embedding provider via REST API."""

from __future__ import annotations

import httpx
import numpy as np

from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse


def normalize_gemini_base_url(base_url: str) -> str:
    """Strip trailing slashes and `/v1` or `/v1beta` suffixes so `/v1beta/...` builds cleanly."""
    clean = base_url.strip().rstrip("/")
    for suffix in ("/v1beta", "/v1"):
        if clean.endswith(suffix):
            clean = clean[: -len(suffix)].rstrip("/")
            break
    return clean


def extract_gemini_text(data: dict) -> str:
    """Extract non-thought response text from Gemini candidates."""
    candidates = data.get("candidates") or []
    if not candidates:
        return ""
    parts = candidates[0].get("content", {}).get("parts", [])
    visible = [str(p.get("text", "")) for p in parts if not p.get("thought")]
    if visible:
        return "".join(visible).strip()
    return "".join(str(p.get("text", "")) for p in parts).strip()


class GeminiLLMProvider(LLMProvider):
    provider_name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        model_name: str,
        timeout: float = 45.0,
    ) -> None:
        self.api_key = api_key
        self.base_url = normalize_gemini_base_url(base_url)
        self.model_name = model_name
        self.timeout = timeout

    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        system_parts: list[str] = []
        contents: list[dict] = []
        for msg in messages:
            role = msg.get("role", "user")
            content = msg.get("content", "")
            if role == "system":
                system_parts.append(content)
            elif role == "assistant":
                contents.append({"role": "model", "parts": [{"text": content}]})
            else:
                contents.append({"role": "user", "parts": [{"text": content}]})

        payload: dict = {
            "contents": contents,
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_tokens,
            },
        }
        if system_parts:
            payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}

        url = f"{self.base_url}/v1beta/models/{self.model_name}:generateContent"
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(
                url,
                params={"key": self.api_key},
                headers={"Content-Type": "application/json"},
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()

        candidates = data.get("candidates") or []
        if not candidates:
            raise ValueError("Gemini returned no candidates")
        text = extract_gemini_text(data)
        usage = data.get("usageMetadata") or {}
        return LLMResponse(
            text=text,
            prompt_tokens=int(usage.get("promptTokenCount") or 0),
            completion_tokens=int(usage.get("candidatesTokenCount") or 0),
            model=self.model_name,
            provider=self.provider_name,
        )


class GeminiEmbeddingProvider(EmbeddingProvider):
    provider_name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        model_name: str,
        timeout: float = 30.0,
    ) -> None:
        self.api_key = api_key
        self.base_url = normalize_gemini_base_url(base_url)
        self.model_name = model_name
        self.timeout = timeout

    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        if not texts:
            return []
        model_path = (
            self.model_name if self.model_name.startswith("models/") else f"models/{self.model_name}"
        )
        url = f"{self.base_url}/v1beta/{model_path}:batchEmbedContents"
        requests_payload = [
            {"model": model_path, "content": {"parts": [{"text": t}]}} for t in texts
        ]
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(
                url,
                params={"key": self.api_key},
                headers={"Content-Type": "application/json"},
                json={"requests": requests_payload},
            )
            resp.raise_for_status()
            data = resp.json()

        vectors: list[np.ndarray] = []
        for item in data.get("embeddings", []):
            arr = np.asarray(item["values"], dtype=np.float32)
            norm = float(np.linalg.norm(arr))
            if norm > 1e-8:
                arr = arr / norm
            vectors.append(arr)
        return vectors
