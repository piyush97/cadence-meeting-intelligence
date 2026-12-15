import { useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Sun, X } from 'lucide-react';
import { fetchMetrics } from '../lib/api';
import {
  getApiBaseUrl,
  isTauriDesktop,
  setApiBaseUrl,
  type DesktopRuntimeInfo,
} from '../lib/platform';
import {
  applyColorScheme,
  getStoredColorScheme,
  getSystemPrefersDark,
  type ColorSchemePref,
} from '../lib/theme';
import { useModalDialog } from '../lib/useDialog';
import type { HealthInfo, MetricsInfo } from '../types/api';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  health: HealthInfo | null;
  runtime: DesktopRuntimeInfo;
  onSchemeChange: (pref: ColorSchemePref) => void;
  onBackendSaved: () => void;
}

export function SettingsModal({
  open,
  onClose,
  health,
  runtime,
  onSchemeChange,
  onBackendSaved,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useModalDialog(dialogRef, open, onClose);

  const [schemePref, setSchemePref] = useState<ColorSchemePref>(() => getStoredColorScheme());
  const [apiUrl, setApiUrl] = useState(() => getApiBaseUrl());
  const [metrics, setMetrics] = useState<MetricsInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setSchemePref(getStoredColorScheme());
    setApiUrl(getApiBaseUrl());
    fetchMetrics().then(setMetrics).catch(() => setMetrics(null));
  }, [open]);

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

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="settings-dialog-title">
      <div className="flex flex-col">
        <div
          className="px-6 py-5 border-b flex items-center justify-between gap-3"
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

        <div className="p-6 space-y-6">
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
                    autoFocus={active}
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
                <>
                  <div>
                    <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      Latency (avg / p95)
                    </div>
                    <div className="font-mono-tabular font-semibold mt-0.5">
                      {metrics.avg_latency_ms} ms / {metrics.p95_latency_ms} ms
                    </div>
                  </div>
                  <div>
                    <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      Queries / Blocked
                    </div>
                    <div className="font-mono-tabular font-semibold mt-0.5">
                      {metrics.total_queries} total · {metrics.guardrail_blocks} blocked
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="space-y-2">
            <label
              htmlFor="backend-url-input"
              className="block text-[12px] font-semibold"
              style={{ color: 'var(--ink-muted)' }}
            >
              Backend API base URL {isTauriDesktop() ? '(Desktop)' : '(optional)'}
            </label>
            <div className="flex gap-2">
              <input
                id="backend-url-input"
                type="url"
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder={isTauriDesktop() ? 'http://127.0.0.1:8000' : 'Same-origin /api proxy'}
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
      </div>
    </dialog>
  );
}
