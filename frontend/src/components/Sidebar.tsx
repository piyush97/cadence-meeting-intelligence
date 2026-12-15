import { useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Clock, FileText, Search, Trash2, Users } from 'lucide-react';
import type { HealthInfo, MeetingSummary } from '../types/api';
import { formatDuration, speakerColor } from '../lib/format';
import type { DesktopRuntimeInfo } from '../lib/platform';

interface SidebarProps {
  meetings: MeetingSummary[];
  selectedMeetingId: string | null;
  onSelectMeeting: (id: string) => void;
  onDeleteMeeting: (id: string) => void;
  selectedSpeaker: string | null;
  onSelectSpeaker: (speaker: string | null) => void;
  health: HealthInfo | null;
  runtime: DesktopRuntimeInfo;
}

export function Sidebar({
  meetings,
  selectedMeetingId,
  onSelectMeeting,
  onDeleteMeeting,
  selectedSpeaker,
  onSelectSpeaker,
  health,
  runtime,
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

  const allSpeakers = useMemo(() => {
    const set = new Set<string>();
    meetings.forEach((m) => m.speakers.forEach((s) => set.add(s)));
    return Array.from(set).sort();
  }, [meetings]);

  return (
    <aside
      aria-label="Meetings and filters"
      className="w-[272px] shrink-0 flex flex-col border-r h-full overflow-hidden"
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      <div className="p-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <label htmlFor="meeting-search" className="sr-only">
          Filter meetings
        </label>
        <div
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            id="meeting-search"
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter meetings or topics..."
            className="w-full bg-transparent border-0 outline-none text-[13px]"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-1.5">
        <div className="flex items-center justify-between px-1.5 pb-1">
          <span className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
            Meetings ({filteredMeetings.length})
          </span>
        </div>

        {filteredMeetings.length === 0 ? (
          <div
            className="px-3 py-6 text-center rounded-lg border border-dashed text-xs"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-muted)',
            }}
          >
            No meetings match your filter.
          </div>
        ) : (
          filteredMeetings.map((m) => {
            const active = m.id === selectedMeetingId;
            return (
              <div
                key={m.id}
                className="group relative rounded-lg border transition-colors"
                style={{
                  borderColor: active ? 'var(--accent-cobalt)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-cobalt-soft)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectMeeting(m.id)}
                  className="w-full text-left px-3 py-2.5 rounded-lg"
                >
                  <div className="flex items-start justify-between gap-2 pr-5">
                    <span
                      className="text-[13px] font-semibold leading-snug line-clamp-2"
                      style={{
                        color: active ? 'var(--accent-cobalt)' : 'var(--ink-primary)',
                      }}
                    >
                      {m.title}
                    </span>
                  </div>
                  <div
                    className="mt-1.5 flex items-center gap-3 text-[11px] font-mono-tabular"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      {m.meeting_date}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatDuration(m.duration_sec)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--accent-teal-soft)',
                        color: 'var(--accent-teal)',
                      }}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {m.decision_count} decisions
                    </span>
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--accent-amber-soft)',
                        color: 'var(--accent-amber)',
                      }}
                    >
                      <FileText className="w-3 h-3" />
                      {m.open_action_count} open
                    </span>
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
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute top-2 right-2 p-1 rounded hover:bg-black/5 transition-opacity"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}

        {allSpeakers.length > 0 && (
          <div className="pt-3 mt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between px-1.5 pb-2">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Users className="w-3.5 h-3.5" />
                Speaker filter
              </span>
              {selectedSpeaker && (
                <button
                  type="button"
                  onClick={() => onSelectSpeaker(null)}
                  className="text-[11px] font-medium hover:underline"
                  style={{ color: 'var(--accent-cobalt)' }}
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 px-1">
              {allSpeakers.map((sp) => {
                const isSelected = selectedSpeaker === sp;
                const dotColor = speakerColor(sp);
                return (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => onSelectSpeaker(isSelected ? null : sp)}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11.5px] font-medium transition-colors"
                    style={{
                      borderColor: isSelected ? 'var(--accent-cobalt)' : 'var(--border-subtle)',
                      backgroundColor: isSelected ? 'var(--accent-cobalt-soft)' : 'transparent',
                      color: isSelected ? 'var(--accent-cobalt)' : 'var(--ink-secondary)',
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: dotColor }}
                    />
                    {sp}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div
        className="px-3 py-2.5 border-t text-[11px] flex items-center justify-between gap-2"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)',
          color: 'var(--ink-secondary)',
        }}
      >
        <div className="truncate">
          <span className="font-semibold">Engine:</span>{' '}
          <span>{health ? `${health.llm_provider} (${health.llm_model})` : 'Connecting…'}</span>
        </div>
        <span
          className="shrink-0 px-1.5 py-0.5 rounded font-mono-tabular text-[10px] border"
          style={{
            borderColor: 'var(--border-strong)',
            color: 'var(--ink-primary)',
          }}
        >
          {runtime.platform === 'tauri-rust' ? 'Rust Desktop' : 'Web'}
        </span>
      </div>
    </aside>
  );
}
