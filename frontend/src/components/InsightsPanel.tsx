import { CheckCircle2, Circle } from 'lucide-react';
import type { ActionItem, MeetingDetail } from '../types/api';

interface InsightsPanelProps {
  meeting: MeetingDetail;
  mode: 'actions' | 'overview';
  onJumpToUtterance: (utteranceId: string) => void;
  onToggleActionItem: (item: ActionItem) => void;
}

export function InsightsPanel({
  meeting,
  mode,
  onJumpToUtterance,
  onToggleActionItem,
}: InsightsPanelProps) {
  if (mode === 'overview') {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-6 space-y-8 max-w-[68ch]">
        <section className="space-y-3">
          <h2
            className="text-[14px] font-semibold m-0"
            style={{ color: 'var(--ink-muted)', letterSpacing: '-0.01em' }}
          >
            Summary
          </h2>
          <p
            className="text-[17px] leading-[1.47] m-0"
            style={{ letterSpacing: '-0.015em', color: 'var(--ink-primary)' }}
          >
            {meeting.summary}
          </p>
          <div className="pt-1 flex flex-wrap gap-2">
            {meeting.topics.map((topic) => (
              <span
                key={topic}
                className="px-3 py-1 rounded-full text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-parchment)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {topic}
              </span>
            ))}
          </div>
        </section>

        <section
          className="pt-6 border-t space-y-4"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          <h2
            className="text-[14px] font-semibold m-0"
            style={{ color: 'var(--ink-muted)', letterSpacing: '-0.01em' }}
          >
            Speaker participation
          </h2>
          <div className="space-y-3.5">
            {meeting.speaker_stats.map((stat) => (
              <div key={stat.speaker} className="space-y-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {stat.speaker}
                  </span>
                  <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    {stat.turns} turns · {stat.share_pct}%
                  </span>
                </div>
                <div
                  className="h-1.5 rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.max(4, stat.share_pct)}%`,
                      backgroundColor: 'var(--accent-blue)',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 space-y-8">
      <section className="space-y-3">
        <h2
          className="text-[14px] font-semibold m-0"
          style={{ color: 'var(--ink-muted)', letterSpacing: '-0.01em' }}
        >
          Decisions ({meeting.decisions.length})
        </h2>

        {meeting.decisions.length === 0 ? (
          <p className="text-[14px] m-0" style={{ color: 'var(--ink-muted)' }}>
            No explicit decisions recorded in this transcript.
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-soft)' }}>
            {meeting.decisions.map((dec) => (
              <div
                key={dec.id}
                className="py-3.5 first:pt-1 flex items-start justify-between gap-4"
                style={{ borderColor: 'var(--border-soft)' }}
              >
                <div className="space-y-1">
                  <p
                    className="text-[15px] leading-[1.45] m-0"
                    style={{ letterSpacing: '-0.01em', color: 'var(--ink-primary)' }}
                  >
                    {dec.summary}
                  </p>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Logged by {dec.owner}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onJumpToUtterance(dec.utterance_id)}
                  className="shrink-0 px-2.5 py-1 rounded-full text-[12px] font-mono-tabular font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--accent-blue-soft)',
                    color: 'var(--accent-blue)',
                  }}
                >
                  {dec.timestamp_label}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section
        className="pt-6 border-t space-y-3"
        style={{ borderColor: 'var(--border-soft)' }}
      >
        <h2
          className="text-[14px] font-semibold m-0"
          style={{ color: 'var(--ink-muted)', letterSpacing: '-0.01em' }}
        >
          Action items ({meeting.action_items.length})
        </h2>

        {meeting.action_items.length === 0 ? (
          <p className="text-[14px] m-0" style={{ color: 'var(--ink-muted)' }}>
            No follow-up action items recorded in this transcript.
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-soft)' }}>
            {meeting.action_items.map((item) => {
              const isDone = item.status === 'done';
              return (
                <div
                  key={item.id}
                  className="py-3.5 first:pt-1 flex items-start gap-3"
                  style={{ borderColor: 'var(--border-soft)' }}
                >
                  <button
                    type="button"
                    onClick={() => onToggleActionItem(item)}
                    aria-label={isDone ? 'Mark action item open' : 'Mark action item done'}
                    className="mt-0.5 shrink-0 rounded-full press-scale"
                    style={{
                      color: isDone ? 'var(--accent-blue)' : 'var(--ink-muted)',
                    }}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-[18px] h-[18px]" />
                    ) : (
                      <Circle className="w-[18px] h-[18px]" />
                    )}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <p
                      className={`text-[15px] leading-[1.45] m-0 ${
                        isDone ? 'line-through opacity-55' : ''
                      }`}
                      style={{ letterSpacing: '-0.01em', color: 'var(--ink-primary)' }}
                    >
                      {item.task}
                    </p>
                    <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.owner}
                      {item.due_date ? ` · ${item.due_date}` : ''}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onJumpToUtterance(item.utterance_id)}
                    className="shrink-0 px-2.5 py-1 rounded-full text-[12px] font-mono-tabular font-semibold press-scale"
                    style={{
                      backgroundColor: 'var(--bg-parchment)',
                      color: 'var(--accent-blue)',
                    }}
                  >
                    {item.timestamp_label}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
