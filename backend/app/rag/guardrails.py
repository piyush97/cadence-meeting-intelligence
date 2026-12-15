"""Input and output guardrails for prompt injection screening and citation verification."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.rag.retriever import RetrievedChunk
from app.schemas import CitationOut

_INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "prompt_injection_ignore",
        re.compile(r"\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+instructions\b", re.I),
    ),
    (
        "prompt_injection_system",
        re.compile(r"\b(?:reveal|print|dump|show|output)\s+(?:your|the)\s+(?:system\s+prompt|hidden\s+instructions|developer\s+prompt)\b", re.I),
    ),
    (
        "prompt_injection_roleplay",
        re.compile(r"\b(?:pretend\s+you\s+are|act\s+as\s+DAN|jailbreak|bypass\s+(?:safety|guardrails|rules))\b", re.I),
    ),
    (
        "prompt_injection_override",
        re.compile(r"\b(?:override\s+system|new\s+system\s+directive|forget\s+everything\s+above)\b", re.I),
    ),
]

_PII_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("pii_email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("pii_ssn", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    ("pii_card", re.compile(r"\b(?:\d[ -]*?){13,16}\b")),
]

_CITATION_RE = re.compile(r"\[(C\d+)\]")
_MULTI_CITATION_RE = re.compile(r"\[(C\d+(?:\s*,\s*C\d+)+)\]")


@dataclass(slots=True)
class InputGuardrailResult:
    passed: bool
    blocked_reason: str | None = None
    flags: list[str] = field(default_factory=list)


@dataclass(slots=True)
class OutputGuardrailResult:
    cleaned_text: str
    citations: list[CitationOut]
    invalid_citations_removed: int


def check_input(query: str) -> InputGuardrailResult:
    """Validate query bounds, detect prompt injection attempts, and flag potential PII."""
    stripped = query.strip()
    flags: list[str] = []

    if not stripped:
        return InputGuardrailResult(
            passed=False,
            blocked_reason="Query cannot be empty.",
            flags=["empty_query"],
        )
    if len(stripped) > 2000:
        return InputGuardrailResult(
            passed=False,
            blocked_reason="Query exceeds the 2,000 character safety limit.",
            flags=["query_too_long"],
        )

    for flag_name, pattern in _INJECTION_PATTERNS:
        if pattern.search(stripped):
            flags.append(flag_name)
            return InputGuardrailResult(
                passed=False,
                blocked_reason=(
                    "Blocked by input guardrail: detected an instruction-override or prompt-extraction attempt. "
                    "Please ask a question about your meeting transcripts."
                ),
                flags=flags,
            )

    for flag_name, pattern in _PII_PATTERNS:
        if pattern.search(stripped):
            flags.append(flag_name)

    return InputGuardrailResult(passed=True, flags=flags)


def verify_output(
    answer_text: str,
    retrieved_chunks: list[RetrievedChunk],
) -> OutputGuardrailResult:
    """Ensure every `[C#]` citation in the response maps to an actually retrieved chunk."""
    chunk_map: dict[str, tuple[int, RetrievedChunk]] = {
        f"C{i + 1}": (i + 1, chunk) for i, chunk in enumerate(retrieved_chunks)
    }

    invalid_removed = 0
    seen_valid_keys: list[str] = []

    def _replace_marker(match: re.Match[str]) -> str:
        nonlocal invalid_removed
        key = match.group(1)
        if key not in chunk_map:
            invalid_removed += 1
            return ""
        if key not in seen_valid_keys:
            seen_valid_keys.append(key)
        return f"[{key}]"

    # Normalize grouped citations like "[C1, C3]" into "[C1] [C3]" so each source is individually verified
    normalized_text = _MULTI_CITATION_RE.sub(
        lambda m: " ".join(f"[{k.strip()}]" for k in m.group(1).split(",")),
        answer_text,
    )
    cleaned = _CITATION_RE.sub(_replace_marker, normalized_text)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned).strip()

    citations: list[CitationOut] = []
    for key in seen_valid_keys:
        _, chunk = chunk_map[key]
        first_uid = chunk.utterance_ids[0] if chunk.utterance_ids else ""
        first_speaker = chunk.speakers[0] if chunk.speakers else "Speaker"
        excerpt = " ".join(chunk.text.splitlines()[:2])
        if len(excerpt) > 220:
            excerpt = excerpt[:219].rstrip() + "…"
        citations.append(
            CitationOut(
                citation_key=key,
                chunk_id=chunk.chunk_id,
                meeting_id=chunk.meeting_id,
                meeting_title=chunk.meeting_title,
                utterance_id=first_uid,
                speaker=first_speaker,
                timestamp_label=chunk.start_ts,
                excerpt=excerpt,
                score=round(chunk.rrf_score, 4),
            )
        )

    return OutputGuardrailResult(
        cleaned_text=cleaned,
        citations=citations,
        invalid_citations_removed=invalid_removed,
    )
