import { useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Server, Sun, X } from 'lucide-react';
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
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="settings-dialog-title"
      className="p-0"
    >
      <div className="flex flex-col">
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h1 id="settings-dialog-title" className="text-base font-semibold m-0">
            Workspace settings &amp; system status
          </h1>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close settings dialog"
            className="p-1.5 rounded-lg border hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <section className="space-y-2">
            <h2 className="text-xs font-semibold m-0" style={{ color: 'var(--ink-secondary)' }}>
              Appearance
            </h2>
            <div className="grid grid-cols-3 gap-2">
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
                    className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg border text-xs font-medium"
                    style={{
                      borderColor: active ? 'var(--accent-cobalt)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-cobalt-soft)' : 'var(--bg-canvas)',
                      color: active ? 'var(--accent-cobalt)' : 'var(--ink-primary)',
                    }}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-xs font-semibold m-0 flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
              <Server className="w-3.5 h-3.5" />
              Active RAG engine &amp; telemetry
            </h2>
            <div
              className="rounded-lg border p-3.5 grid grid-cols-2 gap-3 text-xs"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-canvas)',
              }}
            >
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>LLM provider</div>
                <div className="font-mono-tabular font-semibold mt-0.5">
                  {health ? `${health.llm_provider} / ${health.llm_model}` : 'Offline'}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>Embedding model</div>
                <div className="font-mono-tabular font-semibold mt-0.5">
                  {health ? `${health.embedding_provider} / ${health.embedding_model}` : '—'}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>Indexed corpus</div>
                <div className="font-mono-tabular font-semibold mt-0.5">
                  {health ? `${health.meetings_count} meetings · ${health.chunks_count} chunks` : '—'}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>Shell runtime</div>
                <div className="font-mono-tabular font-semibold mt-0.5">
                  {runtime.platform} ({runtime.os}/{runtime.arch})
                </div>
              </div>
              {metrics && (
                <>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>Query latency (avg / p95)</div>
                    <div className="font-mono-tabular font-semibold mt-0.5">
                      {metrics.avg_latency_ms} ms / {metrics.p95_latency_ms} ms
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>Queries / Guardrail blocks</div>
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
              className="block text-xs font-semibold"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Backend API base URL {isTauriDesktop() ? '(Desktop mode)' : '(optional override)'}
            </label>
            <div className="flex gap-2">
              <input
                id="backend-url-input"
                type="url"
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder={isTauriDesktop() ? 'http://127.0.0.1:8000' : 'Same-origin /api proxy'}
                className="flex-1 px-3 py-2 rounded-lg border text-xs font-mono-tabular"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-primary)',
                }}
              />
              <button
                type="button"
                onClick={handleSaveUrl}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-white"
                style={{ backgroundColor: 'var(--accent-cobalt)' }}
              >
                Save &amp; reconnect
              </button>
            </div>
          </section>
        </div>
      </div>
    </dialog>
  );
}
