# Cadence Streaming Grounded Chat & Background Shortcut Capture

Date: 2026-12-15

## 1. Intent & Why
Real-world meeting workflows require two capabilities beyond request/response chat in a foreground window:
1. **Instant streaming grounded answers:** Waiting for an entire LLM completion before seeing text feels slow on long answers. Streaming tokens via Server-Sent Events (SSE) as soon as hybrid retrieval finishes (~50 ms) while preserving strict `[C#]` inline citations, guardrail verification, abstention, and trace observability keeps responses fast and trustworthy in both browser and desktop clients.
2. **Background, shortcut-driven capture & quick dictation/ask:** Like Superwhisper, Wispr Flow, and Voxtype, Cadence should live quietly in the menu bar / system tray when closed, respond to global keyboard shortcuts (plus a local CLI trigger for Wayland/Hyprland), provide a non-focus-stealing floating recording pill for hands-free meeting indexing, and offer a compact Quick Dictate / Ask launcher for fast voice-to-clipboard snippets and instant grounded lookups.

## 2. Approaches Considered
1. **Polling / WebSockets + single-window modal:**
   - Polling adds latency; WebSockets complicate Nginx/proxy setups; modal-only recording forces switching away from Zoom/Meet/Google Docs.
2. **SSE Grounded Streaming + Tauri v2 Tray / Global Shortcuts / Multi-Window Overlays + Milestone 2A/2B Split (Chosen):**
   - **SSE Streaming (`POST /api/chat/stream`):** Runs input guardrail + hybrid BM25/vector retrieval first, immediately emits `sources` (candidate `[C#]` citations), streams token `delta` events (filtering out Anthropic `thinking_delta` and Gemini `thought` parts), then runs `verify_output`, persists the turn and `QueryTrace`, and emits the authoritative `done` payload. Works cleanly through Vite, Nginx (`proxy_buffering off`), Docker, and Tauri sidecar.
   - **Desktop Background Lifecycle (`frontend/src-tauri/src/desktop.rs`):** Close-to-tray keeps the sidecar and hotkey listener alive when windows close. Native global shortcuts (`Cmd/Ctrl+Shift+R`, `Cmd/Ctrl+Shift+Space`) are configurable in Settings, complemented by a localhost token-authenticated CLI trigger (`cadence-desktop --toggle-record | --quick-dictate | --quick-ask | --open`) so Linux Wayland/Hyprland compositors can bind keys reliably.
   - **Staged Audio Capture:** Milestone 2A delivers reliable microphone capture, hands-free background pill transcription & indexing, and quick snippet dictation across macOS, Linux, and Windows today. Milestone 2B (follow-up) will add native OS dual-channel system + mic loopback capture (ScreenCaptureKit / PipeWire monitor / WASAPI loopback) for headphone calls without blocking Milestone 1 + 2A.

## 3. Architecture Summary
- **Backend Streaming & Snippet API (`backend/app/providers/`, `backend/app/rag/pipeline.py`, `backend/app/routers/chat.py`, `backend/app/routers/meetings.py`):**
  - `LLMProvider.chat_stream` implemented across `openai_compat`, `anthropic_compat`, `gemini`, and `local_hash`.
  - `stream_chat_pipeline` & `POST /api/chat/stream` emit `sources`, `delta`, `done`, and `error` SSE frames (opening the SQLite connection inside the generator lifetime).
  - `POST /api/meetings/transcribe-snippet` cleans `[MM:SS]` / `Speaker:` prefixes for fast voice-to-clipboard dictation.
- **Frontend Streaming & Overlays (`frontend/src/`):**
  - `streamChatQuery` parses SSE frames incrementally with `AbortController` support (`Stop` button in `ChatPanel.tsx`).
  - `RecordingPillWindow.tsx` (`?window=pill`) provides a tiny always-on-top recording bar that stays unfocused and automatically transcribes/indexes recordings in the background.
  - `QuickLauncherWindow.tsx` (`?window=launcher`) provides **Dictate** (record -> transcribe snippet -> auto-copy to clipboard / save note) and **Ask** (streaming grounded Q&A with jump-to-transcript citations).
- **Rust Tauri v2 Shell (`frontend/src-tauri/src/desktop.rs`, `frontend/src-tauri/src/lib.rs`):**
  - System tray (`tray-icon`), `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`, close-to-tray lifecycle, multi-window management (`main`, `pill`, `launcher`), and authenticated loopback CLI trigger.
