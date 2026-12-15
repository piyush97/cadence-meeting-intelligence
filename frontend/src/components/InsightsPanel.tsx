import { CheckCircle2, Circle, ListTodo, Sparkles } from 'lucide-react';
import type { ActionItem, MeetingDetail } from '../types/api';
import { speakerColor } from '../lib/format';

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
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6 max-w-[78ch]">
        <section>
          <h2 className="text-sm font-semibold mb-2 flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-cobalt)' }} />
            Executive summary
          </h2>
          <p
            className="text-[14px] leading-relaxed p-4 rounded-lg border m-0"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-primary)',
            }}
          >
            {meeting.summary}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {meeting.topics.map((topic) => (
              <span
                key={topic}
                className="px-2.5 py-1 rounded-md text-xs font-medium border"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {topic}
              </span>
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-semibold mb-3">Speaker participation</h2>
          <div
            className="rounded-lg border p-4 space-y-3"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
            }}
          >
            {meeting.speaker_stats.map((stat) => {
              const color = speakerColor(stat.speaker);
              return (
                <div key={stat.speaker} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {stat.speaker}
                    </span>
                    <span className="font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
                      {stat.turns} turns · {stat.words} words ({stat.share_pct}%)
                    </span>
                  </div>
                  <div
                    className="h-2 rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(4, stat.share_pct)}%`,
                        backgroundColor: color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--accent-teal)' }} />
            Decisions recorded ({meeting.decisions.length})
          </h2>
        </div>

        {meeting.decisions.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            No explicit decisions detected in this transcript.
          </p>
        ) : (
          <div className="space-y-2">
            {meeting.decisions.map((dec) => (
              <div
                key={dec.id}
                className="p-3.5 rounded-lg border flex items-start justify-between gap-3"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                }}
              >
                <div className="space-y-1">
                  <p className="text-[13.5px] leading-snug m-0" style={{ color: 'var(--ink-primary)' }}>
                    {dec.summary}
                  </p>
                  <div className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    Logged by <span className="font-medium">{dec.owner}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onJumpToUtterance(dec.utterance_id)}
                  className="shrink-0 px-2 py-1 rounded text-xs font-mono-tabular font-medium border hover:opacity-80"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--accent-cobalt)',
                  }}
                >
                  {dec.timestamp_label}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <ListTodo className="w-4 h-4" style={{ color: 'var(--accent-amber)' }} />
            Action items ({meeting.action_items.length})
          </h2>
        </div>

        {meeting.action_items.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            No follow-up action items detected in this transcript.
          </p>
        ) : (
          <div
            className="rounded-lg border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr
                  className="border-b text-xs"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <th className="py-2 px-3 w-8">Done</th>
                  <th className="py-2 px-3">Task</th>
                  <th className="py-2 px-3">Owner</th>
                  <th className="py-2 px-3">Due</th>
                  <th className="py-2 px-3 text-right">Time</th>
                </tr>
              </thead>
              <tbody>
                {meeting.action_items.map((item) => {
                  const isDone = item.status === 'done';
                  return (
                    <tr
                      key={item.id}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <td className="py-2.5 px-3 align-top">
                        <button
                          type="button"
                          onClick={() => onToggleActionItem(item)}
                          aria-label={isDone ? 'Mark action item open' : 'Mark action item done'}
                          className="p-0.5 rounded"
                          style={{
                            color: isDone ? 'var(--accent-teal)' : 'var(--ink-muted)',
                          }}
                        >
                          {isDone ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : (
                            <Circle className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <span
                          className={isDone ? 'line-through opacity-60' : ''}
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.task}
                        </span>
                      </td>
                      <td
                        className="py-2.5 px-3 align-top whitespace-nowrap font-medium text-xs"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.owner}
                      </td>
                      <td
                        className="py-2.5 px-3 align-top whitespace-nowrap text-xs"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {item.due_date || '—'}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right">
                        <button
                          type="button"
                          onClick={() => onJumpToUtterance(item.utterance_id)}
                          className="px-1.5 py-0.5 rounded text-xs font-mono-tabular hover:underline"
                          style={{ color: 'var(--accent-cobalt)' }}
                        >
                          {item.timestamp_label}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
