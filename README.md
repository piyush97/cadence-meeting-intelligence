# Cadence: Meeting Intelligence System

<p align="center">
  <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence_0.3.1_aarch64.dmg"><img alt="Download for macOS (Apple Silicon)" src="https://img.shields.io/badge/macOS-Apple%20Silicon-000000?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence_0.3.1_x64.dmg"><img alt="Download for macOS (Intel)" src="https://img.shields.io/badge/macOS-Intel-000000?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence_0.3.1_x64-setup.exe"><img alt="Download for Windows" src="https://img.shields.io/badge/Windows-Download-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence_0.3.1_amd64.AppImage"><img alt="Download for Linux (AppImage)" src="https://img.shields.io/badge/Linux-AppImage-FCC624?style=for-the-badge&logo=linux&logoColor=black"></a>
</p>

<p align="center">
  Also on Linux: <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence_0.3.1_amd64.deb">.deb</a> · <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/Cadence-0.3.1-1.x86_64.rpm">.rpm</a> · <a href="https://github.com/piyush97/cadence-meeting-intelligence/releases/download/v0.3.1/cadence-0.3.1-1-x86_64.pkg.tar.zst">Arch</a> · Website: <a href="https://piyush97.github.io/cadence-meeting-intelligence/">piyush97.github.io/cadence-meeting-intelligence</a>
</p>

Cadence is an open-source meeting intelligence app. The backend runs on FastAPI and SQLite (`FTS5` plus stored float32 vectors), the web UI uses React, TypeScript, and Tailwind CSS, and an optional Rust Tauri v2 shell packages the same interface for Linux, macOS, and Windows.

Upload or paste meeting transcripts (`.txt`, `.md`, `.vtt`, `.srt`), record meetings directly inside the app via microphone, or upload audio recordings (`.mp3`, `.wav`, `.m4a`, `.mp4`, `.webm`). Cadence parses speaker turns, extracts decisions and action items, answers questions across meetings with clickable timestamp citations, and lets you plug in your own OpenAI-compatible or Anthropic-compatible backend URLs and keys (OpenAI, Anthropic, OpenRouter, CLIProxyAPI, Gemini, Ollama, or custom endpoints) straight from Settings.

Answers stream token by token over SSE. The cited sources arrive before the first token, and every `[C#]` citation is verified before the answer is saved. The desktop build can also run in the background: a global shortcut (or a CLI trigger on Wayland) records a live meeting from a small always-on-top pill and indexes it when you stop.

![Cadence Walkthrough](docs/screenshots/walkthrough.gif)

---

## Screenshots

Main 3-pane workspace:

![Workspace Overview](docs/screenshots/01-workspace.png)

| Grounded Q&A & Clickable Citations | Live RAG Trace & Observability Inspector |
| :---: | :---: |
| ![Grounded Citations](docs/screenshots/02-grounded-citations.png) | ![RAG Trace Inspector](docs/screenshots/03-rag-trace-inspector.png) |

| Decisions & Interactive Action Tracker | Transcript & Voice-to-Transcript Ingestion |
| :---: | :---: |
| ![Decisions and Actions](docs/screenshots/04-decisions-actions.png) | ![Ingest Modal](docs/screenshots/05-ingest-modal.png) |

---

## How to run Cadence

Cadence runs without API keys. On first start, it seeds four engineering meeting transcripts from `backend/sample_data/` and runs on a deterministic local retrieval and synthesis engine. If you configure OpenAI, Google Gemini, 9Router, or Ollama in `.env`, it switches to that provider automatically and falls back to local mode if a remote endpoint is unreachable.

### Standalone desktop installers (Windows, macOS, Linux)

