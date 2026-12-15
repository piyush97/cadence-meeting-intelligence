"""Context window budgeting, history condensation, and grounded system prompting."""

from __future__ import annotations

import re

from app.rag.retriever import RetrievedChunk

SYSTEM_PROMPT = """You are Cadence, a precision Meeting Intelligence Assistant.
Answer the user's question strictly using the provided meeting transcript excerpts labeled [C1], [C2], etc.

Rules:
1. Cite every factual claim inline using the exact chunk marker like [C1] or [C2]. Never invent citation markers.
2. Attribute statements, decisions, and action items to the exact speaker and timeframe shown in the excerpt.
3. Distinguish agreed decisions from open action items or unresolved risks.
4. If the provided excerpts do not contain enough evidence to answer the question, explicitly say so and do not guess or extrapolate.
5. Keep responses concise, structured, and easy to scan with bullet points when listing multiple points."""

_REFERENTIAL_WORDS = re.compile(
    r"\b(it|that|those|them|this|they|he|she|same|deadline|owner|above|follow.?up)\b",
    re.I,
)


def condense_query(query: str, history: list[dict[str, str]]) -> str:
    """Expand short/referential follow-up queries with keywords from the previous user turn."""
    if not history:
        return query
    words = query.split()
    if len(words) > 9 and not _REFERENTIAL_WORDS.search(query):
        return query

    prev_user_msgs = [m["content"] for m in history if m.get("role") == "user"]
    if not prev_user_msgs:
        return query
    prev_q = prev_user_msgs[-1].strip()
    if not prev_q or prev_q.lower() == query.lower():
        return query
    return f"{query} (context: {prev_q[:160]})"


def assemble_context(
    chunks: list[RetrievedChunk],
    max_context_tokens: int,
) -> tuple[str, list[RetrievedChunk], int]:
    """Pack ranked chunks up to the token budget and return (context_text, used_chunks, token_count)."""
    blocks: list[str] = []
    used_chunks: list[RetrievedChunk] = []
    used_tokens = 0

    for idx, chunk in enumerate(chunks, start=1):
        cid = f"C{idx}"
        speakers_str = ", ".join(chunk.speakers)
        header = (
            f"[{cid} | {chunk.meeting_title} | {chunk.meeting_date} | "
            f"Speakers: {speakers_str} | {chunk.start_ts}–{chunk.end_ts}]"
        )
        block = f"{header}\n{chunk.text}"
        block_tokens = chunk.token_count + 18
        if used_chunks and used_tokens + block_tokens > max_context_tokens:
            break
        blocks.append(block)
        used_chunks.append(chunk)
        used_tokens += block_tokens

    return "\n\n".join(blocks), used_chunks, used_tokens


def build_chat_messages(
    *,
    query: str,
    context_text: str,
    history: list[dict[str, str]],
    max_history_turns: int = 4,
) -> list[dict[str, str]]:
    """Build bounded chat messages for LLM generation."""
    messages: list[dict[str, str]] = [{"role": "system", "content": SYSTEM_PROMPT}]
    trimmed_history = history[-(max_history_turns * 2) :] if max_history_turns > 0 else []
    for msg in trimmed_history:
        role = msg.get("role")
        if role in {"user", "assistant"}:
            messages.append({"role": role, "content": msg.get("content", "")})

    user_prompt = (
        f"Meeting Transcript Excerpts:\n\n{context_text}\n\n"
        f"User question: {query}"
    )
    messages.append({"role": "user", "content": user_prompt})
    return messages
