import { useCallback, useState } from 'react';
import { ChatScreen } from './components/ChatScreen';
import { Gate } from './components/Gate';
import { SignIn } from './components/SignIn';
import { forgetKeys } from './lib/keystore';
import { forgetPersonalSettings } from './lib/settings';
import { loadSession, saveSession } from './lib/storage';
import type { Session } from './lib/types';
import type { Vault } from './lib/vault';

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [vault, setVault] = useState<Vault | null>(null);
  const [why, setWhy] = useState<string | null>(null);

  const signIn = useCallback((next: Session) => {
    saveSession(next);
    setWhy(null);
    setVault(null);
    setSession(next);
  }, []);

  const signOut = useCallback((message?: string) => {
    saveSession(null);
    forgetPersonalSettings();
    void forgetKeys();
    setWhy(message ?? null);
    setVault(null);
    setSession(null);
    history.replaceState(null, '', '#/');
  }, []);

  /** Forgets the encryption key on this device; the passphrase is needed to come back. */
  const lock = useCallback(() => {
    void forgetKeys();
    setVault(null);
  }, []);

  if (!session) return <SignIn onSignIn={signIn} notice={why} />;
  // Nothing is read until the encryption key is in hand.
  if (!vault) return <Gate key={`${session.server}|${session.key}`} session={session} onReady={(ready) => setVault(ready)} onSignOut={signOut} />;
  // A new session starts from a clean slate, never another account's state.
  return <ChatScreen key={`${session.server}|${session.key}`} vault={vault} onSignOut={signOut} onLock={lock} />;
}
