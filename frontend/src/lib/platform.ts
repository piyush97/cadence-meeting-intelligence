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

export interface SidecarStatus {
  state: 'running' | 'external' | 'starting' | 'exited' | 'not_bundled' | 'error' | string;
  base_url: string;
  port: number;
  binary_path: string | null;
  log_path: string | null;
  last_error: string | null;
  recent_logs: string[];
}

export interface LocalTranscriptFile {
  filename: string;
  content: string;
}

const API_URL_STORAGE_KEY = 'cadence_api_base_url';
let detectedSidecarBaseUrl: string | null = null;

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function hasCustomApiBaseUrl(): boolean {
  try {
    const saved = localStorage.getItem(API_URL_STORAGE_KEY);
    return Boolean(saved && saved.trim());
  } catch {
    return false;
  }
}

export function setDetectedSidecarBaseUrl(url: string | null): void {
  detectedSidecarBaseUrl = url ? url.trim().replace(/\/+$/, '') : null;
}

export function getApiBaseUrl(): string {
  try {
    const saved = localStorage.getItem(API_URL_STORAGE_KEY);
    if (saved !== null && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore storage access errors
  }
  if (detectedSidecarBaseUrl) {
    return detectedSidecarBaseUrl;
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
      version: '0.2.0',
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
      version: '0.2.0',
    };
  }
}

export async function getSidecarStatus(): Promise<SidecarStatus | null> {
  if (!isTauriDesktop()) {
    return null;
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<SidecarStatus>('get_sidecar_status');
  } catch {
    return null;
  }
}

export async function restartSidecar(): Promise<SidecarStatus | null> {
  if (!isTauriDesktop()) {
    return null;
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const status = await invoke<SidecarStatus>('restart_sidecar');
    if (status?.base_url && !hasCustomApiBaseUrl()) {
      setDetectedSidecarBaseUrl(status.base_url);
    }
    return status;
  } catch {
    return null;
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
