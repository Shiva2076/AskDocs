'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Citation, type Conversation, type Doc, type Me } from '@/lib/api';
import { Chat } from './Chat';
import { Documents } from './Documents';
import { SourcePanel } from './SourcePanel';

export function Workspace({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  // Changes when a chat is opened or started, but not when a new one gets its id.
  const [chatKey, setChatKey] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [source, setSource] = useState<Citation | null>(null);
  const [revision, setRevision] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState('');

  const handle = useCallback((err: unknown) => {
    if ((err as ApiError).code === 'signed_out') onSignedOut();
    else setError((err as Error).message);
  }, [onSignedOut]);

  const refreshDocs = useCallback(async () => {
    try {
      const next = await api<Doc[]>('GET', '/documents');
      setDocs(next);
      setSelected((ids) => ids.filter((id) => next.some((d) => d.id === id)));
    } catch (err) { handle(err); }
  }, [handle]);
  const refreshConversations = useCallback(async () => {
    try { setConversations(await api<Conversation[]>('GET', '/conversations')); } catch (err) { handle(err); }
  }, [handle]);

  useEffect(() => { void refreshDocs(); void refreshConversations(); }, [refreshDocs, refreshConversations]);
  const processing = docs?.some((d) => d.status === 'processing') ?? false;
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(refreshDocs, 1500);
    return () => clearInterval(timer);
  }, [processing, refreshDocs]);

  /** Deleting or replacing a document changes past answers too, so the open chat reloads. */
  const documentsChanged = useCallback(async () => {
    setSource(null);
    await refreshDocs();
    setRevision((n) => n + 1);
  }, [refreshDocs]);

  const openChat = (id: string | null) => {
    setConversationId(id);
    setChatKey((n) => n + 1);
    setSource(null);
    setMenuOpen(false);
  };

  async function deleteChat(id: string) {
    if (!confirm('Delete this chat? This cannot be undone.')) return;
    try {
      await api('DELETE', `/conversations/${id}`);
      if (id === conversationId) openChat(null);
      await refreshConversations();
    } catch (err) { handle(err); }
  }
  async function signOut() {
    try { await api('POST', '/logout'); onSignedOut(); } catch (err) { handle(err); }
  }
  async function deleteAccount() {
    const password = prompt('This permanently deletes your account, documents and chats. Enter your password to confirm.');
    if (!password) return;
    try { await api('DELETE', '/me', { password }); onSignedOut(); } catch (err) { handle(err); }
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-line bg-white px-4 py-2.5">
        <div className="flex items-center gap-3">
          <button className="btn-quiet lg:hidden" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? 'Close' : 'Documents'}
          </button>
          <p className="hidden font-semibold text-accent sm:block">AskDocs</p>
        </div>
        <details className="relative text-sm">
          <summary className="max-w-60 truncate rounded px-2 py-1 hover:bg-paper">{me.email}</summary>
          <div className="absolute right-0 z-20 mt-1 grid w-44 rounded-md border border-line bg-white py-1 shadow-lg">
            <button className="px-3 py-2 text-left hover:bg-paper" onClick={signOut}>Sign out</button>
            <button className="px-3 py-2 text-left text-danger hover:bg-paper" onClick={deleteAccount}>Delete account</button>
          </div>
        </details>
      </header>

      {!me.aiReady && (
        <p className="border-b border-line bg-warn-soft px-4 py-2 text-sm text-warn">
          No AI key is configured, so questions can’t be answered yet. Add <code>LLM_API_KEY</code> to the <code>.env</code> file and restart the app.
        </p>
      )}
      {error && (
        <p role="alert" className="flex items-center justify-between gap-4 border-b border-line bg-danger-soft px-4 py-2 text-sm text-danger">
          {error}
          <button className="underline" onClick={() => setError('')}>Dismiss</button>
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className={`${menuOpen ? 'flex w-full' : 'hidden'} flex-col overflow-y-auto border-r border-line bg-white lg:flex lg:w-80 lg:shrink-0`}>
          <Documents docs={docs} selected={selected} onSelect={setSelected} onChanged={documentsChanged} onError={handle} aiHost={me.aiHost} />
          <section className="border-t border-line p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Chats</h2>
              <button className="link text-sm" onClick={() => openChat(null)}>New chat</button>
            </div>
            <ul className="mt-2">
              {conversations.map((c) => (
                <li key={c.id} className={`group flex items-center rounded-md ${c.id === conversationId ? 'bg-accent-soft' : 'hover:bg-paper'}`}>
                  <button className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-sm" aria-current={c.id === conversationId} onClick={() => openChat(c.id)}>{c.title}</button>
                  <button className="px-2 py-1 text-sm text-muted hover:text-danger" aria-label={`Delete chat: ${c.title}`} onClick={() => deleteChat(c.id)}>Delete</button>
                </li>
              ))}
              {!conversations.length && <li className="text-sm text-muted">Your questions will be listed here.</li>}
            </ul>
          </section>
        </aside>

        <main className={`${menuOpen ? 'hidden lg:flex' : 'flex'} ${source ? 'max-lg:hidden' : ''} min-w-0 flex-1 flex-col`}>
          <Chat
            key={chatKey}
            conversationId={conversationId}
            revision={revision}
            docs={docs}
            selected={selected}
            activeSource={source}
            onSource={setSource}
            onAnswered={(id, stillOpen) => {
              // A late answer must not pull the user out of the chat they have since opened.
              if (stillOpen) setConversationId(id);
              void refreshConversations();
            }}
            onSignedOut={onSignedOut}
          />
        </main>
        {source && !menuOpen && <SourcePanel key={`${source.chunkId}:${source.quote}`} source={source} onClose={() => setSource(null)} />}
      </div>
    </div>
  );
}
