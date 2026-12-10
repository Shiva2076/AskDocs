'use client';

import { useCallback, useEffect, useState } from 'react';
import { SignIn } from '@/components/SignIn';
import { Workspace } from '@/components/Workspace';
import { api, ApiError, type Me } from '@/lib/api';

export default function Home() {
  const [me, setMe] = useState<Me | null | undefined>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setMe(await api<Me>('GET', '/me'));
    } catch (err) {
      if ((err as ApiError).code === 'signed_out') setMe(null);
      else setError((err as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) {
    return (
      <main className="grid min-h-dvh place-content-center gap-4 p-6 text-center">
        <p>{error}</p>
        <button className="btn" onClick={load}>Try again</button>
      </main>
    );
  }
  if (me === undefined) return <main className="min-h-dvh" aria-busy="true" />;
  return me ? <Workspace me={me} onSignedOut={() => setMe(null)} /> : <SignIn onSignedIn={load} />;
}
