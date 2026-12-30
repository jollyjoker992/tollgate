import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useStrings } from '../lib/i18n';
import { defaultServer } from '../lib/storage';
import type { Session } from '../lib/types';
import { LanguageSwitch } from './LanguageSwitch';

export function SignIn({ onSignIn, notice }: { onSignIn: (session: Session) => void; notice: string | null }) {
  const t = useStrings();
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
      setError(t.badServer);
      return;
    }
    const session = { server: url.origin + url.pathname.replace(/\/+$/, ''), key: key.trim() };
    setChecking(true);
    setError(null);
    try {
      await api.me(session);
      onSignIn(session);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? t.keyRejected : e instanceof Error && e.message ? e.message : t.signInFailed);
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="signin">
      <form className="signin-card" onSubmit={submit}>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>parley</h1>
        <p className="muted">{t.signInPrompt}</p>
        <label className="field">
          <span>{t.key}</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="tg_…" required autoFocus spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span>{t.server}</span>
          <input type="url" value={server} onChange={(e) => setServer(e.target.value)} required spellCheck={false} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={checking}>{checking ? t.checking : t.signIn}</button>
        <p className="hint">{t.keyKept}</p>
        <LanguageSwitch full />
      </form>
    </main>
  );
}
