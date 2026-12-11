'use client';

import { useEffect, useRef, useState } from 'react';
import { api, ApiError, ask, type Answer, type Citation, type Doc, type Message, type Stage } from '@/lib/api';

const STAGES: Record<Stage['stage'], string> = {
  searching: 'Searching your documents…',
  reading: 'Reading the relevant passages…',
  checking: 'Checking the answer against its sources…',
  waiting: 'The AI service is at its usage limit. Continuing in',
};

type Props = {
  conversationId: string | null;
  revision: number;
  docs: Doc[] | null;
  selected: string[];
  activeSource: Citation | null;
  onSource: (citation: Citation) => void;
  /** `stillOpen` is false when the user moved to another chat before the answer arrived. */
  onAnswered: (conversationId: string, stillOpen: boolean) => void;
  onSignedOut: () => void;
};

export function Chat({ conversationId, revision, docs, selected, activeSource, onSource, onAnswered, onSignedOut }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState('');
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const open = useRef(false);
  const ready = docs?.some((d) => d.activeVersionId) ?? false;

  const fail = (err: unknown) => {
    if ((err as ApiError).code === 'signed_out') onSignedOut();
    else setError((err as Error).message);
  };
  const load = async (id: string) => setMessages((await api<{ messages: Message[] }>('GET', `/conversations/${id}`)).messages);

  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  useEffect(() => {
    if (conversationId) load(conversationId).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, revision]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages.length, pending]);

  async function submit() {
    const text = question.trim();
    if (!text || pending || !ready) return;
    setPending(text);
    setQuestion('');
    setError('');
    try {
      const { conversationId: id } = await ask({ conversationId, question: text, documentIds: selected.length ? selected : null }, setStage);
      await load(id);
      onAnswered(id, open.current);
    } catch (err) {
      setQuestion(text); // nothing was saved, so hand the question back
      fail(err);
    } finally {
      setPending('');
      setStage(null);
    }
  }

  const scope = selected.length
    ? `Asking only: ${docs?.filter((d) => selected.includes(d.id)).map((d) => d.name).join(', ')}`
    : 'Asking all your documents';

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-3xl gap-6 px-4 py-8">
          {!messages.length && !pending && (
            <div className="py-12">
              <h1 className="text-2xl font-semibold tracking-tight">{ready ? 'What do you need to know?' : 'Start by uploading a document'}</h1>
              <p className="mt-2 max-w-lg text-muted">
                {ready
                  ? 'Ask about a specific fact, clause or figure. Every statement links to its source, so you can check it before you rely on it.'
                  : 'Once it has been read, you can ask questions about it here.'}
              </p>
            </div>
          )}
          {messages.map((m) => m.role === 'user'
            ? <Question key={m.id} text={m.body.text} />
            : <Reply key={m.id} body={m.body} outdated={m.outdated} activeSource={activeSource} onSource={onSource} />)}
          {pending && (
            <>
              <Question text={pending} />
              <p role="status" className="animate-pulse text-muted">
                {STAGES[stage?.stage ?? 'searching']}{stage?.stage === 'waiting' ? ` ${stage.seconds} seconds…` : ''}
              </p>
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <form className="border-t border-line bg-white px-4 py-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="mx-auto max-w-3xl">
          {error && <p role="alert" className="mb-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
          <div className="flex items-end gap-2">
            <textarea
              aria-label="Your question" rows={2} maxLength={1000} className="field resize-none" value={question} disabled={!ready}
              placeholder={ready ? 'For example: how much notice do I have to give?' : 'Upload a document first'}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
              }}
            />
            <button className="btn h-11" disabled={!ready || !question.trim() || Boolean(pending)}>Ask</button>
          </div>
          {ready && <p className="mt-1.5 truncate text-xs text-muted">{scope}</p>}
        </div>
      </form>
    </>
  );
}

const Question = ({ text }: { text: string }) => (
  <p className="max-w-[85%] justify-self-end rounded-xl bg-accent-soft px-4 py-2.5 break-words whitespace-pre-wrap">{text}</p>
);

type ReplyProps = { body: Answer | { removed: true }; outdated: boolean } & Pick<Props, 'activeSource' | 'onSource'>;

function Reply({ body, outdated, activeSource, onSource }: ReplyProps) {
  if ('removed' in body) {
    return <p className="rounded-lg border border-dashed border-line px-4 py-3 text-muted">This answer was removed because a document it used was deleted.</p>;
  }
  const cite = (c: Citation, i: number) => (
    <button
      key={i} title={c.quote} onClick={() => onSource(c)} disabled={outdated}
      className={`max-w-full truncate rounded border px-2 py-0.5 text-left text-xs disabled:opacity-60 ${
        activeSource === c ? 'border-accent bg-accent text-white' : 'border-line bg-white text-accent enabled:hover:border-accent'}`}
    >{c.document}{c.page ? `, page ${c.page}` : ''}</button>
  );
  return (
    <div className="grid gap-4">
      {outdated && (
        <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">
          Out of date: a document behind this answer has since been replaced. Ask again to use the current version.
        </p>
      )}
      <div className={`grid gap-4 ${outdated ? 'opacity-60' : ''}`}>
        {body.claims.map((claim, i) => (
          <div key={i}>
            <p className="text-[1.0625rem] leading-relaxed break-words whitespace-pre-wrap">{claim.text}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">{claim.citations.map(cite)}</div>
          </div>
        ))}
        {body.status === 'not_found' && (
          <div>
            <p className="text-[1.0625rem] font-medium">I couldn’t find a reliable answer in your documents.</p>
            {body.missing && <p className="mt-1 text-muted">Not found in the passages I read: {body.missing}</p>}
            {body.closest.length > 0 && (
              <>
                <p className="mt-3 text-sm text-muted">The closest passages, in case they help:</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">{body.closest.map(cite)}</div>
              </>
            )}
          </div>
        )}
        {body.status === 'answered' && body.missing && <p className="text-sm text-muted">Not found in the passages I read: {body.missing}. It may still be in your documents, worded differently.</p>}
        {body.mayBeIncomplete && (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">
            This question needs the whole document, but answers are based on the most relevant excerpts. Something may be missing.
          </p>
        )}
        {body.withheld > 0 && body.status === 'answered' && (
          <p className="text-sm text-muted">
            {body.withheld === 1 ? '1 further statement was' : `${body.withheld} further statements were`} left out because the sources didn’t clearly support {body.withheld === 1 ? 'it' : 'them'}.
          </p>
        )}
      </div>
    </div>
  );
}
