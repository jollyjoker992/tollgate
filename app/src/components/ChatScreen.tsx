import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { DocFile } from '../lib/documents';
import { useStrings } from '../lib/i18n';
import { rememberSidebar, sidebarOpen } from '../lib/storage';
import { api } from '../lib/api';
import type { Mode, OutputFile, Session } from '../lib/types';
import { useChat } from '../useChat';
import { Composer, type ComposerHandle } from './Composer';
import { ChevronIcon, CloseIcon, CodeIcon, DownIcon, IdeaIcon, MailIcon, PlanIcon, PlusIcon, SidebarIcon } from './Icons';
import { MessageView } from './MessageView';
import { Settings } from './Settings';
import { Sidebar } from './Sidebar';

const NARROW = '(max-width: 760px)';
const ROUTE = /^#\/c\/([A-Za-z0-9_-]{8,64})$/;
const SETTINGS = '#/settings';

/** One icon per starter prompt, in the order the language files list them. */
const STARTER_ICONS = [IdeaIcon, MailIcon, CodeIcon, PlanIcon];

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function ChatScreen({ session, onSignOut }: { session: Session; onSignOut: (why?: string) => void }) {
  const t = useStrings();
  const chat = useChat(session, onSignOut);
  const { activeId, messages, busy, open, newChat, stop } = chat;

  const [sidebar, setSidebar] = useState(() => sidebarOpen() && !window.matchMedia(NARROW).matches);
  const [zoom, setZoom] = useState<string | null>(null);
  const [viewing, setViewing] = useState<DocFile | null>(null);
  const [inSettings, setInSettings] = useState(() => window.location.hash === SETTINGS);
  const [dropping, setDropping] = useState(false);
  const composer = useRef<ComposerHandle>(null);

  const toggleSidebar = useCallback((show: boolean) => {
    setSidebar(show);
    if (!window.matchMedia(NARROW).matches) rememberSidebar(show);
  }, []);
  const closeIfNarrow = () => {
    if (window.matchMedia(NARROW).matches) setSidebar(false);
  };

  // ---- the address bar names the open conversation, so reload and Back work ----
  const current = useRef(activeId);
  current.current = activeId;
  useEffect(() => {
    const follow = () => {
      // Settings sits over the open conversation without closing it.
      const settings = window.location.hash === SETTINGS;
      setInSettings(settings);
      if (settings) return;
      const id = ROUTE.exec(window.location.hash)?.[1] ?? null;
      if (id === current.current) return;
      if (id) void open(id);
      else newChat();
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [open, newChat]);

  // When the conversation changes without navigation (first message of a new
  // chat, or the open chat being deleted), bring the address in line.
  const shown = useRef(activeId);
  useEffect(() => {
    if (shown.current === activeId) return;
    shown.current = activeId;
    const want = activeId ? `#/c/${activeId}` : '#/';
    if ((window.location.hash || '#/') !== want) window.history.pushState(null, '', want);
  }, [activeId]);

  const goNew = useCallback(() => {
    if (current.current === null && window.location.hash !== SETTINGS) newChat();
    else {
      if (current.current === null) newChat();
      window.location.hash = '#/';
    }
    closeIfNarrow();
    composer.current?.focus();
  }, [newChat]);
  const goTo = (id: string) => {
    window.location.hash = `#/c/${id}`;
    closeIfNarrow();
  };
  const openSettings = () => {
    window.location.hash = SETTINGS;
    closeIfNarrow();
  };
  const closeSettings = () => {
    window.location.hash = current.current ? `#/c/${current.current}` : '#/';
  };

  // ---- keep the newest text in view, unless the reader has scrolled up ----
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const toBottom = (smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    following.current = near;
    setAway(!near);
  };
  useLayoutEffect(() => {
    if (following.current) toBottom();
  }, [messages]);
  useEffect(() => {
    following.current = true;
    setAway(false);
  }, [activeId]);

  const send = (text: string, images: string[], files: DocFile[], job: File[] | null, mode: Mode | null) => {
    following.current = true;
    chat.send(text, images, files, job, mode);
  };

  /** Saves a file the model produced to the user's device. */
  const download = useCallback(
    async (file: OutputFile) => {
      try {
        const bytes = file.data ? Uint8Array.from(atob(file.data), (ch) => ch.charCodeAt(0)) : file.id ? await api.file(session, file.id) : null;
        if (!bytes) return chat.setNotice(t.fileGone);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: file.type || 'application/octet-stream' }));
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      } catch (e) {
        chat.setNotice(e instanceof Error && e.message ? e.message : t.somethingWrong);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, t],
  );

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoom) setZoom(null);
        else if (viewing) setViewing(null);
        else if (busy) stop();
        else if (window.location.hash === SETTINGS) closeSettings();
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        goNew();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, stop, zoom, viewing, goNew]);

  const title = chat.conversations.find((c) => c.id === activeId)?.title?.trim();
  useEffect(() => {
    document.title = inSettings ? `${t.settings} · parley` : title ? `${title} · parley` : 'parley';
  }, [title, inSettings, t]);

  const empty = !activeId && !messages.length;
  const lastKey = messages.at(-1)?.key;

  return (
    <div className={`app${sidebar ? '' : ' sidebar-hidden'}`}>
      {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
      {sidebar && (
        <Sidebar
          conversations={chat.conversations}
          loaded={chat.loaded}
          activeId={activeId}
          me={chat.me}
          onNew={goNew}
          onOpen={goTo}
          onRename={chat.rename}
          onRemove={chat.remove}
          onSettings={openSettings}
          settingsOpen={inSettings}
          onCollapse={() => toggleSidebar(false)}
        />
      )}

      {inSettings && (
        <main className="chat">
          {!sidebar && (
            <header className="chat-head floating">
              <button type="button" className="ghost" data-action="show-sidebar" onClick={() => toggleSidebar(true)} aria-label={t.showSidebar} title={t.showSidebar}><SidebarIcon /></button>
            </header>
          )}
          <Settings session={session} me={chat.me} models={chat.models} onClose={closeSettings} onSignOut={() => onSignOut()} onDeletedAll={chat.startAfresh} />
        </main>
      )}

      <main
        hidden={inSettings}
        className={`chat${dropping ? ' dropping' : ''}${empty ? ' empty' : ''}`}
        onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
        onDrop={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(false); composer.current?.addFiles([...e.dataTransfer.files]); } }}
      >
        <header className="chat-head">
          {!sidebar && (
            <>
              <button type="button" className="ghost" data-action="show-sidebar" onClick={() => toggleSidebar(true)} aria-label={t.showSidebar} title={t.showSidebar}><SidebarIcon /></button>
              <button type="button" className="ghost" onClick={goNew} aria-label={t.newChat} title={t.newChat}><PlusIcon /></button>
            </>
          )}
          <label className="model-pick" title={t.model}>
            <select className="model" value={chat.model} onChange={(e) => chat.setModel(e.target.value)} aria-label={t.model} disabled={busy || !chat.models.length}>
              {!chat.models.length && <option value="">{t.noModelsShort}</option>}
              {chat.models.map((m) => <option key={m.id} value={m.id}>{m.id.split('/').pop()}</option>)}
            </select>
            <ChevronIcon />
          </label>
          {!empty && <h1 title={title}>{title ?? t.untitled}</h1>}
        </header>

        {/* With no conversation open, the greeting and the composer sit together in the middle of the page. */}
        {empty ? (
          <div className="welcome">
            <div className="mark"><img src="/icon.svg" width="44" height="44" alt="" /><span>parley</span></div>
            <h2>
              <strong>{t.greeting(new Date().getHours(), chat.me?.name)}</strong>{' '}
              <span>{chat.loaded && !chat.models.length ? t.noModels : t.welcomeAsk}</span>
            </h2>
          </div>
        ) : (
          <div className="scroller" ref={scroller} onScroll={onScroll}>
            <div className="thread">
              {chat.opening && <p className="loading">{t.loadingConversation}</p>}
              {messages.map((m) => (
                <MessageView key={m.key} message={m} isLast={m.key === lastKey} busy={busy} onRetry={chat.retry} onEdit={chat.edit} onZoom={setZoom} onOpenFile={setViewing} onDownload={download} />
              ))}
            </div>
          </div>
        )}

        <div className="dock">
          {away && !empty && (
            <button type="button" className="to-bottom" onClick={() => toBottom(true)} aria-label={t.scrollToLatest} title={t.scrollToLatest}><DownIcon /></button>
          )}
          {chat.notice && (
            <div className="notice" role="alert">
              <span>{chat.notice}</span>
              <button type="button" className="ghost" onClick={chat.dismissNotice} aria-label={t.dismiss}><CloseIcon /></button>
            </div>
          )}
          <Composer ref={composer} model={chat.model} canWorkOnFiles={chat.model.startsWith('anthropic/')} canResearch={/^(anthropic|openai)\//.test(chat.model)} canImage={Boolean(chat.imageModel)} busy={busy} disabled={chat.opening} onSend={send} onStop={stop} onProblem={chat.setNotice} />
        </div>

        {empty && (
          <div className="starters">
            {t.starters.map((s, i) => {
              const StarterIcon = STARTER_ICONS[i % STARTER_ICONS.length]!;
              return (
                <button type="button" key={s} onClick={() => composer.current?.fill(s)}>
                  <i className={`tint tint-${i % 4}`} aria-hidden="true"><StarterIcon /></i>
                  {s}
                </button>
              );
            })}
          </div>
        )}
        <p className="fineprint">{t.fineprint}</p>
        {dropping && <div className="drop-hint">{t.dropHint}</div>}
      </main>

      {viewing && (
        <div className="lightbox" role="dialog" aria-label={viewing.name} onClick={() => setViewing(null)}>
          <div className="file-view" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{viewing.name}</strong>
              <span className="hint">{t.fileViewHint}</span>
              <button type="button" className="ghost" onClick={() => setViewing(null)} aria-label={t.close}><CloseIcon /></button>
            </header>
            <pre>{viewing.text}</pre>
          </div>
        </div>
      )}

      {zoom && (
        <div className="lightbox" role="dialog" aria-label={t.image} onClick={() => setZoom(null)}>
          <img src={zoom} alt="" />
        </div>
      )}
    </div>
  );
}
