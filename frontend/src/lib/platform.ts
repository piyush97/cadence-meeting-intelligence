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
      version: '0.3.0',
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
      version: '0.3.0',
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

export interface DesktopSettings {
  close_to_tray: boolean;
  record_shortcut: string;
  launcher_shortcut: string;
}

export interface DesktopStatus {
  settings: DesktopSettings;
  record_shortcut_ok: boolean;
  record_shortcut_error: string | null;
  launcher_shortcut_ok: boolean;
  launcher_shortcut_error: string | null;
  control_port: number | null;
  cli_examples: string[];
}

export async function getDesktopStatus(): Promise<DesktopStatus | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<DesktopStatus>('get_desktop_status');
  } catch {
    return null;
  }
}

export async function updateDesktopSettings(settings: DesktopSettings): Promise<DesktopStatus | null> {
  if (!isTauriDesktop()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<DesktopStatus>('update_desktop_settings', { settings });
}

export async function triggerRecordToggle(): Promise<void> {
  if (!isTauriDesktop()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('trigger_record_toggle_cmd');
}

export async function openLauncher(mode: 'dictate' | 'ask' = 'dictate'): Promise<void> {
  if (!isTauriDesktop()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_launcher_cmd', { mode });
}

export async function consumePendingPillAction(): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string | null>('consume_pending_pill_action');
  } catch {
    return null;
  }
}

export async function consumePendingLauncherMode(): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string | null>('consume_pending_launcher_mode');
  } catch {
    return null;
  }
}

export async function hideNamedWindow(label: string): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('hide_named_window', { label });
  } catch {
    // Ignore hide errors
  }
}

export async function showMainWindow(): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('show_main_window_cmd');
  } catch {
    // Ignore focus errors
  }
}

function legacyCopyText(text: string): boolean {
  const prev = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    prev?.focus?.({ preventScroll: true });
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (isTauriDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('copy_to_clipboard', { text });
      return true;
    } catch {
      return false;
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  return legacyCopyText(text);
}

export async function emitMeetingIndexed(payload: unknown): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('emit_meeting_indexed', { payload });
  } catch {
    // Ignore emit errors
  }
}

export async function emitOpenCitation(citation: unknown): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('emit_open_citation', { citation });
  } catch {
    // Ignore emit errors
  }
}

export function listenDesktopEvent<T>(
  eventName: string,
  handler: (payload: T) => void,
  onRegistered?: () => void,
): () => void {
  if (!isTauriDesktop()) {
    return () => undefined;
  }
  let cancelled = false;
  let unlistenFn: (() => void) | null = null;
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<T>(eventName, (ev) => handler(ev.payload)))
    .then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlistenFn = fn;
        onRegistered?.();
      }
    })
    .catch(() => undefined);

  return () => {
    cancelled = true;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
  };
}
