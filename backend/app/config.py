"""Application configuration loaded from environment variables."""

import sys
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

ProviderMode = Literal["auto", "openai", "gemini", "ninerouter", "ollama", "local"]


class Settings(BaseSettings):
    """Runtime settings for Cadence backend."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Cadence Meeting Intelligence"
    app_version: str = "0.3.1"

    cadence_db_path: str = "./data/cadence.db"
    cadence_provider: ProviderMode = "auto"

    # OpenAI / OpenAI-compatible
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_chat_model: str = "gpt-4o-mini"
    openai_embed_model: str = "text-embedding-3-small"
    openai_transcribe_model: str = "whisper-1"

    # Google Gemini
    gemini_api_key: str = ""
    google_gemini_base_url: str = "https://generativelanguage.googleapis.com"
    gemini_chat_model: str = "gemini-2.5-flash"
    gemini_embed_model: str = "text-embedding-004"

    # 9Router
    ninerouter_url: str = ""
    ninerouter_key: str = ""
    ninerouter_chat_model: str = "gpt-4o-mini"
    ninerouter_embed_model: str = "text-embedding-3-small"

    # Ollama
    ollama_base_url: str = "http://localhost:11434/v1"
    ollama_chat_model: str = "llama3.2"
    ollama_embed_model: str = "nomic-embed-text"

    # RAG & Context Management
    chunk_target_words: int = 240
    chunk_overlap_turns: int = 1
    top_k: int = 6
    max_chunks_per_meeting: int = 3
    rrf_k: int = 60
    abstention_min_score: float = 0.012
    max_context_tokens: int = 3500
    max_history_turns: int = 4

    cors_origins: list[str] = ["*"]

    @property
    def db_path(self) -> Path:
        return Path(self.cadence_db_path)

    @property
    def sample_data_dir(self) -> Path:
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            bundled = Path(meipass) / "sample_data"
            if bundled.exists():
                return bundled
        return Path(__file__).resolve().parent.parent / "sample_data"


@lru_cache
def get_settings() -> Settings:
    return Settings()
