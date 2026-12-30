import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { changePassphrase, createKey, MIN_PASSPHRASE, unlockWithPassphrase, type KeyRecord, type Keys } from '../lib/crypto';
import { useStrings } from '../lib/i18n';
import { loadKeys, rememberKeys } from '../lib/keystore';
import { fromWire } from '../lib/messages';
import type { ChatMessage, Me, Session } from '../lib/types';
import { fetchKeyRecord, saveConversation, saveKeyRecord, type Vault } from '../lib/vault';
import { LanguageSwitch } from './LanguageSwitch';

interface Props {
  session: Session;
  onReady: (vault: Vault, me: Me) => void;
  onSignOut: (why?: string) => void;
}

type Step =
  | { at: 'loading' }
  | { at: 'setup' }
  | { at: 'recovery'; code: string; keys: Keys }
  | { at: 'unlock'; record: KeyRecord }
  | { at: 'migrating'; done: number; total: number };

/**
 * Stands between signing in and the chats: sets up encryption the first time,
 * and otherwise gets the key (from this device, or by asking for the
 * passphrase) before anything is read.
 */
export function Gate({ session, onReady, onSignOut }: Props) {
  const t = useStrings();
  const [step, setStep] = useState<Step>({ at: 'loading' });
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // setup / unlock form fields
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [remember, setRemember] = useState(true);
  const [savedCode, setSavedCode] = useState(false);
  const [copied, setCopied] = useState(false);

  const problem = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) onSignOut(e.message);
    else setError(e instanceof Error && e.message ? e.message : t.somethingWrong);
  };

  /** With the keys in hand: encrypt any chats stored before encryption existed, then open the app. */
  const enter = async (who: Me, keys: Keys) => {
    const vault: Vault = { session, keys, userId: who.id };
    for (;;) {
      const earlier = await api.conversations(session);
      if (!earlier.length) break;
      for (const [i, conversation] of earlier.entries()) {
        setStep({ at: 'migrating', done: i + 1, total: earlier.length });
        const stored = await api.conversation(session, conversation.id);
        const system = stored.messages.find((m) => m.message.role === 'system')?.message ?? null;
        const messages = stored.messages.map((m) => fromWire(m.message, m.model, m.complete !== false)).filter((m): m is ChatMessage => m !== null);
        await saveConversation(vault, conversation.id, { title: conversation.title ?? t.untitled, model: conversation.model, system }, messages, 0);
        await api.remove(session, conversation.id);
      }
    }
    onReady(vault, who);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [who, record] = await Promise.all([api.me(session), fetchKeyRecord(session)]);
        if (cancelled) return;
        setMe(who);
        if (!record) return setStep({ at: 'setup' });
        const kept = await loadKeys(session.server, who.id);
        if (cancelled) return;
        if (kept) await enter(who, kept);
        else setStep({ at: 'unlock', record });
      } catch (e) {
        if (!cancelled) problem(e);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const checkNew = (): boolean => {
    if (passphrase.length < MIN_PASSPHRASE) return setError(t.passphraseTooShort(MIN_PASSPHRASE)), false;
    if (passphrase !== again) return setError(t.passphrasesDiffer), false;
    return true;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!me || busy) return;
    setError(null);
    try {
      if (step.at === 'setup') {
        if (!checkNew()) return;
        setBusy(true);
        const made = await createKey(passphrase);
        await saveKeyRecord(session, made.record);
        if (remember) await rememberKeys(session.server, me.id, made.keys);
        setStep({ at: 'recovery', code: made.recoveryCode, keys: made.keys });
      } else if (step.at === 'recovery') {
        setBusy(true);
        await enter(me, step.keys);
      } else if (step.at === 'unlock') {
        let keys: Keys | null;
        if (recovering) {
          if (!checkNew()) return;
          setBusy(true);
          const changed = await changePassphrase(step.record, { recoveryCode: code }, passphrase);
          if (!changed) return setError(t.wrongRecovery);
          await saveKeyRecord(session, changed.record);
          keys = changed.keys;
        } else {
          setBusy(true);
          keys = await unlockWithPassphrase(step.record, passphrase);
          if (!keys) return setError(t.wrongPassphrase);
        }
        if (remember) await rememberKeys(session.server, me.id, keys);
        await enter(me, keys);
      }
    } catch (e) {
      problem(e);
    } finally {
      setBusy(false);
    }
  };

  const card = (title: string, children: ReactNode) => (
    <main className="signin">
      <form className="signin-card gate" onSubmit={submit} data-step={step.at}>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>{title}</h1>
        {children}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="gate-foot">
          <button type="button" className="link" onClick={() => onSignOut()}>{t.signOut}</button>
          <LanguageSwitch />
        </div>
      </form>
    </main>
  );
  const secret = (label: string, value: string, set: (v: string) => void, name: string, focus = false) => (
    <label className="field">
      <span>{label}</span>
      <input type="password" value={value} onChange={(e) => set(e.target.value)} required autoFocus={focus} autoComplete={name} data-field={name} />
    </label>
  );
  const rememberBox = (
    <label className="check-row">
      <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} data-field="remember" />
      <span>{t.rememberDevice}<small>{t.rememberHint}</small></span>
    </label>
  );

  if (step.at === 'loading') return card('parley', error ? null : <p className="muted">{t.checking}</p>);
  if (step.at === 'migrating') return card(t.protectTitle, <p className="muted" role="status">{t.migrating(step.done, step.total)}</p>);

  if (step.at === 'setup') {
    return card(t.protectTitle, <>
      <p className="muted">{t.protectIntro}</p>
      <p className="hint">{t.protectLimits}</p>
      {secret(t.passphrase, passphrase, setPassphrase, 'new-password', true)}
      {secret(t.passphraseAgain, again, setAgain, 'new-password-again')}
      <p className="hint">{t.passphraseHint(MIN_PASSPHRASE)}</p>
      {rememberBox}
      <button className="primary" type="submit" disabled={busy}>{busy ? t.settingUp : t.turnOnEncryption}</button>
    </>);
  }

  if (step.at === 'recovery') {
    return card(t.recoveryTitle, <>
      <p className="muted">{t.recoveryIntro}</p>
      <div className="recovery-code">
        <code data-field="recovery-code">{step.code}</code>
        <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(step.code); setCopied(true); } catch { /* copy by hand */ } }}>{copied ? t.copied : t.copy}</button>
      </div>
      <p className="hint">{t.recoveryLoseBoth}</p>
      <label className="check-row">
        <input type="checkbox" checked={savedCode} onChange={(e) => setSavedCode(e.target.checked)} data-field="saved-code" />
        <span>{t.recoverySaved}</span>
      </label>
      <button className="primary" type="submit" disabled={!savedCode || busy}>{t.continue}</button>
    </>);
  }

  return card(t.unlockTitle, <>
    <p className="muted">{t.unlockIntro}</p>
    {recovering ? <>
      <label className="field">
        <span>{t.recoveryCode}</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} required autoFocus spellCheck={false} autoComplete="off" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" data-field="recovery-input" />
      </label>
      {secret(t.newPassphrase, passphrase, setPassphrase, 'new-password')}
      {secret(t.passphraseAgain, again, setAgain, 'new-password-again')}
    </> : secret(t.passphrase, passphrase, setPassphrase, 'current-password', true)}
    {rememberBox}
    <button className="primary" type="submit" disabled={busy}>{busy ? t.unlocking : recovering ? t.resetAndUnlock : t.unlock}</button>
    <button type="button" className="link" data-action="toggle-recovery" onClick={() => { setRecovering(!recovering); setError(null); setPassphrase(''); setAgain(''); }}>
      {recovering ? t.usePassphrase : t.useRecovery}
    </button>
  </>);
}
