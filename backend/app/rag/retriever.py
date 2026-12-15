"""Hybrid retrieval combining SQLite FTS5 (BM25) and dense vector search via RRF."""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass

import numpy as np

from app.db import unpack_embedding

_WORD_RE = re.compile(r"[a-zA-Z0-9_]+")
_FTS_STOPWORDS = frozenset(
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
        "my",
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


@dataclass(slots=True)
class RetrievedChunk:
    chunk_id: str
    meeting_id: str
    meeting_title: str
    meeting_date: str
    speakers: list[str]
    start_sec: int
    end_sec: int
    start_ts: str
    end_ts: str
    utterance_ids: list[str]
    text: str
    token_count: int
    bm25_rank: int | None
    bm25_score: float | None
    vector_rank: int | None
    vector_score: float | None
    rrf_score: float


def sanitize_fts_query(query: str) -> str:
    """Convert raw user text into a safe FTS5 MATCH expression without syntax-error triggers."""
    raw_tokens = _WORD_RE.findall(query.lower())
    filtered = [
        tok
        for tok in raw_tokens
        if len(tok) > 1 and tok not in _FTS_STOPWORDS and tok not in {"and", "or", "not", "near"}
    ]
    if not filtered:
        filtered = [tok for tok in raw_tokens if tok not in {"and", "or", "not", "near"}]
    if not filtered:
        return ""
    deduped = list(dict.fromkeys(filtered))[:14]
    return " OR ".join(f'"{tok}"' for tok in deduped)


def _passes_filters(
    meeting_id: str,
    speakers: list[str],
    meeting_ids: list[str] | None,
    speaker_filter: str | None,
) -> bool:
    if meeting_ids and meeting_id not in meeting_ids:
        return False
    if speaker_filter:
        sf = speaker_filter.strip().lower()
        if not any(sf in sp.lower() for sp in speakers):
            return False
    return True


def hybrid_search(
    conn: sqlite3.Connection,
    query: str,
    query_embedding: np.ndarray,
    *,
    top_k: int = 6,
    meeting_ids: list[str] | None = None,
    speaker: str | None = None,
    rrf_k: int = 60,
    max_per_meeting: int = 3,
    candidate_limit: int = 30,
) -> list[RetrievedChunk]:
    """Run FTS5 BM25 + dense cosine similarity and merge via Reciprocal Rank Fusion."""
    # 1. Load metadata for candidate chunks matching filters
    sql = """
        SELECT
            c.id AS chunk_id,
            c.meeting_id,
            m.title AS meeting_title,
            m.meeting_date,
            c.speakers_json,
            c.start_sec,
            c.end_sec,
            c.start_ts,
            c.end_ts,
            c.utterance_ids_json,
            c.text,
            c.token_count,
            c.embedding,
            c.embedding_dim
        FROM chunks c
        JOIN meetings m ON m.id = c.meeting_id
    """
    params: list = []
    if meeting_ids:
        placeholders = ",".join("?" for _ in meeting_ids)
        sql += f" WHERE c.meeting_id IN ({placeholders})"
        params.extend(meeting_ids)

    rows = conn.execute(sql, params).fetchall()
    if not rows:
        return []

    chunk_records: dict[str, dict] = {}
    vec_candidates: list[tuple[str, np.ndarray]] = []
    q_dim = int(query_embedding.shape[0])

    for r in rows:
        speakers = json.loads(r["speakers_json"])
        if not _passes_filters(r["meeting_id"], speakers, meeting_ids, speaker):
            continue
        cid = r["chunk_id"]
        chunk_records[cid] = {
            "chunk_id": cid,
            "meeting_id": r["meeting_id"],
            "meeting_title": r["meeting_title"],
            "meeting_date": r["meeting_date"],
            "speakers": speakers,
            "start_sec": int(r["start_sec"]),
            "end_sec": int(r["end_sec"]),
            "start_ts": r["start_ts"],
            "end_ts": r["end_ts"],
            "utterance_ids": json.loads(r["utterance_ids_json"]),
            "text": r["text"],
            "token_count": int(r["token_count"]),
        }
        if int(r["embedding_dim"]) == q_dim:
            vec = unpack_embedding(r["embedding"], q_dim)
            if vec is not None:
                vec_candidates.append((cid, vec))

    if not chunk_records:
        return []

    # 2. Vector cosine similarity ranking
    vector_ranks: dict[str, tuple[int, float]] = {}
    if vec_candidates:
        mat = np.vstack([v for _, v in vec_candidates])
        q_norm = float(np.linalg.norm(query_embedding))
        q_unit = query_embedding / q_norm if q_norm > 1e-8 else query_embedding
        sims = mat @ q_unit
        order = np.argsort(-sims)[:candidate_limit]
        for rank_idx, mat_idx in enumerate(order, start=1):
            cid = vec_candidates[int(mat_idx)][0]
            vector_ranks[cid] = (rank_idx, float(sims[int(mat_idx)]))

    # 3. FTS5 BM25 lexical ranking
    bm25_ranks: dict[str, tuple[int, float]] = {}
    fts_expr = sanitize_fts_query(query)
    if fts_expr:
        fts_rows = conn.execute(
            """
            SELECT chunk_id, bm25(chunks_fts, 0.5, 0.5, 1.0) AS score
            FROM chunks_fts
            WHERE chunks_fts MATCH ?
            ORDER BY score ASC
            LIMIT ?
            """,
            (fts_expr, candidate_limit * 2),
        ).fetchall()
        rank_counter = 1
        for fr in fts_rows:
            cid = fr["chunk_id"]
            if cid in chunk_records:
                # SQLite bm25() returns negative scores where more negative = better match
                bm25_ranks[cid] = (rank_counter, float(-fr["score"]))
                rank_counter += 1
                if rank_counter > candidate_limit:
                    break

    # 4. Reciprocal Rank Fusion (RRF)
    candidate_ids = set(vector_ranks.keys()) | set(bm25_ranks.keys())
    scored: list[RetrievedChunk] = []

    query_lower = query.lower()
    for cid in candidate_ids:
        rec = chunk_records[cid]
        b_rank, b_score = bm25_ranks.get(cid, (None, None))
        v_rank, v_score = vector_ranks.get(cid, (None, None))

        rrf = 0.0
        if b_rank is not None:
            rrf += 0.55 / (rrf_k + b_rank)
        if v_rank is not None:
            rrf += 0.45 / (rrf_k + v_rank)

        # Small metadata boost when the user names a speaker or meeting title token directly
        if any(sp.lower() in query_lower for sp in rec["speakers"]):
            rrf += 0.0025

        scored.append(
            RetrievedChunk(
                chunk_id=rec["chunk_id"],
                meeting_id=rec["meeting_id"],
                meeting_title=rec["meeting_title"],
                meeting_date=rec["meeting_date"],
                speakers=rec["speakers"],
                start_sec=rec["start_sec"],
                end_sec=rec["end_sec"],
                start_ts=rec["start_ts"],
                end_ts=rec["end_ts"],
                utterance_ids=rec["utterance_ids"],
                text=rec["text"],
                token_count=rec["token_count"],
                bm25_rank=b_rank,
                bm25_score=round(b_score, 4) if b_score is not None else None,
                vector_rank=v_rank,
                vector_score=round(v_score, 4) if v_score is not None else None,
                rrf_score=round(rrf, 6),
            )
        )

    scored.sort(key=lambda c: c.rrf_score, reverse=True)

    # 5. Enforce per-meeting diversity cap when searching across multiple meetings
    distinct_meetings = {r["meeting_id"] for r in chunk_records.values()}
    enforce_cap = len(distinct_meetings) > 1 and (not meeting_ids or len(meeting_ids) > 1)
    if not enforce_cap:
        return scored[:top_k]

    selected: list[RetrievedChunk] = []
    per_meeting_counts: dict[str, int] = {}
    overflow: list[RetrievedChunk] = []

    for chunk in scored:
        count = per_meeting_counts.get(chunk.meeting_id, 0)
        if count < max_per_meeting:
            selected.append(chunk)
            per_meeting_counts[chunk.meeting_id] = count + 1
            if len(selected) >= top_k:
                break
        else:
            overflow.append(chunk)

    while len(selected) < top_k and overflow:
        selected.append(overflow.pop(0))

    return selected
