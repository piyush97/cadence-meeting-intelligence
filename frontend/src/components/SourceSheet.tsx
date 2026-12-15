import { MessageSquarePlus, X } from 'lucide-react';
import { formatDuration } from '../lib/format';
import type { ActionItem, MeetingDetail } from '../types/api';
import { InsightsPanel } from './InsightsPanel';
import { TranscriptView } from './TranscriptView';

export type SheetTab = 'transcript' | 'actions' | 'overview';

interface SourceSheetProps {
  meeting: MeetingDetail | null;
  activeTab: SheetTab;
  onTabChange: (tab: SheetTab) => void;
  highlightedUtteranceId: string | null;
  selectedSpeaker: string | null;
  onJumpToUtterance: (utteranceId: string) => void;
  onToggleActionItem: (item: ActionItem) => void;
  onAskAboutMeeting: (meetingId: string) => void;
  onClose: () => void;
}

export function SourceSheet({
  meeting,
  activeTab,
  onTabChange,
  highlightedUtteranceId,
  selectedSpeaker,
  onJumpToUtterance,
  onToggleActionItem,
  onAskAboutMeeting,
  onClose,
}: SourceSheetProps) {
  if (!meeting) return null;

  const tabs: { id: SheetTab; label: string }[] = [
    { id: 'transcript', label: 'Transcript' },
    {
      id: 'actions',
      label: `Decisions & actions (${meeting.decisions.length + meeting.action_items.length})`,
    },
    { id: 'overview', label: 'Summary' },
  ];

  return (
    <aside
      aria-label="Meeting source reader"
      className="fixed inset-y-0 right-0 z-30 w-full sm:w-[520px] lg:static lg:w-[500px] xl:w-[560px] shrink-0 flex flex-col border-l h-full overflow-hidden"
      style={{
        borderColor: 'var(--border-hairline)',
        backgroundColor: 'var(--bg-canvas)',
      }}
    >
      <div
        className="px-6 pt-5 pb-0 border-b space-y-4"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2
              className="text-[20px] font-semibold leading-[1.2] m-0 font-display-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              {meeting.title}
            </h2>
            <div
              className="flex flex-wrap items-center gap-2 text-[12px] font-mono-tabular"
              style={{ color: 'var(--ink-muted)' }}
            >
              <span>{meeting.meeting_date}</span>
              <span>·</span>
              <span>{formatDuration(meeting.duration_sec)}</span>
              <span>·</span>
              <span>{meeting.speakers.length} speakers</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close source sheet"
            className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 press-scale"
            style={{
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-5">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTabChange(tab.id)}
                  className="pb-3 text-[13px] border-b-2 transition-colors whitespace-nowrap"
                  style={{
                    fontWeight: active ? 600 : 400,
                    borderColor: active ? 'var(--accent-blue)' : 'transparent',
                    color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => onAskAboutMeeting(meeting.id)}
            className="mb-2 inline-flex items-center gap-1 text-[12px] font-semibold shrink-0 press-scale"
            style={{ color: 'var(--accent-blue)' }}
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            Ask about this
          </button>
        </div>
      </div>

      {activeTab === 'transcript' ? (
        <TranscriptView
          utterances={meeting.utterances}
          highlightedUtteranceId={highlightedUtteranceId}
          selectedSpeaker={selectedSpeaker}
        />
      ) : (
        <InsightsPanel
          meeting={meeting}
          mode={activeTab === 'actions' ? 'actions' : 'overview'}
          onJumpToUtterance={onJumpToUtterance}
          onToggleActionItem={onToggleActionItem}
        />
      )}
    </aside>
  );
}
