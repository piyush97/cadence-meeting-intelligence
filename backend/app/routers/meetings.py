"""Meetings, transcript ingestion, action-item tracking, and audio upload routes."""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.db import get_connection
from app.deps import ProviderConfigDep, ProvidersDep, SettingsDep
from app.ingestion.transcriber import TranscriptionConfigError, transcribe_audio_bytes
from app.providers.factory import redact_secret_text
from app.schemas import (
    ActionItemOut,
    ActionItemPatchRequest,
    MeetingDetailOut,
    MeetingIngestTextRequest,
    MeetingSummaryOut,
    SnippetTranscriptionOut,
)
from app.services.meetings import (
    delete_meeting,
    get_meeting_detail,
    ingest_transcript,
    list_meetings,
    update_action_item_status,
)
from app.services.provider_config import resolve_effective_transcription

router = APIRouter(prefix="/api", tags=["meetings"])

SUPPORTED_TEXT_EXTS = {".txt", ".md", ".vtt", ".srt"}


@router.get("/meetings", response_model=list[MeetingSummaryOut])
async def api_list_meetings(settings: SettingsDep):
    with get_connection(settings.db_path) as conn:
        return list_meetings(conn)


@router.get("/meetings/{meeting_id}", response_model=MeetingDetailOut)
async def api_get_meeting(meeting_id: str, settings: SettingsDep):
    with get_connection(settings.db_path) as conn:
        detail = get_meeting_detail(conn, meeting_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return detail


@router.post("/meetings/ingest", response_model=MeetingDetailOut)
async def api_ingest_meeting(
    settings: SettingsDep,
    providers: ProvidersDep,
    title: Annotated[str | None, Form()] = None,
    meeting_date: Annotated[str | None, Form()] = None,
    transcript_text: Annotated[str | None, Form()] = None,
    file: Annotated[UploadFile | None, File()] = None,
):
    filename: str | None = None
    raw_text = transcript_text or ""

    if file is not None:
        filename = file.filename or "transcript.txt"
        ext = Path(filename).suffix.lower()
        if ext and ext not in SUPPORTED_TEXT_EXTS:
            raise HTTPException(
                status_code=422,
                detail=f"Unsupported transcript file extension '{ext}'. Use .txt, .vtt, .srt, or .md.",
            )
        payload = await file.read()
        try:
            raw_text = payload.decode("utf-8")
        except UnicodeDecodeError:
            raw_text = payload.decode("latin-1")

    if not raw_text.strip():
        raise HTTPException(status_code=422, detail="Transcript content cannot be empty.")

    resolved_title = (title or "").strip()
    if not resolved_title:
        resolved_title = (
            Path(filename).stem.replace("_", " ").title() if filename else "Untitled Meeting"
        )

    with get_connection(settings.db_path) as conn:
        try:
            return await ingest_transcript(
                conn,
                title=resolved_title,
                transcript_text=raw_text,
                meeting_date=meeting_date,
                source_type="upload" if file else "paste",
                filename=filename,
                settings=settings,
                llm=providers.llm,
                embeddings=providers.embeddings,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/meetings/ingest-json", response_model=MeetingDetailOut)
async def api_ingest_meeting_json(
    req: MeetingIngestTextRequest,
    settings: SettingsDep,
    providers: ProvidersDep,
):
    with get_connection(settings.db_path) as conn:
        try:
            return await ingest_transcript(
                conn,
                title=req.title,
                transcript_text=req.transcript_text,
                meeting_date=req.meeting_date,
                source_type=req.source_type,
                filename=None,
                settings=settings,
                llm=providers.llm,
                embeddings=providers.embeddings,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/meetings/upload-audio", response_model=MeetingDetailOut)
async def api_upload_audio(
    settings: SettingsDep,
    providers: ProvidersDep,
    provider_config: ProviderConfigDep,
    file: Annotated[UploadFile, File()],
    title: Annotated[str | None, Form()] = None,
    meeting_date: Annotated[str | None, Form()] = None,
):
    filename = file.filename or "recording.wav"
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=422, detail="Uploaded audio file is empty.")

    try:
        transcript_text = await transcribe_audio_bytes(
            audio_bytes,
            filename,
            settings,
            provider_config=provider_config,
        )
    except TranscriptionConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        safe_msg = (
            redact_secret_text(
                str(exc),
                (
                    settings.gemini_api_key,
                    settings.openai_api_key,
                    provider_config.chat.api_key,
                    provider_config.transcription.api_key,
                ),
            ).strip()
            or type(exc).__name__
        )
        raise HTTPException(status_code=502, detail=f"Audio transcription failed: {safe_msg}") from exc

    resolved_title = (title or "").strip() or Path(filename).stem.replace("_", " ").title()
    with get_connection(settings.db_path) as conn:
        return await ingest_transcript(
            conn,
            title=resolved_title,
            transcript_text=transcript_text,
            meeting_date=meeting_date,
            source_type="audio",
            filename=f"{Path(filename).stem}.txt",
            settings=settings,
            llm=providers.llm,
            embeddings=providers.embeddings,
        )


_TIMESTAMP_PREFIX_RE = re.compile(r"^\s*\[\d{1,2}:\d{2}(?::\d{2})?\]\s*")
_GENERIC_SPEAKER_RE = re.compile(r"^\s*Speaker(?:\s+\d+)?\s*:\s*", re.I)


def _clean_dictation_text(raw: str) -> str:
    """Strip synthetic `[MM:SS]` and generic `Speaker:` prefixes for clean clipboard dictation."""
    lines: list[str] = []
    for line in raw.splitlines():
        cleaned = _TIMESTAMP_PREFIX_RE.sub("", line.strip())
        cleaned = _GENERIC_SPEAKER_RE.sub("", cleaned).strip()
        if cleaned:
            lines.append(cleaned)
    return "\n".join(lines).strip()


@router.post("/meetings/transcribe-snippet", response_model=SnippetTranscriptionOut)
async def api_transcribe_snippet(
    settings: SettingsDep,
    provider_config: ProviderConfigDep,
    file: Annotated[UploadFile, File()],
):
    filename = file.filename or "dictation.wav"
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=422, detail="Uploaded audio file is empty.")

    t0 = time.perf_counter()
    try:
        transcript_text = await transcribe_audio_bytes(
            audio_bytes,
            filename,
            settings,
            provider_config=provider_config,
        )
    except TranscriptionConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        safe_msg = (
            redact_secret_text(
                str(exc),
                (
                    settings.gemini_api_key,
                    settings.openai_api_key,
                    provider_config.chat.api_key,
                    provider_config.transcription.api_key,
                ),
            ).strip()
            or type(exc).__name__
        )
        raise HTTPException(status_code=502, detail=f"Audio transcription failed: {safe_msg}") from exc

    latency_ms = round((time.perf_counter() - t0) * 1000, 2)
    eff_proto, _, _, eff_model = resolve_effective_transcription(provider_config)
    return SnippetTranscriptionOut(
        text=_clean_dictation_text(transcript_text),
        provider=eff_proto or provider_config.transcription.mode or "configured",
        model=eff_model or provider_config.transcription.model or "",
        latency_ms=latency_ms,
    )


@router.delete("/meetings/{meeting_id}")
async def api_delete_meeting(meeting_id: str, settings: SettingsDep):
    with get_connection(settings.db_path) as conn:
        deleted = delete_meeting(conn, meeting_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {"deleted": True, "meeting_id": meeting_id}


@router.patch("/action-items/{action_id}", response_model=ActionItemOut)
async def api_patch_action_item(
    action_id: str,
    body: ActionItemPatchRequest,
    settings: SettingsDep,
):
    with get_connection(settings.db_path) as conn:
        updated = update_action_item_status(conn, action_id, body.status)
    if not updated:
        raise HTTPException(status_code=404, detail="Action item not found")
    return updated
