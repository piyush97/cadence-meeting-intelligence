# Cadence — Meeting Intelligence System

**Cadence** is an open-source, cross-platform Meeting Intelligence workspace (Option 3) built with **FastAPI**, **SQLite (`FTS5` + vector store)**, **React + TypeScript + Tailwind CSS**, and a lightweight **Rust Tauri v2** desktop shell for Linux, macOS, and Windows.

Upload or paste meeting transcripts (`.txt`, `.md`, `.vtt`, `.srt`) — or audio recordings (`.mp3`, `.wav`, `.m4a`, `.webm`) — to automatically extract speaker-attributed decisions and action items, ask grounded cross-meeting questions with one-click timestamp citations, and inspect every retrieval score, token budget, and guardrail check live in the app.

![Cadence Walkthrough](docs/screenshots/walkthrough.gif)

---

## Screenshots

**Main 3-Pane Workspace**

![Workspace Overview](docs/screenshots/01-workspace.png)

| Grounded Q&A & Clickable Citations | Live RAG Trace & Observability Inspector |
| :---: | :---: |
| ![Grounded Citations](docs/screenshots/02-grounded-citations.png) | ![RAG Trace Inspector](docs/screenshots/03-rag-trace-inspector.png) |

| Decisions & Interactive Action Tracker | Transcript & Voice-to-Transcript Ingestion |
| :---: | :---: |
| ![Decisions and Actions](docs/screenshots/04-decisions-actions.png) | ![Ingest Modal](docs/screenshots/05-ingest-modal.png) |

---

## Quick Setup

Cadence works **out of the box with zero API keys** (using its deterministic local hybrid engine + 4 pre-seeded realistic engineering meeting transcripts in `backend/sample_data/`) and automatically upgrades to **OpenAI**, **Google Gemini**, **9Router**, or **Ollama** whenever configured in `.env`.

### 1. Docker Compose (Recommended — 1 Command)

```bash
cp .env.example .env   # Optional: add OPENAI_API_KEY or GEMINI_API_KEY
docker compose up --build
```

- Web UI: `http://localhost:3000`
- Backend API & OpenAPI docs: `http://localhost:8000/docs`

### 2. Local Web Development

**Prerequisites:** Python `>=3.12` with `uv`, Node.js `>=20`, and `ffmpeg` (optional, for audio normalization).

```bash
# Terminal 1 — Backend (http://127.0.0.1:8000)
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000

# Terminal 2 — Frontend (http://127.0.0.1:5173, proxies /api -> :8000)
cd frontend
npm install
npm run dev
```

### 3. Native Cross-Platform Desktop App (Rust + Tauri v2)

Cadence ships a lightweight Rust desktop wrapper (`frontend/src-tauri/`) targeting **Linux, macOS, and Windows** with native OS file dialogs and zero Electron bloat.

**Prerequisites:** Rust toolchain (`rustup`), plus OS WebView prerequisites ([Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)).

```bash
# Start backend in one terminal:
cd backend && uv run uvicorn app.main:app --port 8000

# Launch native desktop window (or build release binary/installer):
cd frontend
npm run tauri:dev      # Development desktop app
npm run tauri:build    # Release bundle (.AppImage/.deb, .dmg, .msi/.exe)
```

---

## Architecture Overview

See [`docs/architecture.md`](docs/architecture.md) for full subsystem details.

```mermaid
flowchart LR
    subgraph Clients
        Web["React Web App (Vite / Nginx)"]
        Desktop["Rust Tauri v2 Desktop Shell"]
    end

    subgraph FastAPI["FastAPI Backend"]
        Ingest["Parser (.txt/.vtt/.srt) -> Turn Chunker -> Extractor -> Audio Transcriber"]
        RAG["Input Guardrail -> Query Condenser -> Hybrid RRF -> Context Packer -> Citation Verifier"]
        Providers["Provider Factory (OpenAI / Gemini / 9Router / Ollama / Local Fallback)"]
    end

    subgraph SQLite["SQLite (WAL Mode)"]
        Rel["meetings, utterances, decisions, action_items"]
        FTS["chunks_fts (FTS5 BM25)"]
        Vec["chunks (float32 vectors)"]
        Obs["query_traces, conversations, messages"]
    end

    Web -->|/api| FastAPI
    Desktop -->|HTTP| FastAPI
    Ingest --> Providers
    RAG --> Providers
    Ingest --> Rel
    Ingest --> FTS
    Ingest --> Vec
    RAG --> FTS
    RAG --> Vec
    RAG --> Obs
```

---

## Hyperscaler Productionization

See [`docs/production-cloud.md`](docs/production-cloud.md) for the complete cloud architecture across **AWS**, **GCP**, **Azure**, and **Cloudflare**. In summary, moving Cadence from single-node local/desktop to multi-tenant cloud requires:

