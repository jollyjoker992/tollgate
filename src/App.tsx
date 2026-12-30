import { useCallback, useState } from 'react';
import { ChatScreen } from './components/ChatScreen';
import { SignIn } from './components/SignIn';
import { forgetPersonalSettings } from './lib/settings';
import { loadSession, saveSession } from './lib/storage';
import type { Session } from './lib/types';

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [why, setWhy] = useState<string | null>(null);

  const signIn = useCallback((next: Session) => {
    saveSession(next);
    setWhy(null);
    setSession(next);
  }, []);

  const signOut = useCallback((message?: string) => {
    saveSession(null);
    forgetPersonalSettings();
    setWhy(message ?? null);
    setSession(null);
    history.replaceState(null, '', '#/');
  }, []);

  if (!session) return <SignIn onSignIn={signIn} notice={why} />;
  // A new session starts from a clean slate, never another account's state.
  return <ChatScreen key={`${session.server}|${session.key}`} session={session} onSignOut={signOut} />;
}
