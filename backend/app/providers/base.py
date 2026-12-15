"""Base interfaces for LLM and Embedding providers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass

import numpy as np


@dataclass(slots=True)
class LLMResponse:
    text: str
    prompt_tokens: int
    completion_tokens: int
    model: str
    provider: str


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


class EmbeddingProvider(ABC):
    """Abstract text embedding provider."""

    provider_name: str
    model_name: str

    @abstractmethod
    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        """Return one L2-normalized float32 vector per input string."""
