"""Routes for reading, updating, testing, and discovering BYOK AI provider settings."""

from __future__ import annotations

import time
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Request

from app.db import get_connection
from app.deps import ProviderConfigDep, SettingsDep
from app.providers.anthropic_compat import build_anthropic_endpoint, build_anthropic_headers
from app.providers.factory import (
    build_direct_chat_provider,
    build_direct_embedding_provider,
    build_providers_from_config,
    redact_secret_text,
)
from app.providers.openai_compat import build_openai_headers, normalize_openai_base_url
from app.schemas import (
    ProviderModelsRequest,
    ProviderModelsResponse,
    ProviderSettingsOut,
    ProviderSettingsSaveResponse,
    ProviderSettingsUpdateRequest,
    ProviderTestRequest,
    ProviderTestResponse,
)
from app.services.meetings import sync_chunk_embeddings_if_needed
from app.services.provider_config import (
    load_provider_config,
    merge_provider_config_update,
    resolve_effective_transcription,
    save_provider_config,
    to_masked_settings_out,
)

router = APIRouter(prefix="/api", tags=["settings"])


@router.get("/settings/providers", response_model=ProviderSettingsOut)
async def api_get_provider_settings(
    provider_config: ProviderConfigDep,
):
    return to_masked_settings_out(provider_config)


@router.put("/settings/providers", response_model=ProviderSettingsSaveResponse)
async def api_update_provider_settings(
    body: ProviderSettingsUpdateRequest,
    request: Request,
    settings: SettingsDep,
):
    with get_connection(settings.db_path) as conn:
        current = load_provider_config(conn, settings)
        updated = merge_provider_config_update(current, body)
        save_provider_config(conn, updated)

    new_bundle = build_providers_from_config(updated)
    request.app.state.provider_config = updated
    request.app.state.providers = new_bundle

    reembedded = 0
    warning: str | None = None
    with get_connection(settings.db_path) as conn:
        try:
            reembedded = await sync_chunk_embeddings_if_needed(
                conn,
                embeddings=new_bundle.embeddings,
            )
        except Exception as exc:
            warning = (
                "Settings saved, but re-embedding existing meetings failed: "
                f"{redact_secret_text(str(exc), (updated.chat.api_key, updated.embeddings.api_key))}"
            )

    return ProviderSettingsSaveResponse(
        settings=to_masked_settings_out(updated),
        reembedded_chunks=reembedded,
        warning=warning,
    )


@router.post("/settings/providers/test", response_model=ProviderTestResponse)
async def api_test_provider_connection(
    body: ProviderTestRequest,
    provider_config: ProviderConfigDep,
):
    candidate = merge_provider_config_update(
        provider_config,
        ProviderSettingsUpdateRequest(
            chat=body.chat,
            embeddings=body.embeddings,
            transcription=body.transcription,
        ),
    )
    secrets = (
        candidate.chat.api_key,
        candidate.embeddings.api_key,
        candidate.transcription.api_key,
    )
    t0 = time.perf_counter()

    if body.target == "chat":
        if candidate.chat.protocol == "local":
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=True,
                target="chat",
                latency_ms=elapsed,
                provider="local",
                model="extractive-grounded-v1",
                message="Built-in offline extractive engine is ready.",
            )
        llm = build_direct_chat_provider(candidate)
        if llm.provider_name == "local":
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=False,
                target="chat",
                latency_ms=elapsed,
                provider=candidate.chat.preset,
                model=candidate.chat.model,
                message="Enter a Base URL and API key (if required by this endpoint) to test.",
            )
        try:
            resp = await llm.chat(
                [{"role": "user", "content": "Reply with the single word: ok"}],
                temperature=0.0,
                max_tokens=12,
            )
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=True,
                target="chat",
                latency_ms=elapsed,
                provider=resp.provider,
                model=resp.model,
                message=f"Connected to {resp.provider} ({resp.model}) in {elapsed} ms.",
            )
        except Exception as exc:
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=False,
                target="chat",
                latency_ms=elapsed,
                provider=llm.provider_name,
                model=llm.model_name,
                message=redact_secret_text(str(exc), secrets),
            )

    if body.target == "embeddings":
        emb = build_direct_embedding_provider(candidate)
        try:
            vecs = await emb.embed(["connection check"])
            dim = int(vecs[0].shape[0]) if vecs else 0
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=True,
                target="embeddings",
                latency_ms=elapsed,
                provider=emb.provider_name,
                model=emb.model_name,
                message=f"Embeddings ready ({emb.model_name}, {dim}-dim) in {elapsed} ms.",
            )
        except Exception as exc:
            elapsed = round((time.perf_counter() - t0) * 1000, 1)
            return ProviderTestResponse(
                ok=False,
                target="embeddings",
                latency_ms=elapsed,
                provider=emb.provider_name,
                model=emb.model_name,
                message=redact_secret_text(str(exc), secrets),
            )

    # Transcription target check
    tr_proto, tr_url, tr_key, tr_model = resolve_effective_transcription(candidate)
    if not tr_proto:
        elapsed = round((time.perf_counter() - t0) * 1000, 1)
        return ProviderTestResponse(
            ok=False,
            target="transcription",
            latency_ms=elapsed,
            provider="none",
            model="",
            message="Configure an OpenAI-compatible (Whisper) or Gemini transcription key first.",
        )

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            if tr_proto == "openai":
                norm_url = normalize_openai_base_url(tr_url)
                headers = build_openai_headers(norm_url, tr_key)
                resp = await client.get(f"{norm_url}/models", headers=headers)
                # Some proxies don't implement GET /models (404/405), only fail hard on auth/connection errors
                if resp.status_code in (401, 403):
                    resp.raise_for_status()
            else:
                url = f"{tr_url.rstrip('/')}/v1beta/models"
                resp = await client.get(url, params={"key": tr_key})
                resp.raise_for_status()
        elapsed = round((time.perf_counter() - t0) * 1000, 1)
        return ProviderTestResponse(
            ok=True,
            target="transcription",
            latency_ms=elapsed,
            provider=tr_proto,
            model=tr_model,
            message=f"Transcription endpoint reachable ({tr_proto} / {tr_model}) in {elapsed} ms.",
        )
    except Exception as exc:
        elapsed = round((time.perf_counter() - t0) * 1000, 1)
        return ProviderTestResponse(
            ok=False,
            target="transcription",
            latency_ms=elapsed,
            provider=tr_proto,
            model=tr_model,
            message=redact_secret_text(str(exc), secrets),
        )


