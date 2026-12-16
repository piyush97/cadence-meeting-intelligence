# Cadence Architecture

Cadence runs on a Python FastAPI backend backed by SQLite (`FTS5` plus stored float32 vectors), a React 19 + TypeScript + Tailwind v4 web UI, and an optional Rust Tauri v2 desktop wrapper for Linux, macOS, and Windows.

## System topology

```mermaid
flowchart LR
    subgraph Clients
        Web["React Web App (Vite / Nginx)"]
        Tauri["Rust Desktop Shell (Tauri v2: tray, shortcuts, pill, launcher)"]
    end

    subgraph Backend["FastAPI Backend (Python 3.12+)"]
        API["REST + SSE API (/api/meetings, /api/chat, /api/chat/stream, /api/traces)"]
        Ingest["Ingestion Pipeline (Parser -> Turn Chunker -> Extractor -> Audio Transcriber)"]
        RAG["RAG Pipeline (Input Guardrail -> Query Condenser -> Hybrid RRF -> Context Packer -> Output Guardrail)"]
        Providers["Resilient Provider Factory (OpenAI-compatible / Anthropic-compatible / Gemini / Ollama / Local Fallback)"]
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

## Subsystems

### 1. Multi-format ingestion and turn-aware chunking (`backend/app/ingestion/`)
- `parser.py` normalizes `.txt`, `.md`, `.vtt`, and `.srt` transcripts into ordered `ParsedUtterance` records (`seq`, `speaker`, `start_sec`, `end_sec`, `timestamp_label`, `text`) and merges wrapped continuation lines inside the same speaker turn.
- `chunker.py` groups consecutive turns into ~240-word windows with a 1-turn overlap (`chunk_utterances`). It keeps speaker turns intact unless a single monologue exceeds 1.5x the target word count, so speaker labels and `start_ts`–`end_ts` ranges stay accurate.
- `extractor.py` extracts a short summary, topics, decisions, and action items linked to each source `utterance_id` and `timestamp_label`. Live LLMs receive a strict JSON prompt; offline mode and JSON parse errors fall back to `extract_heuristic`.
- `transcriber.py` handles optional audio uploads (`.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, `.flac`). It normalizes audio to mono 16 kHz with `ffmpeg`, then calls a Whisper-compatible `/audio/transcriptions` endpoint, a multimodal chat-audio model over `/chat/completions`, or Gemini.

### 2. Hybrid retrieval and Reciprocal Rank Fusion (`backend/app/rag/retriever.py`)
Dense vector search alone often misses exact identifiers like `PgBouncer`, `mobile_sso_v1`, `SEV-1`, or `S3 Object Lock`, while BM25 misses paraphrases. Cadence combines both on every query:

1. `chunks_fts` (BM25): `sanitize_fts_query` strips punctuation and FTS operators so raw user input cannot cause SQLite `MATCH` syntax errors.
2. Dense cosine similarity: candidate chunks that pass active metadata filters (`meeting_ids`, `speaker`) and match the active `embedding_dim` are scored in memory with NumPy.
3. Reciprocal Rank Fusion: both ranked lists merge via `0.55 / (60 + bm25_rank) + 0.45 / (60 + vector_rank)`, plus a small boost when the query names a speaker directly. Cross-meeting queries enforce `max_per_meeting = 3` so one verbose meeting cannot take all context slots.

### 3. Guardrails, context management, and tracing (`guardrails.py`, `context.py`, `pipeline.py`)
- Input guardrail: enforces the `<= 2000` character limit, blocks prompt-injection and instruction-override patterns, and flags PII patterns for the trace log.
- Query condensation and context packing: short or referential follow-ups (`"What was the deadline for that?"`) pull prior user-turn context into `effective_query`. Top chunks pack into `[C1]`, `[C2]`, ... blocks up to `MAX_CONTEXT_TOKENS` (3500).
- Abstention gate: if no chunks match or lexical and semantic scores fall below threshold, the pipeline abstains instead of asking the model to guess.
- Output citation verification: scans `[C#]` markers in the answer, removes any ID outside the retrieved chunk set, and builds `CitationOut` objects (`meeting_id`, `utterance_id`, `timestamp_label`) for jumping straight to that turn in the transcript.
- Streaming (`POST /api/chat/stream`): after retrieval the server emits a `sources` SSE event with candidate citations, then `delta` events from the provider's native stream, then a `done` event carrying the verified `ChatResponse` and trace. `ResilientLLMProvider.chat_stream` falls back to the local provider only before the first delta. The conversation row and messages are written only in the finalize step, so no write transaction is held during the stream and a client disconnect persists nothing.
- Per-query traces: every request records millisecond stage timings (`guardrail_in_ms`, `embed_ms`, `retrieval_ms`, `llm_ms`, `guardrail_out_ms`, `total_ms`), token usage, guardrail flags, and ranked chunk scores in `query_traces`.

### 4. Cross-platform Rust desktop shell (`frontend/src-tauri/`)
The React frontend runs both in the browser and inside a Tauri v2 desktop binary (`cadence-desktop`) on Linux, macOS, and Windows:
- `frontend/src/lib/platform.ts` loads `@tauri-apps/api` and `@tauri-apps/plugin-dialog` dynamically only when `__TAURI_INTERNALS__` is present, so standard web builds carry no desktop runtime assumptions.
- Rust IPC commands (`get_runtime_info`, `check_backend_health`, `read_transcript_file`) expose native OS file pickers, UTF-8 size-checked file reads, and fast TCP health probes without extra network crates.
- `lib.rs` starts the bundled `cadence-backend` sidecar on a free port, or reuses a healthy backend already running on `:8000`.
- `desktop.rs` adds background capture:
  - A system tray (only hides on close when a tray actually exists).
  - Configurable global shortcuts persisted to `desktop-settings.json`.
  - Two overlay windows created hidden at startup: a non-focusable recording `pill` and a quick `launcher` for dictation or questions. Each trigger reaches an overlay exactly once: it is queued until the overlay's listener is ready, then emitted.
  - `tauri-plugin-single-instance` forwards a second launch's CLI flags to the running app.
  - OS notifications when a recorded meeting is indexed.
  - A localhost control socket (random token in a `0600` `control.json`, constant-time comparison) behind the `--toggle-record`, `--quick-dictate`, `--quick-ask`, and `--open` CLI triggers.
