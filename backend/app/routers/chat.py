"""Conversational Q&A and conversation history routes."""

from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app.db import get_connection
from app.deps import ProviderConfigDep, ProvidersDep, SettingsDep
from app.providers.factory import redact_secret_text
from app.rag.pipeline import run_chat_pipeline, stream_chat_pipeline
from app.schemas import ChatRequest, ChatResponse, CitationOut, ConversationOut, MessageOut

router = APIRouter(prefix="/api", tags=["chat"])


@router.post("/chat", response_model=ChatResponse)
async def api_chat(
    req: ChatRequest,
    settings: SettingsDep,
    providers: ProvidersDep,
):
    with get_connection(settings.db_path) as conn:
        return await run_chat_pipeline(
            conn,
            query=req.query,
            conversation_id=req.conversation_id,
            meeting_ids=req.meeting_ids,
            speaker=req.speaker,
            settings=settings,
            llm=providers.llm,
            embeddings=providers.embeddings,
        )


def _format_sse(event_name: str, data: dict) -> str:
    return f"event: {event_name}\ndata: {json.dumps(data)}\n\n"


@router.post("/chat/stream")
async def api_chat_stream(
    req: ChatRequest,
    settings: SettingsDep,
    providers: ProvidersDep,
    provider_config: ProviderConfigDep,
):
    async def event_generator():
        try:
            with get_connection(settings.db_path) as conn:
                async for item in stream_chat_pipeline(
                    conn,
                    query=req.query,
                    conversation_id=req.conversation_id,
                    meeting_ids=req.meeting_ids,
                    speaker=req.speaker,
                    settings=settings,
                    llm=providers.llm,
                    embeddings=providers.embeddings,
                ):
                    yield _format_sse(item["event"], item["data"])
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            safe_msg = (
                redact_secret_text(
                    str(exc),
                    (
                        settings.openai_api_key,
                        settings.gemini_api_key,
                        settings.ninerouter_key,
                        provider_config.chat.api_key,
                        provider_config.embeddings.api_key,
                    ),
                ).strip()
                or type(exc).__name__
            )
            yield _format_sse("error", {"detail": safe_msg})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/conversations/{conversation_id}", response_model=ConversationOut)
async def api_get_conversation(
    conversation_id: str,
    settings: SettingsDep,
):
    with get_connection(settings.db_path) as conn:
        conv = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
        ).fetchone()
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        msg_rows = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC",
            (conversation_id,),
        ).fetchall()

    messages = [
        MessageOut(
            id=r["id"],
            role=r["role"],
            content=r["content"],
            citations=[CitationOut(**c) for c in json.loads(r["citations_json"])],
            trace_id=r["trace_id"],
            created_at=r["created_at"],
        )
        for r in msg_rows
    ]
    return ConversationOut(
        id=conv["id"],
        title=conv["title"],
        created_at=conv["created_at"],
        updated_at=conv["updated_at"],
        messages=messages,
    )


@router.delete("/conversations/{conversation_id}")
async def api_delete_conversation(
    conversation_id: str,
    settings: SettingsDep,
):
    with get_connection(settings.db_path) as conn:
        existing = conn.execute(
            "SELECT id FROM conversations WHERE id = ?", (conversation_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Conversation not found")
        conn.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
        conn.commit()
    return {"deleted": True, "conversation_id": conversation_id}
