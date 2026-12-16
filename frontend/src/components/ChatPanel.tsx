import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { ArrowUp, ChevronDown, RotateCcw, Square } from 'lucide-react';
import { renderFormattedText } from './FormattedAnswer';
import type { ChatMessage, Citation, MeetingSummary, QueryTrace } from '../types/api';

interface ChatPanelProps {
  messages: ChatMessage[];
  isLoading: boolean;
  meetings?: MeetingSummary[];
  allSpeakers?: string[];
  scopeMeetingId?: string | null;
  onScopeMeetingChange?: (meetingId: string | null) => void;
  selectedSpeaker: string | null;
  onSelectSpeaker?: (speaker: string | null) => void;
  onSendMessage: (query: string) => Promise<void>;
  onStopStreaming?: () => void;
  onResetConversation: () => void;
  onClickCitation: (citation: Citation) => void;
  onInspectTrace: (trace: QueryTrace) => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

const STARTER_PROMPTS = [
  'What caused the Stripe webhook timeout in the checkout postmortem?',
  'Compare how mobile_sso_v1 was handled between Mobile Launch and Enterprise Security Sync.',
  'What database and Redis decisions did the team lock in Q4 Architecture Review?',
  'Which action items were assigned to Devon Park across meetings?',
];

export function ChatPanel({
  messages,
  isLoading,
  meetings = [],
  allSpeakers = [],
  scopeMeetingId = null,
  onScopeMeetingChange,
  selectedSpeaker,
  onSelectSpeaker,
  onSendMessage,
  onStopStreaming,
  onResetConversation,
  onClickCitation,
  onInspectTrace,
  inputRef,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const resolvedInputRef = inputRef ?? internalTextareaRef;

  const corpusStats = useMemo(() => {
    const decisions = meetings.reduce((sum, m) => sum + m.decision_count, 0);
    const openActions = meetings.reduce((sum, m) => sum + m.open_action_count, 0);
    return { count: meetings.length, decisions, openActions };
  }, [meetings]);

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

  const activeScopeMeeting = meetings.find((m) => m.id === scopeMeetingId) || null;
  const lastMsg = messages[messages.length - 1];
  const waitingForFirstToken =
    isLoading && (!lastMsg || lastMsg.role !== 'assistant' || !lastMsg.content);

  return (
    <section
      aria-label="Conversation workspace"
      className="flex-1 min-w-0 flex flex-col h-full overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 sm:px-8">
        {messages.length === 0 ? (
          <div className="min-h-full max-w-[700px] mx-auto flex flex-col justify-center py-12">
            <h1
              className="text-[34px] sm:text-[40px] font-semibold leading-[1.1] m-0 font-display-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              Ask your meetings anything.
            </h1>
            <p
              className="mt-3 text-[17px] leading-[1.47] m-0"
              style={{ letterSpacing: '-0.015em', color: 'var(--ink-muted)' }}
            >
              {corpusStats.count > 0
                ? `${corpusStats.count} meetings indexed · ${corpusStats.decisions} decisions · ${corpusStats.openActions} open action items`
                : 'Upload a transcript or audio file to begin querying across meetings.'}
            </p>

            <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void submitQuery(prompt)}
                  className="text-left px-4 py-3.5 rounded-[14px] text-[14px] leading-[1.43] press-scale"
                  style={{
                    backgroundColor: 'var(--bg-parchment)',
                    color: 'var(--ink-primary)',
                    letterSpacing: '-0.014em',
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="max-w-[740px] mx-auto py-8 space-y-8">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div
                      className="max-w-[82%] px-5 py-3 rounded-[20px] text-[17px] leading-[1.45]"
                      style={{
                        backgroundColor: 'var(--bg-parchment)',
                        color: 'var(--ink-primary)',
                        letterSpacing: '-0.015em',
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
              const isStreaming = Boolean(msg.streaming);
              const isStopped = Boolean(msg.stopped);

              if (isStreaming && !msg.content && msg.citations.length === 0) {
                return null;
              }

              return (
                <article key={msg.id} className="max-w-[70ch] space-y-3">
                  {msg.content && (
                    <div>
                      {renderFormattedText(msg.content, msg.citations, onClickCitation)}
                      {isStreaming && (
                        <span
                          aria-hidden="true"
                          className="inline-block w-1.5 h-4 align-middle mt-1 rounded-full animate-pulse"
                          style={{ backgroundColor: 'var(--accent-blue)' }}
                        />
                      )}
                    </div>
                  )}

                  {(msg.citations.length > 0 || trace || isStreaming || isStopped) && (
                    <div
                      className="pt-2.5 border-t flex flex-wrap items-center justify-between gap-3 text-[12px]"
                      style={{ borderColor: 'var(--border-soft)', color: 'var(--ink-muted)' }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {isStreaming ? (
                          <span className="font-semibold" style={{ color: 'var(--accent-blue)' }}>
                            Streaming · {msg.citations.length} candidate source
                            {msg.citations.length === 1 ? '' : 's'}
                          </span>
                        ) : isStopped ? (
                          <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            Stopped before completion
                          </span>
                        ) : blocked ? (
                          <span className="font-semibold" style={{ color: 'var(--accent-danger)' }}>
                            Blocked by guardrail
                          </span>
                        ) : abstained ? (
                          <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            Abstained — insufficient transcript evidence
                          </span>
                        ) : (
                          <span>
                            Grounded · {msg.citations.length} source
                            {msg.citations.length === 1 ? '' : 's'}
                          </span>
                        )}

                        {trace && (
                          <span className="font-mono-tabular">
                            · {trace.latencies.total_ms.toFixed(0)} ms
                          </span>
                        )}

                        {msg.citations.map((cit) => (
                          <button
                            key={cit.citation_key}
                            type="button"
                            onClick={() => onClickCitation(cit)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono-tabular press-scale"
                            style={{
                              backgroundColor: 'var(--bg-parchment)',
                              color: 'var(--accent-blue)',
                            }}
                          >
                            <span>{cit.citation_key}</span>
                            <span>{cit.timestamp_label}</span>
                          </button>
                        ))}
                      </div>

                      {trace && (
                        <button
                          type="button"
                          onClick={() => onInspectTrace(trace)}
                          className="font-semibold hover:underline press-scale"
                          style={{ color: 'var(--accent-blue)' }}
                        >
                          Inspect trace
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}

            {waitingForFirstToken && (
              <div className="max-w-[60ch] space-y-2.5 py-2" aria-label="Searching transcripts">
                <div className="skeleton-line h-4 w-[82%]" />
                <div className="skeleton-line h-4 w-[94%]" />
                <div className="skeleton-line h-4 w-[58%]" />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Frosted floating bottom Ask bar */}
      <div
        className="shrink-0 px-4 sm:px-8 pb-5 pt-3 border-t frosted-canvas"
        style={{ borderColor: 'var(--border-soft)' }}
      >
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuery(draft);
          }}
          className="max-w-[740px] mx-auto space-y-2"
        >
          <div
            className="rounded-[26px] border px-4 py-2.5 flex items-end gap-2.5 transition-colors"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-canvas)',
            }}
          >
            <label htmlFor="chat-query-input" className="sr-only">
              Ask a question about meeting transcripts
            </label>
            <textarea
              ref={resolvedInputRef}
              id="chat-query-input"
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                activeScopeMeeting
                  ? `Ask about “${activeScopeMeeting.title}”…`
                  : 'Ask across all meetings…'
              }
              className="flex-1 resize-none bg-transparent border-0 outline-none text-[16px] leading-[1.4] py-1.5 max-h-36"
              style={{ color: 'var(--ink-primary)' }}
            />
            {isLoading && onStopStreaming ? (
              <button
                type="button"
                onClick={onStopStreaming}
                aria-label="Stop generating"
                title="Stop generating"
                className="w-9 h-9 rounded-full border flex items-center justify-center shrink-0 press-scale"
                style={{
                  backgroundColor: 'var(--bg-parchment)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!draft.trim() || isLoading}
                aria-label="Ask"
                className="w-9 h-9 rounded-full text-white flex items-center justify-center shrink-0 press-scale disabled:opacity-30"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                <ArrowUp className="w-4 h-4 stroke-[2.25]" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              {onScopeMeetingChange && meetings.length > 0 && (
                <div className="relative inline-flex items-center">
                  <label htmlFor="scope-meeting-select" className="sr-only">
                    Meeting scope
                  </label>
                  <select
                    id="scope-meeting-select"
                    value={scopeMeetingId || ''}
                    onChange={(e) => onScopeMeetingChange(e.target.value || null)}
                    className="appearance-none max-w-[185px] truncate pl-3 pr-7 py-1 rounded-full text-[12px] font-semibold cursor-pointer border-0 outline-none"
                    style={{
                      backgroundColor: scopeMeetingId
                        ? 'var(--accent-blue-soft)'
                        : 'var(--bg-parchment)',
                      color: scopeMeetingId ? 'var(--accent-blue)' : 'var(--ink-secondary)',
                    }}
                  >
                    <option value="">All meetings</option>
                    {meetings.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="w-3.5 h-3.5 pointer-events-none absolute right-2"
                    style={{
                      color: scopeMeetingId ? 'var(--accent-blue)' : 'var(--ink-muted)',
                    }}
                  />
                </div>
              )}

              {onSelectSpeaker && allSpeakers.length > 0 && (
                <div className="relative inline-flex items-center">
                  <label htmlFor="scope-speaker-select" className="sr-only">
                    Speaker filter
                  </label>
                  <select
                    id="scope-speaker-select"
                    value={selectedSpeaker || ''}
                    onChange={(e) => onSelectSpeaker(e.target.value || null)}
                    className="appearance-none pl-3 pr-7 py-1 rounded-full text-[12px] font-semibold cursor-pointer border-0 outline-none"
                    style={{
                      backgroundColor: selectedSpeaker
                        ? 'var(--accent-blue-soft)'
                        : 'var(--bg-parchment)',
                      color: selectedSpeaker ? 'var(--accent-blue)' : 'var(--ink-secondary)',
                    }}
                  >
                    <option value="">All speakers</option>
                    {allSpeakers.map((sp) => (
                      <option key={sp} value={sp}>
                        {sp}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="w-3.5 h-3.5 pointer-events-none absolute right-2"
                    style={{
                      color: selectedSpeaker ? 'var(--accent-blue)' : 'var(--ink-muted)',
                    }}
                  />
                </div>
              )}

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={onResetConversation}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full press-scale"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>

            <span className="hidden sm:inline" style={{ color: 'var(--ink-muted)' }}>
              Enter to send · / to focus
            </span>
          </div>
        </form>
      </div>
    </section>
  );
}
