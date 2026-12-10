'use client';

import { useEffect, useRef, useState } from 'react';
import { api, type Citation, type Passage } from '@/lib/api';

const words = (text: string) => text.toLowerCase().replace(/\(blank\)/g, ' ').match(/[\p{L}\p{N}]+/gu) ?? [];

/** Where the quote sits in the text, ignoring spacing, punctuation and case. */
function findQuote(text: string, quote: string): [number, number] | null {
  const parts = words(quote);
  if (!parts.length) return null;
  const match = new RegExp(parts.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'iu').exec(text);
  return match && [match.index, match.index + match[0].length];
}

function Text({ text, quote }: { text: string; quote: string }) {
  const range = findQuote(text, quote);
  if (!range) return <p className="whitespace-pre-wrap">{text}</p>;
  return (
    <p className="whitespace-pre-wrap">
      {text.slice(0, range[0])}<mark className="bg-mark">{text.slice(...range)}</mark>{text.slice(range[1])}
    </p>
  );
}

const isRow = (line: string) => line.startsWith('| ') && line.endsWith(' |');
const cells = (line: string) => line.slice(2, -2).split(' | ');

function Table({ lines, quote }: { lines: string[]; quote: string }) {
  const wanted = ` ${words(quote).join(' ')} `;
  const isQuoted = (line: string) => {
    const own = ` ${words(line).join(' ')} `;
    return own.trim() !== '' && (wanted.includes(own) || own.includes(wanted));
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <tbody>
          {lines.map((line, i) => (
            <tr key={i} className={isQuoted(line) ? 'bg-mark' : i === 0 ? 'font-medium' : ''}>
              {cells(line).map((cell, c) => (
                <td key={c} className="border border-line px-2 py-1 align-top">{cell === '(blank)' ? '' : cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Document text is only ever rendered as text, never as HTML or Markdown. */
function PassageText({ content, quote }: { content: string; quote: string }) {
  const groups: { table: boolean; lines: string[] }[] = [];
  for (const line of content.split('\n')) {
    const last = groups.at(-1);
    if (last?.table === isRow(line)) last.lines.push(line);
    else groups.push({ table: isRow(line), lines: [line] });
  }
  return groups.map((g, i) => (g.table ? <Table key={i} lines={g.lines} quote={quote} /> : <Text key={i} text={g.lines.join('\n')} quote={quote} />));
}

export function SourcePanel({ source, onClose }: { source: Citation; onClose: () => void }) {
  const [passage, setPassage] = useState<Passage | null>(null);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    api<Passage>('GET', `/passages/${source.chunkId}`).then(setPassage, (err) => setError(err.message));
  }, [source.chunkId]);
  const file = `/api/documents/${source.documentId}/file`;

  return (
    <section
      aria-label="Source" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      className="flex w-full flex-col border-l border-line bg-white lg:w-[42%] lg:max-w-2xl lg:shrink-0"
    >
      <div className="flex items-start justify-between gap-4 border-b border-line px-4 py-3">
        <h2 ref={heading} tabIndex={-1} className="min-w-0 font-semibold break-words outline-none">
          {source.document}{source.page ? `, page ${source.page}` : ''}
        </h2>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      <div className={`grid gap-3 overflow-y-auto p-4 text-sm leading-relaxed ${passage?.kind === 'pdf' ? 'max-h-[45%] shrink-0' : ''}`}>
        {error && <p role="alert" className="text-danger">{error}</p>}
        {passage && <PassageText content={passage.content} quote={source.quote} />}
      </div>
      {passage?.kind === 'pdf' && (
        <>
          <div className="flex items-center justify-between border-y border-line bg-paper px-4 py-2 text-sm">
            <p className="text-muted">Original page</p>
            <a className="link" href={`${file}#page=${source.page ?? 1}`} target="_blank" rel="noreferrer">Open in new tab</a>
          </div>
          <iframe title={`Original page of ${source.document}`} src={`${file}#page=${source.page ?? 1}&navpanes=0&view=FitH`} className="min-h-0 flex-1" />
        </>
      )}
      {passage && passage.kind !== 'pdf' && (
        <p className="border-t border-line px-4 py-3 text-sm"><a className="link" href={file}>Download the original file</a></p>
      )}
    </section>
  );
}
