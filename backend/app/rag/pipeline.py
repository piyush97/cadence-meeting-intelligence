"""End-to-end traced RAG execution pipeline."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from datetime import UTC, datetime

from app.config import Settings
from app.logging_utils import get_logger
from app.providers.base import EmbeddingProvider, LLMProvider
from app.rag.context import assemble_context, build_chat_messages, condense_query
from app.rag.guardrails import check_input, verify_output
from app.rag.retriever import RetrievedChunk, hybrid_search
from app.schemas import (
    ChatResponse,
    CitationOut,
    GuardrailTraceOut,
    LatenciesOut,
    QueryTraceOut,
    RetrievedChunkTraceOut,
    TokenUsageOut,
)

logger = get_logger("rag.pipeline")


def _estimate_cost_usd(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    m = model.lower()
    if "local" in m or "hash" in m or "extractive" in m or "llama" in m:
        return 0.0
    # Conservative blended micro-rates for gpt-4o-mini / gemini-flash class models
    return round((prompt_tokens * 0.15 + completion_tokens * 0.60) / 1_000_000, 6)


def _should_abstain(chunks: list[RetrievedChunk], min_rrf_score: float) -> tuple[bool, str | None]:
    if not chunks:
        return True, "No transcript chunks matched the active filters."
    top = chunks[0]
    has_bm25 = top.bm25_rank is not None
    vec_sim = top.vector_score or 0.0
    # Abstain when neither lexical search found a term nor vector similarity cleared a weak floor
    if top.rrf_score < min_rrf_score and not has_bm25 and vec_sim < 0.25:
        return True, "Low lexical and semantic relevance across all loaded transcripts."
    if not has_bm25 and vec_sim < 0.18:
        return True, "No lexical overlap and semantic similarity fell below confidence threshold."
    return False, None


def _persist_trace(conn: sqlite3.Connection, trace: QueryTraceOut) -> None:
    conn.execute(
        """
        INSERT INTO query_traces (
            trace_id, conversation_id, query, filters_json, provider, model,
            latencies_json, retrieved_chunks_json, guardrails_json, token_usage_json,
            abstained, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            trace.trace_id,
            trace.conversation_id,
            trace.query,
            json.dumps(
                {
                    **trace.filters,
                    "effective_query": trace.effective_query,
                    "embedding_model": trace.embedding_model,
                }
            ),
            trace.provider,
            trace.model,
            trace.latencies.model_dump_json(),
            json.dumps([c.model_dump() for c in trace.retrieved_chunks]),
            trace.guardrails.model_dump_json(),
            trace.token_usage.model_dump_json(),
            1 if trace.abstained else 0,
            trace.created_at,
        ),
    )


