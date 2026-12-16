"""Base interfaces for LLM and Embedding providers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass

import numpy as np


@dataclass(slots=True)
class LLMResponse:
    text: str
    prompt_tokens: int
    completion_tokens: int
    model: str
    provider: str


@dataclass(slots=True)
class LLMStreamChunk:
    delta: str = ""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    done: bool = False
    # Set on the final chunk when the answering provider differs from the
    # wrapper's nominal one (e.g. resilient fallback to the local provider).
    provider: str = ""
    model: str = ""


class LLMProvider(ABC):
    """Abstract chat completion provider."""

    provider_name: str
    model_name: str

    @abstractmethod
    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        """Execute a chat completion and return normalized text + token usage."""

    async def chat_stream(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Yield incremental text deltas followed by a final usage chunk."""
        resp = await self.chat(messages, temperature=temperature, max_tokens=max_tokens)
        if resp.text:
            yield LLMStreamChunk(delta=resp.text)
        yield LLMStreamChunk(
            delta="",
            prompt_tokens=resp.prompt_tokens,
            completion_tokens=resp.completion_tokens,
            done=True,
        )


class EmbeddingProvider(ABC):
    """Abstract text embedding provider."""

    provider_name: str
    model_name: str

    @abstractmethod
    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        """Return one L2-normalized float32 vector per input string."""
