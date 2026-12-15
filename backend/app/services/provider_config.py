"""Runtime BYOK provider configuration persisted in SQLite `app_settings`."""

from __future__ import annotations

import ipaddress
import json
import sqlite3
from datetime import UTC, datetime
from urllib.parse import urlparse

from pydantic import BaseModel

from app.config import Settings
from app.schemas import (
    ChatProviderSettingsOut,
    EmbeddingMode,
    EmbeddingProviderSettingsOut,
    ProviderPresetOut,
    ProviderProtocol,
    ProviderSettingsOut,
    ProviderSettingsUpdateRequest,
    TranscriptionMode,
    TranscriptionProviderSettingsOut,
)

PROVIDER_SETTINGS_DB_KEY = "provider_config"

PROVIDER_PRESETS: list[ProviderPresetOut] = [
    ProviderPresetOut(
        id="local",
        label="Local (Offline)",
        protocol="local",
        default_base_url="",
        default_model="extractive-grounded-v1",
        requires_api_key=False,
        notes="Zero-key deterministic local search and extractive synthesis.",
    ),
    ProviderPresetOut(
        id="openai",
        label="OpenAI",
        protocol="openai",
        default_base_url="https://api.openai.com/v1",
        default_model="gpt-4o-mini",
        supports_embeddings=True,
        supports_transcription=True,
        notes="Official OpenAI API for chat, embeddings, and Whisper transcription.",
    ),
    ProviderPresetOut(
        id="anthropic",
        label="Anthropic",
        protocol="anthropic",
        default_base_url="https://api.anthropic.com",
        default_model="claude-sonnet-4-20250514",
        notes="Official Anthropic Messages API (pairs with built-in local search).",
    ),
    ProviderPresetOut(
        id="openrouter",
        label="OpenRouter",
        protocol="openai",
        default_base_url="https://openrouter.ai/api/v1",
        default_model="anthropic/claude-3.5-sonnet",
        supports_protocol_switch=True,
        supports_transcription=True,
        notes="Unified gateway for OpenAI, Claude, Gemini, Llama, and DeepSeek models.",
    ),
    ProviderPresetOut(
        id="cliproxyapi",
        label="CLIProxyAPI",
        protocol="openai",
        default_base_url="http://127.0.0.1:8317/v1",
        default_model="claude-sonnet-4-20250514",
        supports_protocol_switch=True,
        supports_transcription=True,
        requires_api_key=False,
        notes="Local or remote CLIProxyAPI proxy supporting OpenAI and Anthropic routes.",
    ),
    ProviderPresetOut(
        id="gemini",
        label="Google Gemini",
        protocol="gemini",
        default_base_url="https://generativelanguage.googleapis.com",
        default_model="gemini-2.5-flash",
        supports_embeddings=True,
        supports_transcription=True,
        notes="Gemini chat, embeddings, and multimodal audio transcription.",
    ),
    ProviderPresetOut(
        id="ollama",
        label="Ollama (Local)",
        protocol="openai",
        default_base_url="http://localhost:11434/v1",
        default_model="llama3.2",
        supports_embeddings=True,
        requires_api_key=False,
        notes="Local open-weight models via Ollama's OpenAI-compatible endpoint.",
    ),
    ProviderPresetOut(
        id="ninerouter",
        label="9Router",
        protocol="openai",
        default_base_url="http://localhost:20128/v1",
        default_model="gpt-4o-mini",
        supports_embeddings=True,
        notes="9Router OpenAI-compatible AI gateway.",
    ),
    ProviderPresetOut(
        id="custom_openai",
        label="Custom OpenAI",
        protocol="openai",
        default_base_url="https://api.example.com/v1",
        default_model="gpt-4o-mini",
        supports_protocol_switch=True,
        supports_embeddings=True,
        supports_transcription=True,
        requires_api_key=False,
        notes="Any OpenAI-compatible /v1/chat/completions backend.",
    ),
    ProviderPresetOut(
        id="custom_anthropic",
        label="Custom Anthropic",
        protocol="anthropic",
        default_base_url="https://api.example.com",
        default_model="claude-sonnet-4-20250514",
        supports_protocol_switch=True,
        requires_api_key=False,
        notes="Any Anthropic-compatible /v1/messages backend.",
    ),
]


class ChatProviderConfig(BaseModel):
    preset: str = "local"
    protocol: ProviderProtocol = "local"
    base_url: str = ""
    api_key: str = ""
    model: str = "extractive-grounded-v1"