async def run_chat_pipeline(
    conn: sqlite3.Connection,
    *,
    query: str,
    conversation_id: str | None,
    meeting_ids: list[str] | None,
    speaker: str | None,
    settings: Settings,
    llm: LLMProvider,
    embeddings: EmbeddingProvider,
) -> ChatResponse:
    """Execute guarded hybrid RAG query, persist conversation turn + full observability trace."""
    t_start = time.perf_counter()
    now_iso = datetime.now(UTC).isoformat()
    trace_id = f"tr_{uuid.uuid4().hex[:12]}"

    # Ensure conversation exists
    if not conversation_id:
        conversation_id = f"conv_{uuid.uuid4().hex[:10]}"
        title = query.strip()[:60] or "New conversation"
        conn.execute(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (conversation_id, title, now_iso, now_iso),
        )
    else:
        existing_conv = conn.execute(
            "SELECT id FROM conversations WHERE id = ?", (conversation_id,)
        ).fetchone()
        if not existing_conv:
            conn.execute(
                "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (conversation_id, query.strip()[:60] or "Conversation", now_iso, now_iso),
            )

    history_rows = conn.execute(
        "SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at ASC",
        (conversation_id,),
    ).fetchall()
    history = [{"role": r["role"], "content": r["content"]} for r in history_rows]

    # 1. Input guardrail
    t0 = time.perf_counter()
    in_guard = check_input(query)
    guardrail_in_ms = round((time.perf_counter() - t0) * 1000, 2)

    filters_payload = {
        "meeting_ids": meeting_ids or [],
        "speaker": speaker or "",
    }

    if not in_guard.passed:
        total_ms = round((time.perf_counter() - t_start) * 1000, 2)
        answer = in_guard.blocked_reason or "Query blocked by input guardrail."
        msg_id = _save_turn(conn, conversation_id, query, answer, [], trace_id, now_iso)
        trace = QueryTraceOut(
            trace_id=trace_id,
            conversation_id=conversation_id,
            query=query,
            effective_query=query,
            filters=filters_payload,
            provider=llm.provider_name,
            model=llm.model_name,
            embedding_model=embeddings.model_name,
            latencies=LatenciesOut(
                guardrail_in_ms=guardrail_in_ms,
                embed_ms=0.0,
                retrieval_ms=0.0,
                llm_ms=0.0,
                guardrail_out_ms=0.0,
                total_ms=total_ms,
            ),
            retrieved_chunks=[],
            guardrails=GuardrailTraceOut(
                input_passed=False,
                blocked_reason=in_guard.blocked_reason,
                flags=in_guard.flags,
                invalid_citations_removed=0,
                abstained=True,
                abstention_reason="Input guardrail blocked query.",
            ),
            token_usage=TokenUsageOut(
                context_tokens=0,
                context_budget=settings.max_context_tokens,
                prompt_tokens=0,
                completion_tokens=0,
                estimated_cost_usd=0.0,
            ),
            abstained=True,
            created_at=now_iso,
        )
        _persist_trace(conn, trace)
        conn.commit()
        return ChatResponse(
            conversation_id=conversation_id,
            message_id=msg_id,
            answer=answer,
            citations=[],
            trace_id=trace_id,
            trace=trace,
        )

    # 2. Query condensation + Embedding
    effective_query = condense_query(query, history)
    t_embed = time.perf_counter()
    q_vecs = await embeddings.embed([effective_query])
    q_vec = q_vecs[0]
    embed_ms = round((time.perf_counter() - t_embed) * 1000, 2)

    # 3. Hybrid retrieval (BM25 + Dense Vector + RRF)
    t_ret = time.perf_counter()
    retrieved = hybrid_search(
        conn,
        effective_query,
        q_vec,
        top_k=settings.top_k,
        meeting_ids=meeting_ids,
        speaker=speaker,
        rrf_k=settings.rrf_k,
        max_per_meeting=settings.max_chunks_per_meeting,
    )
    retrieval_ms = round((time.perf_counter() - t_ret) * 1000, 2)

    # 4. Abstention check
    abstained, abstain_reason = _should_abstain(retrieved, settings.abstention_min_score)
    if abstained:
        total_ms = round((time.perf_counter() - t_start) * 1000, 2)
        answer = (
            "I couldn't find enough grounded evidence in the selected meeting transcripts to answer that reliably. "
            "Try broadening the meeting/speaker filter or asking about topics covered in your meetings."
        )
        msg_id = _save_turn(conn, conversation_id, query, answer, [], trace_id, now_iso)
        trace = QueryTraceOut(
            trace_id=trace_id,
            conversation_id=conversation_id,
            query=query,
            effective_query=effective_query,
            filters=filters_payload,
            provider=llm.provider_name,
            model=llm.model_name,
            embedding_model=embeddings.model_name,
            latencies=LatenciesOut(
                guardrail_in_ms=guardrail_in_ms,
                embed_ms=embed_ms,
                retrieval_ms=retrieval_ms,
                llm_ms=0.0,
                guardrail_out_ms=0.0,
                total_ms=total_ms,
            ),
            retrieved_chunks=_to_chunk_traces(retrieved),
            guardrails=GuardrailTraceOut(
                input_passed=True,
                flags=in_guard.flags,
                invalid_citations_removed=0,
                abstained=True,
                abstention_reason=abstain_reason,
            ),
            token_usage=TokenUsageOut(
                context_tokens=0,
                context_budget=settings.max_context_tokens,
                prompt_tokens=0,
                completion_tokens=0,
                estimated_cost_usd=0.0,
            ),
            abstained=True,
            created_at=now_iso,
        )
        _persist_trace(conn, trace)
        conn.commit()
        return ChatResponse(
            conversation_id=conversation_id,
            message_id=msg_id,
            answer=answer,
            citations=[],
            trace_id=trace_id,
            trace=trace,
        )

    # 5. Context packing & LLM generation
    context_text, used_chunks, context_tokens = assemble_context(
        retrieved, settings.max_context_tokens
    )
    chat_messages = build_chat_messages(
        query=query,
        context_text=context_text,
        history=history,
        max_history_turns=settings.max_history_turns,
    )

    t_llm = time.perf_counter()
    llm_resp = await llm.chat(chat_messages, temperature=0.2, max_tokens=800)
    llm_ms = round((time.perf_counter() - t_llm) * 1000, 2)

    # 6. Output citation guardrail
    t_out = time.perf_counter()
    out_guard = verify_output(llm_resp.text, used_chunks)
    guardrail_out_ms = round((time.perf_counter() - t_out) * 1000, 2)

    lower_ans = out_guard.cleaned_text.lower()
    model_abstained = (
        len(out_guard.citations) == 0
        and any(
            phrase in lower_ans
            for phrase in ("do not contain", "couldn't find", "could not find", "not mentioned", "insufficient")
        )
    )

    total_ms = round((time.perf_counter() - t_start) * 1000, 2)
    msg_id = _save_turn(
        conn,
        conversation_id,
        query,
        out_guard.cleaned_text,
        out_guard.citations,
        trace_id,
        now_iso,
    )

    trace = QueryTraceOut(
        trace_id=trace_id,
        conversation_id=conversation_id,
        query=query,
        effective_query=effective_query,
        filters=filters_payload,
        provider=llm_resp.provider,
        model=llm_resp.model,
        embedding_model=embeddings.model_name,
        latencies=LatenciesOut(
            guardrail_in_ms=guardrail_in_ms,
            embed_ms=embed_ms,
            retrieval_ms=retrieval_ms,
            llm_ms=llm_ms,
            guardrail_out_ms=guardrail_out_ms,
            total_ms=total_ms,
        ),
        retrieved_chunks=_to_chunk_traces(used_chunks),
        guardrails=GuardrailTraceOut(
            input_passed=True,
            flags=in_guard.flags,
            invalid_citations_removed=out_guard.invalid_citations_removed,
            abstained=model_abstained,
            abstention_reason="Model indicated insufficient evidence in transcripts." if model_abstained else None,
        ),
        token_usage=TokenUsageOut(
            context_tokens=context_tokens,
            context_budget=settings.max_context_tokens,
            prompt_tokens=llm_resp.prompt_tokens,
            completion_tokens=llm_resp.completion_tokens,
            estimated_cost_usd=_estimate_cost_usd(
                llm_resp.model, llm_resp.prompt_tokens, llm_resp.completion_tokens
            ),
        ),
        abstained=model_abstained,
        created_at=now_iso,
    )
    _persist_trace(conn, trace)
    conn.commit()

    logger.info(
        "Completed RAG chat turn",
        extra={
            "extra_data": {
                "trace_id": trace_id,
                "provider": llm_resp.provider,
                "total_ms": total_ms,
                "citations": len(out_guard.citations),
                "abstained": model_abstained,
            }
        },
    )

    return ChatResponse(
        conversation_id=conversation_id,
        message_id=msg_id,
        answer=out_guard.cleaned_text,
        citations=out_guard.citations,
        trace_id=trace_id,
        trace=trace,
    )


