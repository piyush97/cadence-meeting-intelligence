"""Deterministic offline embedding & extractive grounded synthesis providers.

Used automatically when no external API key is configured, and in CI/eval suites
so tests remain fast, reproducible, and zero-cost.
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass

import numpy as np

from app.providers.base import EmbeddingProvider, LLMProvider, LLMResponse, LLMStreamChunk

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "can",
        "did",
        "do",
        "does",
        "for",
        "from",
        "had",
        "has",
        "have",
        "how",
        "i",
        "in",
        "is",
        "it",
        "its",
        "me",
        "of",
        "on",
        "or",
        "our",
        "that",
        "the",
        "their",
        "them",
        "there",
        "these",
        "they",
        "this",
        "to",
        "us",
        "was",
        "we",
        "were",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "will",
        "with",
        "you",
        "your",
    }
)


def _signed_hash_index(feature: str, dim: int) -> tuple[int, float]:
    digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
    val = int.from_bytes(digest, "little")
    idx = val % dim
    sign = 1.0 if ((val >> 63) & 1) == 0 else -1.0
    return idx, sign


class LocalHashEmbeddingProvider(EmbeddingProvider):
    """256-dim signed feature-hashing embeddings over word unigrams, bigrams, and char n-grams."""

    provider_name = "local"
    model_name = "hash-ngram-256"

    def __init__(self, dim: int = 256) -> None:
        self.dim = dim

    def _embed_one(self, text: str) -> np.ndarray:
        vec = np.zeros(self.dim, dtype=np.float32)
        tokens = _TOKEN_RE.findall(text.lower())
        if not tokens:
            return vec

        for tok in tokens:
            weight = 0.35 if tok in _STOPWORDS else 1.25
            idx, sign = _signed_hash_index(f"w:{tok}", self.dim)
            vec[idx] += sign * weight

            if len(tok) >= 4:
                for n in (3, 4):
                    for i in range(len(tok) - n + 1):
                        c_idx, c_sign = _signed_hash_index(f"c{n}:{tok[i : i + n]}", self.dim)
                        vec[c_idx] += c_sign * 0.45

        for i in range(len(tokens) - 1):
            bg = f"b:{tokens[i]}_{tokens[i + 1]}"
            idx, sign = _signed_hash_index(bg, self.dim)
            vec[idx] += sign * 0.9

        norm = float(np.linalg.norm(vec))
        if norm > 1e-8:
            vec /= norm
        return vec

    async def embed(self, texts: list[str]) -> list[np.ndarray]:
        return [self._embed_one(t) for t in texts]


@dataclass(slots=True)
class _ParsedChunk:
    cid: str
    header: str
    lines: list[str]


_CHUNK_HEADER_RE = re.compile(r"^\[(C\d+)\s*\|([^\]]+)\]\s*$")
_LINE_RE = re.compile(r"^(\[[0-9:]+\]\s*[^:]+:\s*)(.+)$")


class LocalExtractiveLLMProvider(LLMProvider):
    """Deterministic grounded extractive synthesizer for offline / key-free execution.

    Parses `[C# | ...]` blocks from the RAG user prompt, scores individual speaker turns
    against query terms, and formats a cited answer without inventing unsupported claims.
    """

    provider_name = "local"
    model_name = "extractive-grounded-v1"

    async def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> LLMResponse:
        user_msg = ""
        for m in reversed(messages):
            if m.get("role") == "user":
                user_msg = m.get("content", "")
                break

        prompt_tokens = max(1, len(" ".join(m.get("content", "") for m in messages).split()))
        query = self._extract_question(user_msg)
        chunks = self._parse_chunks(user_msg)

        if not chunks:
            text = (
                "I could not find relevant meeting transcript excerpts to answer that question. "
                "Try rephrasing or clearing meeting/speaker filters."
            )
            return LLMResponse(
                text=text,
                prompt_tokens=prompt_tokens,
                completion_tokens=len(text.split()),
                model=self.model_name,
                provider=self.provider_name,
            )

        q_terms = {t for t in _TOKEN_RE.findall(query.lower()) if t not in _STOPWORDS and len(t) > 1}
        scored: list[tuple[float, str, str, str]] = []
        seen_lines: set[str] = set()

        for chunk in chunks:
            for raw_line in chunk.lines:
                clean = raw_line.strip()
                if not clean or clean in seen_lines:
                    continue
                seen_lines.add(clean)
                l_tokens = set(_TOKEN_RE.findall(clean.lower()))
                overlap = len(q_terms & l_tokens)
                # Boost explicit decision/action markers if query asks for them
                bonus = 0.0
                lower_q = query.lower()
                lower_l = clean.lower()
                if any(k in lower_q for k in ("decid", "decision", "agree", "chose")):
                    if any(k in lower_l for k in ("decid", "agree", "lock", "go with", "approved")):
                        bonus += 1.5
                if any(k in lower_q for k in ("action", "todo", "assign", "deadline", "by ", "who")):
                    if any(k in lower_l for k in ("will ", "i'll", "by ", "action", "follow up")):
                        bonus += 1.5
                if any(k in lower_q for k in ("root cause", "cause", "incident", "why", "bug")):
                    if any(k in lower_l for k in ("root cause", "because", "exhaust", "missing", "timeout")):
                        bonus += 1.5
                score = overlap + bonus + (0.05 * math.log1p(len(clean)))
                scored.append((score, chunk.cid, chunk.header, clean))

        scored.sort(key=lambda item: item[0], reverse=True)
        selected = scored[:4]

        if not selected or (q_terms and selected[0][0] < 0.8):
            text = (
                "The loaded transcripts do not contain sufficient evidence to answer that reliably. "
                "Please check whether the relevant meeting has been ingested."
            )
            return LLMResponse(
                text=text,
                prompt_tokens=prompt_tokens,
                completion_tokens=len(text.split()),
                model=self.model_name,
                provider=self.provider_name,
            )

        bullets: list[str] = []
        for _, cid, header, line in selected:
            m = _LINE_RE.match(line)
            meeting_label = header.split("|")[0].strip() if header else ""
            if m:
                prefix, body = m.group(1), m.group(2)
                bullets.append(f"- **{meeting_label}** — {prefix}{body} [{cid}]")
            else:
                bullets.append(f"- **{meeting_label}** — {line} [{cid}]")

        answer = (
            "Based on the retrieved meeting transcripts:\n\n"
            + "\n".join(bullets)
            + "\n\n*(Synthesized in offline local mode; connect an OpenAI, Gemini, or Ollama key for abstractive summaries.)*"
        )
        return LLMResponse(
            text=answer,
            prompt_tokens=prompt_tokens,
            completion_tokens=len(answer.split()),
            model=self.model_name,
            provider=self.provider_name,
        )

    async def chat_stream(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.2,
        max_tokens: int = 800,
    ) -> AsyncIterator[LLMStreamChunk]:
        resp = await self.chat(messages, temperature=temperature, max_tokens=max_tokens)
        text = resp.text
        idx = 0
        n = len(text)
        while idx < n:
            end = min(n, idx + 24)
            if end < n:
                space_idx = text.rfind(" ", idx + 8, end)
                if space_idx > idx:
                    end = space_idx + 1
            yield LLMStreamChunk(delta=text[idx:end])
            idx = end
            await asyncio.sleep(0)
        yield LLMStreamChunk(
            delta="",
            prompt_tokens=resp.prompt_tokens,
            completion_tokens=resp.completion_tokens,
            done=True,
        )

    @staticmethod
    def _extract_question(user_msg: str) -> str:
        marker = "User question:"
        if marker in user_msg:
            return user_msg.split(marker, 1)[-1].strip()
        return user_msg.strip()

    @staticmethod
    def _parse_chunks(user_msg: str) -> list[_ParsedChunk]:
        chunks: list[_ParsedChunk] = []
        current: _ParsedChunk | None = None
        for line in user_msg.splitlines():
            m = _CHUNK_HEADER_RE.match(line.strip())
            if m:
                if current is not None:
                    chunks.append(current)
                current = _ParsedChunk(cid=m.group(1), header=m.group(2).strip(), lines=[])
            elif line.strip().startswith("User question:"):
                break
            elif current is not None and line.strip():
                current.lines.append(line.strip())
        if current is not None:
            chunks.append(current)
        return chunks
