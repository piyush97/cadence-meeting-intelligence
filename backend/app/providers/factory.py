"""Provider factory with graceful fallback and dimension-safe embedding routing."""

from __future__ import annotations

import re
from dataclasses import dataclass

import numpy as np

from app.config import Settings
from app.logging_utils import get_logger
from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse
from app.providers.gemini import GeminiEmbeddingProvider, GeminiLLMProvider
from app.providers.local_hash import LocalExtractiveLLMProvider, LocalHashEmbeddingProvider
from app.providers.openai_compat import OpenAICompatEmbeddingProvider, OpenAICompatLLMProvider

logger = get_logger("providers")

_SECRET_QUERY_RE = re.compile(r"([?&](?:key|api_key|token)=)[^&\s'\"]+", re.IGNORECASE)


def _redact_error(exc: Exception) -> str:
    return _SECRET_QUERY_RE.sub(r"\1[REDACTED]", str(exc))


class ResilientLLMProvider(LLMProvider):
    """Wraps a remote LLM provider with automatic fallback to LocalExtractiveLLMProvider."""

    def __init__(self, primary: LLMProvider, fallback: LLMProvider) -> None:
        self.primary = primary
        self.fallback = fallback
        self.provider_name = primary.provider_name
        self.model_name = primary.model_name

    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        try:
            return await self.primary.chat(
                messages, temperature=temperature, max_tokens=max_tokens
            )
        except Exception as exc:
            logger.warning(
                "Primary LLM provider failed; falling back to local extractive provider",
                extra={
                    "extra_data": {
                        "primary_provider": self.primary.provider_name,
                        "error": _redact_error(exc),
                    }
                },
            )
            return await self.fallback.chat(
                messages, temperature=temperature, max_tokens=max_tokens
            )


class ResilientEmbeddingProvider(EmbeddingProvider):
    """Wraps a remote embedding provider with automatic fallback to LocalHashEmbeddingProvider."""

    def __init__(self, primary: EmbeddingProvider, fallback: EmbeddingProvider) -> None:
        self.primary = primary
        self.fallback = fallback
        self.provider_name = primary.provider_name
        self.model_name = primary.model_name

    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        try:
            return await self.primary.embed(texts)
        except Exception as exc:
            logger.warning(
                "Primary embedding provider failed; falling back to local hash embeddings",
                extra={
                    "extra_data": {
                        "primary_provider": self.primary.provider_name,
                        "error": _redact_error(exc),
                    }
                },
            )
            return await self.fallback.embed(texts)


@dataclass(slots=True)
class ProviderBundle:
    llm: LLMProvider
    embeddings: EmbeddingProvider
    configured_mode: str
    transcription_provider: str | None


def _pick_mode(settings: Settings) -> str:
    mode = settings.cadence_provider
    if mode != "auto":
        return mode
    if settings.openai_api_key:
        return "openai"
    if settings.gemini_api_key:
        return "gemini"
    if settings.ninerouter_key and settings.ninerouter_url:
        return "ninerouter"
    return "local"


def build_providers(settings: Settings) -> ProviderBundle:
    """Construct LLM & Embedding providers from Settings with safe local fallback."""
    mode = _pick_mode(settings)
    local_llm = LocalExtractiveLLMProvider()
    local_emb = LocalHashEmbeddingProvider()

    transcription_provider: str | None = None
    if settings.openai_api_key:
        transcription_provider = "openai"
    elif settings.gemini_api_key:
        transcription_provider = "gemini"

    if mode == "openai" and settings.openai_api_key:
        return ProviderBundle(
            llm=ResilientLLMProvider(
                OpenAICompatLLMProvider(
                    provider_name="openai",
                    base_url=settings.openai_base_url,
                    api_key=settings.openai_api_key,
                    model_name=settings.openai_chat_model,
                ),
                local_llm,
            ),
            embeddings=ResilientEmbeddingProvider(
                OpenAICompatEmbeddingProvider(
                    provider_name="openai",
                    base_url=settings.openai_base_url,
                    api_key=settings.openai_api_key,
                    model_name=settings.openai_embed_model,
                ),
                local_emb,
            ),
            configured_mode="openai",
            transcription_provider=transcription_provider,
        )

    if mode == "gemini" and settings.gemini_api_key:
        return ProviderBundle(
            llm=ResilientLLMProvider(
                GeminiLLMProvider(
                    api_key=settings.gemini_api_key,
                    base_url=settings.google_gemini_base_url,
                    model_name=settings.gemini_chat_model,
                ),
                local_llm,
            ),
            embeddings=ResilientEmbeddingProvider(
                GeminiEmbeddingProvider(
                    api_key=settings.gemini_api_key,
                    base_url=settings.google_gemini_base_url,
                    model_name=settings.gemini_embed_model,
                ),
                local_emb,
            ),
            configured_mode="gemini",
            transcription_provider=transcription_provider,
        )

    if mode == "ninerouter" and settings.ninerouter_key and settings.ninerouter_url:
        return ProviderBundle(
            llm=ResilientLLMProvider(
                OpenAICompatLLMProvider(
                    provider_name="ninerouter",
                    base_url=settings.ninerouter_url,
                    api_key=settings.ninerouter_key,
                    model_name=settings.ninerouter_chat_model,
                ),
                local_llm,
            ),
            embeddings=ResilientEmbeddingProvider(
                OpenAICompatEmbeddingProvider(
                    provider_name="ninerouter",
                    base_url=settings.ninerouter_url,
                    api_key=settings.ninerouter_key,
                    model_name=settings.ninerouter_embed_model,
                ),
                local_emb,
            ),
            configured_mode="ninerouter",
            transcription_provider=transcription_provider,
        )

    if mode == "ollama":
        return ProviderBundle(
            llm=ResilientLLMProvider(
                OpenAICompatLLMProvider(
                    provider_name="ollama",
                    base_url=settings.ollama_base_url,
                    api_key="ollama",
                    model_name=settings.ollama_chat_model,
                ),
                local_llm,
            ),
            embeddings=ResilientEmbeddingProvider(
                OpenAICompatEmbeddingProvider(
                    provider_name="ollama",
                    base_url=settings.ollama_base_url,
                    api_key="ollama",
                    model_name=settings.ollama_embed_model,
                ),
                local_emb,
            ),
            configured_mode="ollama",
            transcription_provider=transcription_provider,
        )

    return ProviderBundle(
        llm=local_llm,
        embeddings=local_emb,
        configured_mode="local",
        transcription_provider=transcription_provider,
    )
