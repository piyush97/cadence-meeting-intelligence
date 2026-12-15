import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Monitor, Moon, RefreshCw, Sun, X } from 'lucide-react';
import { fetchMetrics } from '../lib/api';
import {
  copyToClipboard,
  getApiBaseUrl,
  getDesktopStatus,
  getSidecarStatus,
  hasCustomApiBaseUrl,
  isTauriDesktop,
  openLauncher,
  restartSidecar,
  setApiBaseUrl,
  setDetectedSidecarBaseUrl,
  triggerRecordToggle,
  updateDesktopSettings,
  type DesktopRuntimeInfo,
  type DesktopStatus,
  type SidecarStatus,
} from '../lib/platform';
import {
  applyColorScheme,
  getStoredColorScheme,
  getSystemPrefersDark,
  type ColorSchemePref,
} from '../lib/theme';
import { useModalDialog } from '../lib/useDialog';
import type { HealthInfo, MetricsInfo } from '../types/api';
import { ProviderSettingsSection } from './ProviderSettingsSection';

export type SettingsTab = 'connections' | 'desktop' | 'engine' | 'appearance';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  health: HealthInfo | null;
  runtime: DesktopRuntimeInfo;
  onSchemeChange: (pref: ColorSchemePref) => void;
  onBackendSaved: () => void;
}

