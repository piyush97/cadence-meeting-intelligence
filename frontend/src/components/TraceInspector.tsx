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
        { label: 'Input guardrail', ms: trace.latencies.guardrail_in_ms, color: '#0F766E' },
        { label: 'Query embedding', ms: trace.latencies.embed_ms, color: '#0369A1' },
        { label: 'Hybrid BM25 + Vector RRF', ms: trace.latencies.retrieval_ms, color: '#1D4ED8' },
        { label: 'LLM synthesis', ms: trace.latencies.llm_ms, color: '#6D28D9' },
        { label: 'Citation verification', ms: trace.latencies.guardrail_out_ms, color: '#B45309' },
      ]
    : [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="fixed inset-0 bg-slate-950/35 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        aria-label="RAG observability trace inspector"
        className="relative z-50 w-full max-w-[560px] h-full flex flex-col border-l shadow-2xl overflow-hidden"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4" style={{ color: 'var(--accent-cobalt)' }} />
            <h2 className="text-sm font-semibold m-0">RAG trace &amp; observability inspector</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trace inspector"
            className="p-1.5 rounded-lg border hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {recentTraces.length > 1 && (
            <div>
              <label
                htmlFor="trace-history-select"
                className="block text-xs font-semibold mb-1.5"
                style={{ color: 'var(--ink-secondary)' }}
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
                className="w-full px-3 py-2 rounded-lg border text-xs"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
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
              className="p-6 rounded-xl border border-dashed text-center text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
            >
              Ask a question in the chat panel to inspect retrieval scores, latency breakdown, token budget, and guardrails.
            </div>
          ) : (
            <>
              <div
                className="p-3.5 rounded-xl border space-y-2"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                }}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono-tabular font-semibold" style={{ color: 'var(--accent-cobalt)' }}>
                    {trace.trace_id}
                  </span>
                  <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    {trace.provider} / {trace.model}
                  </span>
                </div>
                <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  “{trace.query}”
                </div>
                {trace.effective_query !== trace.query && (
                  <div className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    <span className="font-semibold">Condensed query:</span> {trace.effective_query}
                  </div>
                )}
              </div>

              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold m-0" style={{ color: 'var(--ink-secondary)' }}>
                    Stage latency breakdown
                  </h3>
                  <span className="text-xs font-mono-tabular font-semibold">
                    Total {trace.latencies.total_ms.toFixed(2)} ms
                  </span>
                </div>
                <div
                  className="p-3.5 rounded-xl border space-y-2.5"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  {stages.map((st) => {
                    const pct = Math.min(100, Math.max(3, (st.ms / totalMs) * 100));
                    return (
                      <div key={st.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span style={{ color: 'var(--ink-primary)' }}>{st.label}</span>
                          <span className="font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
                            {st.ms.toFixed(2)} ms
                          </span>
                        </div>
                        <div
                          className="h-1.5 rounded-full overflow-hidden"
                          style={{ backgroundColor: 'var(--bg-subtle)' }}
                        >
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${pct}%`, backgroundColor: st.color }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="grid grid-cols-2 gap-3">
                <div
                  className="p-3.5 rounded-xl border space-y-1.5"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                    Guardrails
                  </div>
                  <div className="flex items-center gap-1.5 text-xs font-medium">
                    {trace.guardrails.input_passed ? (
                      <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-teal)' }} />
                    ) : (
                      <ShieldAlert className="w-4 h-4" style={{ color: 'var(--accent-rose)' }} />
                    )}
                    <span>
                      {trace.guardrails.input_passed ? 'Input clean' : 'Injection blocked'}
                    </span>
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    Invalid citations stripped: {trace.guardrails.invalid_citations_removed}
                  </div>
                  {trace.guardrails.flags.length > 0 && (
                    <div className="text-[11px] font-mono-tabular" style={{ color: 'var(--accent-amber)' }}>
                      Flags: {trace.guardrails.flags.join(', ')}
                    </div>
                  )}
                </div>

                <div
                  className="p-3.5 rounded-xl border space-y-1.5"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                    Context &amp; tokens
                  </div>
                  <div className="text-xs font-mono-tabular">
                    Context: {trace.token_usage.context_tokens} / {trace.token_usage.context_budget} tok
                  </div>
                  <div className="text-[11.5px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    Prompt {trace.token_usage.prompt_tokens} · Output {trace.token_usage.completion_tokens}
                  </div>
                  <div className="text-[11.5px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                    Est. cost: ${trace.token_usage.estimated_cost_usd.toFixed(6)}
                  </div>
                </div>
              </section>

              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold m-0" style={{ color: 'var(--ink-secondary)' }}>
                  Retrieved chunks &amp; RRF fusion ({trace.retrieved_chunks.length})
                </h3>
                {trace.retrieved_chunks.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    No chunks retrieved for this query.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {trace.retrieved_chunks.map((ch) => (
                      <div
                        key={ch.chunk_id}
                        className="p-3 rounded-xl border space-y-1.5"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-canvas)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="px-1.5 py-0.5 rounded font-mono-tabular font-semibold"
                              style={{
                                backgroundColor: 'var(--accent-cobalt-soft)',
                                color: 'var(--accent-cobalt)',
                              }}
                            >
                              {ch.citation_key}
                            </span>
                            <span className="font-semibold truncate">{ch.meeting_title}</span>
                          </div>
                          <span className="font-mono-tabular shrink-0" style={{ color: 'var(--ink-muted)' }}>
                            {ch.start_ts}–{ch.end_ts}
                          </span>
                        </div>

                        <div
                          className="flex flex-wrap gap-3 text-[11px] font-mono-tabular"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <span>RRF: {ch.rrf_score.toFixed(4)}</span>
                          <span>
                            BM25: {ch.bm25_rank ? `#${ch.bm25_rank} (${ch.bm25_score?.toFixed(2)})` : '—'}
                          </span>
                          <span>
                            Vec: {ch.vector_rank ? `#${ch.vector_rank} (${ch.vector_score?.toFixed(3)})` : '—'}
                          </span>
                        </div>

                        <p
                          className="text-xs leading-relaxed m-0 line-clamp-2"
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
