"""Health, RAG query traces, and aggregate observability metrics routes."""

from __future__ import annotations

import json

import numpy as np
from fastapi import APIRouter, HTTPException

from app.db import get_connection
from app.deps import ProvidersDep, SettingsDep
from app.schemas import (
    GuardrailTraceOut,
    HealthOut,
    LatenciesOut,
    MetricsOut,
    QueryTraceOut,
    RetrievedChunkTraceOut,
    TokenUsageOut,
)

router = APIRouter(prefix="/api", tags=["observability"])


def _row_to_trace(r) -> QueryTraceOut:
    filters_raw = json.loads(r["filters_json"])
    effective_query = filters_raw.pop("effective_query", r["query"])
    embedding_model = filters_raw.pop("embedding_model", "")
    return QueryTraceOut(
        trace_id=r["trace_id"],
        conversation_id=r["conversation_id"],
        query=r["query"],
        effective_query=effective_query,
        filters=filters_raw,
        provider=r["provider"],
        model=r["model"],
        embedding_model=embedding_model,
        latencies=LatenciesOut(**json.loads(r["latencies_json"])),
        retrieved_chunks=[
            RetrievedChunkTraceOut(**c) for c in json.loads(r["retrieved_chunks_json"])
        ],
        guardrails=GuardrailTraceOut(**json.loads(r["guardrails_json"])),
        token_usage=TokenUsageOut(**json.loads(r["token_usage_json"])),
        abstained=bool(r["abstained"]),
        created_at=r["created_at"],
    )


@router.get("/health", response_model=HealthOut)
async def api_health(settings: SettingsDep, providers: ProvidersDep):
    with get_connection(settings.db_path) as conn:
        meetings_count = int(conn.execute("SELECT COUNT(*) FROM meetings").fetchone()[0])
        chunks_count = int(conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0])

    return HealthOut(
        status="ok",
        version=settings.app_version,
        provider_mode=providers.configured_mode,
        llm_provider=providers.llm.provider_name,
        llm_model=providers.llm.model_name,
        embedding_provider=providers.embeddings.provider_name,
        embedding_model=providers.embeddings.model_name,
        transcription_provider=providers.transcription_provider,
        meetings_count=meetings_count,
        chunks_count=chunks_count,
        db_status="ok",
    )


@router.get("/traces", response_model=list[QueryTraceOut])
async def api_list_traces(settings: SettingsDep, limit: int = 50):
    capped = max(1, min(limit, 100))
    with get_connection(settings.db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM query_traces ORDER BY created_at DESC LIMIT ?", (capped,)
        ).fetchall()
    return [_row_to_trace(r) for r in rows]


@router.get("/traces/{trace_id}", response_model=QueryTraceOut)
async def api_get_trace(trace_id: str, settings: SettingsDep):
    with get_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT * FROM query_traces WHERE trace_id = ?", (trace_id,)
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Trace not found")
    return _row_to_trace(row)


@router.get("/metrics", response_model=MetricsOut)
async def api_metrics(settings: SettingsDep):
    with get_connection(settings.db_path) as conn:
        trace_rows = conn.execute(
            "SELECT latencies_json, guardrails_json, abstained FROM query_traces"
        ).fetchall()
        citation_rows = conn.execute(
            "SELECT citations_json FROM messages WHERE role = 'assistant'"
        ).fetchall()

    total = len(trace_rows)
    if total == 0:
        return MetricsOut(
            total_queries=0,
            avg_latency_ms=0.0,
            p95_latency_ms=0.0,
            abstention_rate=0.0,
            guardrail_blocks=0,
            avg_citations_per_answer=0.0,
        )

    latencies = [float(json.loads(r["latencies_json"]).get("total_ms", 0.0)) for r in trace_rows]
    blocks = sum(
        1 for r in trace_rows if not json.loads(r["guardrails_json"]).get("input_passed", True)
    )
    abstentions = sum(1 for r in trace_rows if int(r["abstained"]) == 1)

    citation_counts = [len(json.loads(r["citations_json"])) for r in citation_rows]
    avg_citations = (
        round(sum(citation_counts) / len(citation_counts), 2) if citation_counts else 0.0
    )

    return MetricsOut(
        total_queries=total,
        avg_latency_ms=round(float(np.mean(latencies)), 2),
        p95_latency_ms=round(float(np.percentile(latencies, 95)), 2),
        abstention_rate=round(abstentions / total, 4),
        guardrail_blocks=blocks,
        avg_citations_per_answer=avg_citations,
    )
