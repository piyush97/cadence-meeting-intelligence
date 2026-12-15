import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { Utterance } from '../types/api';
import { speakerColor, speakerInitials } from '../lib/format';

interface TranscriptViewProps {
  utterances: Utterance[];
  highlightedUtteranceId: string | null;
  selectedSpeaker: string | null;
}

export function TranscriptView({
  utterances,
  highlightedUtteranceId,
  selectedSpeaker,
}: TranscriptViewProps) {
  const [query, setQuery] = useState('');
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightedUtteranceId) return;
    const el = rowRefs.current[highlightedUtteranceId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedUtteranceId]);

  const visibleUtterances = useMemo(() => {
    const q = query.trim().toLowerCase();
    return utterances.filter((u) => {
      if (selectedSpeaker && u.speaker !== selectedSpeaker) return false;
      if (q && !u.text.toLowerCase().includes(q) && !u.speaker.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [utterances, selectedSpeaker, query]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div
        className="px-5 py-2.5 border-b flex items-center justify-between gap-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border flex-1 max-w-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <label htmlFor="transcript-find" className="sr-only">
            Search within transcript
          </label>
          <input
            id="transcript-find"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search within transcript..."
            className="w-full bg-transparent border-0 outline-none text-[13px]"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
        <span className="text-xs font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
          {visibleUtterances.length} / {utterances.length} turns
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-1">
        {visibleUtterances.length === 0 ? (
          <p className="text-sm py-8 text-center" style={{ color: 'var(--ink-muted)' }}>
            No speaker turns match the active filter.
          </p>
        ) : (
          visibleUtterances.map((utt) => {
            const isHighlighted = utt.id === highlightedUtteranceId;
            const color = speakerColor(utt.speaker);
            return (
              <div
                key={utt.id}
                ref={(node) => {
                  rowRefs.current[utt.id] = node;
                }}
                className={`group rounded-lg px-3.5 py-2.5 transition-colors max-w-[74ch] ${
                  isHighlighted ? 'utterance-cited' : 'hover:bg-black/[0.02]'
                }`}
                style={{
                  borderLeft: isHighlighted ? undefined : `2px solid ${color}33`,
                }}
              >
                <div className="flex items-center gap-2.5 mb-1">
                  <span
                    className="w-5 h-5 rounded-full text-[10px] font-semibold text-white inline-flex items-center justify-center shrink-0"
                    style={{ backgroundColor: color }}
                  >
                    {speakerInitials(utt.speaker)}
                  </span>
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {utt.speaker}
                  </span>
                  <span
                    className="text-[11.5px] font-mono-tabular px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {utt.timestamp_label}
                  </span>
                  {isHighlighted && (
                    <span
                      className="text-[11px] font-medium px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: 'var(--accent-cobalt)',
                        color: '#ffffff',
                      }}
                    >
                      Cited source
                    </span>
                  )}
                </div>
                <p
                  className="text-[13.5px] leading-relaxed pl-[30px] m-0"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {utt.text}
                </p>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
