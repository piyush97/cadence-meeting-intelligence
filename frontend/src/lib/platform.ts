/**
 * Platform bridge supporting both standard Web browsers and the Tauri v2 (Rust) desktop shell.
 * All @tauri-apps/* imports remain dynamic and guarded so web builds never pull desktop-only runtime assumptions.
 */

export interface DesktopRuntimeInfo {
  platform: 'web' | 'tauri-rust';
  os: string;
  arch: string;
  version: string;
}

export interface LocalTranscriptFile {
  filename: string;
  content: string;
}

const API_URL_STORAGE_KEY = 'cadence_api_base_url';

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function getApiBaseUrl(): string {
  try {
    const saved = localStorage.getItem(API_URL_STORAGE_KEY);
    if (saved !== null) {
      return saved.replace(/\/+$/, '');
    }
  } catch {
    // Ignore storage access errors
  }
  return isTauriDesktop() ? 'http://127.0.0.1:8000' : '';
}

export function setApiBaseUrl(url: string): void {
  try {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (!trimmed) {
      localStorage.removeItem(API_URL_STORAGE_KEY);
    } else {
      localStorage.setItem(API_URL_STORAGE_KEY, trimmed);
    }
  } catch {
    // Ignore storage access errors
  }
}

export async function getRuntimeInfo(): Promise<DesktopRuntimeInfo> {
  if (!isTauriDesktop()) {
    return {
      platform: 'web',
      os: navigator.platform || 'browser',
      arch: 'wasm/js',
      version: '0.1.0',
    };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<DesktopRuntimeInfo>('get_runtime_info');
  } catch {
    return {
      platform: 'tauri-rust',
      os: 'desktop',
      arch: 'native',
      version: '0.1.0',
    };
  }
}

export async function pickNativeTranscriptFile(): Promise<LocalTranscriptFile | null> {
  if (!isTauriDesktop()) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const { invoke } = await import('@tauri-apps/api/core');
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: 'Meeting Transcripts',
        extensions: ['txt', 'vtt', 'srt', 'md'],
      },
    ],
  });
  if (!selected || typeof selected !== 'string') {
    return null;
  }
  return await invoke<LocalTranscriptFile>('read_transcript_file', { path: selected });
}
