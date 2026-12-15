import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Mic,
  Moon,
  PanelLeft,
  Plus,
  Settings,
  Sun,
} from 'lucide-react';
import { ChatPanel } from './components/ChatPanel';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { SourceSheet, type SheetTab } from './components/SourceSheet';
import { TraceInspector } from './components/TraceInspector';
import { UploadModal, type IngestTab } from './components/UploadModal';
import {
  deleteMeeting,
  fetchHealth,
  fetchMeetingDetail,
  fetchMeetings,
  fetchTraces,
  patchActionItemStatus,
  streamChatQuery,
} from './lib/api';
import {
  getRuntimeInfo,
  getSidecarStatus,
  hasCustomApiBaseUrl,
  isTauriDesktop,
  listenDesktopEvent,
  setDetectedSidecarBaseUrl,
  type DesktopRuntimeInfo,
} from './lib/platform';
import {
  getEffectiveTheme,
  getStoredColorScheme,
  toggleTwoStateColorScheme,
  type ColorSchemePref,
} from './lib/theme';
import type {
  ActionItem,
  ChatMessage,
  Citation,
  HealthInfo,
  MeetingDetail,
  MeetingSummary,
  QueryTrace,
} from './types/api';

export function App() {
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 960 : false,
  );

  const [sheetMeetingId, setSheetMeetingId] = useState<string | null>(null);
  const [sheetMeetingDetail, setSheetMeetingDetail] = useState<MeetingDetail | null>(null);
  const [sheetTab, setSheetTab] = useState<SheetTab>('transcript');
  const [highlightedUtteranceId, setHighlightedUtteranceId] = useState<string | null>(null);

  const [scopeMeetingId, setScopeMeetingId] = useState<string | null>(null);
  const [selectedSpeaker, setSelectedSpeaker] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [chatLoading, setChatLoading] = useState(false);

  const [recentTraces, setRecentTraces] = useState<QueryTrace[]>([]);
  const [activeTrace, setActiveTrace] = useState<QueryTrace | null>(null);
  const [traceDrawerOpen, setTraceDrawerOpen] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadInitialTab, setUploadInitialTab] = useState<IngestTab>('file');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('connections');
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [startingEngine, setStartingEngine] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [schemePref, setSchemePref] = useState<ColorSchemePref>(() => getStoredColorScheme());
  const [runtime, setRuntime] = useState<DesktopRuntimeInfo>({
    platform: 'web',
    os: 'browser',
    arch: 'web',
    version: '0.2.0',
  });

  const askInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  const allSpeakers = useMemo(() => {
    const set = new Set<string>();
    meetings.forEach((m) => m.speakers.forEach((s) => set.add(s)));
    return Array.from(set).sort();
  }, [meetings]);

  const loadWorkspace = useCallback(async (retryForSidecar = false) => {
    const desktop = isTauriDesktop();
    const maxAttempts = retryForSidecar ? (desktop ? 45 : 16) : 1;
    if (retryForSidecar && desktop) {
      setStartingEngine(true);
    }

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (desktop && !hasCustomApiBaseUrl()) {
          const sidecar = await getSidecarStatus();
          if (sidecar?.base_url) {
            setDetectedSidecarBaseUrl(sidecar.base_url);
          }
          if (sidecar && (sidecar.state === 'exited' || sidecar.state === 'error')) {
            setErrorBanner(
              sidecar.last_error ||
                'Local Cadence backend exited unexpectedly. Open Settings -> Engine & Backend to inspect logs.',
            );
            return;
          }
        }

        try {
          setErrorBanner(null);
          const [h, list, traces] = await Promise.all([
            fetchHealth(),
            fetchMeetings(),
            fetchTraces().catch(() => [] as QueryTrace[]),
          ]);
          setHealth(h);
          setMeetings(list);
          setRecentTraces(traces);
          if (traces.length > 0) {
            setActiveTrace((prev) => prev ?? traces[0]);
          }
          return;
        } catch (err) {
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          setErrorBanner(
            err instanceof Error
              ? `Unable to reach Cadence backend (${err.message}).`
              : 'Unable to reach Cadence backend.',
          );
        }
      }
    } finally {
      setStartingEngine(false);
    }
  }, []);

  useEffect(() => {
    getRuntimeInfo().then(setRuntime).catch(() => undefined);
    void loadWorkspace(true);
  }, [loadWorkspace]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        setSchemePref(getStoredColorScheme());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+B (rail), Cmd/Ctrl+K or / (focus Ask), Esc (close sheet/drawer)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setUploadInitialTab('record');
        setUploadOpen(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        setUploadOpen(false);
        setSettingsOpen(false);
        requestAnimationFrame(() => askInputRef.current?.focus());
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        askInputRef.current?.focus();
        return;
      }
      if (e.key === '/' && !inInput && !uploadOpen && !settingsOpen) {
        e.preventDefault();
        askInputRef.current?.focus();
        return;
      }
      if (e.key === 'Escape' && !uploadOpen && !settingsOpen) {
        if (traceDrawerOpen) {
          setTraceDrawerOpen(false);
        } else if (sheetMeetingId) {
          setSheetMeetingId(null);
          setSheetMeetingDetail(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uploadOpen, settingsOpen, traceDrawerOpen, sheetMeetingId]);

  useEffect(() => {
    if (!sheetMeetingId) {
      setSheetMeetingDetail(null);
      return;
    }
    let cancelled = false;
    fetchMeetingDetail(sheetMeetingId)
      .then((detail) => {
        if (!cancelled) setSheetMeetingDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setSheetMeetingDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sheetMeetingId]);

  const handleOpenMeeting = (id: string) => {
    setSheetMeetingId(id);
    setSheetTab('transcript');
    setHighlightedUtteranceId(null);
  };

  const handleDeleteMeeting = async (id: string) => {
    try {
      await deleteMeeting(id);
      setMeetings((prev) => prev.filter((m) => m.id !== id));
      if (sheetMeetingId === id) {
        setSheetMeetingId(null);
        setSheetMeetingDetail(null);
      }
      if (scopeMeetingId === id) {
        setScopeMeetingId(null);
      }
      void fetchHealth().then(setHealth).catch(() => undefined);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete meeting');
    }
  };

  const handleJumpToUtterance = (utteranceId: string) => {
    setSheetTab('transcript');
    setHighlightedUtteranceId(null);
    requestAnimationFrame(() => setHighlightedUtteranceId(utteranceId));
  };

  const handleClickCitation = useCallback(async (citation: Citation) => {
    setSheetTab('transcript');
    if (citation.meeting_id !== sheetMeetingId) {
      setSheetMeetingId(citation.meeting_id);
      const detail = await fetchMeetingDetail(citation.meeting_id).catch(() => null);
      if (detail) setSheetMeetingDetail(detail);
    }
    setHighlightedUtteranceId(null);
    requestAnimationFrame(() => {
      setTimeout(() => setHighlightedUtteranceId(citation.utterance_id), 60);
    });
  }, [sheetMeetingId]);

  useEffect(() => {
    const unlistenIndexed = listenDesktopEvent('cadence://meeting-indexed', () => {
      void fetchMeetings().then(setMeetings).catch(() => undefined);
      void fetchHealth().then(setHealth).catch(() => undefined);
    });
    const unlistenCitation = listenDesktopEvent<Citation>('cadence://open-citation', (citation) => {
      if (citation?.meeting_id) {
        void handleClickCitation(citation);
      }
    });
    return () => {
      unlistenIndexed();
      unlistenCitation();
    };
  }, [handleClickCitation]);

  const handleToggleActionItem = async (item: ActionItem) => {
    const nextStatus = item.status === 'done' ? 'open' : 'done';
    try {
      const updated = await patchActionItemStatus(item.id, nextStatus);
      setSheetMeetingDetail((prev) =>
        prev
          ? {
              ...prev,
              action_items: prev.action_items.map((a) => (a.id === updated.id ? updated : a)),
              open_action_count: prev.action_items.filter((a) =>
                a.id === updated.id ? updated.status === 'open' : a.status === 'open',
              ).length,
            }
          : prev,
      );
      setMeetings((prev) =>
        prev.map((m) =>
          m.id === item.meeting_id
            ? {
                ...m,
                open_action_count: m.open_action_count + (nextStatus === 'open' ? 1 : -1),
              }
            : m,
        ),
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to update action item');
    }
  };

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
    };
  }, []);

  const handleStopStreaming = useCallback(() => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
  }, []);

  const handleSendMessage = async (query: string) => {
    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const streamId = `stream_${Date.now()}`;
    const tempUser: ChatMessage = {
      id: `local_${Date.now()}`,
      role: 'user',
      content: query,
      citations: [],
      created_at: new Date().toISOString(),
    };
    const streamPlaceholder: ChatMessage = {
      id: streamId,
      role: 'assistant',
      content: '',
      citations: [],
      streaming: true,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUser, streamPlaceholder]);
    setChatLoading(true);
    setErrorBanner(null);

    try {
      const finalResp = await streamChatQuery({
        query,
        conversationId,
        meetingIds: scopeMeetingId ? [scopeMeetingId] : null,
        speaker: selectedSpeaker,
        signal: controller.signal,
        onSources: (ev) => {
          if (ev.conversation_id) {
            setConversationId(ev.conversation_id);
          }
          setMessages((prev) =>
            prev.map((m) =>
              m.id === streamId
                ? { ...m, citations: ev.citations, trace_id: ev.trace_id }
                : m,
            ),
          );
        },
        onDelta: (deltaText) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === streamId ? { ...m, content: m.content + deltaText } : m)),
          );
        },
        onDone: (resp) => {
          setConversationId(resp.conversation_id);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === streamId
                ? {
                    id: resp.message_id,
                    role: 'assistant',
                    content: resp.answer,
                    citations: resp.citations,
                    trace_id: resp.trace_id,
                    trace: resp.trace,
                    streaming: false,
                    created_at: resp.trace.created_at,
                  }
                : m,
            ),
          );
          setActiveTrace(resp.trace);
          setRecentTraces((prev) => [resp.trace, ...prev].slice(0, 25));
        },
      });

      if (finalResp === null) {
        setMessages((prev) =>
          prev
            .map((m) =>
              m.id === streamId ? { ...m, streaming: false, stopped: Boolean(m.content) } : m,
            )
            .filter((m) => !(m.id === streamId && !m.content)),
        );
      }
    } catch (err) {
      setMessages((prev) =>
        prev
          .map((m) =>
            m.id === streamId ? { ...m, streaming: false, stopped: Boolean(m.content) } : m,
          )
          .filter((m) => !(m.id === streamId && !m.content)),
      );
      setErrorBanner(err instanceof Error ? err.message : 'Failed to send chat query');
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
      }
      setChatLoading(false);
    }
  };

  const handleIngested = (created: MeetingDetail) => {
    setMeetings((prev) => [created, ...prev]);
    setSheetMeetingId(created.id);
    setSheetMeetingDetail(created);
    setSheetTab('transcript');
    void fetchHealth().then(setHealth).catch(() => undefined);
  };

  const handleAskAboutMeeting = (meetingId: string) => {
    setScopeMeetingId(meetingId);
    askInputRef.current?.focus();
  };

  const handleNewChat = () => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setChatLoading(false);
    setMessages([]);
    setConversationId(null);
    askInputRef.current?.focus();
  };

  const effectiveTheme = getEffectiveTheme(schemePref);

  return (
    <div className="h-screen flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      {/* Slim 52px frosted sub-nav bar (DESIGN.md sub-nav-frosted) */}
      <header
        className="h-[52px] shrink-0 px-4 border-b frosted-bar flex items-center justify-between gap-4 z-20"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setSidebarCollapsed((prev) => !prev)}
            aria-label={sidebarCollapsed ? 'Show meetings sidebar' : 'Hide meetings sidebar'}
            title="Toggle meetings rail (Ctrl/Cmd+B)"
            className="w-8 h-8 rounded-[8px] flex items-center justify-center press-scale"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <PanelLeft className="w-[18px] h-[18px]" />
          </button>

          <div className="flex items-center gap-2">
            <AudioWaveform className="w-[18px] h-[18px]" style={{ color: 'var(--accent-blue)' }} />
            <span className="text-[17px] font-semibold font-display-tight">Cadence</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTraceDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[13px] press-scale"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            <Activity className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
            <span>Trace</span>
            {activeTrace && (
              <span className="font-mono-tabular text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {activeTrace.latencies.total_ms.toFixed(0)} ms
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setUploadInitialTab('record');
              setUploadOpen(true);
            }}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[13px] font-semibold border press-scale"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)',
            }}
          >
            <Mic className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
            Record
          </button>

          <button
            type="button"
            onClick={() => {
              setUploadInitialTab('file');
              setUploadOpen(true);
            }}
            className="inline-flex items-center gap-1 h-8 px-4 rounded-full text-[13px] font-semibold text-white press-scale"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            Add meeting
          </button>

          <button
            type="button"
            onClick={() => setSchemePref(toggleTwoStateColorScheme())}
            aria-label={effectiveTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={effectiveTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {effectiveTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab('connections');
              setSettingsOpen(true);
            }}
            aria-label="Settings"
            title="Settings & AI Connections"
            className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {startingEngine && !health && !errorBanner && (
        <div
          role="status"
          aria-live="polite"
          className="px-5 py-2 text-[13px] border-b flex items-center justify-between"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--accent-blue-soft)',
            color: 'var(--accent-blue)',
          }}
        >
          <span>Starting local Cadence engine…</span>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="px-5 py-2 text-[13px] border-b flex flex-wrap items-center justify-between gap-2"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
        >
          <span>{errorBanner}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void loadWorkspace(true)}
              className="font-semibold underline"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsInitialTab('engine');
                setSettingsOpen(true);
              }}
              className="font-semibold underline"
            >
              Engine settings
            </button>
            <button type="button" onClick={() => setErrorBanner(null)} className="underline">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 flex min-h-0 overflow-hidden relative">
        <Sidebar
          collapsed={sidebarCollapsed}
          meetings={meetings}
          selectedMeetingId={sheetMeetingId}
          onSelectMeeting={handleOpenMeeting}
          onDeleteMeeting={(id) => void handleDeleteMeeting(id)}
          onNewChat={handleNewChat}
          hasConversation={messages.length > 0}
          health={health}
          runtime={runtime}
          onOpenProviderSettings={() => {
            setSettingsInitialTab('connections');
            setSettingsOpen(true);
          }}
        />

        <ChatPanel
          messages={messages}
          isLoading={chatLoading}
          meetings={meetings}
          allSpeakers={allSpeakers}
          scopeMeetingId={scopeMeetingId}
          onScopeMeetingChange={setScopeMeetingId}
          selectedSpeaker={selectedSpeaker}
          onSelectSpeaker={setSelectedSpeaker}
          onSendMessage={handleSendMessage}
          onStopStreaming={handleStopStreaming}
          onResetConversation={handleNewChat}
          onClickCitation={(c) => void handleClickCitation(c)}
          onInspectTrace={(trace) => {
            setActiveTrace(trace);
            setTraceDrawerOpen(true);
          }}
          inputRef={askInputRef}
        />

        <SourceSheet
          meeting={sheetMeetingDetail}
          activeTab={sheetTab}
          onTabChange={setSheetTab}
          highlightedUtteranceId={highlightedUtteranceId}
          selectedSpeaker={selectedSpeaker}
          onJumpToUtterance={handleJumpToUtterance}
          onToggleActionItem={(item) => void handleToggleActionItem(item)}
          onAskAboutMeeting={handleAskAboutMeeting}
          onClose={() => {
            setSheetMeetingId(null);
            setSheetMeetingDetail(null);
          }}
        />
      </main>

      <TraceInspector
        open={traceDrawerOpen}
        trace={activeTrace}
        recentTraces={recentTraces}
        onSelectTrace={setActiveTrace}
        onClose={() => setTraceDrawerOpen(false)}
      />

      <UploadModal
        open={uploadOpen}
        initialTab={uploadInitialTab}
        transcriptionProvider={health?.transcription_provider ?? null}
        onClose={() => setUploadOpen(false)}
        onIngested={handleIngested}
        onOpenProviderSettings={() => {
          setSettingsInitialTab('connections');
          setSettingsOpen(true);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setSettingsOpen(false)}
        health={health}
        runtime={runtime}
        onSchemeChange={setSchemePref}
        onBackendSaved={() => void loadWorkspace(true)}
      />
    </div>
  );
}

export default App;