class EmbeddingProviderConfig(BaseModel):
    mode: EmbeddingMode = "local"
    base_url: str = ""
    api_key: str = ""
    model: str = "hash-ngram-256"


class TranscriptionProviderConfig(BaseModel):
    mode: TranscriptionMode = "none"
    base_url: str = ""
    api_key: str = ""
    model: str = ""


class RuntimeProviderConfig(BaseModel):
    chat: ChatProviderConfig = ChatProviderConfig()
    embeddings: EmbeddingProviderConfig = EmbeddingProviderConfig()
    transcription: TranscriptionProviderConfig = TranscriptionProviderConfig()


def mask_secret(secret: str) -> str:
    s = secret.strip()
    if not s:
        return ""
    if len(s) < 10:
        return "••••"
    return f"{s[:6]}…{s[-4:]}"


def derive_config_from_settings(settings: Settings) -> RuntimeProviderConfig:
    """Build initial RuntimeProviderConfig from environment Settings."""
    mode = settings.cadence_provider
    if mode == "auto":
        if settings.openai_api_key:
            mode = "openai"
        elif settings.gemini_api_key:
            mode = "gemini"
        elif settings.ninerouter_key and settings.ninerouter_url:
            mode = "ninerouter"
        else:
            mode = "local"

    if mode == "openai" and settings.openai_api_key:
        chat = ChatProviderConfig(
            preset="openai",
            protocol="openai",
            base_url=settings.openai_base_url,
            api_key=settings.openai_api_key,
            model=settings.openai_chat_model,
        )
        embeddings = EmbeddingProviderConfig(
            mode="same_as_chat",
            base_url=settings.openai_base_url,
            api_key="",
            model=settings.openai_embed_model,
        )
    elif mode == "gemini" and settings.gemini_api_key:
        chat = ChatProviderConfig(
            preset="gemini",
            protocol="gemini",
            base_url=settings.google_gemini_base_url,
            api_key=settings.gemini_api_key,
            model=settings.gemini_chat_model,
        )
        embeddings = EmbeddingProviderConfig(
            mode="same_as_chat",
            base_url=settings.google_gemini_base_url,
            api_key="",
            model=settings.gemini_embed_model,
        )
    elif mode == "ninerouter" and settings.ninerouter_key and settings.ninerouter_url:
        chat = ChatProviderConfig(
            preset="ninerouter",
            protocol="openai",
            base_url=settings.ninerouter_url,
            api_key=settings.ninerouter_key,
            model=settings.ninerouter_chat_model,
        )
        embeddings = EmbeddingProviderConfig(
            mode="same_as_chat",
            base_url=settings.ninerouter_url,
            api_key="",
            model=settings.ninerouter_embed_model,
        )
    elif mode == "ollama":
        chat = ChatProviderConfig(
            preset="ollama",
            protocol="openai",
            base_url=settings.ollama_base_url,
            api_key="ollama",
            model=settings.ollama_chat_model,
        )
        embeddings = EmbeddingProviderConfig(
            mode="same_as_chat",
            base_url=settings.ollama_base_url,
            api_key="",
            model=settings.ollama_embed_model,
        )
    else:
        chat = ChatProviderConfig()
        embeddings = EmbeddingProviderConfig()

    if settings.openai_api_key:
        transcription = TranscriptionProviderConfig(
            mode="same_as_chat" if chat.protocol == "openai" and chat.preset == "openai" else "openai",
            base_url=settings.openai_base_url,
            api_key="" if (chat.protocol == "openai" and chat.preset == "openai") else settings.openai_api_key,
            model=settings.openai_transcribe_model,
        )
    elif settings.gemini_api_key:
        transcription = TranscriptionProviderConfig(
            mode="same_as_chat" if chat.protocol == "gemini" else "gemini",
            base_url=settings.google_gemini_base_url,
            api_key="" if chat.protocol == "gemini" else settings.gemini_api_key,
            model=settings.gemini_chat_model,
        )
    else:
        transcription = TranscriptionProviderConfig()

    return RuntimeProviderConfig(
        chat=chat,
        embeddings=embeddings,
        transcription=transcription,
    )


def load_provider_config(conn: sqlite3.Connection, settings: Settings) -> RuntimeProviderConfig:
    """Load saved provider config from SQLite, falling back to env Settings."""
    row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = ?",
        (PROVIDER_SETTINGS_DB_KEY,),
    ).fetchone()
    if not row:
        return derive_config_from_settings(settings)
    try:
        return RuntimeProviderConfig.model_validate_json(row["value_json"])
    except Exception:
        return derive_config_from_settings(settings)


