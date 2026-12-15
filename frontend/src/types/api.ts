export interface Utterance {
  id: string;
  seq: number;
  speaker: string;
  start_sec: number;
  end_sec: number;
  timestamp_label: string;
  text: string;
}

export interface Decision {
  id: string;
  meeting_id: string;
  summary: string;
  owner: string;
  timestamp_label: string;
  utterance_id: string;
}

export interface ActionItem {
  id: string;
  meeting_id: string;
  task: string;
  owner: string;
  due_date: string;
  priority: 'high' | 'medium' | 'low' | string;
  status: 'open' | 'done';
  timestamp_label: string;
  utterance_id: string;
}

export interface SpeakerStat {
  speaker: string;
  turns: number;
  words: number;
  share_pct: number;
}

export interface MeetingSummary {
  id: string;
  title: string;
  meeting_date: string;
  duration_sec: number;
  source_type: string;
  summary: string;
  topics: string[];
  speakers: string[];
  utterance_count: number;
  chunk_count: number;
  decision_count: number;
  action_item_count: number;
  open_action_count: number;
  created_at: string;
}

export interface MeetingDetail extends MeetingSummary {
  utterances: Utterance[];
  decisions: Decision[];
  action_items: ActionItem[];
  speaker_stats: SpeakerStat[];
}

export interface Citation {
  citation_key: string;
  chunk_id: string;
  meeting_id: string;
  meeting_title: string;
  utterance_id: string;
  speaker: string;
  timestamp_label: string;
  excerpt: string;
  score: number;
}

export interface RetrievedChunkTrace {
  citation_key: string;
  chunk_id: string;
  meeting_id: string;
  meeting_title: string;
  speakers: string[];
  start_ts: string;
  end_ts: string;
  utterance_id: string;
  bm25_rank: number | null;
  bm25_score: number | null;
  vector_rank: number | null;
  vector_score: number | null;
  rrf_score: number;
  excerpt: string;
}

export interface GuardrailTrace {
  input_passed: boolean;
  blocked_reason: string | null;
  flags: string[];
  invalid_citations_removed: number;
  abstained: boolean;
  abstention_reason: string | null;
}

export interface TokenUsageTrace {
  context_tokens: number;
  context_budget: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
}

export interface LatenciesTrace {
  guardrail_in_ms: number;
  embed_ms: number;
  retrieval_ms: number;
  llm_ms: number;
  guardrail_out_ms: number;
  total_ms: number;
}

export interface QueryTrace {
  trace_id: string;
  conversation_id: string | null;
  query: string;
  effective_query: string;
  filters: {
    meeting_ids?: string[];
    speaker?: string;
  };
  provider: string;
  model: string;
  embedding_model: string;
  latencies: LatenciesTrace;
  retrieved_chunks: RetrievedChunkTrace[];
  guardrails: GuardrailTrace;
  token_usage: TokenUsageTrace;
  abstained: boolean;
  created_at: string;
}

export interface ChatResponse {
  conversation_id: string;
  message_id: string;
  answer: string;
  citations: Citation[];
  trace_id: string;
  trace: QueryTrace;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  trace_id?: string | null;
  trace?: QueryTrace;
  streaming?: boolean;
  stopped?: boolean;
  created_at: string;
}

export interface StreamSourcesEvent {
  conversation_id: string;
  trace_id: string;
  citations: Citation[];
  provider: string;
  model: string;
  embed_ms: number;
  retrieval_ms: number;
}

export interface SnippetTranscriptionResponse {
  text: string;
  provider: string;
  model: string;
  latency_ms: number;
}

export interface HealthInfo {
  status: string;
  version: string;
  provider_mode: string;
  llm_provider: string;
  llm_model: string;
  embedding_provider: string;
  embedding_model: string;
  transcription_provider: string | null;
  meetings_count: number;
  chunks_count: number;
  db_status: string;
}

export interface MetricsInfo {
  total_queries: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  abstention_rate: number;
  guardrail_blocks: number;
  avg_citations_per_answer: number;
}

export type ProviderProtocol = 'local' | 'openai' | 'anthropic' | 'gemini';
export type EmbeddingMode = 'local' | 'same_as_chat' | 'openai' | 'gemini';
export type TranscriptionMode = 'none' | 'same_as_chat' | 'openai' | 'openai_chat_audio' | 'gemini';

export interface ProviderPresetInfo {
  id: string;
  label: string;
  protocol: ProviderProtocol;
  default_base_url: string;
  default_model: string;
  supports_protocol_switch: boolean;
  supports_embeddings: boolean;
  supports_transcription: boolean;
  requires_api_key: boolean;
  notes: string;
}

export interface ChatProviderSettingsOut {
  preset: string;
  protocol: ProviderProtocol;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_preview: string;
}

export interface EmbeddingProviderSettingsOut {
  mode: EmbeddingMode;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_preview: string;
  effective_provider: string;
  effective_model: string;
}

export interface TranscriptionProviderSettingsOut {
  mode: TranscriptionMode;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_preview: string;
  effective_provider: string | null;
  effective_model: string | null;
}

export interface ProviderSettingsOut {
  chat: ChatProviderSettingsOut;
  embeddings: EmbeddingProviderSettingsOut;
  transcription: TranscriptionProviderSettingsOut;
  presets: ProviderPresetInfo[];
}

export interface ChatProviderUpdatePayload {
  preset: string;
  protocol: ProviderProtocol;
  base_url: string;
  api_key?: string | null;
  clear_api_key?: boolean;
  model: string;
}

export interface EmbeddingProviderUpdatePayload {
  mode: EmbeddingMode;
  base_url: string;
  api_key?: string | null;
  clear_api_key?: boolean;
  model: string;
}

export interface TranscriptionProviderUpdatePayload {
  mode: TranscriptionMode;
  base_url: string;
  api_key?: string | null;
  clear_api_key?: boolean;
  model: string;
}

export interface ProviderSettingsUpdatePayload {
  chat?: ChatProviderUpdatePayload;
  embeddings?: EmbeddingProviderUpdatePayload;
  transcription?: TranscriptionProviderUpdatePayload;
}

export interface ProviderSettingsSaveResponse {
  settings: ProviderSettingsOut;
  reembedded_chunks: number;
  warning: string | null;
}

export interface ProviderTestResponse {
  ok: boolean;
  target: string;
  latency_ms: number;
  provider: string;
  model: string;
  message: string;
}

export interface ProviderModelsResponse {
  ok: boolean;
  models: string[];
  error: string | null;
}
