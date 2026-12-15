import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { ChatMessage, Citation, MeetingSummary, QueryTrace } from '../types/api';

interface ChatPanelProps {
  messages: ChatMessage[];
  isLoading: boolean;
  scopeMode: 'all' | 'current';
  onScopeChange: (mode: 'all' | 'current') => void;
  selectedMeeting: MeetingSummary | null;
  selectedSpeaker: string | null;
  onClearSpeaker: () => void;
  onSendMessage: (query: string) => Promise<void>;
  onResetConversation: () => void;
  onClickCitation: (citation: Citation) => void;
  onInspectTrace: (trace: QueryTrace) => void;
}

const STARTER_PROMPTS = [
  'What caused the Stripe webhook timeout in the checkout postmortem?',
  'Compare how mobile_sso_v1 was handled between Mobile Launch and Enterprise Security Sync.',
  'What database and Redis decisions did the team lock in Q4 Architecture Review?',
  'Which action items were assigned to Devon Park across meetings?',
];

function renderFormattedText(
  text: string,
  citations: Citation[],
  onClickCitation: (c: Citation) => void,
) {
  const citeMap = new Map(citations.map((c) => [c.citation_key, c]));
  const lines = text.split('\n');

  const renderInline = (line: string) => {
    const parts = line.split(/(\[C\d+\]|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
    return parts.map((part, idx) => {
      const citeMatch = /^\[(C\d+)\]$/.exec(part);
      if (citeMatch) {
        const key = citeMatch[1];
        const cit = citeMap.get(key);
        if (cit) {
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onClickCitation(cit)}
              title={`${cit.meeting_title} · ${cit.speaker} (${cit.timestamp_label})`}
              className="inline-flex items-center gap-0.5 mx-0.5 px-1.5 py-0.5 rounded text-[11px] font-mono-tabular font-semibold align-baseline border transition-colors hover:opacity-85"
              style={{
                backgroundColor: 'var(--accent-cobalt-soft)',
                borderColor: 'var(--accent-cobalt)',
                color: 'var(--accent-cobalt)',
              }}
            >
              {key} · {cit.timestamp_label}
              <ArrowUpRight className="w-2.5 h-2.5" />
            </button>
          );
        }
      }
      const boldMatch = /^\*\*([^*]+)\*\*$/.exec(part);
      if (boldMatch) {
        return (
          <strong key={idx} className="font-semibold">
            {boldMatch[1]}
          </strong>
        );
      }
      const italicMatch = /^\*([^*]+)\*$/.exec(part);
      if (italicMatch) {
        return (
          <em key={idx} className="italic text-xs opacity-80">
            {italicMatch[1]}
          </em>
        );
      }
      const codeMatch = /^`([^`]+)`$/.exec(part);
      if (codeMatch) {
        return (
          <code
            key={idx}
            className="font-mono-tabular text-[12px] px-1 py-0.5 rounded"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            {codeMatch[1]}
          </code>
        );
      }
      return <Fragment key={idx}>{part}</Fragment>;
    });
  };

  return (
    <div className="space-y-1.5 text-[13.5px] leading-relaxed">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (/^---+$/.test(trimmed)) {
          return (
            <hr
              key={i}
              className="my-2 border-0 border-t"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          );
        }
        const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
          return (
            <div
              key={i}
              className="text-[13px] font-semibold pt-1.5"
              style={{ color: 'var(--ink-primary)' }}
            >
              {renderInline(headingMatch[1])}
            </div>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 bg-current opacity-50" />
              <div className="flex-1">{renderInline(trimmed.slice(2))}</div>
            </div>
          );
        }
        return (
          <p key={i} className="m-0">
            {renderInline(line)}
          </p>
        );
      })}
    </div>
  );
}

export function ChatPanel({
  messages,
  isLoading,
  scopeMode,
  onScopeChange,
  selectedMeeting,
  selectedSpeaker,
  onClearSpeaker,
  onSendMessage,
  onResetConversation,
  onClickCitation,
  onInspectTrace,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const submitQuery = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || isLoading) return;
    setDraft('');
    await onSendMessage(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      formRef.current?.requestSubmit();
    }
  };

  return (
    <section
      aria-label="Meeting intelligence assistant"
      className="w-[420px] shrink-0 flex flex-col border-l h-full overflow-hidden"
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      <div
        className="px-4 py-3 border-b space-y-2.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-cobalt)' }} />
            <h2 className="text-[13.5px] font-semibold m-0">Ask across transcripts</h2>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onResetConversation}
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border hover:opacity-80"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              <RotateCcw className="w-3 h-3" />
              New chat
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className="inline-flex p-0.5 rounded-lg border text-xs"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
            }}
          >
            <button
              type="button"
              onClick={() => onScopeChange('all')}
              className="px-2.5 py-1 rounded-md font-medium transition-colors"
              style={{
                backgroundColor: scopeMode === 'all' ? 'var(--bg-surface)' : 'transparent',
                color: scopeMode === 'all' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              All meetings
            </button>
            <button
              type="button"
              disabled={!selectedMeeting}
              onClick={() => onScopeChange('current')}
              className="px-2.5 py-1 rounded-md font-medium transition-colors disabled:opacity-40"
              style={{
                backgroundColor: scopeMode === 'current' ? 'var(--bg-surface)' : 'transparent',
                color: scopeMode === 'current' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              Current meeting
            </button>
          </div>

          {selectedSpeaker && (
            <button
              type="button"
              onClick={onClearSpeaker}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium border"
              style={{
                borderColor: 'var(--accent-cobalt)',
                backgroundColor: 'var(--accent-cobalt-soft)',
                color: 'var(--accent-cobalt)',
              }}
            >
              Speaker: {selectedSpeaker} ×
            </button>
          )}
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-4 py-2">
            <p className="text-[13px] leading-relaxed m-0" style={{ color: 'var(--ink-secondary)' }}>
              Ask about decisions, action items, root causes, or speaker commitments. Click any{' '}
              <span className="font-mono-tabular font-semibold">[C#]</span> citation to jump to the exact transcript turn.
            </p>
            <div className="space-y-2">
              <div className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Suggested queries
              </div>
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void submitQuery(prompt)}
                  className="w-full text-left px-3 py-2.5 rounded-lg border text-[12.5px] leading-snug transition-colors hover:border-blue-500/50"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div
                    className="max-w-[88%] px-3.5 py-2.5 rounded-xl text-[13.5px] leading-relaxed"
                    style={{
                      backgroundColor: 'var(--accent-cobalt)',
                      color: '#ffffff',
                    }}
                  >
                    {msg.content}
                  </div>
                </div>
              );
            }

            const trace = msg.trace;
            const blocked = trace && !trace.guardrails.input_passed;
            const abstained = trace?.abstained;

            return (
              <div
                key={msg.id}
                className="rounded-xl border p-3.5 space-y-2.5"
                style={{
                  borderColor: blocked
                    ? 'var(--accent-rose)'
                    : abstained
                      ? 'var(--accent-amber)'
                      : 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                }}
              >
                {renderFormattedText(msg.content, msg.citations, onClickCitation)}

                {msg.citations.length > 0 && (
                  <div
                    className="pt-2 border-t flex flex-wrap gap-1.5"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {msg.citations.map((cit) => (
                      <button
                        key={cit.citation_key}
                        type="button"
                        onClick={() => onClickCitation(cit)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border hover:opacity-85"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <span
                          className="font-mono-tabular font-semibold"
                          style={{ color: 'var(--accent-cobalt)' }}
                        >
                          {cit.citation_key}
                        </span>
                        <span className="truncate max-w-[140px]">{cit.meeting_title}</span>
                        <span className="font-mono-tabular">{cit.timestamp_label}</span>
                      </button>
                    ))}
                  </div>
                )}

                {trace && (
                  <div
                    className="pt-2 border-t flex items-center justify-between gap-2 text-[11px]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center gap-2">
                      {blocked ? (
                        <span
                          className="inline-flex items-center gap-1 font-medium"
                          style={{ color: 'var(--accent-rose)' }}
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Blocked by guardrail
                        </span>
                      ) : abstained ? (
                        <span
                          className="inline-flex items-center gap-1 font-medium"
                          style={{ color: 'var(--accent-amber)' }}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Abstained (insufficient evidence)
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 font-medium"
                          style={{ color: 'var(--accent-teal)' }}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Grounded · {msg.citations.length} source{msg.citations.length === 1 ? '' : 's'}
                        </span>
                      )}
                      <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                        {trace.latencies.total_ms.toFixed(0)} ms
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onInspectTrace(trace)}
                      className="inline-flex items-center gap-1 font-medium hover:underline"
                      style={{ color: 'var(--accent-cobalt)' }}
                    >
                      <Activity className="w-3 h-3" />
                      Inspect trace
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}

        {isLoading && (
          <div
            className="rounded-xl border p-3.5 text-[13px]"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            Searching transcripts with BM25 + vector RRF…
          </div>
        )}
      </div>

      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuery(draft);
        }}
        className="p-3 border-t space-y-2"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <label htmlFor="chat-query-input" className="sr-only">
          Ask a question about meeting transcripts
        </label>
        <div
          className="rounded-xl border p-2 flex items-end gap-2"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-canvas)',
          }}
        >
          <textarea
            id="chat-query-input"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              scopeMode === 'current' && selectedMeeting
                ? `Ask about "${selectedMeeting.title}"…`
                : 'Ask across all meeting transcripts…'
            }
            className="flex-1 resize-none bg-transparent border-0 outline-none text-[13.5px] leading-snug p-1"
            style={{ color: 'var(--ink-primary)' }}
          />
          <button
            type="submit"
            disabled={!draft.trim() || isLoading}
            aria-label="Send message"
            className="p-2 rounded-lg text-white transition-opacity disabled:opacity-40 shrink-0"
            style={{ backgroundColor: 'var(--accent-cobalt)' }}
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          <span>Enter to send · Shift+Enter for newline</span>
          <span>
            {scopeMode === 'current' && selectedMeeting
              ? `Scope: ${selectedMeeting.title.slice(0, 26)}`
              : 'Scope: All meetings'}
          </span>
        </div>
      </form>
    </section>
  );
}
