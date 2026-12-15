# Cadence Architecture

Cadence is a Meeting Intelligence application built around a lightweight Python FastAPI + SQLite (`FTS5` + float32 vector store) backend, a React 19 + TypeScript + Tailwind v4 UI, and an optional Rust Tauri v2 desktop wrapper for Linux, macOS, and Windows.

## System Topology

```mermaid
flowchart LR
    subgraph Clients
        Web["React Web App (Vite / Nginx)"]
        Tauri["Rust Desktop Shell (Tauri v2)"]
    end

    subgraph Backend["FastAPI Backend (Python 3.12+)"]
        API["REST API (/api/meetings, /api/chat, /api/traces)"]
        Ingest["Ingestion Pipeline (Parser -> Turn Chunker -> Extractor -> Audio Transcriber)"]
        RAG["RAG Pipeline (Input Guardrail -> Query Condenser -> Hybrid RRF -> Context Packer -> Output Guardrail)"]
        Providers["Provider Factory (Auto -> OpenAI / Gemini / 9Router / Ollama / Local Fallback)"]
    end

    subgraph Storage["SQLite (WAL Mode)"]
        Meta["meetings, utterances, decisions, action_items"]
        Vec["chunks (text, metadata, float32 BLOB, dim)"]
        FTS["chunks_fts (FTS5 BM25 porter unicode61)"]
        Traces["conversations, messages, query_traces"]
    end

    Web -->|/api proxy| API
    Tauri -->|HTTP localhost / remote| API
    API --> Ingest
    API --> RAG
    Ingest --> Providers
    RAG --> Providers
    Ingest --> Meta
    Ingest --> Vec
    Ingest --> FTS
    RAG --> Vec
    RAG --> FTS
    RAG --> Traces
```

## Key Subsystems

### 1. Multi-Format Ingestion & Turn-Aware Chunking (`backend/app/ingestion/`)
- **`parser.py`**: Normalizes `.txt`, `.md`, `.vtt`, and `.srt` transcripts into ordered `ParsedUtterance` records (`seq`, `speaker`, `start_sec`, `end_sec`, `timestamp_label`, `text`), merging continuation lines within a speaker turn.
- **`chunker.py`**: Groups consecutive speaker turns into ~240-word windows with a 1-turn overlap (`chunk_utterances`). Splitting never breaks mid-utterance unless a single monologue exceeds 1.5x the target word budget, preserving exact speaker attribution and timestamp boundaries (`start_ts`–`end_ts`).
- **`extractor.py`**: Extracts executive summary, topics, decisions, and action items bound to their exact `utterance_id` and `timestamp_label`. Uses structured JSON prompting when a live LLM is configured and falls back deterministically to speech-act heuristics (`extract_heuristic`) when running offline or if JSON parsing fails.
- **`transcriber.py`**: Optional voice-to-transcript path using `ffmpeg` to normalize `.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, or `.flac` audio to mono 16 kHz before calling OpenAI Whisper or Gemini audio transcription.

### 2. Hybrid Retrieval & Reciprocal Rank Fusion (`backend/app/rag/retriever.py`)
Pure dense vector search frequently misses exact identifiers (`PgBouncer`, `mobile_sso_v1`, `SEV-1`, `S3 Object Lock`), while pure lexical BM25 struggles with paraphrases. Cadence runs both on every query:
1. **Lexical BM25 (`chunks_fts`)**: User queries are sanitized (`sanitize_fts_query`) to strip punctuation and FTS operators, eliminating syntax errors while boosting matching keywords.
2. **Dense Cosine Similarity**: Candidate chunks matching active metadata filters (`meeting_ids`, `speaker`) and matching the active embedding dimension are scored in-memory via NumPy matrix multiplication.
3. **Reciprocal Rank Fusion (RRF)**: Ranks are fused via `0.55 / (60 + bm25_rank) + 0.45 / (60 + vector_rank)` plus a small speaker-mention boost, followed by a per-meeting diversity cap (`max_per_meeting = 3`) on cross-meeting queries so one verbose meeting does not crowd out evidence from other meetings.

### 3. Guardrails, Context Management & Observability (`guardrails.py`, `context.py`, `pipeline.py`)
- **Input Guardrail**: Enforces query length bounds (`<= 2000` chars), blocks prompt-injection / instruction-override attempts, and logs potential PII patterns.
- **Query Condensation & Context Packing**: Short/referential follow-ups (`"What was the deadline for that?"`) are expanded with prior user-turn context before retrieval (`effective_query`). Retrieved chunks are packed into `[C1]`, `[C2]`, ... blocks up to `MAX_CONTEXT_TOKENS` (3500).
- **Abstention Gate**: If retrieval yields no chunks or falls below the lexical + semantic relevance floor, the pipeline abstains cleanly rather than prompting the LLM to guess.
- **Output Citation Verification**: Extracts every `[C#]` marker from the model's answer, strips any hallucinated IDs outside the retrieved set, and attaches structured `CitationOut` metadata (`meeting_id`, `utterance_id`, `timestamp_label`) for one-click transcript jumping in the UI.
- **Per-Query Traces**: Every turn records stage-by-stage latencies (`guardrail_in_ms`, `embed_ms`, `retrieval_ms`, `llm_ms`, `guardrail_out_ms`, `total_ms`), token budget usage, guardrail flags, and ranked chunk scores in `query_traces`.

### 4. Cross-Platform Rust Desktop Shell (`frontend/src-tauri/`)
The React UI ships as both a standard web app and a native **Tauri v2** desktop binary (`cadence-desktop`) for Linux, macOS, and Windows:
- `frontend/src/lib/platform.ts` dynamically loads `@tauri-apps/api` and `@tauri-apps/plugin-dialog` only when `__TAURI_INTERNALS__` is present, keeping the web bundle completely clean.
- Native Rust commands (`get_runtime_info`, `check_backend_health`, `read_transcript_file`) provide native OS file dialogs, UTF-8 size-guarded file loading, and non-blocking TCP health probes without heavy runtime dependencies.
