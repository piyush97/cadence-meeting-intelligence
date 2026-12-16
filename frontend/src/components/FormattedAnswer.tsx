import { Fragment } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { Citation } from '../types/api';

/**
 * Render a grounded answer: headings, bullet lists, blockquotes, GitHub-style
 * tables, inline bold/italic/code, and `[C#]` markers as clickable citation chips.
 * Shared by the main chat panel and the quick-ask launcher.
 */
export function renderFormattedText(
  text: string,
  citations: Citation[],
  onClickCitation: (c: Citation) => void,
  textClassName = 'text-[17px] leading-[1.47]',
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
              className="inline-flex items-center gap-0.5 mx-0.5 px-2 py-0.5 rounded-full text-[12px] font-mono-tabular font-semibold align-baseline whitespace-nowrap press-scale"
              style={{
                backgroundColor: 'var(--accent-blue-soft)',
                color: 'var(--accent-blue)',
              }}
            >
              {key} · {cit.timestamp_label}
              <ArrowUpRight className="w-3 h-3" />
            </button>
          );
        }
      }
      const boldMatch = /^\*\*([^*]+)\*\*$/.exec(part);
      if (boldMatch) {
        return (
          <strong key={idx} className="font-semibold">
            {renderInline(boldMatch[1])}
          </strong>
        );
      }
      const italicMatch = /^\*([^*]+)\*$/.exec(part);
      if (italicMatch) {
        return (
          <em key={idx} className="italic text-[14px]" style={{ color: 'var(--ink-muted)' }}>
            {italicMatch[1]}
          </em>
        );
      }
      const codeMatch = /^`([^`]+)`$/.exec(part);
      if (codeMatch) {
        return (
          <code
            key={idx}
            className="font-mono-tabular text-[14px] px-1.5 py-0.5 rounded-[5px]"
            style={{ backgroundColor: 'var(--bg-parchment)' }}
          >
            {codeMatch[1]}
          </code>
        );
      }
      return <Fragment key={idx}>{part}</Fragment>;
    });
  };

  const isTableRow = (l: string) => /^\|.*\|$/.test(l.trim());
  const isTableSeparator = (l: string) => /^\|?(\s*:?-{3,}:?\s*\|)+\s*(:?-{3,}:?\s*)?\|?$/.test(l.trim());
  const splitCells = (l: string) =>
    l
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  // Group consecutive `| a | b |` lines into GitHub-style tables; models
  // reach for tables when comparing decisions, owners, or meetings.
  const blocks: Array<{ kind: 'line'; line: string; i: number } | { kind: 'table'; rows: string[]; i: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (isTableRow(lines[i])) {
      const rows: string[] = [];
      const start = i;
      while (i < lines.length && isTableRow(lines[i])) rows.push(lines[i++]);
      i--;
      blocks.push({ kind: 'table', rows, i: start });
    } else {
      blocks.push({ kind: 'line', line: lines[i], i });
    }
  }

  const renderTable = (rows: string[], key: number) => {
    const hasHeader = rows.length > 1 && isTableSeparator(rows[1]);
    const header = hasHeader ? splitCells(rows[0]) : null;
    const body = (hasHeader ? rows.slice(2) : rows).filter((r) => !isTableSeparator(r)).map(splitCells);
    return (
      <div key={key} className="overflow-x-auto my-1">
        <table className="w-full border-collapse text-[15px] leading-[1.45]">
          {header && (
            <thead>
              <tr>
                {header.map((cell, ci) => (
                  <th
                    key={ci}
                    scope="col"
                    className="text-left font-semibold px-3 py-2 border-b align-bottom"
                    style={{ borderColor: 'var(--border-soft)' }}
                  >
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((cells, ri) => (
              <tr key={ri}>
                {cells.map((cell, ci) => (
                  <td
                    key={ci}
                    className="px-3 py-2 border-b align-top"
                    style={{ borderColor: 'var(--border-soft)' }}
                  >
                    {renderInline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div
      className={`space-y-2.5 ${textClassName}`}
      style={{ letterSpacing: '-0.015em', color: 'var(--ink-primary)' }}
    >
      {blocks.map((block) => {
        if (block.kind === 'table') return renderTable(block.rows, block.i);
        const { line, i } = block;
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (/^---+$/.test(trimmed)) {
          return (
            <hr
              key={i}
              className="my-3 border-0 border-t"
              style={{ borderColor: 'var(--border-soft)' }}
            />
          );
        }
        const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
          return (
            <h3
              key={i}
              className="text-[17px] font-semibold pt-2 m-0 font-display-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              {renderInline(headingMatch[1])}
            </h3>
          );
        }
        if (trimmed.startsWith('> ')) {
          return (
            <blockquote
              key={i}
              className="m-0 pl-3.5 border-l-2"
              style={{ borderColor: 'var(--accent-blue)', color: 'var(--ink-secondary)' }}
            >
              {renderInline(trimmed.slice(2))}
            </blockquote>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex items-start gap-2.5 pl-1">
              <span
                className="mt-[10px] w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--ink-muted)' }}
              />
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
