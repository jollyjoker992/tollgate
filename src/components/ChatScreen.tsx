import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { DocFile } from '../lib/documents';
import { rememberSidebar, sidebarOpen } from '../lib/storage';
import { greeting } from '../lib/time';
import type { Session } from '../lib/types';
import { useChat } from '../useChat';
import { Composer, type ComposerHandle } from './Composer';
import { CloseIcon, DownIcon, PlusIcon, SidebarIcon } from './Icons';
import { MessageView } from './MessageView';
import { Sidebar } from './Sidebar';

const NARROW = '(max-width: 760px)';
const ROUTE = /^#\/c\/([A-Za-z0-9_-]{8,64})$/;
const STARTERS = [
  'Explain something I should understand better',
  'Help me write a clear, short email',
  'Review this code for bugs',
  'Plan my week from a list of tasks',
];

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function ChatScreen({ session, onSignOut }: { session: Session; onSignOut: (why?: string) => void }) {
  const chat = useChat(session, onSignOut);
  const { activeId, messages, busy, open, newChat, stop } = chat;

  const [sidebar, setSidebar] = useState(() => sidebarOpen() && !window.matchMedia(NARROW).matches);
  const [zoom, setZoom] = useState<string | null>(null);
  const [viewing, setViewing] = useState<DocFile | null>(null);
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
    if (current.current === null) newChat();
    else window.location.hash = '#/';
    closeIfNarrow();
    composer.current?.focus();
  }, [newChat]);
  const goTo = (id: string) => {
    window.location.hash = `#/c/${id}`;
    closeIfNarrow();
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

  const send = (text: string, images: string[], files: DocFile[]) => {
    following.current = true;
    chat.send(text, images, files);
  };

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoom) setZoom(null);
        else if (viewing) setViewing(null);
        else if (busy) stop();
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
    document.title = title ? `${title} · parley` : 'parley';
  }, [title]);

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
          onSignOut={() => onSignOut()}
          onCollapse={() => toggleSidebar(false)}
        />
      )}

      <main
        className={`chat${dropping ? ' dropping' : ''}`}
        onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
        onDrop={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(false); composer.current?.addFiles([...e.dataTransfer.files]); } }}
      >
        <header className="chat-head">
          {!sidebar && (
            <>
              <button type="button" className="ghost" onClick={() => toggleSidebar(true)} aria-label="Show sidebar" title="Show sidebar"><SidebarIcon /></button>
              <button type="button" className="ghost" onClick={goNew} aria-label="New chat" title="New chat"><PlusIcon /></button>
            </>
          )}
          <h1 title={title}>{title ?? (empty ? '' : 'New chat')}</h1>
        </header>

        <div className="scroller" ref={scroller} onScroll={onScroll}>
          {empty ? (
            <div className="welcome">
              <h2>{greeting(new Date())}{chat.me ? `, ${chat.me.name.split(' ')[0]}` : ''}.</h2>
              <p className="muted">
                {chat.loaded && !chat.models.length ? 'No models are available for your key yet. Ask whoever gave you the key.' : 'What would you like to work on?'}
              </p>
              <div className="starters">
                {STARTERS.map((s) => <button type="button" key={s} onClick={() => composer.current?.fill(s)}>{s}</button>)}
              </div>
            </div>
          ) : (
            <div className="thread">
              {chat.opening && <p className="loading">Loading conversation…</p>}
              {messages.map((m) => (
                <MessageView key={m.key} message={m} isLast={m.key === lastKey} busy={busy} onRetry={chat.retry} onEdit={chat.edit} onZoom={setZoom} onOpenFile={setViewing} />
              ))}
            </div>
          )}
        </div>

        <div className="dock">
          {away && !empty && (
            <button type="button" className="to-bottom" onClick={() => toBottom(true)} aria-label="Scroll to latest"><DownIcon /></button>
          )}
          {chat.notice && (
            <div className="notice" role="alert">
              <span>{chat.notice}</span>
              <button type="button" className="ghost" onClick={chat.dismissNotice} aria-label="Dismiss"><CloseIcon /></button>
            </div>
          )}
          <Composer
            ref={composer}
            models={chat.models}
            model={chat.model}
            busy={busy}
            disabled={chat.opening}
            onModel={chat.setModel}
            onSend={send}
            onStop={stop}
            onProblem={chat.setNotice}
          />
          <p className="fineprint">Replies are written by AI and can be wrong. Check anything important.</p>
        </div>
        {dropping && <div className="drop-hint">Drop files to attach</div>}
      </main>

      {viewing && (
        <div className="lightbox" role="dialog" aria-label={viewing.name} onClick={() => setViewing(null)}>
          <div className="file-view" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{viewing.name}</strong>
              <span className="hint">The text read from this file, as the model receives it</span>
              <button type="button" className="ghost" onClick={() => setViewing(null)} aria-label="Close"><CloseIcon /></button>
            </header>
            <pre>{viewing.text}</pre>
          </div>
        </div>
      )}

      {zoom && (
        <div className="lightbox" role="dialog" aria-label="Image" onClick={() => setZoom(null)}>
          <img src={zoom} alt="" />
        </div>
      )}
    </div>
  );
}
