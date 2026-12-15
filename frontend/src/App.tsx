import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  ListChecks,
  MessageSquareText,
  Moon,
  PieChart,
  Plus,
  Settings,
  Sun,
} from 'lucide-react';
import { ChatPanel } from './components/ChatPanel';
import { InsightsPanel } from './components/InsightsPanel';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { TraceInspector } from './components/TraceInspector';
import { TranscriptView } from './components/TranscriptView';
import { UploadModal } from './components/UploadModal';
import {
  deleteMeeting,
  fetchHealth,
  fetchMeetingDetail,
  fetchMeetings,
  fetchTraces,
  patchActionItemStatus,
  sendChatQuery,
} from './lib/api';
import { formatDuration } from './lib/format';
import { getRuntimeInfo, type DesktopRuntimeInfo } from './lib/platform';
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

type CenterTab = 'transcript' | 'actions' | 'overview';

export function App() {
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [meetingDetail, setMeetingDetail] = useState<MeetingDetail | null>(null);
  const [centerTab, setCenterTab] = useState<CenterTab>('transcript');
  const [highlightedUtteranceId, setHighlightedUtteranceId] = useState<string | null>(null);
  const [selectedSpeaker, setSelectedSpeaker] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<'all' | 'current'>('all');
  const [chatLoading, setChatLoading] = useState(false);

  const [recentTraces, setRecentTraces] = useState<QueryTrace[]>([]);
  const [activeTrace, setActiveTrace] = useState<QueryTrace | null>(null);
  const [traceDrawerOpen, setTraceDrawerOpen] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [schemePref, setSchemePref] = useState<ColorSchemePref>(() => getStoredColorScheme());
  const [runtime, setRuntime] = useState<DesktopRuntimeInfo>({
    platform: 'web',
    os: 'browser',
    arch: 'web',
    version: '0.1.0',
  });

  const loadWorkspace = useCallback(async () => {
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
      if (traces.length > 0 && !activeTrace) {
        setActiveTrace(traces[0]);
      }
      setSelectedMeetingId((prev) => {
        if (prev && list.some((m) => m.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? `Unable to reach Cadence backend (${err.message}).`
          : 'Unable to reach Cadence backend.',
      );
    }
  }, [activeTrace]);

  useEffect(() => {
    getRuntimeInfo().then(setRuntime).catch(() => undefined);
    void loadWorkspace();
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

  useEffect(() => {
    if (!selectedMeetingId) {
      setMeetingDetail(null);
      return;
    }
    let cancelled = false;
    fetchMeetingDetail(selectedMeetingId)
      .then((detail) => {
        if (!cancelled) setMeetingDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setMeetingDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMeetingId]);

  const handleSelectMeeting = (id: string) => {
    setSelectedMeetingId(id);
    setHighlightedUtteranceId(null);
  };

  const handleDeleteMeeting = async (id: string) => {
    try {
      await deleteMeeting(id);
      const next = meetings.filter((m) => m.id !== id);
      setMeetings(next);
      if (selectedMeetingId === id) {
        setSelectedMeetingId(next[0]?.id ?? null);
      }
      void fetchHealth().then(setHealth).catch(() => undefined);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete meeting');
    }
  };

  const handleJumpToUtterance = (utteranceId: string) => {
    setCenterTab('transcript');
    setHighlightedUtteranceId(null);
    requestAnimationFrame(() => setHighlightedUtteranceId(utteranceId));
  };

  const handleClickCitation = async (citation: Citation) => {
    setCenterTab('transcript');
    if (citation.meeting_id !== selectedMeetingId) {
      setSelectedMeetingId(citation.meeting_id);
      const detail = await fetchMeetingDetail(citation.meeting_id).catch(() => null);
      if (detail) setMeetingDetail(detail);
    }
    setHighlightedUtteranceId(null);
    requestAnimationFrame(() => {
      setTimeout(() => setHighlightedUtteranceId(citation.utterance_id), 60);
    });
  };

  const handleToggleActionItem = async (item: ActionItem) => {
    const nextStatus = item.status === 'done' ? 'open' : 'done';
    try {
      const updated = await patchActionItemStatus(item.id, nextStatus);
      setMeetingDetail((prev) =>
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

  const handleSendMessage = async (query: string) => {
    const tempUser: ChatMessage = {
      id: `local_${Date.now()}`,
      role: 'user',
      content: query,
      citations: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUser]);
    setChatLoading(true);
    setErrorBanner(null);

    try {
      const resp = await sendChatQuery({
        query,
        conversationId,
        meetingIds: scopeMode === 'current' && selectedMeetingId ? [selectedMeetingId] : null,
        speaker: selectedSpeaker,
      });
      setConversationId(resp.conversation_id);
      const assistantMsg: ChatMessage = {
        id: resp.message_id,
        role: 'assistant',
        content: resp.answer,
        citations: resp.citations,
        trace_id: resp.trace_id,
        trace: resp.trace,
        created_at: resp.trace.created_at,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setActiveTrace(resp.trace);
      setRecentTraces((prev) => [resp.trace, ...prev].slice(0, 25));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to send chat query');
    } finally {
      setChatLoading(false);
    }
  };

  const handleIngested = (created: MeetingDetail) => {
    setMeetings((prev) => [created, ...prev]);
    setSelectedMeetingId(created.id);
    setMeetingDetail(created);
    setCenterTab('transcript');
    void fetchHealth().then(setHealth).catch(() => undefined);
  };

  const selectedSummary = meetings.find((m) => m.id === selectedMeetingId) || null;
  const effectiveTheme = getEffectiveTheme(schemePref);

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <header
        className="h-14 shrink-0 px-4 border-b flex items-center justify-between gap-4"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0"
            style={{ backgroundColor: 'var(--accent-cobalt)' }}
          >
            <AudioWaveform className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-bold tracking-tight">Cadence</span>
              <span
                className="text-xs px-2 py-0.5 rounded-md border hidden sm:inline-block"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-secondary)',
                }}
              >
                Meeting intelligence
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white"
            style={{ backgroundColor: 'var(--accent-cobalt)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            Ingest transcript / audio
          </button>

          <button
            type="button"
            onClick={() => setTraceDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-primary)',
            }}
          >
            <Activity className="w-3.5 h-3.5" style={{ color: 'var(--accent-cobalt)' }} />
            <span>RAG trace</span>
            {activeTrace && (
              <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {activeTrace.latencies.total_ms.toFixed(0)} ms
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSchemePref(toggleTwoStateColorScheme())}
            aria-label={effectiveTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={effectiveTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="p-2 rounded-lg border"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            {effectiveTheme === 'dark' ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Workspace settings"
            title="Workspace settings"
            className="p-2 rounded-lg border"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {errorBanner && (
        <div
          className="px-4 py-2 text-xs border-b flex items-center justify-between"
          style={{
            borderColor: 'var(--accent-rose)',
            backgroundColor: 'var(--accent-rose-soft)',
            color: 'var(--accent-rose)',
          }}
        >
          <span>{errorBanner}</span>
          <button type="button" onClick={() => setErrorBanner(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          meetings={meetings}
          selectedMeetingId={selectedMeetingId}
          onSelectMeeting={handleSelectMeeting}
          onDeleteMeeting={(id) => void handleDeleteMeeting(id)}
          selectedSpeaker={selectedSpeaker}
          onSelectSpeaker={setSelectedSpeaker}
          health={health}
          runtime={runtime}
        />

        <section
          aria-label="Meeting transcript and intelligence workspace"
          className="flex-1 flex flex-col min-w-0 overflow-hidden"
          style={{ backgroundColor: 'var(--bg-surface)' }}
        >
          {!meetingDetail ? (
            <div
              className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3"
              style={{ color: 'var(--ink-muted)' }}
            >
              <p className="text-sm m-0">Select a meeting from the left rail or ingest a new transcript.</p>
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-white"
                style={{ backgroundColor: 'var(--accent-cobalt)' }}
              >
                Ingest meeting
              </button>
            </div>
          ) : (
            <>
              <div
                className="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="min-w-0">
                  <h1 className="text-base font-bold m-0 truncate">{meetingDetail.title}</h1>
                  <div
                    className="mt-1 flex items-center gap-3 text-xs font-mono-tabular"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <span>{meetingDetail.meeting_date}</span>
                    <span>·</span>
                    <span>{formatDuration(meetingDetail.duration_sec)}</span>
                    <span>·</span>
                    <span>{meetingDetail.speakers.length} speakers</span>
                  </div>
                </div>

                <div
                  className="inline-flex p-0.5 rounded-lg border text-xs font-medium"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setCenterTab('transcript')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md"
                    style={{
                      backgroundColor:
                        centerTab === 'transcript' ? 'var(--bg-surface)' : 'transparent',
                      color:
                        centerTab === 'transcript' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    <MessageSquareText className="w-3.5 h-3.5" />
                    Transcript
                  </button>
                  <button
                    type="button"
                    onClick={() => setCenterTab('actions')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md"
                    style={{
                      backgroundColor:
                        centerTab === 'actions' ? 'var(--bg-surface)' : 'transparent',
                      color: centerTab === 'actions' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    <ListChecks className="w-3.5 h-3.5" />
                    Decisions &amp; actions ({meetingDetail.decisions.length + meetingDetail.action_items.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCenterTab('overview')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md"
                    style={{
                      backgroundColor:
                        centerTab === 'overview' ? 'var(--bg-surface)' : 'transparent',
                      color: centerTab === 'overview' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    <PieChart className="w-3.5 h-3.5" />
                    Overview
                  </button>
                </div>
              </div>

              {centerTab === 'transcript' ? (
                <TranscriptView
                  utterances={meetingDetail.utterances}
                  highlightedUtteranceId={highlightedUtteranceId}
                  selectedSpeaker={selectedSpeaker}
                />
              ) : (
                <InsightsPanel
                  meeting={meetingDetail}
                  mode={centerTab === 'actions' ? 'actions' : 'overview'}
                  onJumpToUtterance={handleJumpToUtterance}
                  onToggleActionItem={(item) => void handleToggleActionItem(item)}
                />
              )}
            </>
          )}
        </section>

        <ChatPanel
          messages={messages}
          isLoading={chatLoading}
          scopeMode={scopeMode}
          onScopeChange={setScopeMode}
          selectedMeeting={selectedSummary}
          selectedSpeaker={selectedSpeaker}
          onClearSpeaker={() => setSelectedSpeaker(null)}
          onSendMessage={handleSendMessage}
          onResetConversation={() => {
            setMessages([]);
            setConversationId(null);
          }}
          onClickCitation={(c) => void handleClickCitation(c)}
          onInspectTrace={(trace) => {
            setActiveTrace(trace);
            setTraceDrawerOpen(true);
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
        onClose={() => setUploadOpen(false)}
        onIngested={handleIngested}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        health={health}
        runtime={runtime}
        onSchemeChange={setSchemePref}
        onBackendSaved={() => void loadWorkspace()}
      />
    </div>
  );
}

export default App;
