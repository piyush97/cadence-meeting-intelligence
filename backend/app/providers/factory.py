"""Provider factory with graceful fallback, runtime hot-swap, and secret redaction."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from dataclasses import dataclass

import numpy as np

from app.config import Settings
from app.logging_utils import get_logger
from app.providers.anthropic_compat import AnthropicCompatLLMProvider
from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse, LLMStreamChunk
from app.providers.gemini import GeminiEmbeddingProvider, GeminiLLMProvider
from app.providers.local_hash import LocalExtractiveLLMProvider, LocalHashEmbeddingProvider
from app.providers.openai_compat import OpenAICompatEmbeddingProvider, OpenAICompatLLMProvider
from app.services.provider_config import (
    RuntimeProviderConfig,
    derive_config_from_settings,
    is_local_url,
    resolve_effective_embeddings,
    resolve_effective_transcription,
)

logger = get_logger("providers")

_SECRET_QUERY_RE = re.compile(r"([?&](?:key|api_key|token)=)[^&\s'\"]+", re.IGNORECASE)
_BEARER_RE = re.compile(r"(Bearer\s+)[A-Za-z0-9._\-+/=]{6,}", re.IGNORECASE)
_SK_TOKEN_RE = re.compile(r"\bsk-[A-Za-z0-9._\-]{6,}\b")
_AIZA_TOKEN_RE = re.compile(r"\bAIza[0-9A-Za-z_\-]{10,}\b")


def redact_secret_text(text: str, extra_secrets: tuple[str, ...] = ()) -> str:
    """Redact API keys, bearer tokens, and query-string secrets from logs/messages."""
    out = _SECRET_QUERY_RE.sub(r"\1[REDACTED]", text)
    out = _BEARER_RE.sub(r"\1[REDACTED]", out)
    out = _SK_TOKEN_RE.sub("[REDACTED]", out)
    out = _AIZA_TOKEN_RE.sub("[REDACTED]", out)
    for secret in extra_secrets:
        s = (secret or "").strip()
        if len(s) >= 4 and s in out:
            out = out.replace(s, "[REDACTED]")
    return out


def _redact_error(exc: Exception) -> str:
    return redact_secret_text(str(exc))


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

    async def chat_stream(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Stream from the primary; fall back only if it fails before the first delta."""
        emitted = False
        try:
            async for chunk in self.primary.chat_stream(
                messages, temperature=temperature, max_tokens=max_tokens
            ):
                if chunk.delta:
                    emitted = True
                if chunk.done:
                    chunk.provider = chunk.provider or self.primary.provider_name
                    chunk.model = chunk.model or self.primary.model_name
                yield chunk
            return
        except Exception as exc:
            if emitted:
                raise
            logger.warning(
                "Primary LLM stream failed; falling back to local extractive provider",
                extra={
                    "extra_data": {
                        "primary_provider": self.primary.provider_name,
                        "error": _redact_error(exc),
                    }
                },
            )
        async for chunk in self.fallback.chat_stream(
            messages, temperature=temperature, max_tokens=max_tokens
        ):
            if chunk.done:
                chunk.provider = chunk.provider or self.fallback.provider_name
                chunk.model = chunk.model or self.fallback.model_name
            yield chunk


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


def build_direct_chat_provider(config: RuntimeProviderConfig) -> LLMProvider:
    """Build the raw configured chat LLM provider without local fallback."""
    chat = config.chat
    local_llm = LocalExtractiveLLMProvider()
    if chat.protocol == "local":
        return local_llm

    provider_label = chat.preset or chat.protocol
    allow_keyless = chat.preset in {
        "ollama",
        "cliproxyapi",
        "custom_openai",
        "custom_anthropic",
    } or is_local_url(chat.base_url)

    if chat.protocol == "openai" and chat.base_url and (chat.api_key or allow_keyless):
        return OpenAICompatLLMProvider(
            provider_name=provider_label,
            base_url=chat.base_url,
            api_key=chat.api_key or ("ollama" if chat.preset == "ollama" else ""),
            model_name=chat.model or "gpt-4o-mini",
        )

    if chat.protocol == "anthropic" and chat.base_url and (chat.api_key or allow_keyless):
        return AnthropicCompatLLMProvider(
            provider_name=provider_label,
            base_url=chat.base_url,
            api_key=chat.api_key,
            model_name=chat.model or "claude-sonnet-4-20250514",
        )

    if chat.protocol == "gemini" and chat.api_key:
        return GeminiLLMProvider(
            api_key=chat.api_key,
            base_url=chat.base_url or "https://generativelanguage.googleapis.com",
            model_name=chat.model or "gemini-2.5-flash",
        )

    return local_llm


def build_direct_embedding_provider(config: RuntimeProviderConfig) -> EmbeddingProvider:
    """Build the raw configured embedding provider without local fallback."""
    local_emb = LocalHashEmbeddingProvider()
    proto, base_url, api_key, model = resolve_effective_embeddings(config)

    if proto == "openai" and base_url and (api_key or is_local_url(base_url)):
        return OpenAICompatEmbeddingProvider(
            provider_name=config.chat.preset if config.embeddings.mode == "same_as_chat" else "openai",
            base_url=base_url,
            api_key=api_key,
            model_name=model,
        )
    if proto == "gemini" and api_key:
        return GeminiEmbeddingProvider(
            api_key=api_key,
            base_url=base_url,
            model_name=model,
        )
    return local_emb


def build_providers_from_config(config: RuntimeProviderConfig) -> ProviderBundle:
    """Construct resilient LLM & Embedding providers from RuntimeProviderConfig."""
    local_llm = LocalExtractiveLLMProvider()
    local_emb = LocalHashEmbeddingProvider()

    direct_llm = build_direct_chat_provider(config)
    llm: LLMProvider = (
        direct_llm
        if direct_llm.provider_name == "local"
        else ResilientLLMProvider(direct_llm, local_llm)
    )

    direct_emb = build_direct_embedding_provider(config)
    embeddings: EmbeddingProvider = (
        direct_emb
        if direct_emb.provider_name == "local"
        else ResilientEmbeddingProvider(direct_emb, local_emb)
    )

    tr_proto, _, _, _ = resolve_effective_transcription(config)
    configured_mode = "local" if direct_llm.provider_name == "local" else (config.chat.preset or config.chat.protocol)

    return ProviderBundle(
        llm=llm,
        embeddings=embeddings,
        configured_mode=configured_mode,
        transcription_provider=tr_proto,
    )


def build_providers(settings: Settings) -> ProviderBundle:
    """Construct LLM & Embedding providers from env Settings with safe local fallback."""
    return build_providers_from_config(derive_config_from_settings(settings))