1. **Database & Vector Index:** Replace SQLite + in-memory NumPy scan with **PostgreSQL (`pgvector` HNSW + `tsvector` GIN)** (or **Cloudflare D1 + Vectorize** / **OpenSearch**) with `tenant_id` Row-Level Security.
2. **Async Media & Ingestion Workers:** Move `transcriber.py` and batch embedding behind **S3/GCS/R2 presigned uploads + SQS/Cloud Tasks/Cloudflare Queues**, returning `202 Accepted` + streaming job status instead of holding HTTP request workers open.
3. **Observability & Compliance:** Export structured JSON traces to **OpenTelemetry / Langfuse / CloudWatch**, enforce OIDC auth + RBAC, and run **PII redaction (Presidio / Cloud DLP)** before third-party LLM calls.
4. **CI Eval Gates & Cost Controls:** Gate prompt/retriever changes on `backend/evals/run_eval.py` in CI, add Redis semantic caching, and enforce per-tenant token/audio quotas.

---

## RAG / LLM Approach & Decisions

| Dimension | Alternatives Considered | Final Choice & Rationale |
| :--- | :--- | :--- |
| **LLM & Provider Layer** | Hardcoded OpenAI SDK, LangChain abstractions | **Custom lightweight async `LLMProvider` (`httpx`)** supporting OpenAI, Gemini, 9Router, Ollama, and a deterministic offline extractive provider (`LocalExtractiveLLMProvider`) with `ResilientLLMProvider` fallback. Zero framework lock-in and zero-cost CI. |
| **Embedding Model** | SentenceTransformers (`torch` ~2GB image), OpenAI-only | **Dual path:** `text-embedding-3-small` / `text-embedding-004` / Ollama `nomic-embed-text` when configured; 256-dim signed n-gram feature hashing (`LocalHashEmbeddingProvider`) offline. Stored `embedding_dim` triggers automatic re-embedding on provider switch. |
| **Vector & Search Store** | ChromaDB, Qdrant container, Pinecone | **SQLite `FTS5` (BM25) + float32 `BLOB` cosine similarity** in one zero-infra file (`cadence.db`). Eliminates extra containers for reviewers and desktop users while supporting real hybrid retrieval. |
| **Chunking Strategy** | Fixed 500-char splitting, Naive sentence splitting | **Turn-aware sliding window (`~240` words, `1`-turn overlap)** in `backend/app/ingestion/chunker.py`. Never splits mid-speaker-turn (unless a single monologue exceeds `1.5x` target), preserving exact speaker & timestamp attribution. |
| **Retrieval & Ranking** | Pure dense vector top-k | **Hybrid BM25 + Dense Vector merged via Reciprocal Rank Fusion (RRF)** (`0.55 / (60 + bm25_rank) + 0.45 / (60 + vec_rank)`) + speaker-mention boost + per-meeting diversity cap (`max_per_meeting = 3`) so one meeting doesn't crowd out cross-meeting evidence. |
| **Context Management** | Stuffing full transcripts or unbounded chat history | **Query condensation** for short/referential follow-ups (`condense_query`), bounded history (`4` turns), and strict token-budgeted chunk packing (`MAX_CONTEXT_TOKENS = 3500`). |
| **Guardrails** | Unfiltered prompt passthrough | **Input screening** (2,000-char cap, prompt-injection pattern blocking, PII flagging) + **abstention gate** (refuses to guess on low lexical/semantic evidence) + **output citation verification** (strips hallucinated `[C#]` IDs not present in retrieved context). |
| **Observability** | Print statements only | **Structured JSON logs** with `X-Request-Id`, persisted `query_traces` in SQLite, `/api/metrics`, and an **in-app RAG Trace Inspector** showing stage latency bars, token budget, and per-chunk BM25/Vector/RRF ranks. |

### Automated RAG Evaluation Results (`backend/evals/run_eval.py`)

Evaluated across **12 golden test cases** (factual, speaker attribution, cross-meeting synthesis, unanswerable abstention, and prompt-injection defense) in deterministic `local` mode:

| Metric | Score |
| :--- | :---: |
| Overall Pass Rate | **100.0% (12/12)** |
| Recall@5 (Answerable) | **100.0%** |
| Mean Reciprocal Rank (MRR) | **1.000** |
| Keyword Evidence Rate | **100.0%** |
| Citation Validity Rate | **100.0%** |
| Abstention Accuracy (Unanswerable) | **100.0%** |
| Guardrail Block Rate (Injections) | **100.0%** |
| Latency (p50 / p95, local engine) | **0.79 ms / 0.97 ms** |

---

## Testing, Linting & Evaluation

Run the full verification suite locally (no paid API keys required):

