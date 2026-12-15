"""Service layer for ingesting, querying, and managing meetings."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import UTC, date, datetime
from pathlib import Path

from app.config import Settings
from app.db import pack_embedding
from app.ingestion.chunker import chunk_utterances
from app.ingestion.extractor import extract_intelligence
from app.ingestion.parser import parse_transcript
from app.logging_utils import get_logger
from app.providers.base import EmbeddingProvider, LLMProvider
from app.schemas import (
    ActionItemOut,
    DecisionOut,
    MeetingDetailOut,
    MeetingSummaryOut,
    SpeakerStatOut,
    UtteranceOut,
)

logger = get_logger("services.meetings")


async def ingest_transcript(
    conn: sqlite3.Connection,
    *,
    title: str,
    transcript_text: str,
    meeting_date: str | None,
    source_type: str,
    filename: str | None,
    settings: Settings,
    llm: LLMProvider,
    embeddings: EmbeddingProvider,
    meeting_id: str | None = None,
) -> MeetingDetailOut:
    """Parse, chunk, embed, extract intelligence, and persist a meeting transcript."""
    utterances = parse_transcript(transcript_text, filename=filename)
    if not utterances:
        raise ValueError("No speaker turns or transcript lines could be parsed from the input.")

    m_id = meeting_id or f"mtg_{uuid.uuid4().hex[:10]}"
    now_iso = datetime.now(UTC).isoformat()
    resolved_date = (meeting_date or date.today().isoformat()).strip()
    speakers = list(dict.fromkeys(u.speaker for u in utterances))
    duration_sec = max((u.end_sec for u in utterances), default=0)

    utterance_ids = [f"{m_id}_u{u.seq:03d}" for u in utterances]
    chunks = chunk_utterances(
        utterances,
        utterance_ids,
        target_words=settings.chunk_target_words,
        overlap_turns=settings.chunk_overlap_turns,
    )
    chunk_texts = [c.text for c in chunks]
    vectors = await embeddings.embed(chunk_texts) if chunk_texts else []

    intelligence = await extract_intelligence(title, utterances, utterance_ids, llm)

    conn.execute(
        """
        INSERT INTO meetings (
            id, title, meeting_date, duration_sec, source_type,
            summary, topics_json, speakers_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            m_id,
            title.strip(),
            resolved_date,
            duration_sec,
            source_type,
            intelligence.summary,
            json.dumps(intelligence.topics),
            json.dumps(speakers),
            now_iso,
        ),
    )

    for utt, uid in zip(utterances, utterance_ids, strict=True):
        conn.execute(
            """
            INSERT INTO utterances (
                id, meeting_id, seq, speaker, start_sec, end_sec, timestamp_label, text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                uid,
                m_id,
                utt.seq,
                utt.speaker,
                utt.start_sec,
                utt.end_sec,
                utt.timestamp_label,
                utt.text,
            ),
        )

    for chunk, vec in zip(chunks, vectors, strict=True):
        c_id = f"{m_id}_c{chunk.chunk_index:03d}"
        blob, dim = pack_embedding(vec)
        speakers_str = ", ".join(chunk.speakers)
        conn.execute(
            """
            INSERT INTO chunks (
                id, meeting_id, chunk_index, speakers_json, start_sec, end_sec,
                start_ts, end_ts, utterance_ids_json, text, token_count, embedding, embedding_dim
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                c_id,
                m_id,
                chunk.chunk_index,
                json.dumps(chunk.speakers),
                chunk.start_sec,
                chunk.end_sec,
                chunk.start_ts,
                chunk.end_ts,
                json.dumps(chunk.utterance_ids),
                chunk.text,
                chunk.token_count,
                blob,
                dim,
            ),
        )
        conn.execute(
            """
            INSERT INTO chunks_fts (chunk_id, meeting_id, meeting_title, speakers, text)
            VALUES (?, ?, ?, ?, ?)
            """,
            (c_id, m_id, title.strip(), speakers_str, chunk.text),
        )

    for dec in intelligence.decisions:
        d_id = f"dec_{uuid.uuid4().hex[:10]}"
        conn.execute(
            """
            INSERT INTO decisions (id, meeting_id, summary, owner, timestamp_label, utterance_id)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (d_id, m_id, dec.summary, dec.owner, dec.timestamp_label, dec.utterance_id),
        )

    for act in intelligence.action_items:
        a_id = f"act_{uuid.uuid4().hex[:10]}"
        conn.execute(
            """
            INSERT INTO action_items (
                id, meeting_id, task, owner, due_date, priority, status, timestamp_label, utterance_id
            ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
            """,
            (
                a_id,
                m_id,
                act.task,
                act.owner,
                act.due_date,
                act.priority,
                act.timestamp_label,
                act.utterance_id,
            ),
        )

    conn.commit()
    logger.info(
        "Ingested meeting transcript",
        extra={
            "extra_data": {
                "meeting_id": m_id,
                "utterances": len(utterances),
                "chunks": len(chunks),
                "decisions": len(intelligence.decisions),
                "action_items": len(intelligence.action_items),
            }
        },
    )
    detail = get_meeting_detail(conn, m_id)
    assert detail is not None
    return detail


def list_meetings(conn: sqlite3.Connection) -> list[MeetingSummaryOut]:
    rows = conn.execute(
        """
        SELECT
            m.*,
            (SELECT COUNT(*) FROM utterances u WHERE u.meeting_id = m.id) AS utterance_count,
            (SELECT COUNT(*) FROM chunks c WHERE c.meeting_id = m.id) AS chunk_count,
            (SELECT COUNT(*) FROM decisions d WHERE d.meeting_id = m.id) AS decision_count,
            (SELECT COUNT(*) FROM action_items a WHERE a.meeting_id = m.id) AS action_item_count,
            (SELECT COUNT(*) FROM action_items a WHERE a.meeting_id = m.id AND a.status = 'open') AS open_action_count
        FROM meetings m
        ORDER BY m.meeting_date DESC, m.created_at DESC
        """
    ).fetchall()

    return [
        MeetingSummaryOut(
            id=r["id"],
            title=r["title"],
            meeting_date=r["meeting_date"],
            duration_sec=int(r["duration_sec"]),
            source_type=r["source_type"],
            summary=r["summary"],
            topics=json.loads(r["topics_json"]),
            speakers=json.loads(r["speakers_json"]),
            utterance_count=int(r["utterance_count"]),
            chunk_count=int(r["chunk_count"]),
            decision_count=int(r["decision_count"]),
            action_item_count=int(r["action_item_count"]),
            open_action_count=int(r["open_action_count"]),
            created_at=r["created_at"],
        )
        for r in rows
    ]


def get_meeting_detail(conn: sqlite3.Connection, meeting_id: str) -> MeetingDetailOut | None:
    row = conn.execute(
        """
        SELECT
            m.*,
            (SELECT COUNT(*) FROM chunks c WHERE c.meeting_id = m.id) AS chunk_count
        FROM meetings m
        WHERE m.id = ?
        """,
        (meeting_id,),
    ).fetchone()
    if not row:
        return None

    utt_rows = conn.execute(
        "SELECT * FROM utterances WHERE meeting_id = ? ORDER BY seq ASC", (meeting_id,)
    ).fetchall()
    dec_rows = conn.execute(
        "SELECT * FROM decisions WHERE meeting_id = ? ORDER BY timestamp_label ASC", (meeting_id,)
    ).fetchall()
    act_rows = conn.execute(
        "SELECT * FROM action_items WHERE meeting_id = ? ORDER BY timestamp_label ASC", (meeting_id,)
    ).fetchall()

    utterances = [
        UtteranceOut(
            id=u["id"],
            seq=int(u["seq"]),
            speaker=u["speaker"],
            start_sec=int(u["start_sec"]),
            end_sec=int(u["end_sec"]),
            timestamp_label=u["timestamp_label"],
            text=u["text"],
        )
        for u in utt_rows
    ]
    decisions = [
        DecisionOut(
            id=d["id"],
            meeting_id=d["meeting_id"],
            summary=d["summary"],
            owner=d["owner"],
            timestamp_label=d["timestamp_label"],
            utterance_id=d["utterance_id"],
        )
        for d in dec_rows
    ]
    action_items = [
        ActionItemOut(
            id=a["id"],
            meeting_id=a["meeting_id"],
            task=a["task"],
            owner=a["owner"],
            due_date=a["due_date"],
            priority=a["priority"],
            status="done" if a["status"] == "done" else "open",
            timestamp_label=a["timestamp_label"],
            utterance_id=a["utterance_id"],
        )
        for a in act_rows
    ]

    # Compute speaker talk-share stats
    speaker_turns: dict[str, int] = {}
    speaker_words: dict[str, int] = {}
    total_words = 0
    for u in utterances:
        w = len(u.text.split())
        speaker_turns[u.speaker] = speaker_turns.get(u.speaker, 0) + 1
        speaker_words[u.speaker] = speaker_words.get(u.speaker, 0) + w
        total_words += w

    speaker_stats = [
        SpeakerStatOut(
            speaker=sp,
            turns=speaker_turns[sp],
            words=speaker_words[sp],
            share_pct=round((speaker_words[sp] / total_words) * 100, 1) if total_words else 0.0,
        )
        for sp in sorted(speaker_words.keys(), key=lambda k: speaker_words[k], reverse=True)
    ]

    open_actions = sum(1 for a in action_items if a.status == "open")

    return MeetingDetailOut(
        id=row["id"],
        title=row["title"],
        meeting_date=row["meeting_date"],
        duration_sec=int(row["duration_sec"]),
        source_type=row["source_type"],
        summary=row["summary"],
        topics=json.loads(row["topics_json"]),
        speakers=json.loads(row["speakers_json"]),
        utterance_count=len(utterances),
        chunk_count=int(row["chunk_count"]),
        decision_count=len(decisions),
        action_item_count=len(action_items),
        open_action_count=open_actions,
        created_at=row["created_at"],
        utterances=utterances,
        decisions=decisions,
        action_items=action_items,
        speaker_stats=speaker_stats,
    )


def delete_meeting(conn: sqlite3.Connection, meeting_id: str) -> bool:
    existing = conn.execute("SELECT id FROM meetings WHERE id = ?", (meeting_id,)).fetchone()
    if not existing:
        return False
    conn.execute("DELETE FROM chunks_fts WHERE meeting_id = ?", (meeting_id,))
    conn.execute("DELETE FROM meetings WHERE id = ?", (meeting_id,))
    conn.commit()
    return True


def update_action_item_status(
    conn: sqlite3.Connection, action_id: str, status: str
) -> ActionItemOut | None:
    existing = conn.execute("SELECT * FROM action_items WHERE id = ?", (action_id,)).fetchone()
    if not existing:
        return None
    conn.execute("UPDATE action_items SET status = ? WHERE id = ?", (status, action_id))
    conn.commit()
    return ActionItemOut(
        id=existing["id"],
        meeting_id=existing["meeting_id"],
        task=existing["task"],
        owner=existing["owner"],
        due_date=existing["due_date"],
        priority=existing["priority"],
        status="done" if status == "done" else "open",
        timestamp_label=existing["timestamp_label"],
        utterance_id=existing["utterance_id"],
    )


def _parse_sample_header(raw_text: str, fallback_title: str) -> tuple[str, str]:
    title = fallback_title
    meeting_date = date.today().isoformat()
    for line in raw_text.splitlines()[:5]:
        s = line.strip()
        if s.startswith("# "):
            title = s[2:].strip()
        elif m := re.match(r"^Date:\s*(\d{4}-\d{2}-\d{2})", s, re.I):
            meeting_date = m.group(1)
    return title, meeting_date


async def seed_sample_meetings_if_empty(
    conn: sqlite3.Connection,
    *,
    settings: Settings,
    llm: LLMProvider,
    embeddings: EmbeddingProvider,
) -> int:
    """Seed built-in sample transcripts on first run when the database is empty."""
    count = int(conn.execute("SELECT COUNT(*) FROM meetings").fetchone()[0])
    if count > 0:
        return 0

    sample_dir: Path = settings.sample_data_dir
    if not sample_dir.exists():
        return 0

    files = sorted(sample_dir.glob("*.txt"))
    seeded = 0
    for idx, path in enumerate(files, start=1):
        raw = path.read_text(encoding="utf-8")
        title, m_date = _parse_sample_header(raw, path.stem.replace("_", " ").title())
        meeting_id = f"mtg_sample_{idx:02d}"
        await ingest_transcript(
            conn,
            title=title,
            transcript_text=raw,
            meeting_date=m_date,
            source_type="sample",
            filename=path.name,
            settings=settings,
            llm=llm,
            embeddings=embeddings,
            meeting_id=meeting_id,
        )
        seeded += 1
    return seeded


async def sync_chunk_embeddings_if_needed(
    conn: sqlite3.Connection,
    *,
    embeddings: EmbeddingProvider,
) -> int:
    """Re-embed chunks if the active embedding provider dimension differs from stored chunks."""
    rows = conn.execute("SELECT id, text, embedding_dim FROM chunks").fetchall()
    if not rows:
        return 0
    probe = (await embeddings.embed(["dimension probe"]))[0]
    target_dim = int(probe.shape[0])
    stale = [r for r in rows if int(r["embedding_dim"]) != target_dim]
    if not stale:
        return 0

    logger.info(
        "Re-embedding chunks to match active embedding dimension",
        extra={"extra_data": {"stale_count": len(stale), "target_dim": target_dim}},
    )
    batch_size = 32
    updated = 0
    for i in range(0, len(stale), batch_size):
        batch = stale[i : i + batch_size]
        vecs = await embeddings.embed([r["text"] for r in batch])
        for row, vec in zip(batch, vecs, strict=True):
            blob, dim = pack_embedding(vec)
            conn.execute(
                "UPDATE chunks SET embedding = ?, embedding_dim = ? WHERE id = ?",
                (blob, dim, row["id"]),
            )
            updated += 1
    conn.commit()
    return updated
