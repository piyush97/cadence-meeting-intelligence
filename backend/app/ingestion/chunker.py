"""Turn-aware sliding-window chunker for speaker-attributed transcripts."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.ingestion.parser import ParsedUtterance

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")


@dataclass(slots=True)
class TranscriptChunk:
    chunk_index: int
    speakers: list[str]
    start_sec: int
    end_sec: int
    start_ts: str
    end_ts: str
    utterance_ids: list[str]
    text: str
    token_count: int


def _estimate_tokens(text: str) -> int:
    # ~1.3 tokens per whitespace word is a well-calibrated heuristic for English prose.
    return max(1, int(len(text.split()) * 1.3))


def _split_long_utterance(
    utterance: ParsedUtterance,
    utterance_id: str,
    max_words: int,
) -> list[tuple[ParsedUtterance, str]]:
    words = utterance.text.split()
    if len(words) <= int(max_words * 1.5):
        return [(utterance, utterance_id)]

    sentences = _SENTENCE_SPLIT_RE.split(utterance.text)
    parts: list[tuple[ParsedUtterance, str]] = []
    buf: list[str] = []
    buf_words = 0

    for sent in sentences:
        sw = len(sent.split())
        if buf and buf_words + sw > max_words:
            parts.append(
                (
                    ParsedUtterance(
                        seq=utterance.seq,
                        speaker=utterance.speaker,
                        start_sec=utterance.start_sec,
                        end_sec=utterance.end_sec,
                        timestamp_label=utterance.timestamp_label,
                        text=" ".join(buf),
                    ),
                    utterance_id,
                )
            )
            buf = [sent]
            buf_words = sw
        else:
            buf.append(sent)
            buf_words += sw

    if buf:
        parts.append(
            (
                ParsedUtterance(
                    seq=utterance.seq,
                    speaker=utterance.speaker,
                    start_sec=utterance.start_sec,
                    end_sec=utterance.end_sec,
                    timestamp_label=utterance.timestamp_label,
                    text=" ".join(buf),
                ),
                utterance_id,
            )
        )
    return parts


def chunk_utterances(
    utterances: list[ParsedUtterance],
    utterance_ids: list[str],
    target_words: int = 240,
    overlap_turns: int = 1,
) -> list[TranscriptChunk]:
    """Group consecutive speaker turns into overlapping chunks without breaking turn context."""
    if not utterances:
        return []
    if len(utterances) != len(utterance_ids):
        raise ValueError("utterances and utterance_ids must have the same length")

    expanded: list[tuple[ParsedUtterance, str]] = []
    for utt, uid in zip(utterances, utterance_ids, strict=True):
        expanded.extend(_split_long_utterance(utt, uid, target_words))

    chunks: list[TranscriptChunk] = []
    n = len(expanded)
    idx = 0
    chunk_index = 0

    while idx < n:
        window: list[tuple[ParsedUtterance, str]] = []
        word_sum = 0
        cursor = idx

        while cursor < n:
            utt, uid = expanded[cursor]
            w_count = len(utt.text.split()) + 3
            if window and word_sum + w_count > target_words:
                break
            window.append((utt, uid))
            word_sum += w_count
            cursor += 1

        speakers = list(dict.fromkeys(u.speaker for u, _ in window))
        uid_list = list(dict.fromkeys(uid for _, uid in window))
        formatted_lines = [
            f"[{u.timestamp_label}] {u.speaker}: {u.text}" for u, _ in window
        ]
        chunk_text = "\n".join(formatted_lines)
        first_u = window[0][0]
        last_u = window[-1][0]

        chunks.append(
            TranscriptChunk(
                chunk_index=chunk_index,
                speakers=speakers,
                start_sec=first_u.start_sec,
                end_sec=last_u.end_sec,
                start_ts=first_u.timestamp_label,
                end_ts=last_u.timestamp_label,
                utterance_ids=uid_list,
                text=chunk_text,
                token_count=_estimate_tokens(chunk_text),
            )
        )
        chunk_index += 1

        if cursor >= n:
            break
        step = max(1, len(window) - max(0, overlap_turns))
        idx += step

    return chunks
