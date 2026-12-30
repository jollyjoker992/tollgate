import { useEffect, useRef, useState, type ReactNode } from 'react';
import { changePassphrase, MIN_PASSPHRASE } from '../lib/crypto';
import { LANGUAGES, setLanguage, useLanguage, useStrings } from '../lib/i18n';
import { MAX_INSTRUCTIONS, updateSettings, useSettings, type Settings as Prefs } from '../lib/settings';
import type { Me, Model } from '../lib/types';
import { fetchKeyRecord, listConversations, loadConversation, removeEverything, saveKeyRecord, type Vault } from '../lib/vault';
import { BackIcon } from './Icons';

interface Props {
  vault: Vault;
  me: Me | null;
  models: Model[];
  onClose: () => void;
  onSignOut: () => void;
  /** Forgets the encryption key on this device and returns to the unlock screen. */
  onLock: () => void;
  /** Called after every chat has been deleted, so the rest of the app can start afresh. */
  onDeletedAll: () => void;
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const megabytes = (bytes: number) => {
  const mb = bytes / 1_048_576;
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h2>{title}</h2>
      <div className="settings-card">{children}</div>
    </section>
  );
}

/** One setting: its name and an explanation on the left, the control on the right (or below, when `stacked`). */
function Row({ label, hint, stacked = false, children }: { label: string; hint?: ReactNode; stacked?: boolean; children?: ReactNode }) {
  return (
    <div className={`settings-row${stacked ? ' stacked' : ''}`}>
      <div className="settings-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      {children && <div className="settings-control">{children}</div>}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button type="button" key={o.value} role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Meter({ used, total, text }: { used: number; total: number; text: string }) {
  const percent = total > 0 ? Math.min(100, (used / total) * 100) : used > 0 ? 100 : 0;
  return (
    <div className={`budget ${percent >= 100 ? 'bad' : percent >= 80 ? 'warn' : ''}`}>
      <div className="budget-text"><span>{text}</span><span className="muted">{Math.round(percent)}%</span></div>
      <div className="budget-track" role="img" aria-label={`${Math.round(percent)}%`}><div className="budget-fill" style={{ width: `${percent}%` }} /></div>
    </div>
  );
}

export function Settings({ vault, me, models, onClose, onSignOut, onLock, onDeletedAll }: Props) {
  const { session } = vault;
  const t = useStrings();
  const prefs = useSettings();
  const language = useLanguage();
  const set = <K extends keyof Prefs>(key: K, value: Prefs[K]) => updateSettings({ [key]: value });

  // "Saved" shows briefly after the instructions change, since there is no save button.
  const [savedShown, setSavedShown] = useState(false);
  const savedTimer = useRef(0);
  const saveInstructions = (value: string) => {
    set('instructions', value);
    setSavedShown(true);
    clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => setSavedShown(false), 1500);
  };
  useEffect(() => () => clearTimeout(savedTimer.current), []);

  // ---- export and delete-all ----
  const [work, setWork] = useState<{ kind: 'export' | 'delete'; done: number; total: number } | null>(null);
  const [toDelete, setToDelete] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const fail = (e: unknown) => setNote({ text: e instanceof Error && e.message ? e.message : t.somethingWrong, bad: true });

  const exportAll = async () => {
    setNote(null);
    try {
      const list = await listConversations(vault);
      if (!list.length) return setNote({ text: t.noChatsYet, bad: false });
      const conversations = [];
      for (const [i, c] of list.entries()) {
        setWork({ kind: 'export', done: i + 1, total: list.length });
        const found = await loadConversation(vault, c.id);
        if (!found) continue;
        conversations.push({
          id: c.id, title: found.details.title, model: found.details.model, updated_at: new Date(c.updated_at).toISOString(),
          instructions: typeof found.details.system?.content === 'string' ? found.details.system.content : null,
          messages: found.messages.map((m) => ({ role: m.role, text: m.text, files: m.files, images: m.images.length + m.lostImages, model: m.model ?? null, complete: m.state === 'done' })),
        });
      }
      const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), conversations }, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `parley-chats-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (e) {
      fail(e);
    } finally {
      setWork(null);
    }
  };

  const askDelete = async () => {
    setNote(null);
    try {
      const count = (await listConversations(vault)).length;
      if (count) setToDelete(count);
      else setNote({ text: t.noChatsYet, bad: false });
    } catch (e) {
      fail(e);
    }
  };

  const deleteAll = async () => {
    const total = toDelete ?? 0;
    setToDelete(null);
    setWork({ kind: 'delete', done: total, total });
    try {
      await removeEverything(vault);
      setNote({ text: t.deletedAll, bad: false });
    } catch (e) {
      fail(e);
    } finally {
      setWork(null);
      onDeletedAll();
    }
  };

  // ---- changing the encryption passphrase ----
  const [changing, setChanging] = useState(false);
  const [oldPass, setOldPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newAgain, setNewAgain] = useState('');
  const [passNote, setPassNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [passBusy, setPassBusy] = useState(false);
  const submitPassphrase = async () => {
    if (newPass.length < MIN_PASSPHRASE) return setPassNote({ text: t.passphraseTooShort(MIN_PASSPHRASE), bad: true });
    if (newPass !== newAgain) return setPassNote({ text: t.passphrasesDiffer, bad: true });
    setPassBusy(true);
    setPassNote(null);
    try {
      const record = await fetchKeyRecord(session);
      const changed = record && (await changePassphrase(record, { passphrase: oldPass }, newPass));
      if (!changed) return setPassNote({ text: t.wrongPassphrase, bad: true });
      await saveKeyRecord(session, changed.record);
      setChanging(false);
      setOldPass(''); setNewPass(''); setNewAgain('');
      setPassNote({ text: t.passphraseChanged, bad: false });
    } catch (e) {
      setPassNote({ text: e instanceof Error && e.message ? e.message : t.somethingWrong, bad: true });
    } finally {
      setPassBusy(false);
    }
  };

  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const keys = (...names: string[]) => <span className="keys">{names.map((k) => <kbd key={k}>{k}</kbd>)}</span>;
  const maskedKey = `${session.key.slice(0, 7)}…${session.key.slice(-4)}`;

  return (
    <div className="settings">
      <header className="settings-head">
        <button type="button" className="ghost" data-action="close-settings" onClick={onClose} aria-label={t.backToChat} title={t.backToChat}><BackIcon /></button>
        <h1>{t.settings}</h1>
      </header>

      <div className="settings-body">
        <Section title={t.general}>
          <Row label={t.language}>
            <select value={language} onChange={(e) => setLanguage(e.target.value as typeof language)} aria-label={t.language} data-setting="language">
              {LANGUAGES.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.name}</option>)}
            </select>
          </Row>
          <Row label={t.appearance}>
            <Choice label={t.appearance} value={prefs.theme} onChange={(v) => set('theme', v)}
              options={[{ value: 'system', label: t.themeSystem }, { value: 'light', label: t.themeLight }, { value: 'dark', label: t.themeDark }]} />
          </Row>
          <Row label={t.textSize} hint={t.textSizeHint}>
            <Choice label={t.textSize} value={prefs.textSize} onChange={(v) => set('textSize', v)}
              options={[{ value: 'small', label: t.sizeSmall }, { value: 'default', label: t.sizeDefault }, { value: 'large', label: t.sizeLarge }]} />
          </Row>
        </Section>

        <Section title={t.chatSection}>
          <Row label={t.defaultModel}>
            <select value={models.some((m) => m.id === prefs.defaultModel) ? prefs.defaultModel : ''} onChange={(e) => set('defaultModel', e.target.value)} aria-label={t.defaultModel} data-setting="default-model">
              <option value="">{t.lastUsedModel}</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.id.split('/').pop()}</option>)}
            </select>
          </Row>
          <Row label={t.sendWith}>
            <select value={prefs.sendKey} onChange={(e) => set('sendKey', e.target.value as Prefs['sendKey'])} aria-label={t.sendWith} data-setting="send-key">
              <option value="enter">{t.sendWithEnter}</option>
              <option value="mod-enter">{t.sendWithModEnter}</option>
            </select>
          </Row>
          <Row label={t.instructions} hint={t.instructionsHint} stacked>
            <textarea value={prefs.instructions} maxLength={MAX_INSTRUCTIONS} rows={4} placeholder={t.instructionsPlaceholder} aria-label={t.instructions}
              data-setting="instructions" onChange={(e) => saveInstructions(e.target.value)} />
            <div className="settings-meta">
              <span className="saved" role="status">{savedShown ? t.saved : ''}</span>
              <span>{prefs.instructions.length.toLocaleString()} / {MAX_INSTRUCTIONS.toLocaleString()}</span>
            </div>
          </Row>
        </Section>

        {me && (
          <Section title={t.usage}>
            <Row label={t.budget} hint={t.resetsMonthly} stacked>
              <Meter used={me.spent_usd} total={me.budget_usd} text={t.usedOf(usd(me.spent_usd), usd(me.budget_usd))} />
            </Row>
            <Row label={t.fileStorage} hint={t.storageHint} stacked>
              <Meter used={me.storage_used_bytes} total={me.storage_limit_bytes} text={t.usedOf(megabytes(me.storage_used_bytes), megabytes(me.storage_limit_bytes))} />
            </Row>
            <Row label={t.limits} hint={<>{t.rateLimit(me.rpm)}<br />{t.replyLimit(me.max_output_tokens)}</>} />
            <Row label={t.modelsAllowed} stacked>
              <div className="model-list">{models.map((m) => <code key={m.id}>{m.id.split('/').pop()}</code>)}</div>
            </Row>
          </Section>
        )}

        <Section title={t.yourData}>
          <Row label={t.exportChats} hint={t.exportHint}>
            <button type="button" data-action="export" disabled={work !== null} onClick={exportAll}>
              {work?.kind === 'export' ? t.exporting(work.done, work.total) : t.exportAction}
            </button>
          </Row>
          <Row label={t.deleteAllChats} hint={t.deleteAllHint}>
            {toDelete === null ? (
              <button type="button" className="danger" data-action="delete-all" disabled={work !== null} onClick={askDelete}>
                {work?.kind === 'delete' ? t.deleting(work.done, work.total) : t.deleteAllAction}
              </button>
            ) : (
              <div className="confirm">
                <button type="button" onClick={() => setToDelete(null)}>{t.cancel}</button>
                <button type="button" className="danger solid" data-action="confirm-delete-all" onClick={deleteAll}>{t.deleteAllConfirm(toDelete)}</button>
              </div>
            )}
          </Row>
          {note && <p className={`settings-note${note.bad ? ' error' : ''}`} role="status">{note.text}</p>}
        </Section>

        <Section title={t.encryption}>
          <Row label={t.encryption} hint={<>{t.encryptionOn}<br />{t.protectLimits}</>} />
          <Row label={t.changePassphrase} stacked={changing}>
            {changing ? (
              <div className="passphrase-form" data-form="passphrase">
                <input type="password" placeholder={t.currentPassphrase} aria-label={t.currentPassphrase} value={oldPass} onChange={(e) => setOldPass(e.target.value)} autoComplete="current-password" />
                <input type="password" placeholder={t.newPassphrase} aria-label={t.newPassphrase} value={newPass} onChange={(e) => setNewPass(e.target.value)} autoComplete="new-password" />
                <input type="password" placeholder={t.passphraseAgain} aria-label={t.passphraseAgain} value={newAgain} onChange={(e) => setNewAgain(e.target.value)} autoComplete="new-password" />
                <div className="confirm">
                  <button type="button" onClick={() => { setChanging(false); setPassNote(null); }}>{t.cancel}</button>
                  <button type="button" className="primary" data-action="save-passphrase" disabled={passBusy || !oldPass || !newPass} onClick={submitPassphrase}>{t.changePassphrase}</button>
                </div>
              </div>
            ) : (
              <button type="button" data-action="change-passphrase" onClick={() => { setChanging(true); setPassNote(null); }}>{t.changePassphrase}</button>
            )}
          </Row>
          {passNote && <p className={`settings-note${passNote.bad ? ' error' : ''}`} role="status" data-note="passphrase">{passNote.text}</p>}
          <Row label={t.lockDevice} hint={t.lockDeviceHint}>
            <button type="button" data-action="lock" onClick={onLock}>{t.lock}</button>
          </Row>
        </Section>

        <Section title={t.account}>
          <Row label={t.name}><span>{me?.name ?? '…'}</span></Row>
          <Row label={t.server}><code>{session.server}</code></Row>
          <Row label={t.key}><code>{maskedKey}</code></Row>
          <Row label={t.signOut} hint={t.signOutHint}>
            <button type="button" data-action="sign-out" onClick={onSignOut}>{t.signOut}</button>
          </Row>
        </Section>

        <Section title={t.shortcuts}>
          <Row label={t.shortcutSend}>{prefs.sendKey === 'enter' ? keys('Enter') : keys(mod, 'Enter')}</Row>
          <Row label={t.shortcutNewLine}>{prefs.sendKey === 'enter' ? keys('Shift', 'Enter') : keys('Enter')}</Row>
          <Row label={t.shortcutStop}>{keys('Esc')}</Row>
          <Row label={t.shortcutNewChat}>{keys(mod, 'Shift', 'O')}</Row>
        </Section>
      </div>
    </div>
  );
}
