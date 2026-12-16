# Streaming Grounded Chat & Background Shortcut Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add live SSE token streaming with early/verified inline citations across all LLM providers, plus Tauri v2 system tray, global shortcuts, floating recording pill, Quick Dictate/Ask launcher, and Wayland CLI triggers.

**Architecture:** Backend adds async `chat_stream` iterators to all LLM providers, `stream_chat_pipeline` yielding `sources`/`delta`/`done`/`error` SSE events, and `/api/meetings/transcribe-snippet`. Frontend streams responses with `AbortController` cancelability and adds `?window=pill` and `?window=launcher` routes backed by Rust tray, global shortcuts, clipboard plugin, and an authenticated loopback control server.

**Tech Stack:** FastAPI (`StreamingResponse`), httpx streaming, SQLite, React 19, TypeScript, Tailwind CSS v4, Tauri v2 (`tray-icon`, `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`).

**Spec:** [2026-12-15-streaming-background-capture-design.md](../specs/2026-12-15-streaming-background-capture-design.md)

## Global Constraints

- Never commit or delete untracked `DESIGN.md` at the repo root.
- Follow `DESIGN.md` tokens: pure canvas/parchment surfaces, single accent Action Blue (`var(--accent-blue)`), `--accent-danger` strictly for errors and active recording indicator dot/bars, radii `{8px, 11px, 18px, 9999px}`, weights `400/600/700`, zero decorative box-shadows.
- No new npm dependencies; route Tauri global shortcut and clipboard actions through Rust commands.
- Apply `modern-web-guidance` `copy-button` and `accessibility` rules (`role="status"` outside copy buttons, never disable copy button on feedback, swap icon + text, `aria-pressed` on toggles, `role="tablist"`/`role="tab"`/`aria-selected`, preserve `:focus-visible`).

## Review Focus

- SQLite connection opened inside the SSE async generator (`StreamingResponse`) so connections never close before streaming finishes.
- Client abort (`asyncio.CancelledError`) and empty/unconfigured mic errors never persist corrupted messages or lose recorded WAV audio.
- Multi-window Tauri startup race resolved via both `pending_*` Rust state consumed on mount and `emit_to` events.
- Upstream thinking tokens (`thought: true` in Gemini, non-`text_delta` in Anthropic) strictly filtered out of streamed chat text.
- Wayland global-shortcut registration failures degrade gracefully into status errors + CLI trigger commands without crashing app startup.

---

### Task 1: Backend Streaming Providers, Grounded SSE Pipeline, Snippet Endpoint & Nginx SSE Config

**Files:**
- Create: `backend/tests/test_streaming.py`
- Modify: `backend/app/providers/base.py`, `backend/app/providers/openai_compat.py`, `backend/app/providers/anthropic_compat.py`, `backend/app/providers/gemini.py`, `backend/app/providers/local_hash.py`
- Modify: `backend/app/rag/pipeline.py`, `backend/app/routers/chat.py`, `backend/app/routers/meetings.py`, `backend/app/schemas.py`, `frontend/nginx.conf`

- [ ] **Step 1:** Write failing streaming & snippet transcription tests in `backend/tests/test_streaming.py`.
- [ ] **Step 2:** Run `cd backend && uv run pytest tests/test_streaming.py -v` and verify tests fail before implementation.
- [ ] **Step 3:** Implement `LLMStreamChunk` + `chat_stream` across `base.py`, `openai_compat.py`, `anthropic_compat.py`, `gemini.py`, `local_hash.py`.
- [ ] **Step 4:** Implement `build_candidate_citations`, `stream_chat_pipeline`, `POST /api/chat/stream`, `SnippetTranscriptionOut`, `POST /api/meetings/transcribe-snippet`, and Nginx `proxy_buffering off`.
- [ ] **Step 5:** Run `cd backend && uv run ruff check app tests evals && uv run pytest -v && CADENCE_PROVIDER=local uv run python evals/run_eval.py` and commit.

### Task 2: Frontend SSE Streaming Chat, Live Clickable Citations & Stop Control

**Files:**
- Modify: `frontend/src/types/api.ts`, `frontend/src/lib/api.ts`, `frontend/src/components/ChatPanel.tsx`, `frontend/src/App.tsx`

- [ ] **Step 1:** Add streaming/snippet types in `frontend/src/types/api.ts`.
- [ ] **Step 2:** Implement `streamChatQuery` SSE parser and `transcribeAudioSnippet` in `frontend/src/lib/api.ts`.
- [ ] **Step 3:** Render live streamed tokens, clickable inline `[C#]` pills during generation, streaming/stopped status footers, and **Stop** button in `ChatPanel.tsx` + `App.tsx`.
- [ ] **Step 4:** Run `cd frontend && npm run build` and commit.

### Task 3: Rust Tauri v2 Tray, Configurable Global Shortcuts, Overlay Windows & CLI Trigger

**Files:**
- Create: `frontend/src-tauri/src/desktop.rs`
- Modify: `frontend/src-tauri/Cargo.toml`, `frontend/src-tauri/Cargo.lock`, `frontend/src-tauri/capabilities/default.json`, `frontend/src-tauri/src/lib.rs`, `packaging/arch/PKGBUILD`

- [ ] **Step 1:** Enable `tray-icon`, `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`, and `pill`/`launcher` window capabilities.
- [ ] **Step 2:** Implement `desktop.rs` (`DesktopSettings`, tray menu, global shortcut registration, `pill` & `launcher` window creation, loopback token-authenticated CLI trigger server, Tauri commands, and unit tests).
- [ ] **Step 3:** Wire into `lib.rs` with close-to-tray `WindowEvent::CloseRequested` and `RunEvent::ExitRequested` lifecycle handling, plus `libayatana-appindicator` in `PKGBUILD`.
- [ ] **Step 4:** Run `cd frontend/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings` and commit.

### Task 4: Frontend Floating Pill, Quick Dictate/Ask Launcher & Shortcuts Settings

**Files:**
- Create: `frontend/src/components/RecordingPillWindow.tsx`, `frontend/src/components/QuickLauncherWindow.tsx`
- Modify: `frontend/src/lib/platform.ts`, `frontend/src/main.tsx`, `frontend/src/components/SettingsModal.tsx`, `frontend/src/App.tsx`

- [ ] **Step 1:** Add Tauri desktop commands & event wrappers in `frontend/src/lib/platform.ts` and `?window=pill|launcher` routing + stored theme init in `frontend/src/main.tsx`.
- [ ] **Step 2:** Build `RecordingPillWindow.tsx` (compact always-on-top capture bar with auto background upload & WAV rescue on error).
- [ ] **Step 3:** Build `QuickLauncherWindow.tsx` (**Dictate** -> snippet transcribe -> clipboard auto-copy + accessible copy button + save note; **Ask** -> streaming grounded Q&A with jump-to-citation).
- [ ] **Step 4:** Add **Shortcuts & Background** tab to `SettingsModal.tsx` and event/shortcut listeners in `App.tsx`.
- [ ] **Step 5:** Verify `npm run build` and `cargo clippy --all-targets -- -D warnings`, then commit and verify end-to-end live!