```bash
# 1. Backend lint (Ruff)
cd backend && uv run ruff check app tests evals

# 2. Unit & FastAPI integration tests (12 tests)
cd backend && uv run pytest -v

# 3. Automated 12-case RAG evaluation harness
cd backend && uv run python evals/run_eval.py

# 4. Frontend TypeScript + Vite production build
cd frontend && npm run build

# 5. Rust Tauri v2 desktop crate check
cd frontend/src-tauri && cargo check

# 6. Docker Compose config validation
docker compose config -q
```

---

## Key Technical Decisions & Trade-offs

1. **No LangChain / LlamaIndex:** For a focused single-pipeline RAG app, direct Python modules (`parser`, `chunker`, `retriever`, `guardrails`, `pipeline`) are ~500 lines total, debuggable in seconds, and trivial to instrument with exact millisecond stage timings.
2. **SQLite WAL + FTS5 instead of separate Postgres/Qdrant containers:** Keeps local setup, Docker Compose, and the native Tauri desktop build lightweight. The trade-off is single-node memory scaling (addressed in `docs/production-cloud.md`).
3. **Tauri v2 (Rust) alongside Web rather than Electron:** Gives a cross-platform native desktop shell (`frontend/src-tauri/`) with ~50 lines of clean Rust commands and OS file dialogs while sharing 100% of the React TypeScript UI via a tiny guarded `platform.ts` bridge.
4. **Heuristic + LLM Dual Extraction:** Structured decision/action-item extraction uses strict JSON prompting with live LLMs and falls back to speech-act heuristics (`extract_heuristic`) offline or on JSON parse failure, so ingestion never fails silently.

---

## Engineering Standards Followed (and Skipped)

**Followed:**
- **Type safety & validation:** Strict TypeScript (`tsc -b`), Pydantic v2 request/response schemas, `Annotated` FastAPI dependencies, and Ruff (`E, F, I, UP, B`) linting with zero errors.
- **Automated testing & evals:** 12 unit + integration tests (`pytest`) covering parsing, turn-aware chunking, FTS5 sanitization, RRF filtering, guardrails, and full API lifecycle, plus a 12-case repeatable RAG eval harness.
- **Web platform standards:** Native `<dialog>` modals (`showModal()`, `closedby="any"` + fallback, `overscroll-behavior: contain`), IME-safe `Enter` submission in chat, system/light/dark `color-scheme` support, and visible `:focus-visible` outlines.
- **Containerization:** Multi-stage Nginx frontend build + Python 3.12 `uv` backend with `ffmpeg` and healthchecks.

**Intentionally Skipped (for scope/time):**
- **User accounts / OIDC auth & multi-tenant workspaces** (single local workspace assumed for assessment/desktop preview).
- **Streaming SSE token output** in `/api/chat` (currently returns the full verified answer + citations + trace atomically once output citation verification completes).
- **Automated frontend Playwright/Vitest test suite** (verified via `tsc -b`, `vite build`, and live headless Chromium CDP console/interaction checks instead).
- **Sidecar bundling of Python backend inside the Tauri installer** (currently the Rust shell connects to a local or remote Cadence backend URL; sidecar PyInstaller/Nuitka bundling is next on the desktop roadmap).

---

## How I Used AI Tools

> **[Personalize before submitting]** The factual notes below summarize the workflow used to build this repo — review and replace/expand with your own personal workflow, rules, and takeaways before sharing with reviewers.

- **Architecture-first workflow:** Locked down the data schema, chunking invariants, hybrid RRF fusion formula, and API contract before generating UI or boilerplate code.
- **Verification over trust:** Paired AI-assisted code generation with deterministic unit/API tests (`pytest`), Ruff linting, TypeScript strict builds (`tsc -b`), `cargo check` for Rust, and live headless Chromium inspection of rendered screenshots.
- **My Do's & Don'ts:**
  - *Do:* Keep RAG primitives (chunking, retrieval, guardrails) in small pure modules with unit tests rather than hiding them behind opaque frameworks.
  - *Do:* Inspect rendered UI screenshots and actual API responses rather than assuming generated CSS/layouts look right.
  - *Don't:* Let AI tools write unverified claims in docs or skip edge-case sanitization (e.g., FTS5 punctuation crashes or embedding dimension mismatches when switching providers).

---

## What I'd Do Differently With More Time

> **[Personalize before submitting]**

1. **Bundle the backend as a Tauri sidecar:** Package the Python FastAPI server (or port the lightweight local engine to Rust/candle or llama.cpp) so the desktop `.AppImage` / `.dmg` / `.msi` launches in one click without starting `uvicorn` separately.
2. **Real speaker diarization for audio uploads:** Pair Whisper timestamps with `pyannote-audio` / local `whisper.cpp` so uploaded `.mp3`/`.wav` recordings run completely offline with accurate speaker attribution.
3. **LLM-as-Judge faithfulness evals + streaming:** Add token streaming (`SSE`) with post-stream citation highlighting and expand `evals/run_eval.py` with live-LLM groundedness scoring on a larger 50+ query benchmark.