@router.post("/settings/providers/models", response_model=ProviderModelsResponse)
async def api_list_provider_models(
    body: ProviderModelsRequest,
    provider_config: ProviderConfigDep,
):
    if body.protocol == "local":
        return ProviderModelsResponse(ok=True, models=["extractive-grounded-v1"])

    base_url = body.base_url.strip()
    if not base_url:
        if body.protocol == "gemini":
            base_url = "https://generativelanguage.googleapis.com"
        elif body.protocol == "anthropic":
            base_url = "https://api.anthropic.com"
        else:
            return ProviderModelsResponse(ok=False, error="Enter a Base URL first.")

    def _host(url: str, protocol: str) -> str:
        u = url.strip()
        if not u:
            if protocol == "gemini":
                return "generativelanguage.googleapis.com"
            if protocol == "anthropic":
                return "api.anthropic.com"
            return ""
        return urlparse(u).netloc.lower()

    req_host = _host(base_url, body.protocol)
    resolved_key = (body.api_key or "").strip()
    if not resolved_key:
        if body.section == "chat" and req_host == _host(
            provider_config.chat.base_url, provider_config.chat.protocol
        ):
            resolved_key = provider_config.chat.api_key
        elif body.section == "embeddings":
            if req_host == _host(provider_config.embeddings.base_url, body.protocol):
                resolved_key = provider_config.embeddings.api_key
            elif req_host == _host(provider_config.chat.base_url, provider_config.chat.protocol):
                resolved_key = provider_config.chat.api_key
        elif body.section == "transcription":
            if req_host == _host(provider_config.transcription.base_url, body.protocol):
                resolved_key = provider_config.transcription.api_key
            elif req_host == _host(provider_config.chat.base_url, provider_config.chat.protocol):
                resolved_key = provider_config.chat.api_key

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            if body.protocol == "openai":
                norm = normalize_openai_base_url(base_url)
                headers = build_openai_headers(norm, resolved_key)
                resp = await client.get(f"{norm}/models", headers=headers)
                resp.raise_for_status()
                raw_items = resp.json().get("data") or []
                models = sorted(
                    {str(item.get("id") or "").strip() for item in raw_items if item.get("id")}
                )
                return ProviderModelsResponse(ok=True, models=models)

            if body.protocol == "anthropic":
                url = build_anthropic_endpoint(base_url, "models")
                headers = build_anthropic_headers(resolved_key)
                resp = await client.get(url, headers=headers)
                resp.raise_for_status()
                raw_items = resp.json().get("data") or []
                models = sorted(
                    {str(item.get("id") or "").strip() for item in raw_items if item.get("id")}
                )
                return ProviderModelsResponse(ok=True, models=models)

            # Gemini
            url = f"{base_url.rstrip('/')}/v1beta/models"
            resp = await client.get(url, params={"key": resolved_key} if resolved_key else None)
            resp.raise_for_status()
            raw_items = resp.json().get("models") or []
            desired_method = (
                "embedContent" if body.section == "embeddings" else "generateContent"
            )
            models = []
            for item in raw_items:
                methods = item.get("supportedGenerationMethods") or []
                if desired_method in methods:
                    name = str(item.get("name") or "").removeprefix("models/").strip()
                    if name:
                        models.append(name)
            return ProviderModelsResponse(ok=True, models=sorted(set(models)))
    except Exception as exc:
        return ProviderModelsResponse(
            ok=False,
            models=[],
            error=redact_secret_text(str(exc), (resolved_key,)),
        )
