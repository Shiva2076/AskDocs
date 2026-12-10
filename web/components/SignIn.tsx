'use client';

import { useState } from 'react';
import { api } from '@/lib/api';

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const creating = mode === 'signup';

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api('POST', `/${mode}`, { email: form.get('email'), password: form.get('password') });
      onSignedIn();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto grid min-h-dvh max-w-5xl items-center gap-12 px-6 py-12 md:grid-cols-[1.2fr_1fr]">
      <div>
        <p className="font-semibold text-accent">AskDocs</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight text-balance">Ask your documents. Check every answer.</h1>
        <p className="mt-4 max-w-md text-lg text-muted">
          Upload contracts, policies and reports, then ask in plain language. Each statement links to the exact page it came from. If your documents don’t say, you’ll be told so.
        </p>
      </div>
      <form onSubmit={submit} className="rounded-xl border border-line bg-white p-6">
        <h2 className="text-xl font-semibold">{creating ? 'Create your account' : 'Sign in'}</h2>
        <label htmlFor="email" className="mt-5 block text-sm font-medium">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required className="field mt-1" />
        <label htmlFor="password" className="mt-4 block text-sm font-medium">Password</label>
        <input
          id="password" name="password" type="password" required minLength={10} className="field mt-1"
          autoComplete={creating ? 'new-password' : 'current-password'} aria-describedby={creating ? 'password-help' : undefined}
        />
        {creating && <p id="password-help" className="mt-1 text-sm text-muted">At least 10 characters.</p>}
        {error && <p role="alert" className="mt-4 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
        <button className="btn mt-5 w-full" disabled={busy}>{creating ? 'Create account' : 'Sign in'}</button>
        <p className="mt-4 text-sm text-muted">
          {creating ? 'Already have an account?' : 'New here?'}{' '}
          <button type="button" className="link" onClick={() => { setMode(creating ? 'login' : 'signup'); setError(''); }}>
            {creating ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </form>
    </main>
  );
}