def _save_turn(
    conn: sqlite3.Connection,
    conversation_id: str,
    query: str,
    answer: str,
    citations: list[CitationOut],
    trace_id: str,
    now_iso: str,
) -> str:
    user_msg_id = f"msg_{uuid.uuid4().hex[:10]}"
    asst_msg_id = f"msg_{uuid.uuid4().hex[:10]}"
    conn.execute(
        """
        INSERT INTO messages (id, conversation_id, role, content, citations_json, trace_id, created_at)
        VALUES (?, ?, 'user', ?, '[]', NULL, ?)
        """,
        (user_msg_id, conversation_id, query, now_iso),
    )
    conn.execute(
        """
        INSERT INTO messages (id, conversation_id, role, content, citations_json, trace_id, created_at)
        VALUES (?, ?, 'assistant', ?, ?, ?, ?)
        """,
        (
            asst_msg_id,
            conversation_id,
            answer,
            json.dumps([c.model_dump() for c in citations]),
            trace_id,
            now_iso,
        ),
    )
    conn.execute(
        "UPDATE conversations SET updated_at = ? WHERE id = ?",
        (now_iso, conversation_id),
    )
    return asst_msg_id


def _to_chunk_traces(chunks: list[RetrievedChunk]) -> list[RetrievedChunkTraceOut]:
    traces: list[RetrievedChunkTraceOut] = []
    for idx, ch in enumerate(chunks, start=1):
        excerpt = " ".join(ch.text.splitlines()[:2])
        if len(excerpt) > 200:
            excerpt = excerpt[:199].rstrip() + "…"
        traces.append(
            RetrievedChunkTraceOut(
                citation_key=f"C{idx}",
                chunk_id=ch.chunk_id,
                meeting_id=ch.meeting_id,
                meeting_title=ch.meeting_title,
                speakers=ch.speakers,
                start_ts=ch.start_ts,
                end_ts=ch.end_ts,
                utterance_id=ch.utterance_ids[0] if ch.utterance_ids else "",
                bm25_rank=ch.bm25_rank,
                bm25_score=ch.bm25_score,
                vector_rank=ch.vector_rank,
                vector_score=ch.vector_score,
                rrf_score=ch.rrf_score,
                excerpt=excerpt,
            )
        )
    return traces