export function SettingsModal({
  open,
  initialTab = 'connections',
  onClose,
  health,
  runtime,
  onSchemeChange,
  onBackendSaved,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useModalDialog(dialogRef, open, onClose);

  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [schemePref, setSchemePref] = useState<ColorSchemePref>(() => getStoredColorScheme());
  const [apiUrl, setApiUrl] = useState(() => (hasCustomApiBaseUrl() ? getApiBaseUrl() : ''));
  const [metrics, setMetrics] = useState<MetricsInfo | null>(null);
  const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
  const [restarting, setRestarting] = useState(false);

  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus | null>(null);
  const [closeToTray, setCloseToTray] = useState(true);
  const [recordShortcut, setRecordShortcut] = useState('CommandOrControl+Shift+R');
  const [launcherShortcut, setLauncherShortcut] = useState('CommandOrControl+Shift+Space');
  const [desktopSaving, setDesktopSaving] = useState(false);
  const [desktopSaveMsg, setDesktopSaveMsg] = useState<string | null>(null);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [copiedCmdIdx, setCopiedCmdIdx] = useState<number | null>(null);
  const [copyOutcome, setCopyOutcome] = useState<'copied' | 'failed'>('copied');
  const [copyFeedbackText, setCopyFeedbackText] = useState('');
  const copyTimerRef = useRef<number | null>(null);
  const lastCopyMsgRef = useRef('');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSchemePref(getStoredColorScheme());
    setApiUrl(hasCustomApiBaseUrl() ? getApiBaseUrl() : '');
    setDesktopSaveMsg(null);
    setDesktopError(null);
    fetchMetrics().then(setMetrics).catch(() => setMetrics(null));
    if (isTauriDesktop()) {
      getSidecarStatus().then(setSidecar).catch(() => setSidecar(null));
      getDesktopStatus()
        .then((ds) => {
          if (ds) {
            setDesktopStatus(ds);
            setCloseToTray(ds.settings.close_to_tray);
            setRecordShortcut(ds.settings.record_shortcut);
            setLauncherShortcut(ds.settings.launcher_shortcut);
          }
        })
        .catch(() => setDesktopStatus(null));
    }
  }, [open, initialTab]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open || tab !== 'engine' || !isTauriDesktop() || sidecar?.state !== 'starting') {
      return;
    }
    const id = window.setInterval(() => {
      void getSidecarStatus()
        .then((next) => {
          if (next) {
            setSidecar(next);
            if (next.state === 'running' || next.state === 'external') {
              if (!hasCustomApiBaseUrl() && next.base_url) {
                setDetectedSidecarBaseUrl(next.base_url);
              }
              onBackendSaved();
            }
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(id);
  }, [open, tab, sidecar?.state, onBackendSaved]);

  const sysLabel = getSystemPrefersDark() ? 'Dark' : 'Light';

  const handleSelectScheme = (pref: ColorSchemePref) => {
    applyColorScheme(pref);
    setSchemePref(pref);
    onSchemeChange(pref);
  };

  const handleSaveUrl = () => {
    setApiBaseUrl(apiUrl);
    onBackendSaved();
    dialogRef.current?.close();
  };

  const handleResetToSidecar = () => {
    setApiBaseUrl('');
    setApiUrl('');
    if (sidecar?.base_url) {
      setDetectedSidecarBaseUrl(sidecar.base_url);
    }
    onBackendSaved();
  };

  const handleRestartSidecar = async () => {
    setRestarting(true);
    try {
      const next = await restartSidecar();
      setSidecar(next);
      setTimeout(() => {
        void getSidecarStatus().then(setSidecar).catch(() => undefined);
        onBackendSaved();
      }, 1500);
    } finally {
      setRestarting(false);
    }
  };

  const handleSaveDesktopSettings = async () => {
    setDesktopSaving(true);
    setDesktopError(null);
    setDesktopSaveMsg(null);
    try {
      const updated = await updateDesktopSettings({
        close_to_tray: closeToTray,
        record_shortcut: recordShortcut,
        launcher_shortcut: launcherShortcut,
      });
      if (updated) {
        setDesktopStatus(updated);
        setCloseToTray(updated.settings.close_to_tray);
        setRecordShortcut(updated.settings.record_shortcut);
        setLauncherShortcut(updated.settings.launcher_shortcut);
        setDesktopSaveMsg('Background & shortcut settings saved.');
      }
    } catch (err) {
      setDesktopError(err instanceof Error ? err.message : 'Failed to save desktop settings.');
    } finally {
      setDesktopSaving(false);
    }
  };

  const handleCopyCli = useCallback(async (cmd: string, idx: number) => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    const ok = await copyToClipboard(cmd);
    setCopiedCmdIdx(idx);
    setCopyOutcome(ok ? 'copied' : 'failed');
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastCopyMsgRef.current) msg += '\u00A0';
    lastCopyMsgRef.current = msg;
    setCopyFeedbackText('');
    requestAnimationFrame(() => setCopyFeedbackText(msg));
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedCmdIdx(null);
      setCopyFeedbackText('');
    }, 2000);
  }, []);

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'connections', label: 'AI Connections' },
    { id: 'desktop', label: 'Shortcuts & Background' },
    { id: 'engine', label: 'Engine & Backend' },
    { id: 'appearance', label: 'Appearance' },
  ];

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="settings-dialog-title"
      className="settings-dialog"
    >
      <div className="flex flex-col max-h-[86vh]">
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          <h1 id="settings-dialog-title" className="text-[20px] font-semibold m-0 font-display-tight">
            Settings
          </h1>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close settings dialog"
            className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
            style={{
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Accessible Tabs */}
        <div
          role="tablist"
          aria-label="Settings sections"
          className="px-6 pt-3 border-b flex items-center gap-2 shrink-0 overflow-x-auto"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          {tabs.map(({ id, label }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                id={`settings-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className="relative px-3 pb-2.5 pt-1 text-[13px] whitespace-nowrap press-scale"
                style={{
                  fontWeight: active ? 600 : 400,
                  color: active ? 'var(--accent-blue)' : 'var(--ink-muted)',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="p-6 overflow-y-auto flex-1">
          <div
            role="tabpanel"
            aria-labelledby="settings-tab-connections"
            hidden={tab !== 'connections'}
          >
            <ProviderSettingsSection open={open && tab === 'connections'} onSaved={onBackendSaved} />
          </div>

          <div
            role="tabpanel"
            aria-labelledby="settings-tab-desktop"
            hidden={tab !== 'desktop'}
            className="space-y-5"
          >
            {isTauriDesktop() ? (
              <>
                <section className="space-y-3">
                  <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                    Menu bar &amp; system tray
                  </h2>
                  <div
                    className="rounded-[18px] p-4 flex items-start gap-3"
                    style={{ backgroundColor: 'var(--bg-parchment)' }}
                  >
                    <input
                      id="desktop-close-to-tray"
                      type="checkbox"
                      checked={closeToTray}
                      onChange={(e) => setCloseToTray(e.target.checked)}
                      className="mt-1 h-4 w-4 accent-[var(--accent-blue)]"
                    />
                    <div className="space-y-1">
                      <label htmlFor="desktop-close-to-tray" className="text-[13px] font-semibold block">
                        Keep Cadence running in menu bar / system tray when closed
                      </label>
                      <p className="text-[12px] m-0" style={{ color: 'var(--ink-muted)' }}>
                        Closing the main window hides Cadence so global shortcuts and background recording keep working. Use Quit Cadence from the tray menu to exit completely.
                      </p>
                    </div>
                  </div>
                </section>

                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                      Global keyboard shortcuts
                    </h2>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void triggerRecordToggle()}
                        className="px-3 py-1 rounded-full text-[12px] font-semibold press-scale"
                        style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--accent-blue)' }}
                      >
                        Toggle floating pill
                      </button>
                      <button
                        type="button"
                        onClick={() => void openLauncher('dictate')}
                        className="px-3 py-1 rounded-full text-[12px] font-semibold press-scale"
                        style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-primary)' }}
                      >
                        Open quick launcher
                      </button>
                    </div>
                  </div>

                  <div
                    className="rounded-[18px] p-4 space-y-3.5"
                    style={{ backgroundColor: 'var(--bg-parchment)' }}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="shortcut-record-input" className="text-[12px] font-semibold">
                          Toggle hands-free meeting pill
                        </label>
                        <span
                          className="text-[11px] font-semibold"
                          style={{
                            color: desktopStatus?.record_shortcut_ok
                              ? 'var(--accent-blue)'
                              : 'var(--ink-muted)',
                          }}
                        >
                          {desktopStatus?.record_shortcut_ok
                            ? 'Registered'
                            : desktopStatus?.record_shortcut_error || 'Unavailable'}
                        </span>
                      </div>
                      <input
                        id="shortcut-record-input"
                        type="text"
                        value={recordShortcut}
                        onChange={(e) => setRecordShortcut(e.target.value)}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] font-mono-tabular"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--ink-primary)',
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="shortcut-launcher-input" className="text-[12px] font-semibold">
                          Open Quick Dictate / Ask launcher
                        </label>
                        <span
                          className="text-[11px] font-semibold"
                          style={{
                            color: desktopStatus?.launcher_shortcut_ok
                              ? 'var(--accent-blue)'
                              : 'var(--ink-muted)',
                          }}
                        >
                          {desktopStatus?.launcher_shortcut_ok
                            ? 'Registered'
                            : desktopStatus?.launcher_shortcut_error || 'Unavailable'}
                        </span>
                      </div>
                      <input
                        id="shortcut-launcher-input"
                        type="text"
                        value={launcherShortcut}
                        onChange={(e) => setLauncherShortcut(e.target.value)}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] font-mono-tabular"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--ink-primary)',
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        Example format: <code className="font-mono-tabular">CommandOrControl+Shift+R</code>
                      </span>
                      <button
                        type="button"
                        disabled={desktopSaving}
                        onClick={() => void handleSaveDesktopSettings()}
                        className="px-4 py-2 rounded-full text-[13px] font-semibold text-white press-scale disabled:opacity-50"
                        style={{ backgroundColor: 'var(--accent-blue)' }}
                      >
                        {desktopSaving ? 'Saving…' : 'Save shortcuts'}
                      </button>
                    </div>

                    {desktopSaveMsg && (
                      <div role="status" aria-live="polite" className="text-[12px] font-semibold" style={{ color: 'var(--accent-blue)' }}>
                        {desktopSaveMsg}
                      </div>
                    )}
                    {desktopError && (
                      <div
                        role="alert"
                        className="p-2.5 rounded-[11px] text-[12px]"
                        style={{ backgroundColor: 'var(--accent-danger-soft)', color: 'var(--accent-danger)' }}
                      >
                        {desktopError}
                      </div>
                    )}
                  </div>
                </section>

                <section className="space-y-2.5">
                  <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                    Hyprland / Wayland CLI triggers
                  </h2>
                  <div
                    className="rounded-[18px] p-4 space-y-2.5 text-[12px]"
                    style={{ backgroundColor: 'var(--bg-parchment)' }}
                  >
                    <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                      If your Linux Wayland compositor blocks X11 global hotkeys, bind any compositor key to these commands:
                    </p>
                    {(
                      desktopStatus?.cli_examples || [
                        'cadence-desktop --toggle-record',
                        'cadence-desktop --quick-dictate',
                        'cadence-desktop --quick-ask',
                      ]
                    ).map((cmd, idx) => (
                      <div
                        key={cmd}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-[11px]"
                        style={{ backgroundColor: 'var(--bg-canvas)' }}
                      >
                        <code className="font-mono-tabular text-[12px] truncate">{cmd}</code>
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          <span
                            role="status"
                            aria-live="polite"
                            className="text-[11px] font-semibold"
                            style={{
                              color:
                                copyOutcome === 'failed'
                                  ? 'var(--accent-danger)'
                                  : 'var(--accent-blue)',
                              opacity: copiedCmdIdx === idx ? 1 : 0,
                            }}
                          >
                            {copiedCmdIdx === idx ? copyFeedbackText : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyCli(cmd, idx)}
                            aria-label={`Copy ${cmd}`}
                            className="min-w-7 min-h-7 px-2 py-1 rounded-[8px] inline-flex items-center justify-center press-scale"
                            style={{
                              backgroundColor: 'var(--bg-parchment)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            {copiedCmdIdx === idx && copyOutcome === 'copied' ? (
                              <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} aria-hidden="true" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            ) : (
              <section className="space-y-4">
                <div
                  className="rounded-[18px] p-4 space-y-2 text-[13px]"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <h2 className="text-[13px] font-semibold m-0">In-browser keyboard shortcuts</h2>
                  <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    System tray and global background hotkeys run in the Cadence desktop app. In this browser tab you can use:
                  </p>
                  <ul className="m-0 pl-5 space-y-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                    <li>
                      <code className="font-mono-tabular font-semibold">Ctrl/Cmd+Shift+R</code> — open the microphone recording dialog
                    </li>
                    <li>
                      <code className="font-mono-tabular font-semibold">Ctrl/Cmd+Shift+Space</code> or <code className="font-mono-tabular font-semibold">/</code> — focus the Ask input
                    </li>
                  </ul>
                </div>

                <div
                  className="rounded-[18px] p-4 space-y-3"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <h2 className="text-[13px] font-semibold m-0">Overlay window previews</h2>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href="/?window=pill"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12px] font-semibold press-scale"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--accent-blue)' }}
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      Preview Floating Pill
                    </a>
                    <a
                      href="/?window=launcher"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12px] font-semibold press-scale"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      Preview Quick Launcher
                    </a>
                  </div>
                </div>
              </section>
            )}
          </div>

          <div
            role="tabpanel"
            aria-labelledby="settings-tab-engine"
            hidden={tab !== 'engine'}
            className="space-y-6"
          >
            <section className="space-y-2.5">
              <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                Engine &amp; telemetry
              </h2>
              <div
                className="rounded-[18px] p-4 grid grid-cols-2 gap-3.5 text-[13px]"
                style={{ backgroundColor: 'var(--bg-parchment)' }}
              >
                <div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    LLM
                  </div>
                  <div className="font-mono-tabular font-semibold mt-0.5 truncate">
                    {health ? `${health.llm_provider} / ${health.llm_model}` : 'Offline'}
                  </div>
                </div>
                <div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Embeddings
                  </div>
                  <div className="font-mono-tabular font-semibold mt-0.5 truncate">
                    {health ? `${health.embedding_provider} / ${health.embedding_model}` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Transcription
                  </div>
                  <div className="font-mono-tabular font-semibold mt-0.5 truncate">
                    {health?.transcription_provider || 'Not configured'}
                  </div>
                </div>
                <div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Indexed corpus
                  </div>
                  <div className="font-mono-tabular font-semibold mt-0.5">
                    {health ? `${health.meetings_count} meetings · ${health.chunks_count} chunks` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Runtime
                  </div>
                  <div className="font-mono-tabular font-semibold mt-0.5">
                    {runtime.platform} ({runtime.os}/{runtime.arch})
                  </div>
                </div>
                {metrics && (
                  <div>
                    <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      Latency (avg / p95)
                    </div>
                    <div className="font-mono-tabular font-semibold mt-0.5">
                      {metrics.avg_latency_ms} ms / {metrics.p95_latency_ms} ms
                    </div>
                  </div>
                )}
              </div>
            </section>

            {isTauriDesktop() && sidecar && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                    Local Desktop Engine
                  </h2>
                  <button
                    type="button"
                    disabled={restarting}
                    onClick={() => void handleRestartSidecar()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-semibold press-scale disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-parchment)',
                      color: 'var(--accent-blue)',
                    }}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${restarting ? 'animate-spin' : ''}`} />
                    {restarting ? 'Restarting…' : 'Restart local backend'}
                  </button>
                </div>
                <div
                  className="rounded-[18px] p-4 space-y-2 text-[12px]"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-tabular">
                      Status: <strong>{sidecar.state}</strong> · {sidecar.base_url}
                    </span>
                  </div>
                  {sidecar.last_error && (
                    <div
                      className="p-2.5 rounded-[11px]"
                      style={{
                        backgroundColor: 'var(--accent-danger-soft)',
                        color: 'var(--accent-danger)',
                      }}
                    >
                      {sidecar.last_error}
                    </div>
                  )}
                  {sidecar.recent_logs.length > 0 && (
                    <details>
                      <summary className="cursor-pointer font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                        Backend startup logs ({sidecar.recent_logs.length} lines)
                      </summary>
                      <pre
                        className="mt-2 p-2.5 rounded-[11px] overflow-x-auto max-h-40 text-[11px] font-mono-tabular m-0"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {sidecar.recent_logs.join('\n')}
                      </pre>
                    </details>
                  )}
                </div>
              </section>
            )}

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="backend-url-input"
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Custom Cadence Server URL {isTauriDesktop() ? '(optional override)' : '(optional)'}
                </label>
                {hasCustomApiBaseUrl() && (
                  <button
                    type="button"
                    onClick={handleResetToSidecar}
                    className="text-[12px] hover:underline"
                    style={{ color: 'var(--accent-blue)' }}
                  >
                    Reset to default
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  id="backend-url-input"
                  type="url"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={
                    sidecar?.base_url ||
                    (isTauriDesktop() ? 'http://127.0.0.1:8000' : 'Same-origin /api proxy')
                  }
                  className="flex-1 px-4 py-2 rounded-full border text-[13px] font-mono-tabular outline-none"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-parchment)',
                    color: 'var(--ink-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={handleSaveUrl}
                  className="px-4 py-2 rounded-full text-[13px] font-semibold text-white press-scale"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  Save
                </button>
              </div>
            </section>
          </div>

          <div
            role="tabpanel"
            aria-labelledby="settings-tab-appearance"
            hidden={tab !== 'appearance'}
          >
            <section className="space-y-2.5">
              <h2 className="text-[12px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                Appearance
              </h2>
              <div
                className="grid grid-cols-3 gap-1 p-1 rounded-full"
                style={{ backgroundColor: 'var(--bg-parchment)' }}
              >
                {(
                  [
                    { id: 'system', label: `System (${sysLabel})`, Icon: Monitor },
                    { id: 'light', label: 'Light', Icon: Sun },
                    { id: 'dark', label: 'Dark', Icon: Moon },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = schemePref === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleSelectScheme(id)}
                      className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-full text-[13px] press-scale"
                      style={{
                        fontWeight: active ? 600 : 400,
                        backgroundColor: active ? 'var(--bg-canvas)' : 'transparent',
                        color: active ? 'var(--accent-blue)' : 'var(--ink-secondary)',
                      }}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {label}
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </dialog>
  );
}