def save_provider_config(conn: sqlite3.Connection, config: RuntimeProviderConfig) -> None:
    """Persist RuntimeProviderConfig into SQLite app_settings."""
    now_iso = datetime.now(UTC).isoformat()
    conn.execute(
        """
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at
        """,
        (PROVIDER_SETTINGS_DB_KEY, config.model_dump_json(), now_iso),
    )
    conn.commit()


def _merge_secret(existing: str, incoming: str | None, clear: bool) -> str:
    if clear:
        return ""
    if incoming is None:
        return existing
    return incoming.strip()


def merge_provider_config_update(
    current: RuntimeProviderConfig,
    update: ProviderSettingsUpdateRequest,
) -> RuntimeProviderConfig:
    """Merge partial settings update into current config while preserving omitted API keys."""
    chat = current.chat.model_copy()
    if update.chat is not None:
        u = update.chat
        chat = ChatProviderConfig(
            preset=u.preset.strip() or "local",
            protocol=u.protocol,
            base_url=u.base_url.strip(),
            api_key=_merge_secret(current.chat.api_key, u.api_key, u.clear_api_key),
            model=u.model.strip(),
        )

    embeddings = current.embeddings.model_copy()
    if update.embeddings is not None:
        u = update.embeddings
        embeddings = EmbeddingProviderConfig(
            mode=u.mode,
            base_url=u.base_url.strip(),
            api_key=_merge_secret(current.embeddings.api_key, u.api_key, u.clear_api_key),
            model=u.model.strip(),
        )

    transcription = current.transcription.model_copy()
    if update.transcription is not None:
        u = update.transcription
        transcription = TranscriptionProviderConfig(
            mode=u.mode,
            base_url=u.base_url.strip(),
            api_key=_merge_secret(
                current.transcription.api_key, u.api_key, u.clear_api_key
            ),
            model=u.model.strip(),
        )

    return RuntimeProviderConfig(
        chat=chat,
        embeddings=embeddings,
        transcription=transcription,
    )


def is_local_url(url: str) -> bool:
    """Return True for loopback, private LAN IPs (192.168/10/172.16-31), and .local hosts."""
    raw = url.strip()
    if not raw:
        return False
    host = (urlparse(raw).hostname or "").strip().lower()
    if not host:
        low = raw.lower()
        return "127.0.0.1" in low or "localhost" in low or "0.0.0.0" in low
    if host == "localhost" or host.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_loopback or ip.is_private or ip.is_link_local or ip.is_unspecified
    except ValueError:
        return False


def _same_host(url_a: str, url_b: str) -> bool:
    na = urlparse(url_a.strip()).netloc.lower()
    nb = urlparse(url_b.strip()).netloc.lower()
    return bool(na and nb and na == nb)


def resolve_effective_embeddings(config: RuntimeProviderConfig) -> tuple[str, str, str, str]:
    """Return `(protocol, base_url, api_key, model)` for active embeddings."""
    emb = config.embeddings
    chat = config.chat

    if emb.mode == "local":
        return ("local", "", "", "hash-ngram-256")

    if emb.mode == "same_as_chat":
        if chat.protocol == "openai" and chat.base_url:
            resolved_key = chat.api_key or ("ollama" if chat.preset == "ollama" else "")
            if resolved_key or is_local_url(chat.base_url):
                default_emb = "nomic-embed-text" if chat.preset == "ollama" else "text-embedding-3-small"
                return (
                    "openai",
                    chat.base_url,
                    resolved_key,
                    emb.model or default_emb,
                )
        if chat.protocol == "gemini" and chat.api_key:
            return (
                "gemini",
                chat.base_url or "https://generativelanguage.googleapis.com",
                chat.api_key,
                emb.model or "text-embedding-004",
            )
        # Anthropic / local chat providers / keyless remote URLs do not offer embeddings
        return ("local", "", "", "hash-ngram-256")

    if emb.mode == "openai" and emb.base_url:
        resolved_key = emb.api_key or chat.api_key
        if resolved_key or is_local_url(emb.base_url):
            return (
                "openai",
                emb.base_url,
                resolved_key,
                emb.model or "text-embedding-3-small",
            )

    if emb.mode == "gemini" and (emb.api_key or chat.api_key):
        return (
            "gemini",
            emb.base_url or "https://generativelanguage.googleapis.com",
            emb.api_key or chat.api_key,
            emb.model or "text-embedding-004",
        )

    return ("local", "", "", "hash-ngram-256")


