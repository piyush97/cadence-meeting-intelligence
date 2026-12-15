"""Tests for turn-aware sliding-window chunking."""

from app.ingestion.chunker import chunk_utterances
from app.ingestion.parser import ParsedUtterance


def test_chunk_preserves_turn_boundaries_and_overlap():
    utts = [
        ParsedUtterance(
            seq=i + 1,
            speaker=f"Speaker {i % 2}",
            start_sec=i * 30,
            end_sec=(i + 1) * 30,
            timestamp_label=f"{(i * 30) // 60:02d}:{(i * 30) % 60:02d}",
            text=" ".join([f"word{j}" for j in range(35)]),
        )
        for i in range(6)
    ]
    uids = [f"u{i}" for i in range(6)]

    chunks = chunk_utterances(utts, uids, target_words=90, overlap_turns=1)
    assert len(chunks) >= 2
    # Adjacent chunks should share the overlap utterance ID
    assert set(chunks[0].utterance_ids) & set(chunks[1].utterance_ids)
    assert chunks[0].start_ts == "00:00"
    assert chunks[-1].utterance_ids[-1] == "u5"
    assert all(c.token_count > 0 for c in chunks)


def test_chunk_splits_oversized_single_utterance():
    long_text = ". ".join(f"Sentence number {i} discusses Postgres pooling" for i in range(45)) + "."
    utts = [
        ParsedUtterance(
            seq=1,
            speaker="Devon Park",
            start_sec=10,
            end_sec=90,
            timestamp_label="00:10",
            text=long_text,
        )
    ]
    chunks = chunk_utterances(utts, ["u0"], target_words=80, overlap_turns=0)
    assert len(chunks) >= 2
    assert all("u0" in c.utterance_ids for c in chunks)
