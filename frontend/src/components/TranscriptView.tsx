import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { Utterance } from '../types/api';

interface TranscriptViewProps {
  utterances: Utterance[];
  highlightedUtteranceId: string | null;
  selectedSpeaker: string | null;
}

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, i) => {
    const match = /^`([^`]+)`$/.exec(part);
    if (match) {
      return (
        <code
          key={i}
          className="font-mono-tabular text-[13.5px] px-1.5 py-0.5 rounded-[5px]"
          style={{ backgroundColor: 'var(--bg-parchment)' }}
        >
          {match[1]}
        </code>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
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
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div
        className="px-6 py-3 border-b flex items-center justify-between gap-3"
        style={{ borderColor: 'var(--border-soft)' }}
      >
        <div
          className="flex items-center gap-2 h-9 px-3.5 rounded-full border flex-1 max-w-xs"
          style={{
            backgroundColor: 'var(--bg-parchment)',
            borderColor: 'transparent',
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
            placeholder="Find in transcript"
            className="w-full bg-transparent border-0 outline-none text-[13px]"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
        <span className="text-[12px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
          {visibleUtterances.length} / {utterances.length} turns
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {visibleUtterances.length === 0 ? (
          <p className="text-[14px] py-10 text-center" style={{ color: 'var(--ink-muted)' }}>
            No speaker turns match the active filter.
          </p>
        ) : (
          visibleUtterances.map((utt) => {
            const isHighlighted = utt.id === highlightedUtteranceId;
            return (
              <div
                key={utt.id}
                ref={(node) => {
                  rowRefs.current[utt.id] = node;
                }}
                className={`max-w-[66ch] transition-colors ${
                  isHighlighted ? 'utterance-cited px-3.5 py-3 -mx-3.5' : ''
                }`}
              >
                <div className="flex items-baseline gap-2.5 mb-1">
                  <span
                    className="text-[14px] font-semibold"
                    style={{
                      letterSpacing: '-0.014em',
                      color: isHighlighted ? 'var(--accent-blue)' : 'var(--ink-primary)',
                    }}
                  >
                    {utt.speaker}
                  </span>
                  <span
                    className="text-[12px] font-mono-tabular"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {utt.timestamp_label}
                  </span>
                  {isHighlighted && (
                    <span
                      className="text-[11px] font-semibold px-2 py-0.5 rounded-full"
                      style={{
                        backgroundColor: 'var(--accent-blue-soft)',
                        color: 'var(--accent-blue)',
                      }}
                    >
                      Cited source
                    </span>
                  )}
                </div>
                <p
                  className="text-[15.5px] leading-[1.52] m-0"
                  style={{ letterSpacing: '-0.01em', color: 'var(--ink-secondary)' }}
                >
                  {renderInlineCode(utt.text)}
                </p>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