Download the installer for your OS from [GitHub Releases](https://github.com/piyush97/cadence-meeting-intelligence/releases). Each package bundles the React UI, Rust Tauri v2 shell, and self-contained FastAPI + SQLite RAG engine, so no Python, Node.js, or terminal setup is needed.

- **Windows:** run the `.exe` NSIS installer (or the `.msi` package)
- **macOS (Apple Silicon):** open `Cadence_*_aarch64.dmg` and drag Cadence to Applications
- **macOS (Intel):** open `Cadence_*_x64.dmg` and drag Cadence to Applications
- **Debian / Ubuntu (`.deb`):** `sudo apt install ./Cadence_*.deb`
- **Fedora / RHEL / openSUSE (`.rpm`):** `sudo dnf install ./Cadence-*.rpm`
- **Universal Linux (`.AppImage`):** `chmod +x Cadence_*.AppImage && ./Cadence_*.AppImage`
- **Arch Linux (`.pkg.tar.zst`):** `sudo pacman -U cadence-*.pkg.tar.zst` (or build directly from [packaging/arch/PKGBUILD](packaging/arch/PKGBUILD) via `cd packaging/arch && makepkg -si`)

To run from source instead, clone the repository:

```bash
git clone https://github.com/piyush97/cadence-meeting-intelligence.git
cd cadence-meeting-intelligence
cp .env.example .env   # Optional: leave blank for zero-key offline mode, or add an API key
```

### Option 1: Docker Compose (fastest way to try it)

Prerequisites: Docker and Docker Compose.

```bash
docker compose up --build
```

- Open the web app at `http://localhost:3000`
- Open the backend API docs at `http://localhost:8000/docs`
- Press `Ctrl+C` or run `docker compose down` to stop (meeting data persists in the `cadence_data` Docker volume).

### Option 2: Local web development

Prerequisites: Python `>=3.12` with `uv`, Node.js `>=20`, and `ffmpeg` (only needed if you upload audio recordings).

```bash
# Terminal 1 — Backend API (http://127.0.0.1:8000)
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000

# Terminal 2 — Frontend UI (http://127.0.0.1:5173, proxies /api -> :8000)
cd frontend
npm install
npm run dev
```

You can also use the Makefile shortcuts (`make dev-backend` and `make dev-frontend`) from the repo root.

### Option 3: Native desktop app (Rust + Tauri v2)

Cadence includes a Rust Tauri v2 shell (`frontend/src-tauri/`) for Linux, macOS, and Windows. It uses the OS WebView instead of bundling Chromium, starts and supervises the bundled backend sidecar, and adds native file dialogs, a system tray, global shortcuts, background overlay windows, and an authenticated CLI trigger.

Prerequisites: Rust toolchain (`rustup`), plus OS WebView prerequisites ([Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)).

```bash
# Terminal 1 — Start the backend API
cd backend && uv run uvicorn app.main:app --port 8000

# Terminal 2 — Launch the native desktop window
cd frontend
npm install
npm run tauri:dev
```

To build a self-contained installer with the bundled backend sidecar for your current OS (`.AppImage`, `.deb`, `.rpm`, or `.pkg.tar.zst` on Linux; `.dmg` on macOS; `.msi`/`.exe` on Windows):

```bash
python3 scripts/build-sidecar.py
cd frontend && npm run tauri:build -- --config src-tauri/tauri.release.conf.json
```

#### Background capture: tray, global shortcuts, and CLI triggers

The desktop app can stay in the system tray and capture meetings from anywhere:

- **Close to tray.** Closing the main window hides Cadence to the menu bar/system tray (only when a tray icon could be created). Use the tray menu or **Quit Cadence** to exit.
- **`Ctrl/Cmd+Shift+R`** toggles hands-free meeting recording in a small always-on-top pill that does not take focus from your call. Stopping it transcribes, extracts decisions and action items, indexes the meeting, and sends an OS notification when it is searchable.
- **`Ctrl/Cmd+Shift+Space`** opens the quick launcher: dictate a snippet (copied to the clipboard) or ask a grounded question against your meetings.
- Shortcuts are configurable under **Settings → Shortcuts & Background**. Background capture uses the microphone picked in the Record dialog.
- **Wayland/Hyprland**, where global shortcuts are often unavailable, can bind the CLI triggers instead. They reach the running instance over an authenticated localhost socket, or launch Cadence if it is not running:

  ```bash
  cadence-desktop --toggle-record   # Hyprland: bind = CTRL SHIFT, R, exec, cadence-desktop --toggle-record
  cadence-desktop --quick-dictate
  cadence-desktop --quick-ask
  cadence-desktop --open
  ```

Only one instance runs at a time; launching it again focuses the existing window. Capturing both sides of a headphone call (system audio + mic) is not implemented yet.

### Configuring AI providers (In-App BYOK or `.env`)

Open **Settings -> AI Connections** in Cadence (desktop or web) to add your own keys and endpoints without editing config files. The presets are **Local (Offline)**, **OpenAI**, **Anthropic**, **OpenRouter**, **CLIProxyAPI**, **Google Gemini**, **Ollama**, and **Custom**, which accepts both OpenAI-compatible `/chat/completions` and Anthropic-compatible `/v1/messages` endpoints. You can test a connection, fetch the models your endpoint offers, and set up **Audio Transcription** and **Embeddings** separately. Transcription can use a Whisper-compatible `/audio/transcriptions` endpoint, a multimodal chat-audio model over `/chat/completions` (OpenRouter, CLIProxyAPI, Gemini, or GPT-4o audio models), or native Gemini.

For environment-variable defaults via `.env`:

| Mode | Environment variables | Notes |
| :--- | :--- | :--- |
| Zero-key local (default) | `CADENCE_PROVIDER=local` (or leave all keys empty) | Deterministic 256-dim n-gram embeddings + grounded extractive answers; offline and free. |
| OpenAI | `OPENAI_API_KEY=...` | Uses `gpt-4o-mini`, `text-embedding-3-small`, and `whisper-1` for audio uploads. |
| Google Gemini | `GEMINI_API_KEY=...` | Uses `gemini-2.5-flash` and `text-embedding-004`, plus multimodal audio transcription. |
| Local Ollama | `CADENCE_PROVIDER=ollama` + `OLLAMA_BASE_URL=http://localhost:11434/v1` | Runs against local models (`llama3.2` + `nomic-embed-text` by default). |
| 9Router / OpenAI-compatible | `NINEROUTER_URL=...` + `NINEROUTER_KEY=...` | Routes through any OpenAI-compatible proxy or gateway. |

### First 2-minute walkthrough

1. Open `http://localhost:5173` (local dev) or `http://localhost:3000` (Docker). Four sample meetings are already indexed in the left rail.
2. Click one of the suggested prompts in the right chat pane, or ask your own cross-meeting question, such as *"What caused the Stripe webhook timeout and what did the team decide?"*
3. Click any inline `[C1 · 03:10]` citation chip in the answer to jump straight to that meeting and highlight the cited speaker turn.
4. Click **Inspect trace** under any answer (or **RAG trace** in the top bar) to view stage-by-stage latencies, guardrail status, token budget usage, and the BM25, vector, and RRF rank breakdown for every retrieved chunk.
5. Switch to the **Decisions & actions** tab to review extracted decisions and check off action items, or click **Ingest transcript / audio** to upload a `.txt`, `.vtt`, `.srt`, `.md`, or audio file.

### Troubleshooting

- **Ports already in use:** Change `--port` on `uvicorn` or `vite`, or update `docker-compose.yml` port mappings (`3000:80`, `8000:8000`). In the desktop app, click the gear icon to point at a custom backend URL.
- **Audio transcription returns HTTP 422:** Configure a transcription provider under **Settings → AI Connections → Audio Transcription** (or set `OPENAI_API_KEY` / `GEMINI_API_KEY` in `.env`); offline local mode only ingests text transcripts.
- **Recording is silent or the level meter stays flat:** Open **Record**, pick the right device under **Microphone input**, and click **Test mic** before recording. Cadence warns when no signal is detected; on Linux, also check the PipeWire/ALSA capture level of the selected source.
- **Global shortcuts do nothing on Wayland:** Bind the `cadence-desktop --toggle-record` / `--quick-dictate` CLI triggers in your compositor instead (see *Background capture* above).
- **Switching embedding providers:** If you start in `local` mode and later add `OPENAI_API_KEY` or `GEMINI_API_KEY`, Cadence detects the embedding dimension mismatch on startup and automatically re-embeds existing chunks.

---

## Architecture overview

See [`docs/architecture.md`](docs/architecture.md) for subsystem details.

```mermaid
flowchart LR
    subgraph Clients
        Web["React Web App (Vite / Nginx)"]
        Desktop["Rust Tauri v2 Desktop Shell (tray, global shortcuts, recording pill, quick launcher, CLI trigger)"]
    end

    subgraph FastAPI["FastAPI Backend"]
        Ingest["Parser (.txt/.vtt/.srt) -> Turn Chunker -> Extractor -> Audio Transcriber"]
        RAG["Input Guardrail -> Query Condenser -> Hybrid RRF -> Context Packer -> LLM (SSE stream) -> Citation Verifier"]
        Providers["Resilient Provider Factory (OpenAI-compatible / Anthropic-compatible / Gemini / Ollama / Local Fallback)"]
    end

    subgraph SQLite["SQLite (WAL Mode)"]
        Rel["meetings, utterances, decisions, action_items"]
        FTS["chunks_fts (FTS5 BM25)"]
        Vec["chunks (float32 vectors)"]
        Obs["query_traces, conversations, messages"]
    end

    Web -->|/api + SSE| FastAPI
    Desktop -->|HTTP + SSE, sidecar| FastAPI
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

## Productionizing on a hyperscaler

[`docs/production-cloud.md`](docs/production-cloud.md) maps each local component to managed services on AWS, GCP, Azure, and Cloudflare. Moving Cadence from a single-node local setup to multi-tenant production comes down to four changes:

1. Replace SQLite and in-memory NumPy cosine scans with PostgreSQL (`pgvector` HNSW + `tsvector` GIN), OpenSearch, or Cloudflare D1 + Vectorize, with `tenant_id` Row-Level Security on every table.
2. Move audio transcription (`transcriber.py`) and batch embedding out of HTTP request handlers onto S3/GCS/R2 presigned uploads plus SQS, Cloud Tasks, or Cloudflare Queues, returning `202 Accepted` and streaming job status to the UI.
3. Export structured JSON traces to OpenTelemetry, Langfuse, or CloudWatch, add OIDC auth and workspace RBAC, and redact PII with Presidio or cloud DLP before sending transcript text to third-party LLM APIs.
4. Run `backend/evals/run_eval.py` as a CI gate on prompt or retrieval changes, cache repeated workspace queries in Redis, and enforce per-tenant token and audio-minute limits.

---

## RAG and LLM decisions

| Dimension | Alternatives considered | Final choice and reasoning |
| :--- | :--- | :--- |
| LLM and provider layer | Hardcoded OpenAI SDK, LangChain | Custom async `LLMProvider` over `httpx` with `chat` and native `chat_stream` for OpenAI-compatible (OpenAI, OpenRouter, CLIProxyAPI, 9Router, Ollama), Anthropic-compatible, and Gemini endpoints, plus an offline extractive fallback (`LocalExtractiveLLMProvider`), all wrapped in `ResilientLLMProvider`. Each provider is one small file (about 1,000 lines in total, including the shared base and factory), and CI runs without API keys. |
| Embedding model | SentenceTransformers (`torch` ~2 GB image), OpenAI-only | `text-embedding-3-small`, `text-embedding-004`, or Ollama `nomic-embed-text` when configured; 256-dim signed n-gram hashing (`LocalHashEmbeddingProvider`) offline. Each chunk stores `embedding_dim`, and startup re-embeds stale chunks if you switch providers. |
| Vector and search store | ChromaDB, Qdrant container, Pinecone | SQLite `FTS5` (BM25) plus float32 `BLOB` cosine similarity in one file (`cadence.db`). Avoids extra containers for local reviewers and desktop users while supporting real hybrid retrieval. |
| Chunking strategy | Fixed 500-char splitting, sentence splitting | Turn-aware sliding window (`~240` words, `1`-turn overlap) in `backend/app/ingestion/chunker.py`. Keeps speaker turns intact unless a single monologue exceeds `1.5x` the target size, so speaker names and timestamps stay accurate. |
| Retrieval and ranking | Dense vector top-k only | Hybrid BM25 + dense vector search merged with Reciprocal Rank Fusion (`0.55 / (60 + bm25_rank) + 0.45 / (60 + vec_rank)`), a small boost for explicit speaker mentions, and a `max_per_meeting = 3` cap on cross-meeting queries so one long transcript does not crowd out the rest. |
| Context management | Stuffing full transcripts or unbounded history | Short or referential follow-ups get expanded with prior user context (`condense_query`), chat history stays bounded to `4` turns, and retrieved chunks pack into `MAX_CONTEXT_TOKENS = 3500`. |
| Guardrails | Unfiltered prompt passthrough | Input checks enforce a 2,000-character limit, block prompt-injection patterns, and flag PII. An abstention gate refuses low-evidence queries before calling the LLM, and output verification strips any `[C#]` marker that was not in the retrieved chunks. |
| Streaming answers | Buffer the full answer, stream unverified text only | `POST /api/chat/stream` (SSE) sends the retrieved `sources` first, so citation chips render before the first token, then `delta` tokens from each provider's native stream. A final `done` event carries the answer after `[C#]` verification and replaces the streamed text. The resilient wrapper falls back to the local provider only if the remote stream fails before its first token, and the trace records the provider that actually answered. No database write runs until the turn is finalized, and a cancelled stream persists nothing. |
| Observability | Print statements only | Structured JSON logs tagged with `X-Request-Id`, persisted `query_traces` in SQLite, `/api/metrics`, and an in-app RAG Trace Inspector showing stage latencies, token budget, and per-chunk BM25, vector, and RRF scores. |

### Automated RAG evaluation (`backend/evals/run_eval.py`)

Measured across 12 golden cases (factual recall, speaker attribution, cross-meeting questions, unanswerable queries, and prompt-injection attempts) in deterministic `local` mode:

| Metric | Score |
| :--- | :---: |
| Overall Pass Rate | **100.0% (12/12)** |
| Recall@5 (Answerable) | **100.0%** |
| Mean Reciprocal Rank (MRR) | **1.000** |
| Keyword Evidence Rate | **100.0%** |
| Citation Validity Rate | **100.0%** |
| Abstention Accuracy (Unanswerable) | **100.0%** |
| Guardrail Block Rate (Injections) | **100.0%** |
| Latency (p50 / p95, local engine) | **0.78 ms / 0.96 ms** |

---

## Testing, linting, and evaluation

Run the full check suite locally with no API keys required:

```bash
# 1. Backend lint (Ruff)
cd backend && uv run ruff check app tests evals

# 2. Unit & FastAPI integration tests (47 tests, including SSE streaming and provider fallback)
cd backend && uv run pytest -v

# 3. Automated 12-case RAG evaluation harness
cd backend && uv run python evals/run_eval.py

# 4. Frontend TypeScript + Vite production build
cd frontend && npm run build

# 5. Rust Tauri v2 desktop crate: unit tests & clippy
cd frontend/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings

# 6. Docker Compose config validation
docker compose config -q
```

### CI/CD and Container Registry

GitHub Actions automates validation, container publishing, and installer builds across three workflows:

- **CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Runs on every push and pull request to `main`: Ruff lint, 47 pytest tests, the 12-case local RAG eval gate, frontend `tsc -b && vite build`, Rust `cargo check` + `cargo test` + `cargo clippy -D warnings`, and a live `docker compose up -d --build` smoke test.
- **CD ([`.github/workflows/cd.yml`](.github/workflows/cd.yml)):** Runs on merges to `main` and on version tags (`v*`). It gates on tests and evals, then publishes the `ghcr.io/<owner>/cadence-backend` and `ghcr.io/<owner>/cadence-frontend` images to GitHub Container Registry and calls `secrets.DEPLOY_WEBHOOK_URL` if it is set.
- **Desktop Release ([`.github/workflows/release.yml`](.github/workflows/release.yml)):** Builds bundled installers on `v*` tags across Windows, macOS, Debian, Fedora/RHEL, AppImage, and Arch Linux.

For the full production hardening verification and multi-tenant launch checklist, see [`docs/production-readiness.md`](docs/production-readiness.md).

---

## Key technical decisions and trade-offs

1. **No LangChain or LlamaIndex.** For a single RAG pipeline, plain Python modules (`parser`, `chunker`, `retriever`, `guardrails`, `context`, `pipeline`) total about 1,500 lines, streaming included. That makes retrieval math easy to inspect and stage-by-stage timing trivial to instrument without digging through callback abstractions.
2. **SQLite WAL + FTS5 over separate Postgres and Qdrant containers.** A single file keeps `docker compose up`, local dev, and desktop usage simple. The trade-off is single-node memory scaling once chunk counts climb into the tens of thousands, which [`docs/production-cloud.md`](docs/production-cloud.md) addresses.
3. **Tauri v2 (Rust) instead of Electron.** The shell in `frontend/src-tauri/` is about 1,400 lines of Rust. It covers sidecar lifecycle, native file dialogs, the tray, global shortcuts, overlay windows, and the CLI trigger, and ships a ~20 MB binary instead of a bundled Chromium. The web build stays fully decoupled through `frontend/src/lib/platform.ts`, which loads Tauri APIs only inside the desktop runtime.
4. **LLM extraction with heuristic fallback.** Decision and action-item extraction asks live LLMs for strict JSON, then falls back to deterministic speech-act rules (`extract_heuristic`) when running offline or if the model returns malformed JSON.
5. **Stream tokens, verify at the end.** Buffering until verification finishes is safest but feels slow; streaming raw text risks showing invented citations. Cadence streams the candidate sources first, then tokens, and replaces the streamed text with the verified answer in a final `done` event. Nothing is written to SQLite until that point, so a cancelled answer leaves no partial message.
6. **CLI trigger alongside global shortcuts.** Global shortcuts are unreliable on Wayland compositors, so the desktop app also listens on a localhost socket guarded by a random token stored in a `0600` file. `cadence-desktop --toggle-record` works from any keybind daemon, and launches the app if it isn't running. Overlay windows are created hidden at startup, because creating a webview from a shortcut handler deadlocks on Windows.

---

## Engineering standards followed and skipped

What I enforced:
- Strict TypeScript (`tsc -b`), Pydantic v2 schemas, `Annotated` FastAPI dependencies, and Ruff (`E, F, I, UP, B`) with zero lint errors.
- 47 unit and FastAPI integration tests (`pytest`) covering transcript parsing, turn-aware chunking, FTS5 query sanitization, RRF filtering, guardrails, provider settings and secret redaction, audio transcription modes, SSE streaming (event order, citation verification, provider fallback, and a regression test that the stream holds no SQLite write lock), CORS/request-ID headers, and the full HTTP lifecycle.
- The 12-case RAG eval harness, Rust unit tests for the CLI and control-socket protocol, and GitHub Actions CI/CD that runs all of it.
- Native `<dialog>` modals (`showModal()`, `closedby="any"` with a pointer-bounds fallback, `overscroll-behavior: contain`), IME-safe `Enter` submission in chat, system/light/dark `color-scheme` support, and visible `:focus-visible` focus rings.
- Multi-stage Nginx frontend build and a Python 3.12 `uv` backend image with `ffmpeg` and container healthchecks.

What I skipped for time and scope:
- User accounts, OIDC auth, and multi-tenant workspaces (assumes a single local workspace).
- Automated Playwright/Vitest UI test suites (verified via `tsc -b`, `vite build`, and headless Chromium console and interaction checks). Desktop tray, shortcut, and overlay flows are verified manually on Linux (Hyprland); Windows and macOS rely on CI builds.
- Capturing both sides of a headphone call (system audio + microphone). Background recording is microphone-only for now.
- Multi-tenancy and cloud Postgres storage for standalone desktop builds (currently designed around SQLite WAL for single-workspace speed).

---

## How I used AI coding tools

I kept the schema, retrieval math, and verification rules in my own hands and used AI coding tools to move faster on implementation:

- I defined the SQLite schema, turn-aware chunking boundaries, RRF weights, guardrail rules, and API contract before letting the assistant scaffold handlers or React components.
- Every generated module had to clear automated checks before moving on: `ruff`, `pytest`, `evals/run_eval.py`, `tsc -b`, `vite build`, and `cargo check`.
- When I caught edge cases, I added targeted tests so they stayed covered. Two concrete examples: sanitizing FTS5 punctuation (`C++`, `Q4/2026`, quotes) so natural-language queries do not throw SQLite syntax errors, and auto-re-embedding chunks when switching between local 256-dim embeddings and OpenAI or Gemini.
- I inspected rendered screenshots in headless Chromium instead of trusting generated CSS, which caught unrendered inline markdown (italic notes and backtick identifiers) in chat bubbles.
- Before merging the streaming and background-capture work, I ran two independent review passes, one on coding standards and one checking the code against the spec. They caught bugs the passing tests had missed: the resilient provider wrapper silently buffered every remote stream into one chunk, and a new conversation held a SQLite write lock for the whole stream. For each fix I wrote a regression test and confirmed it failed on the old code before trusting it.

What I avoid with AI assistants:
- Letting them pull in heavy frameworks like LangChain when a few small testable modules do the job better.
- Accepting benchmark claims or documentation that aren't backed by commands I actually ran.

---

## What I would build next

1. **Offline speaker diarization for audio.** Combine local `whisper.cpp` with speaker diarization (`pyannote-audio`) so uploaded recordings run completely offline and attribute turns to individual voices.
2. **System-audio capture and live-LLM evals.** Record both sides of headphone calls (ScreenCaptureKit, PipeWire monitor, WASAPI loopback), and expand `evals/run_eval.py` to 50+ multi-meeting queries with LLM-as-judge faithfulness scoring.
3. **Cloud Postgres + OIDC multi-tenancy.** Migrate SQLite WAL/FTS5 to `pgvector` + `tsvector` with workspace isolation as outlined in [`docs/production-cloud.md`](docs/production-cloud.md).
