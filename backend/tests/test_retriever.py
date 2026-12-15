"""Tests for hybrid FTS5 + vector RRF retrieval and query sanitization."""

import asyncio
from pathlib import Path

from app.config import Settings
from app.db import get_connection, init_db
from app.providers.local_hash import LocalExtractiveLLMProvider, LocalHashEmbeddingProvider
from app.rag.retriever import hybrid_search, sanitize_fts_query
from app.services.meetings import ingest_transcript


def test_fts_sanitization_handles_punctuation_and_operators():
    expr = sanitize_fts_query('What did C++ / Q4/2026 "PgBouncer" OR NOT fail? don\'t!')
    assert "OR" in expr
    assert "?" not in expr
    assert "pgbouncer" in expr
    assert sanitize_fts_query("?!...") == ""


def test_hybrid_search_filters_and_ranks(tmp_path: Path):
    db_file = tmp_path / "test.db"
    init_db(db_file)
    settings = Settings(cadence_db_path=str(db_file), cadence_provider="local")
    llm = LocalExtractiveLLMProvider()
    emb = LocalHashEmbeddingProvider()

    t1 = """[00:00] Maya Chen: We decided to deploy Redis Cluster with 4 GB volatile-lru eviction.
[00:30] Devon Park: Read replicas and PgBouncer transaction pooling handle Postgres load."""
    t2 = """[00:00] Lucas Morales: S3 Object Lock Compliance Mode retains audit logs for 365 days.
[00:30] Elena Rostova: Mobile v3.2 uses mobile_sso_v1 feature flag for Acme Corp."""

    async def _run():
        with get_connection(db_file) as conn:
            await ingest_transcript(
                conn,
                title="Arch Sync",
                transcript_text=t1,
                meeting_date="2026-10-14",
                source_type="transcript",
                filename="a.txt",
                settings=settings,
                llm=llm,
                embeddings=emb,
                meeting_id="m1",
            )
            await ingest_transcript(
                conn,
                title="Security Sync",
                transcript_text=t2,
                meeting_date="2026-11-04",
                source_type="transcript",
                filename="b.txt",
                settings=settings,
                llm=llm,
                embeddings=emb,
                meeting_id="m2",
            )
            q_vec = (await emb.embed(["Redis Cluster volatile-lru eviction"]))[0]
            all_res = hybrid_search(conn, "Redis Cluster volatile-lru eviction", q_vec, top_k=4)
            assert all_res
            assert all_res[0].meeting_id == "m1"

            filtered = hybrid_search(
                conn,
                "audit logs S3",
                (await emb.embed(["audit logs S3"]))[0],
                meeting_ids=["m2"],
                speaker="Lucas Morales",
            )
            assert len(filtered) == 1
            assert filtered[0].meeting_id == "m2"

    asyncio.run(_run())
