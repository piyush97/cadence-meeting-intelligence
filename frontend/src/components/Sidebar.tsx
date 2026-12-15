import { useMemo, useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import type { HealthInfo, MeetingSummary } from '../types/api';
import { formatDuration } from '../lib/format';
import type { DesktopRuntimeInfo } from '../lib/platform';

interface SidebarProps {
  collapsed?: boolean;
  meetings: MeetingSummary[];
  selectedMeetingId: string | null;
  onSelectMeeting: (id: string) => void;
  onDeleteMeeting: (id: string) => void;
  onNewChat?: () => void;
  hasConversation?: boolean;
  health: HealthInfo | null;
  runtime: DesktopRuntimeInfo;
  onOpenProviderSettings?: () => void;
}

export function Sidebar({
  collapsed = false,
  meetings,
  selectedMeetingId,
  onSelectMeeting,
  onDeleteMeeting,
  onNewChat,
  hasConversation = false,
  health,
  runtime,
  onOpenProviderSettings,
}: SidebarProps) {
  const [filterText, setFilterText] = useState('');

  const filteredMeetings = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return meetings;
    return meetings.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.topics.some((t) => t.toLowerCase().includes(q)) ||
        m.speakers.some((s) => s.toLowerCase().includes(q)),
    );
  }, [meetings, filterText]);

  if (collapsed) {
    return null;
  }

  return (
    <aside
      aria-label="Meetings library"
      className="w-[252px] shrink-0 flex flex-col border-r h-full overflow-hidden"
      style={{
        borderColor: 'var(--border-hairline)',
        backgroundColor: 'var(--bg-parchment)',
      }}
    >
      <div className="p-3 space-y-2.5">
        {onNewChat && (
          <button
            type="button"
            onClick={onNewChat}
            disabled={!hasConversation}
            className="w-full flex items-center justify-center gap-1.5 h-9 px-3 rounded-full text-[13px] font-semibold border press-scale disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)',
            }}
          >
            <Plus className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
            New conversation
          </button>
        )}

        <label htmlFor="meeting-search" className="sr-only">
          Filter meetings
        </label>
        <div
          className="flex items-center gap-2 h-9 px-3 rounded-full border"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            id="meeting-search"
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Search meetings"
            className="w-full bg-transparent border-0 outline-none text-[13px]"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-0.5">
        <div className="px-2.5 pt-1 pb-1.5 flex items-center justify-between">
          <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
            Meetings ({filteredMeetings.length})
          </span>
        </div>

        {filteredMeetings.length === 0 ? (
          <div className="px-3 py-8 text-center text-[13px]" style={{ color: 'var(--ink-muted)' }}>
            No meetings match “{filterText}”.
          </div>
        ) : (
          filteredMeetings.map((m) => {
            const active = m.id === selectedMeetingId;
            return (
              <div
                key={m.id}
                className="group relative rounded-[11px] transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-canvas)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectMeeting(m.id)}
                  className="w-full text-left px-3 py-2.5 rounded-[11px] press-scale"
                >
                  <div
                    className="pr-5 text-[14px] leading-snug line-clamp-2"
                    style={{
                      fontWeight: active ? 600 : 400,
                      letterSpacing: '-0.014em',
                      color: active ? 'var(--accent-blue)' : 'var(--ink-primary)',
                    }}
                  >
                    {m.title}
                  </div>
                  <div
                    className="mt-1 flex items-center gap-1.5 text-[12px] font-mono-tabular truncate"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <span>{m.meeting_date}</span>
                    <span>·</span>
                    <span>{formatDuration(m.duration_sec)}</span>
                    {m.open_action_count > 0 && (
                      <>
                        <span>·</span>
                        <span>{m.open_action_count} open</span>
                      </>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteMeeting(m.id);
                  }}
                  title={`Delete ${m.title}`}
                  aria-label={`Delete ${m.title}`}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute top-2.5 right-2 p-1 rounded-full press-scale"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      <button
        type="button"
        onClick={onOpenProviderSettings}
        title="Configure AI provider & API keys"
        className="w-full px-3.5 py-2.5 border-t text-[12px] flex items-center justify-between gap-2 text-left press-scale"
        style={{
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-muted)',
        }}
      >
        <span className="truncate font-mono-tabular">
          {health
            ? health.provider_mode === 'local'
              ? 'Local · Add AI keys'
              : `${health.llm_provider} · ${health.llm_model}`
            : 'Connecting…'}
        </span>
        <span className="shrink-0">
          {runtime.platform === 'tauri-rust' ? 'Desktop' : 'Web'}
        </span>
      </button>
    </aside>
  );
}
