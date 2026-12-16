import { useEffect, useId, useState, type FormEvent } from 'react';
import { Check, Eye, EyeOff, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import {
  fetchProviderModels,
  fetchProviderSettings,
  saveProviderSettings,
  testProviderConnection,
} from '../lib/api';
import type {
  EmbeddingMode,
  ProviderPresetInfo,
  ProviderProtocol,
  ProviderSettingsOut,
  ProviderSettingsUpdatePayload,
  ProviderTestResponse,
  TranscriptionMode,
} from '../types/api';

interface ProviderSettingsSectionProps {
  open: boolean;
  onSaved: () => void;
}

const FALLBACK_PRESETS: ProviderPresetInfo[] = [
  {
    id: 'local',
    label: 'Local (Offline)',
    protocol: 'local',
    default_base_url: '',
    default_model: 'extractive-grounded-v1',
    supports_protocol_switch: false,
    supports_embeddings: false,
    supports_transcription: false,
    requires_api_key: false,
    notes: 'Zero-key deterministic local search and extractive synthesis.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    default_base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-4o-mini',
    supports_protocol_switch: false,
    supports_embeddings: true,
    supports_transcription: true,
    requires_api_key: true,
    notes: 'Official OpenAI API for chat, embeddings, and Whisper transcription.',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    protocol: 'anthropic',
    default_base_url: 'https://api.anthropic.com',
    default_model: 'claude-sonnet-4-20250514',
    supports_protocol_switch: false,
    supports_embeddings: false,
    supports_transcription: false,
    requires_api_key: true,
    notes: 'Official Anthropic Messages API (pairs with built-in local search).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    default_base_url: 'https://openrouter.ai/api/v1',
    default_model: 'anthropic/claude-3.5-sonnet',
    supports_protocol_switch: true,
    supports_embeddings: false,
    supports_transcription: false,
    requires_api_key: true,
    notes: 'Unified gateway for OpenAI, Claude, Gemini, Llama, and DeepSeek models.',
  },
  {
    id: 'cliproxyapi',
    label: 'CLIProxyAPI',
    protocol: 'openai',
    default_base_url: 'http://127.0.0.1:8317/v1',
    default_model: 'claude-sonnet-4-20250514',
    supports_protocol_switch: true,
    supports_embeddings: false,
    supports_transcription: true,
    requires_api_key: false,
    notes: 'Local or remote CLIProxyAPI proxy supporting OpenAI and Anthropic routes.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    default_base_url: 'https://generativelanguage.googleapis.com',
    default_model: 'gemini-2.5-flash',
    supports_protocol_switch: false,
    supports_embeddings: true,
    supports_transcription: true,
    requires_api_key: true,
    notes: 'Gemini chat, embeddings, and multimodal audio transcription.',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    protocol: 'openai',
    default_base_url: 'http://localhost:11434/v1',
    default_model: 'llama3.2',
    supports_protocol_switch: false,
    supports_embeddings: true,
    supports_transcription: false,
    requires_api_key: false,
    notes: 'Local open-weight models via Ollama.',
  },
  {
    id: 'custom_openai',
    label: 'Custom',
    protocol: 'openai',
    default_base_url: 'https://api.example.com/v1',
    default_model: 'gpt-4o-mini',
    supports_protocol_switch: true,
    supports_embeddings: true,
    supports_transcription: true,
    requires_api_key: false,
    notes: 'Any OpenAI-compatible or Anthropic-compatible backend URL.',
  },
];

export function ProviderSettingsSection({ open, onSaved }: ProviderSettingsSectionProps) {
  const formHeadingId = useId();
  const chatModelListId = useId();
  const trModelListId = useId();

  const [loaded, setLoaded] = useState<ProviderSettingsOut | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(false);

  // Chat state
  const [preset, setPreset] = useState('local');
  const [protocol, setProtocol] = useState<ProviderProtocol>('local');
  const [chatBaseUrl, setChatBaseUrl] = useState('');
  const [chatApiKey, setChatApiKey] = useState('');
  const [clearChatKey, setClearChatKey] = useState(false);
  const [chatModel, setChatModel] = useState('extractive-grounded-v1');
  const [showChatKey, setShowChatKey] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);

  // Embeddings state
  const [embMode, setEmbMode] = useState<EmbeddingMode>('local');
  const [embBaseUrl, setEmbBaseUrl] = useState('');
  const [embApiKey, setEmbApiKey] = useState('');
  const [clearEmbKey, setClearEmbKey] = useState(false);
  const [embModel, setEmbModel] = useState('hash-ngram-256');
  const [showEmbKey, setShowEmbKey] = useState(false);

  // Transcription state
  const [trMode, setTrMode] = useState<TranscriptionMode>('none');
  const [trBaseUrl, setTrBaseUrl] = useState('https://api.openai.com/v1');
  const [trApiKey, setTrApiKey] = useState('');
  const [clearTrKey, setClearTrKey] = useState(false);
  const [trModel, setTrModel] = useState('whisper-1');
  const [showTrKey, setShowTrKey] = useState(false);
  const [fetchedTrModels, setFetchedTrModels] = useState<string[]>([]);
  const [fetchingTrModels, setFetchingTrModels] = useState(false);

  const [testingTarget, setTestingTarget] = useState<'chat' | 'embeddings' | 'transcription' | null>(null);
  const [testResult, setTestResult] = useState<ProviderTestResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingInitial(true);
    setStatusMessage(null);
    setErrorMessage(null);
    setTestResult(null);

    fetchProviderSettings()
      .then((data) => {
        if (cancelled) return;
        setLoaded(data);
        setPreset(data.chat.preset);
        setProtocol(data.chat.protocol);
        setChatBaseUrl(data.chat.base_url);
        setChatApiKey('');
        setClearChatKey(false);
        setChatModel(data.chat.model);

        setEmbMode(data.embeddings.mode);
        setEmbBaseUrl(data.embeddings.base_url);
        setEmbApiKey('');
        setClearEmbKey(false);
        setEmbModel(data.embeddings.model);

        setTrMode(data.transcription.mode);
        setTrBaseUrl(data.transcription.base_url || 'https://api.openai.com/v1');
        setTrApiKey('');
        setClearTrKey(false);
        setTrModel(data.transcription.model || 'whisper-1');
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingInitial(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const presets = (loaded?.presets?.length ? loaded.presets : FALLBACK_PRESETS).filter(
    (p) => p.id !== 'custom_anthropic' && p.id !== 'ninerouter',
  );
  const activePresetInfo =
    (loaded?.presets || FALLBACK_PRESETS).find((p) => p.id === preset) || null;

  const handleSelectPreset = (p: ProviderPresetInfo) => {
    setPreset(p.id);
    setProtocol(p.protocol);
    setChatBaseUrl(p.default_base_url);
    setChatModel(p.default_model);
    setChatApiKey('');
    const sameSavedPreset =
      loaded?.chat.preset === p.id ||
      (Boolean(loaded?.chat.preset?.startsWith('custom')) && p.id.startsWith('custom'));
    setClearChatKey(Boolean(loaded?.chat.has_api_key && !sameSavedPreset));
    setFetchedModels([]);
    setTestResult(null);
    setStatusMessage(null);
    setErrorMessage(null);

    if (p.id === 'local') {
      setEmbMode('local');
      setEmbModel('hash-ngram-256');
    } else if (p.supports_embeddings) {
      setEmbMode('same_as_chat');
      setEmbModel(
        p.protocol === 'gemini'
          ? 'text-embedding-004'
          : p.id === 'ollama'
            ? 'nomic-embed-text'
            : 'text-embedding-3-small',
      );
    } else {
      // Chat-only providers (Anthropic, OpenRouter, CLIProxyAPI) pair cleanly with local search
      setEmbMode('local');
      setEmbModel('hash-ngram-256');
    }

    if (p.id === 'openai' || p.id === 'gemini') {
      setTrMode('same_as_chat');
      setTrModel(p.id === 'gemini' ? 'gemini-2.5-flash' : 'whisper-1');
    } else if (p.id === 'cliproxyapi' || p.id === 'openrouter') {
      setTrMode('openai_chat_audio');
      setTrBaseUrl(p.default_base_url);
      setTrModel(p.id === 'openrouter' ? 'google/gemini-2.5-flash' : 'gemini-2.5-flash');
    } else if (!p.supports_transcription && trMode === 'same_as_chat') {
      setTrMode('none');
    }
    setFetchedTrModels([]);
  };

  const buildPayload = (): ProviderSettingsUpdatePayload => ({
    chat: {
      preset,
      protocol,
      base_url: chatBaseUrl.trim(),
      api_key: chatApiKey.trim() ? chatApiKey.trim() : null,
      clear_api_key: clearChatKey,
      model: chatModel.trim(),
    },
    embeddings: {
      mode: embMode,
      base_url: embBaseUrl.trim(),
      api_key: embApiKey.trim() ? embApiKey.trim() : null,
      clear_api_key: clearEmbKey,
      model: embModel.trim(),
    },
    transcription: {
      mode: trMode,
      base_url: trBaseUrl.trim(),
      api_key: trApiKey.trim() ? trApiKey.trim() : null,
      clear_api_key: clearTrKey,
      model: trModel.trim(),
    },
  });

  const handleFetchModels = async () => {
    setErrorMessage(null);
    setFetchingModels(true);
    try {
      const resp = await fetchProviderModels({
        protocol,
        base_url: chatBaseUrl.trim(),
        api_key: chatApiKey.trim() ? chatApiKey.trim() : null,
        section: 'chat',
      });
      if (!resp.ok) {
        setErrorMessage(resp.error || 'Unable to fetch models from this endpoint.');
      } else {
        setFetchedModels(resp.models);
        if (resp.models.length > 0 && !resp.models.includes(chatModel)) {
          setStatusMessage(`Loaded ${resp.models.length} models from endpoint.`);
        } else {
          setStatusMessage(`Loaded ${resp.models.length} models.`);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch models.');
    } finally {
      setFetchingModels(false);
    }
  };

  const handleFetchTrModels = async () => {
    setErrorMessage(null);
    setFetchingTrModels(true);
    try {
      const trProtocol: ProviderProtocol = trMode === 'gemini' ? 'gemini' : 'openai';
      const resp = await fetchProviderModels({
        protocol: trProtocol,
        base_url: trBaseUrl.trim(),
        api_key: trApiKey.trim() ? trApiKey.trim() : null,
        section: 'transcription',
      });
      if (!resp.ok) {
        setErrorMessage(resp.error || 'Unable to fetch transcription models from this endpoint.');
      } else {
        setFetchedTrModels(resp.models);
        setStatusMessage(`Loaded ${resp.models.length} transcription models.`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch transcription models.');
    } finally {
      setFetchingTrModels(false);
    }
  };

  const handleTest = async (target: 'chat' | 'embeddings' | 'transcription') => {
    setErrorMessage(null);
    setTestResult(null);
    setTestingTarget(target);
    try {
      const res = await testProviderConnection({
        target,
        ...buildPayload(),
      });
      setTestResult(res);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTestingTarget(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await saveProviderSettings(buildPayload());
      setLoaded(res.settings);
      setChatApiKey('');
      setClearChatKey(false);
      setEmbApiKey('');
      setClearEmbKey(false);
      setTrApiKey('');
      setClearTrKey(false);

      const parts = [
        `Active: ${res.settings.chat.preset} (${res.settings.chat.model || res.settings.chat.protocol})`,
      ];
      if (res.reembedded_chunks > 0) {
        parts.push(`re-embedded ${res.reembedded_chunks} chunks`);
      }
      if (res.warning) {
        setErrorMessage(res.warning);
      }
      setStatusMessage(parts.join(' · '));
      onSaved();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save provider settings.');
    } finally {
      setSaving(false);
    }
  };

  const showProtocolToggle = Boolean(activePresetInfo?.supports_protocol_switch);
  const showSavedChatBadge = Boolean(
    loaded?.chat.has_api_key &&
      loaded.chat.preset === preset &&
      loaded.chat.protocol === protocol &&
      !clearChatKey,
  );

  return (
    <form onSubmit={handleSubmit} aria-labelledby={formHeadingId} className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h2
          id={formHeadingId}
          className="text-[13px] font-semibold m-0"
          style={{ color: 'var(--ink-secondary)' }}
        >
          Bring Your Own Keys &amp; Endpoints
        </h2>
        {loadingInitial && (
          <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            Loading…
          </span>
        )}
      </div>

      {/* Presets */}
      <div className="space-y-2">
        <span className="block text-[12px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
          Quick presets
        </span>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => {
            const active =
              preset === p.id || (p.id === 'custom_openai' && preset === 'custom_anthropic');
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p)}
                className="px-3 py-1.5 rounded-full text-[12px] border press-scale"
                style={{
                  fontWeight: active ? 600 : 400,
                  backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-parchment)',
                  borderColor: active ? 'var(--accent-blue)' : 'var(--border-hairline)',
                  color: active ? 'var(--accent-blue)' : 'var(--ink-primary)',
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        {activePresetInfo && (
          <p className="text-[12px] m-0" style={{ color: 'var(--ink-muted)' }}>
            {activePresetInfo.notes}
          </p>
        )}
      </div>

      {/* Chat Model Fieldset */}
      <fieldset
        className="rounded-[18px] p-4 border space-y-3.5 m-0"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-parchment)',
        }}
      >
        <legend
          className="px-2 text-[12px] font-semibold"
          style={{ color: 'var(--ink-muted)' }}
        >
          Chat &amp; Extraction Model
        </legend>

        {protocol !== 'local' && showProtocolToggle && (
          <div className="space-y-1.5">
            <span
              className="block text-[12px] font-semibold"
              style={{ color: 'var(--ink-muted)' }}
            >
              API compatibility
            </span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'openai', label: 'OpenAI-compatible (/chat/completions)' },
                  { id: 'anthropic', label: 'Anthropic-compatible (/v1/messages)' },
                ] as const
              ).map((opt) => (
                <label
                  key={opt.id}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[12px] cursor-pointer border"
                  style={{
                    backgroundColor:
                      protocol === opt.id ? 'var(--bg-canvas)' : 'transparent',
                    borderColor:
                      protocol === opt.id
                        ? 'var(--accent-blue)'
                        : 'var(--border-hairline)',
                    color:
                      protocol === opt.id
                        ? 'var(--accent-blue)'
                        : 'var(--ink-secondary)',
                    fontWeight: protocol === opt.id ? 600 : 400,
                  }}
                >
                  <input
                    type="radio"
                    name="chat-protocol"
                    value={opt.id}
                    checked={protocol === opt.id}
                    onChange={() => {
                      setProtocol(opt.id);
                      if (preset.startsWith('custom')) {
                        setPreset(opt.id === 'anthropic' ? 'custom_anthropic' : 'custom_openai');
                      } else if (preset === 'cliproxyapi' && opt.id === 'anthropic' && chatBaseUrl.endsWith('/v1')) {
                        setChatBaseUrl(chatBaseUrl.slice(0, -3));
                      } else if (preset === 'cliproxyapi' && opt.id === 'openai' && !chatBaseUrl.endsWith('/v1')) {
                        setChatBaseUrl(`${chatBaseUrl.replace(/\/+$/, '')}/v1`);
                      }
                    }}
                    className="sr-only"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </div>
        )}

        {protocol !== 'local' ? (
          <>
            <div>
              <label
                htmlFor="byok-chat-url"
                className="block text-[12px] font-semibold mb-1"
                style={{ color: 'var(--ink-muted)' }}
              >
                Backend Base URL
              </label>
              <input
                id="byok-chat-url"
                name="chat_base_url"
                type="url"
                value={chatBaseUrl}
                onChange={(e) => setChatBaseUrl(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://openrouter.ai/api/v1 or http://127.0.0.1:8317/v1"
                className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] font-mono-tabular outline-none"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="byok-chat-key"
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  API Key
                </label>
                {showSavedChatBadge && (
                  <div className="flex items-center gap-2 text-[11px] font-mono-tabular">
                    <span style={{ color: 'var(--accent-blue)' }}>
                      Saved ({loaded?.chat.api_key_preview})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setClearChatKey(true);
                        setChatApiKey('');
                      }}
                      className="inline-flex items-center gap-0.5 hover:underline"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear
                    </button>
                  </div>
                )}
                {clearChatKey && loaded?.chat.has_api_key && (
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {loaded.chat.preset === preset
                      ? 'Key will be cleared on Save'
                      : `Enter ${activePresetInfo?.label || preset} key (previous key will be cleared)`}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="byok-chat-key"
                  name="chat_api_key"
                  type={showChatKey ? 'text' : 'password'}
                  value={chatApiKey}
                  onChange={(e) => {
                    setChatApiKey(e.target.value);
                    if (clearChatKey && e.target.value) setClearChatKey(false);
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={
                    showSavedChatBadge
                      ? 'Leave blank to keep saved key, or paste a new key'
                      : 'Paste API key (optional for local proxies)'
                  }
                  className="flex-1 px-3.5 py-2 rounded-[11px] border text-[13px] font-mono-tabular outline-none"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                />
                <button
                  type="button"
                  aria-pressed={showChatKey}
                  aria-label={showChatKey ? 'Hide API key' : 'Show API key'}
                  onClick={() => setShowChatKey((prev) => !prev)}
                  className="w-9 h-9 rounded-[11px] border flex items-center justify-center press-scale"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {showChatKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="byok-chat-model"
                className="block text-[12px] font-semibold mb-1"
                style={{ color: 'var(--ink-muted)' }}
              >
                Model ID
              </label>
              <div className="flex gap-2">
                <input
                  id="byok-chat-model"
                  name="chat_model"
                  type="text"
                  list={chatModelListId}
                  value={chatModel}
                  onChange={(e) => setChatModel(e.target.value)}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="gpt-4o-mini / claude-sonnet-4-20250514"
                  className="flex-1 px-3.5 py-2 rounded-[11px] border text-[13px] font-mono-tabular outline-none"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                />
                <datalist id={chatModelListId}>
                  {fetchedModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                <button
                  type="button"
                  disabled={fetchingModels}
                  onClick={() => void handleFetchModels()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[11px] border text-[12px] font-semibold press-scale disabled:opacity-50"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${fetchingModels ? 'animate-spin' : ''}`} />
                  Fetch models
                </button>
              </div>
              {fetchedModels.length > 0 && (
                <select
                  aria-label="Choose fetched model"
                  value={fetchedModels.includes(chatModel) ? chatModel : ''}
                  onChange={(e) => {
                    if (e.target.value) setChatModel(e.target.value);
                  }}
                  className="mt-2 w-full px-3.5 py-2 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <option value="">
                    Pick from {fetchedModels.length} fetched models…
                  </option>
                  {fetchedModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </>
        ) : (
          <p className="text-[13px] m-0" style={{ color: 'var(--ink-secondary)' }}>
            Offline local mode runs completely free on your device using deterministic 256-dim search and grounded extractive answers.
          </p>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={testingTarget !== null}
            onClick={() => void handleTest('chat')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-[12px] font-semibold press-scale disabled:opacity-50"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--accent-blue)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            {testingTarget === 'chat' ? 'Testing…' : 'Test chat connection'}
          </button>
        </div>
      </fieldset>

      {/* Embeddings & Transcription */}
      <details
        open
        className="rounded-[18px] p-4 border"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-parchment)',
        }}
      >
        <summary
          className="cursor-pointer text-[13px] font-semibold select-none"
          style={{ color: 'var(--ink-primary)' }}
        >
          Audio transcription &amp; embeddings routing
        </summary>
        <div className="mt-4 space-y-4">
          {/* Audio Transcription */}
          <div className="space-y-2.5">
            <label
              htmlFor="byok-tr-mode"
              className="block text-[12px] font-semibold"
              style={{ color: 'var(--ink-muted)' }}
            >
              Audio transcription (for recording &amp; audio uploads)
            </label>
            <select
              id="byok-tr-mode"
              value={trMode}
              onChange={(e) => {
                const m = e.target.value as TranscriptionMode;
                setTrMode(m);
                setFetchedTrModels([]);
                if (m === 'openai') {
                  if (!trBaseUrl) setTrBaseUrl('https://api.openai.com/v1');
                  if (!trModel || trModel === 'gemini-2.5-flash') setTrModel('whisper-1');
                } else if (m === 'openai_chat_audio') {
                  if (!trBaseUrl || trBaseUrl === 'https://api.openai.com/v1') {
                    setTrBaseUrl(chatBaseUrl || 'http://127.0.0.1:8317/v1');
                  }
                  if (!trModel || trModel === 'whisper-1') setTrModel('gemini-2.5-flash');
                } else if (m === 'gemini') {
                  setTrBaseUrl(
                    chatBaseUrl && protocol === 'gemini'
                      ? chatBaseUrl
                      : 'https://generativelanguage.googleapis.com',
                  );
                  setTrModel('gemini-2.5-flash');
                }
              }}
              className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] outline-none"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--ink-primary)',
              }}
            >
              <option value="none">Disabled (transcript text / local recording download only)</option>
              <option value="same_as_chat">Same as Chat connection (auto Whisper / Multimodal / Gemini)</option>
              <option value="openai">OpenAI-compatible Whisper (/audio/transcriptions, auto-fallback)</option>
              <option value="openai_chat_audio">Multimodal Chat Audio (/chat/completions — CLIProxyAPI / OpenRouter / Gemini / GPT-4o)</option>
              <option value="gemini">Google Gemini native (/v1beta generateContent)</option>
            </select>

            {(trMode === 'openai' || trMode === 'openai_chat_audio' || trMode === 'gemini') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="byok-tr-url"
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Transcription Base URL
                  </label>
                  <input
                    id="byok-tr-url"
                    type="url"
                    value={trBaseUrl}
                    onChange={(e) => setTrBaseUrl(e.target.value)}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="w-full px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--ink-primary)',
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="byok-tr-model"
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Transcription Model
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="byok-tr-model"
                      type="text"
                      list={trModelListId}
                      value={trModel}
                      onChange={(e) => setTrModel(e.target.value)}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={trMode === 'openai' ? 'whisper-1' : 'gemini-2.5-flash'}
                      className="flex-1 min-w-0 px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                    <button
                      type="button"
                      disabled={fetchingTrModels}
                      onClick={() => void handleFetchTrModels()}
                      title="Fetch models from transcription endpoint"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[11px] border text-[11px] font-semibold press-scale disabled:opacity-50 shrink-0"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <RefreshCw className={`w-3 h-3 ${fetchingTrModels ? 'animate-spin' : ''}`} />
                      Fetch
                    </button>
                  </div>
                  <datalist id={trModelListId}>
                    <option value="gemini-2.5-flash" />
                    <option value="google/gemini-2.5-flash" />
                    <option value="whisper-1" />
                    <option value="gpt-4o-mini-transcribe" />
                    <option value="whisper-large-v3-turbo" />
                    <option value="gpt-4o-audio-preview" />
                  </datalist>
                  {fetchedTrModels.length > 0 && (
                    <select
                      aria-label="Choose fetched transcription model"
                      value={fetchedTrModels.includes(trModel) ? trModel : ''}
                      onChange={(e) => {
                        if (e.target.value) setTrModel(e.target.value);
                      }}
                      className="mt-1.5 w-full px-2.5 py-1.5 rounded-[11px] border text-[11px] font-mono-tabular outline-none"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <option value="">
                        Pick from {fetchedTrModels.length} models…
                      </option>
                      {fetchedTrModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="byok-tr-key"
                      className="block text-[11px] font-semibold"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Transcription API Key
                    </label>
                    {loaded?.transcription.has_api_key && !clearTrKey && (
                      <div className="flex items-center gap-2 text-[11px] font-mono-tabular">
                        <span style={{ color: 'var(--accent-blue)' }}>
                          Saved ({loaded.transcription.api_key_preview})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearTrKey(true);
                            setTrApiKey('');
                          }}
                          className="inline-flex items-center gap-0.5 hover:underline"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear
                        </button>
                      </div>
                    )}
                    {clearTrKey && (
                      <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        Key will be cleared on Save
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="byok-tr-key"
                      type={showTrKey ? 'text' : 'password'}
                      value={trApiKey}
                      onChange={(e) => {
                        setTrApiKey(e.target.value);
                        if (clearTrKey && e.target.value) setClearTrKey(false);
                      }}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={
                        loaded?.transcription.has_api_key && !clearTrKey
                          ? 'Leave blank to keep saved key'
                          : 'Optional if re-using Chat key'
                      }
                      className="flex-1 px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                    <button
                      type="button"
                      aria-pressed={showTrKey}
                      aria-label={showTrKey ? 'Hide transcription key' : 'Show transcription key'}
                      onClick={() => setShowTrKey((prev) => !prev)}
                      className="w-8 h-8 rounded-[11px] border flex items-center justify-center press-scale"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {showTrKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {trMode === 'same_as_chat' && (
              <div>
                <label
                  htmlFor="byok-tr-same-model"
                  className="block text-[11px] font-semibold mb-1"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Transcription Model
                </label>
                <input
                  id="byok-tr-same-model"
                  type="text"
                  value={trModel}
                  onChange={(e) => setTrModel(e.target.value)}
                  placeholder="whisper-1 or gemini-2.5-flash"
                  className="w-full px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                />
              </div>
            )}

            <button
              type="button"
              disabled={testingTarget !== null}
              onClick={() => void handleTest('transcription')}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[12px] font-semibold press-scale disabled:opacity-50"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--accent-blue)',
              }}
            >
              {testingTarget === 'transcription' ? 'Testing…' : 'Test transcription endpoint'}
            </button>
          </div>

          <hr className="border-0 border-t" style={{ borderColor: 'var(--border-hairline)' }} />

          {/* Embeddings */}
          <div className="space-y-2.5">
            <label
              htmlFor="byok-emb-mode"
              className="block text-[12px] font-semibold"
              style={{ color: 'var(--ink-muted)' }}
            >
              Search embeddings (re-indexes chunks automatically on change)
            </label>
            <select
              id="byok-emb-mode"
              value={embMode}
              onChange={(e) => {
                const m = e.target.value as EmbeddingMode;
                setEmbMode(m);
                if (m === 'local') setEmbModel('hash-ngram-256');
                else if (m === 'openai') {
                  if (!embBaseUrl) setEmbBaseUrl('https://api.openai.com/v1');
                  if (!embModel || embModel === 'hash-ngram-256') setEmbModel('text-embedding-3-small');
                } else if (m === 'gemini') {
                  setEmbBaseUrl('https://generativelanguage.googleapis.com');
                  setEmbModel('text-embedding-004');
                }
              }}
              className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] outline-none"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--ink-primary)',
              }}
            >
              <option value="local">Built-in local 256-dim hybrid embeddings (recommended for Anthropic/OpenRouter)</option>
              <option value="same_as_chat">Same as Chat connection (OpenAI / Ollama / Gemini)</option>
              <option value="openai">Custom OpenAI-compatible /embeddings</option>
              <option value="gemini">Google Gemini embeddings</option>
            </select>

            {(embMode === 'openai' || embMode === 'gemini') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="byok-emb-url"
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Embeddings Base URL
                  </label>
                  <input
                    id="byok-emb-url"
                    type="url"
                    value={embBaseUrl}
                    onChange={(e) => setEmbBaseUrl(e.target.value)}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="w-full px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--ink-primary)',
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="byok-emb-model"
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Embeddings Model
                  </label>
                  <input
                    id="byok-emb-model"
                    type="text"
                    value={embModel}
                    onChange={(e) => setEmbModel(e.target.value)}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="w-full px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--ink-primary)',
                    }}
                  />
                </div>
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="byok-emb-key"
                      className="block text-[11px] font-semibold"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Embeddings API Key
                    </label>
                    {loaded?.embeddings.has_api_key && !clearEmbKey && (
                      <div className="flex items-center gap-2 text-[11px] font-mono-tabular">
                        <span style={{ color: 'var(--accent-blue)' }}>
                          Saved ({loaded.embeddings.api_key_preview})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearEmbKey(true);
                            setEmbApiKey('');
                          }}
                          className="inline-flex items-center gap-0.5 hover:underline"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear
                        </button>
                      </div>
                    )}
                    {clearEmbKey && (
                      <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        Key will be cleared on Save
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="byok-emb-key"
                      type={showEmbKey ? 'text' : 'password'}
                      value={embApiKey}
                      onChange={(e) => {
                        setEmbApiKey(e.target.value);
                        if (clearEmbKey && e.target.value) setClearEmbKey(false);
                      }}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={
                        loaded?.embeddings.has_api_key && !clearEmbKey
                          ? 'Leave blank to keep saved key'
                          : 'Leave blank to reuse Chat key'
                      }
                      className="flex-1 px-3 py-1.5 rounded-[11px] border text-[12px] font-mono-tabular outline-none"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                    <button
                      type="button"
                      aria-pressed={showEmbKey}
                      aria-label={showEmbKey ? 'Hide embeddings key' : 'Show embeddings key'}
                      onClick={() => setShowEmbKey((prev) => !prev)}
                      className="w-8 h-8 rounded-[11px] border flex items-center justify-center press-scale"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {showEmbKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </details>

      {/* Live status feedback */}
      {testResult && (
        <div
          role="status"
          aria-live="polite"
          className="p-3 rounded-[11px] text-[13px]"
          style={{
            backgroundColor: testResult.ok
              ? 'var(--accent-blue-soft)'
              : 'var(--accent-danger-soft)',
            color: testResult.ok ? 'var(--accent-blue)' : 'var(--accent-danger)',
          }}
        >
          {testResult.message}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="p-3 rounded-[11px] text-[13px] flex items-center gap-2"
          style={{
            backgroundColor: 'var(--accent-blue-soft)',
            color: 'var(--accent-blue)',
          }}
        >
          <Check className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="p-3 rounded-[11px] text-[13px]"
          style={{
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
        >
          {errorMessage}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2 rounded-full text-[13px] font-semibold text-white press-scale disabled:opacity-50"
          style={{ backgroundColor: 'var(--accent-blue)' }}
        >
          {saving ? 'Saving & applying…' : 'Save & apply'}
        </button>
      </div>
    </form>
  );
}
