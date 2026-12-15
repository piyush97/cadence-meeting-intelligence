# Cadence BYOK Connections, In-App Recording & macOS Apple Silicon Support

Date: 2026-12-15

## 1. Intent & Why
Standalone desktop releases (`v0.1.0`) left macOS users without an in-app way to configure AI providers/keys, without an Apple Silicon (`aarch64-apple-darwin`) installer, without in-app microphone recording, and without clear sidecar diagnostics if the bundled Python backend took longer to start or failed. Adding runtime Bring-Your-Own-Keys (OpenAI-compatible and Anthropic-compatible endpoints such as OpenAI, Anthropic, OpenRouter, CLIProxyAPI, Gemini, and Ollama), an in-app WAV/audio recorder, and native Apple Silicon macOS builds makes Cadence immediately testable out of the box on macOS, Linux, and Windows.

## 2. Approaches Considered
1. **`.env`-only config + native Swift/Rust audio capture**: Requires editing hidden files or rebuilding, doesn't work in the web UI, and duplicates audio capture per OS.
2. **SQLite-persisted runtime BYOK + Web Audio/MediaRecorder pure-TS WAV capture + decoupled Chat/Embeddings/Transcription + dual macOS ARM64/Intel CI builds (Chosen)**:
   - Works identically across Tauri desktop (macOS/Windows/Linux), Docker, and local web dev with zero new external runtime dependencies.
   - Keeps Chat, Embeddings, and Audio Transcription independently configurable so chat-only endpoints (Anthropic, OpenRouter, CLIProxyAPI) work immediately alongside Cadence's built-in local hybrid search.
   - Encodes short/medium recordings directly to 16 kHz mono WAV in the browser/WebView so transcription works even when `ffmpeg` is not installed on the user's machine.

## 3. Architecture Summary
- **BYOK Provider Layer (`backend/app/providers/`, `backend/app/services/provider_config.py`, `backend/app/routers/settings.py`)**: Persists `provider_config` JSON in SQLite `app_settings`, masks secrets on read (`has_api_key` + `api_key_preview`), hot-swaps `app.state.providers` on save, and exposes `/api/settings/providers`, `/test`, and `/models` endpoints.
- **Decoupled Audio Transcription & In-App Recorder (`backend/app/ingestion/transcriber.py`, `frontend/src/lib/audioRecorder.ts`, `frontend/src/components/AudioRecorder.tsx`)**: Routes transcription through runtime BYOK config, preserves real MIME types when `ffmpeg` is absent, and records via `MediaRecorder` + `AudioContext` -> 16 kHz mono WAV (with compact fallback above 20 MB).
- **Desktop Sidecar & macOS Bundle (`frontend/src-tauri/src/lib.rs`, `frontend/src-tauri/Info.plist`, `frontend/src-tauri/tauri.conf.json`)**: Adds `NSMicrophoneUsageDescription`, dynamic fallback port selection if `8000` is occupied, `sidecar.log` capture, and `get_sidecar_status` / `restart_sidecar` Tauri commands.
- **Release Pipeline (`.github/workflows/release.yml`)**: Builds both `macos-14` (`aarch64-apple-darwin` `.dmg`) and `macos-15-intel` (`x86_64-apple-darwin` `.dmg`) with automated bundled sidecar smoke tests on every release.
