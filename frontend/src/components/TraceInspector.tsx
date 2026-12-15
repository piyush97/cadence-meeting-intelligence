import { Activity, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { QueryTrace } from '../types/api';

interface TraceInspectorProps {
  open: boolean;
  trace: QueryTrace | null;
  recentTraces: QueryTrace[];
  onSelectTrace: (trace: QueryTrace) => void;
  onClose: () => void;
}

export function TraceInspector({
  open,
  trace,
  recentTraces,
  onSelectTrace,
  onClose,
}: TraceInspectorProps) {
  if (!open) return null;

  const totalMs = Math.max(0.01, trace?.latencies.total_ms ?? 1);
  const stages = trace
    ? [
        { label: 'Input guardrail', ms: trace.latencies.guardrail_in_ms, opacity: 0.45 },
        { label: 'Query embedding', ms: trace.latencies.embed_ms, opacity: 0.65 },
        { label: 'Hybrid BM25 + Vector RRF', ms: trace.latencies.retrieval_ms, opacity: 1.0 },
        { label: 'LLM synthesis', ms: trace.latencies.llm_ms, opacity: 0.8 },
        { label: 'Citation verification', ms: trace.latencies.guardrail_out_ms, opacity: 0.5 },
      ]
    : [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[4px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        aria-label="RAG observability trace inspector"
        className="relative z-50 w-full max-w-[540px] h-full flex flex-col border-l overflow-hidden"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-canvas)',
        }}
      >
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
            <h2 className="text-[16px] font-semibold m-0 font-display-tight">
              RAG trace inspector
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trace inspector"
            className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
            style={{
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {recentTraces.length > 1 && (
            <div className="space-y-1.5">
              <label
                htmlFor="trace-history-select"
                className="block text-[12px] font-semibold"
                style={{ color: 'var(--ink-muted)' }}
              >
                Recent queries
              </label>
              <select
                id="trace-history-select"
                value={trace?.trace_id || ''}
                onChange={(e) => {
                  const found = recentTraces.find((t) => t.trace_id === e.target.value);
                  if (found) onSelectTrace(found);
                }}
                className="w-full px-3.5 py-2.5 rounded-[11px] border text-[13px] outline-none"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-parchment)',
                  color: 'var(--ink-primary)',
                }}
              >
                {recentTraces.map((t) => (
                  <option key={t.trace_id} value={t.trace_id}>
                    {t.trace_id} · {t.latencies.total_ms.toFixed(1)} ms · {t.query.slice(0, 56)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!trace ? (
            <div
              className="p-8 rounded-[18px] text-center text-[14px]"
              style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-muted)' }}
            >
              Ask a question to inspect retrieval scores, stage latencies, token budget, and guardrails.
            </div>
          ) : (
            <>
              <div
                className="p-4 rounded-[18px] space-y-2"
                style={{ backgroundColor: 'var(--bg-parchment)' }}
              >
                <div className="flex items-center justify-between text-[12px] font-mono-tabular">
                  <span className="font-semibold" style={{ color: 'var(--accent-blue)' }}>
                    {trace.trace_id}
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>
                    {trace.provider} / {trace.model}
                  </span>
                </div>
                <div
                  className="text-[15px] leading-[1.4]"
                  style={{ color: 'var(--ink-primary)', letterSpacing: '-0.01em' }}
                >
                  “{trace.query}”
                </div>
                {trace.effective_query !== trace.query && (
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Condensed query: {trace.effective_query}
                  </div>
                )}
              </div>

              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                    Stage latency breakdown
                  </h3>
                  <span className="text-[13px] font-mono-tabular font-semibold">
                    {trace.latencies.total_ms.toFixed(2)} ms total
                  </span>
                </div>
                <div
                  className="p-4 rounded-[18px] space-y-3"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  {stages.map((st) => {
                    const pct = Math.min(100, Math.max(4, (st.ms / totalMs) * 100));
                    return (
                      <div key={st.label} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[13px]">
                          <span style={{ color: 'var(--ink-primary)' }}>{st.label}</span>
                          <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                            {st.ms.toFixed(2)} ms
                          </span>
                        </div>
                        <div
                          className="h-1.5 rounded-full overflow-hidden"
                          style={{ backgroundColor: 'var(--bg-canvas)' }}
                        >
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${pct}%`,
                              backgroundColor: 'var(--accent-blue)',
                              opacity: st.opacity,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="grid grid-cols-2 gap-3">
                <div
                  className="p-4 rounded-[18px] space-y-1.5"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Guardrails
                  </div>
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                    {trace.guardrails.input_passed ? (
                      <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
                    ) : (
                      <ShieldAlert className="w-4 h-4" style={{ color: 'var(--accent-danger)' }} />
                    )}
                    <span>
                      {trace.guardrails.input_passed ? 'Input clean' : 'Injection blocked'}
                    </span>
                  </div>
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    Invalid citations removed: {trace.guardrails.invalid_citations_removed}
                  </div>
                  {trace.guardrails.flags.length > 0 && (
                    <div className="text-[11px] font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
                      Flags: {trace.guardrails.flags.join(', ')}
                    </div>
                  )}
                </div>

                <div
                  className="p-4 rounded-[18px] space-y-1.5"
                  style={{ backgroundColor: 'var(--bg-parchment)' }}
                >
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Context &amp; tokens
                  </div>
                  <div className="text-[13px] font-mono-tabular font-semibold">
                    {trace.token_usage.context_tokens} / {trace.token_usage.context_budget} tok
                  </div>
                  <div className="text-[12px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    Prompt {trace.token_usage.prompt_tokens} · Out {trace.token_usage.completion_tokens}
                  </div>
                  <div className="text-[12px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    Est. ${trace.token_usage.estimated_cost_usd.toFixed(6)}
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <h3 className="text-[13px] font-semibold m-0" style={{ color: 'var(--ink-muted)' }}>
                  Retrieved chunks &amp; RRF fusion ({trace.retrieved_chunks.length})
                </h3>
                {trace.retrieved_chunks.length === 0 ? (
                  <p className="text-[13px]" style={{ color: 'var(--ink-muted)' }}>
                    No chunks retrieved for this query.
                  </p>
                ) : (
                  <div className="divide-y" style={{ borderColor: 'var(--border-soft)' }}>
                    {trace.retrieved_chunks.map((ch) => (
                      <div
                        key={ch.chunk_id}
                        className="py-3.5 first:pt-1 space-y-1.5"
                        style={{ borderColor: 'var(--border-soft)' }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[13px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="px-2 py-0.5 rounded-full font-mono-tabular text-[11px] font-semibold"
                              style={{
                                backgroundColor: 'var(--accent-blue-soft)',
                                color: 'var(--accent-blue)',
                              }}
                            >
                              {ch.citation_key}
                            </span>
                            <span className="font-semibold truncate">{ch.meeting_title}</span>
                          </div>
                          <span className="font-mono-tabular text-[12px] shrink-0" style={{ color: 'var(--ink-muted)' }}>
                            {ch.start_ts}–{ch.end_ts}
                          </span>
                        </div>

                        <div
                          className="flex flex-wrap gap-3 text-[12px] font-mono-tabular"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <span>RRF {ch.rrf_score.toFixed(4)}</span>
                          <span>
                            BM25 {ch.bm25_rank ? `#${ch.bm25_rank} (${ch.bm25_score?.toFixed(2)})` : '—'}
                          </span>
                          <span>
                            Vec {ch.vector_rank ? `#${ch.vector_rank} (${ch.vector_score?.toFixed(3)})` : '—'}
                          </span>
                        </div>

                        <p
                          className="text-[13px] leading-[1.45] m-0 line-clamp-2"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {ch.excerpt}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
