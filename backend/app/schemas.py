"""Pydantic request and response schemas for Cadence API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class UtteranceOut(BaseModel):
    id: str
    seq: int
    speaker: str
    start_sec: int
    end_sec: int
    timestamp_label: str
    text: str


class DecisionOut(BaseModel):
    id: str
    meeting_id: str
    summary: str
    owner: str
    timestamp_label: str
    utterance_id: str


class ActionItemOut(BaseModel):
    id: str
    meeting_id: str
    task: str
    owner: str
    due_date: str
    priority: str
    status: Literal["open", "done"]
    timestamp_label: str
    utterance_id: str


class ActionItemPatchRequest(BaseModel):
    status: Literal["open", "done"]


class MeetingSummaryOut(BaseModel):
    id: str
    title: str
    meeting_date: str
    duration_sec: int
    source_type: str
    summary: str
    topics: list[str]
    speakers: list[str]
    utterance_count: int
    chunk_count: int
    decision_count: int
    action_item_count: int
    open_action_count: int
    created_at: str


class SpeakerStatOut(BaseModel):
    speaker: str
    turns: int
    words: int
    share_pct: float


class MeetingDetailOut(MeetingSummaryOut):
    utterances: list[UtteranceOut]
    decisions: list[DecisionOut]
    action_items: list[ActionItemOut]
    speaker_stats: list[SpeakerStatOut]


class MeetingIngestTextRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    meeting_date: str | None = None
    transcript_text: str = Field(..., min_length=10)
    source_type: str = "transcript"


class CitationOut(BaseModel):
    citation_key: str
    chunk_id: str
    meeting_id: str
    meeting_title: str
    utterance_id: str
    speaker: str
    timestamp_label: str
    excerpt: str
    score: float


class RetrievedChunkTraceOut(BaseModel):
    citation_key: str
    chunk_id: str
    meeting_id: str
    meeting_title: str
    speakers: list[str]
    start_ts: str
    end_ts: str
    utterance_id: str
    bm25_rank: int | None = None
    bm25_score: float | None = None
    vector_rank: int | None = None
    vector_score: float | None = None
    rrf_score: float
    excerpt: str


class GuardrailTraceOut(BaseModel):
    input_passed: bool
    blocked_reason: str | None = None
    flags: list[str] = Field(default_factory=list)
    invalid_citations_removed: int = 0
    abstained: bool = False
    abstention_reason: str | None = None


class TokenUsageOut(BaseModel):
    context_tokens: int
    context_budget: int
    prompt_tokens: int
    completion_tokens: int
    estimated_cost_usd: float


class LatenciesOut(BaseModel):
    guardrail_in_ms: float
    embed_ms: float
    retrieval_ms: float
    llm_ms: float
    guardrail_out_ms: float
    total_ms: float


class QueryTraceOut(BaseModel):
    trace_id: str
    conversation_id: str | None = None
    query: str
    effective_query: str
    filters: dict = Field(default_factory=dict)
    provider: str
    model: str
    embedding_model: str
    latencies: LatenciesOut
    retrieved_chunks: list[RetrievedChunkTraceOut]
    guardrails: GuardrailTraceOut
    token_usage: TokenUsageOut
    abstained: bool
    created_at: str


class ChatRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=2500)
    conversation_id: str | None = None
    meeting_ids: list[str] | None = None
    speaker: str | None = None


class ChatResponse(BaseModel):
    conversation_id: str
    message_id: str
    answer: str
    citations: list[CitationOut]
    trace_id: str
    trace: QueryTraceOut


class MessageOut(BaseModel):
    id: str
    role: str
    content: str
    citations: list[CitationOut] = Field(default_factory=list)
    trace_id: str | None = None
    created_at: str


class ConversationOut(BaseModel):
    id: str
    title: str
    created_at: str
    updated_at: str
    messages: list[MessageOut]


class HealthOut(BaseModel):
    status: str
    version: str
    provider_mode: str
    llm_provider: str
    llm_model: str
    embedding_provider: str
    embedding_model: str
    transcription_provider: str | None
    meetings_count: int
    chunks_count: int
    db_status: str


class MetricsOut(BaseModel):
    total_queries: int
    avg_latency_ms: float
    p95_latency_ms: float
    abstention_rate: float
    guardrail_blocks: int
    avg_citations_per_answer: float


ProviderProtocol = Literal["local", "openai", "anthropic", "gemini"]
EmbeddingMode = Literal["local", "same_as_chat", "openai", "gemini"]
TranscriptionMode = Literal["none", "same_as_chat", "openai", "openai_chat_audio", "gemini"]


class ProviderPresetOut(BaseModel):
    id: str
    label: str
    protocol: ProviderProtocol
    default_base_url: str
    default_model: str
    supports_protocol_switch: bool = False
    supports_embeddings: bool = False
    supports_transcription: bool = False
    requires_api_key: bool = True
    notes: str = ""


class ChatProviderSettingsOut(BaseModel):
    preset: str
    protocol: ProviderProtocol
    base_url: str
    model: str
    has_api_key: bool
    api_key_preview: str


class EmbeddingProviderSettingsOut(BaseModel):
    mode: EmbeddingMode
    base_url: str
    model: str
    has_api_key: bool
    api_key_preview: str
    effective_provider: str
    effective_model: str


class TranscriptionProviderSettingsOut(BaseModel):
    mode: TranscriptionMode
    base_url: str
    model: str
    has_api_key: bool
    api_key_preview: str
    effective_provider: str | None
    effective_model: str | None


class ProviderSettingsOut(BaseModel):
    chat: ChatProviderSettingsOut
    embeddings: EmbeddingProviderSettingsOut
    transcription: TranscriptionProviderSettingsOut
    presets: list[ProviderPresetOut]


class ChatProviderUpdateIn(BaseModel):
    preset: str = "local"
    protocol: ProviderProtocol = "local"
    base_url: str = ""
    api_key: str | None = None
    clear_api_key: bool = False
    model: str = ""


class EmbeddingProviderUpdateIn(BaseModel):
    mode: EmbeddingMode = "local"
    base_url: str = ""
    api_key: str | None = None
    clear_api_key: bool = False
    model: str = ""


class TranscriptionProviderUpdateIn(BaseModel):
    mode: TranscriptionMode = "none"
    base_url: str = ""
    api_key: str | None = None
    clear_api_key: bool = False
    model: str = ""


class ProviderSettingsUpdateRequest(BaseModel):
    chat: ChatProviderUpdateIn | None = None
    embeddings: EmbeddingProviderUpdateIn | None = None
    transcription: TranscriptionProviderUpdateIn | None = None


class ProviderSettingsSaveResponse(BaseModel):
    settings: ProviderSettingsOut
    reembedded_chunks: int = 0
    warning: str | None = None


class ProviderTestRequest(BaseModel):
    target: Literal["chat", "embeddings", "transcription"] = "chat"
    chat: ChatProviderUpdateIn | None = None
    embeddings: EmbeddingProviderUpdateIn | None = None
    transcription: TranscriptionProviderUpdateIn | None = None


class ProviderTestResponse(BaseModel):
    ok: bool
    target: str
    latency_ms: float
    provider: str
    model: str
    message: str


class ProviderModelsRequest(BaseModel):
    protocol: ProviderProtocol
    base_url: str = ""
    api_key: str | None = None
    section: Literal["chat", "embeddings", "transcription"] = "chat"


class ProviderModelsResponse(BaseModel):
    ok: bool
    models: list[str] = Field(default_factory=list)
    error: str | None = None


class SnippetTranscriptionOut(BaseModel):
    text: str
    provider: str
    model: str
    latency_ms: float
