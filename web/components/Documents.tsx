'use client';

import { useRef, useState } from 'react';
import { api, upload, type Doc } from '@/lib/api';

const ACCEPT = '.pdf,.docx,.txt,.md,.csv';

type Props = {
  docs: Doc[] | null;
  selected: string[];
  onSelect: (ids: string[]) => void;
  onChanged: () => Promise<void>;
  onError: (err: unknown) => void;
  aiHost: string;
};

export function Documents({ docs, selected, onSelect, onChanged, onError, aiHost }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const replacing = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); } catch (err) { onError(err); }
    await onChanged();
    setBusy(false);
  };
  const pick = (documentId?: string) => {
    replacing.current = documentId;
    picker.current!.multiple = !documentId;
    picker.current!.click();
  };
  const uploadAll = (files: File[], documentId?: string) => run(async () => {
    const problems: string[] = [];
    for (const file of files) {
      try { await upload(file, documentId); } catch (err) { problems.push(files.length > 1 ? `${file.name}: ${(err as Error).message}` : (err as Error).message); }
    }
    if (problems.length) throw new Error(problems.join(' '));
  });

  return (
    <section
      className={`p-4 ${dragging ? 'bg-accent-soft' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void uploadAll([...e.dataTransfer.files]); }}
    >
      <h2 className="text-sm font-semibold">Documents</h2>
      <input
        ref={picker} type="file" accept={ACCEPT} className="hidden" aria-label="Choose files"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void uploadAll(files, replacing.current);
        }}
      />
      <button className="btn mt-3 w-full" disabled={busy} onClick={() => pick()}>Upload documents</button>
      <p className="mt-2 text-xs text-muted">
        PDF, Word, text or CSV, up to 25 MB. Only you can see them. To write an answer, the relevant excerpts are sent to {aiHost}.
      </p>

      <ul className="mt-4 grid gap-3">
        {docs?.map((doc) => (
          <li key={doc.id} className="rounded-lg border border-line p-3 text-sm">
            <div className="flex items-start gap-2">
              {docs.length > 1 && doc.activeVersionId && (
                <input
                  type="checkbox" className="mt-1 accent-accent" aria-label={`Only ask about ${doc.name}`} checked={selected.includes(doc.id)}
                  onChange={(e) => onSelect(e.target.checked ? [...selected, doc.id] : selected.filter((id) => id !== doc.id))}
                />
              )}
              <div className="min-w-0 flex-1">
                {doc.activeVersionId
                  ? <a className="font-medium break-words hover:underline" href={`/api/documents/${doc.id}/file`} target="_blank" rel="noreferrer">{doc.name}</a>
                  : <p className="font-medium break-words">{doc.name}</p>}
                <p className="text-muted">
                  {doc.status === 'processing' && `Reading… ${doc.progress ? `${doc.progress}%` : ''} ${doc.version > 1 ? 'The old version is no longer used.' : ''}`}
                  {doc.status === 'ready' && [doc.pageCount && `${doc.pageCount} page${doc.pageCount > 1 ? 's' : ''}`, doc.version > 1 && `version ${doc.version}`].filter(Boolean).join(', ')}
                </p>
              </div>
            </div>

            {doc.status === 'failed' && (
              <div className="mt-2 rounded-md bg-danger-soft px-2.5 py-2 text-danger">
                <p>{doc.error}</p>
                {doc.hasPrevious && (
                  <p className="mt-1">
                    Nothing from this document is being used.{' '}
                    <button className="underline" disabled={busy} onClick={() => run(() => api('POST', `/documents/${doc.id}/restore`))}>Go back to the previous version</button>
                  </p>
                )}
              </div>
            )}
            {doc.warnings.map((w) => <p key={w} className="mt-2 rounded-md bg-warn-soft px-2.5 py-2 text-warn">{w}</p>)}
            {doc.similarTo && (
              <div className="mt-2 rounded-md bg-accent-soft px-2.5 py-2">
                <p>Is this a newer version of “{doc.similarTo.name}”? Until you choose, answers can come from both.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className="btn-quiet" disabled={busy} onClick={() => run(() => api('POST', `/documents/${doc.id}/merge`))}>Replace the old one</button>
                  <button className="btn-quiet" disabled={busy} onClick={() => run(() => api('POST', `/documents/${doc.id}/keep-both`))}>Keep both</button>
                </div>
              </div>
            )}

            <div className="mt-2 flex gap-4">
              <button className="link" disabled={busy} onClick={() => pick(doc.id)}>Upload new version</button>
              <button
                className="text-danger underline underline-offset-2" disabled={busy}
                onClick={() => {
                  if (confirm(`Delete “${doc.name}”? The file, its text and every answer that used it will be permanently removed.`)) {
                    void run(() => api('DELETE', `/documents/${doc.id}`));
                  }
                }}
              >Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
