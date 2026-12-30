import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { defaultServer } from '../lib/storage';
import type { Session } from '../lib/types';

export function SignIn({ onSignIn, notice }: { onSignIn: (session: Session) => void; notice: string | null }) {
  const [server, setServer] = useState(defaultServer);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(notice);
  const [checking, setChecking] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let url: URL;
    try {
      url = new URL(server.trim());
    } catch {
      setError('Enter the server address in full, starting with https://');
      return;
    }
    const session = { server: url.origin + url.pathname.replace(/\/+$/, ''), key: key.trim() };
    setChecking(true);
    setError(null);
    try {
      await api.me(session);
      onSignIn(session);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? 'That key was not accepted by this server.' : e instanceof Error ? e.message : 'Could not sign in.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="signin">
      <form className="signin-card" onSubmit={submit}>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>parley</h1>
        <p className="muted">Sign in with the key you were given.</p>
        <label className="field">
          <span>Key</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="tg_…" required autoFocus spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span>Server</span>
          <input type="url" value={server} onChange={(e) => setServer(e.target.value)} required spellCheck={false} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={checking}>{checking ? 'Checking…' : 'Sign in'}</button>
        <p className="hint">Your key is kept in this browser until you sign out.</p>
      </form>
    </main>
  );
}