def resolve_effective_transcription(
    config: RuntimeProviderConfig,
) -> tuple[str | None, str, str, str]:
    """Return `(protocol_or_none, base_url, api_key, model)` for active audio transcription."""
    tr = config.transcription
    chat = config.chat

    if tr.mode == "none":
        return (None, "", "", "")

    if tr.mode == "same_as_chat":
        if chat.protocol == "openai" and chat.base_url and (chat.api_key or is_local_url(chat.base_url)):
            if chat.preset in {"cliproxyapi", "openrouter"} and "whisper" not in tr.model.lower():
                default_model = (
                    chat.model
                    if chat.model and "claude" not in chat.model.lower()
                    else ("google/gemini-2.5-flash" if chat.preset == "openrouter" else "gemini-2.5-flash")
                )
                return (
                    "openai_chat_audio",
                    chat.base_url,
                    chat.api_key,
                    tr.model or default_model,
                )
            return (
                "openai",
                chat.base_url,
                chat.api_key,
                tr.model or "whisper-1",
            )
        if chat.protocol == "gemini" and (chat.api_key or is_local_url(chat.base_url)):
            return (
                "gemini",
                chat.base_url or "https://generativelanguage.googleapis.com",
                chat.api_key,
                tr.model or chat.model or "gemini-2.5-flash",
            )
        return (None, "", "", "")

    if tr.mode == "openai_chat_audio" and tr.base_url:
        key = tr.api_key or (
            chat.api_key if (chat.protocol == "openai" or _same_host(tr.base_url, chat.base_url)) else ""
        )
        if key or is_local_url(tr.base_url):
            return ("openai_chat_audio", tr.base_url, key, tr.model or "gemini-2.5-flash")
        return (None, "", "", "")

    if tr.mode == "openai" and tr.base_url:
        key = tr.api_key or (
            chat.api_key if (chat.protocol == "openai" or _same_host(tr.base_url, chat.base_url)) else ""
        )
        if key or is_local_url(tr.base_url):
            return ("openai", tr.base_url, key, tr.model or "whisper-1")
        return (None, "", "", "")

    if tr.mode == "gemini":
        eff_url = tr.base_url or "https://generativelanguage.googleapis.com"
        key = tr.api_key or (
            chat.api_key if (chat.protocol == "gemini" or _same_host(eff_url, chat.base_url)) else ""
        )
        if key or is_local_url(eff_url):
            return (
                "gemini",
                eff_url,
                key,
                tr.model or "gemini-2.5-flash",
            )
        return (None, "", "", "")

    return (None, "", "", "")


def to_masked_settings_out(config: RuntimeProviderConfig) -> ProviderSettingsOut:
    """Serialize RuntimeProviderConfig safely with masked key previews (never plaintext)."""
    eff_emb_proto, _, _, eff_emb_model = resolve_effective_embeddings(config)
    eff_tr_proto, _, _, eff_tr_model = resolve_effective_transcription(config)

    return ProviderSettingsOut(
        chat=ChatProviderSettingsOut(
            preset=config.chat.preset,
            protocol=config.chat.protocol,
            base_url=config.chat.base_url,
            model=config.chat.model,
            has_api_key=bool(config.chat.api_key),
            api_key_preview=mask_secret(config.chat.api_key),
        ),
        embeddings=EmbeddingProviderSettingsOut(
            mode=config.embeddings.mode,
            base_url=config.embeddings.base_url,
            model=config.embeddings.model,
            has_api_key=bool(config.embeddings.api_key),
            api_key_preview=mask_secret(config.embeddings.api_key),
            effective_provider=eff_emb_proto,
            effective_model=eff_emb_model,
        ),
        transcription=TranscriptionProviderSettingsOut(
            mode=config.transcription.mode,
            base_url=config.transcription.base_url,
            model=config.transcription.model,
            has_api_key=bool(config.transcription.api_key),
            api_key_preview=mask_secret(config.transcription.api_key),
            effective_provider=eff_tr_proto,
            effective_model=eff_tr_model if eff_tr_proto else None,
        ),
        presets=PROVIDER_PRESETS,
    )


def dump_presets_json() -> str:
    return json.dumps([p.model_dump() for p in PROVIDER_PRESETS])
