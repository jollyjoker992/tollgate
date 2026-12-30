import { useEffect, useMemo, useRef, useState } from 'react';
import { useStrings, type Strings } from '../lib/i18n';
import { groupByRecency } from '../lib/time';
import type { ConversationMeta, Me } from '../lib/types';
import { GearIcon, MoreIcon, PlusIcon, SearchIcon, SidebarIcon } from './Icons';

interface Props {
  conversations: ConversationMeta[];
  loaded: boolean;
  activeId: string | null;
  me: Me | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRemove: (id: string) => void;
  onSettings: () => void;
  settingsOpen: boolean;
  onCollapse: () => void;
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Budget({ me, t }: { me: Me; t: Strings }) {
  const used = me.budget_usd > 0 ? Math.min(100, (me.spent_usd / me.budget_usd) * 100) : 100;
  const state = used >= 100 ? 'bad' : used >= 80 ? 'warn' : '';
  return (
    <div className={`budget budget-card ${state}`} title={t.budgetTitle(usd(me.spent_usd), usd(me.budget_usd), me.period)}>
      <div className="budget-caption">{t.budgetCaption}</div>
      <div className="budget-text">
        <span>{t.budgetLeft(usd(me.remaining_usd))}</span>
        <span className="muted">{t.budgetOf(usd(me.budget_usd))}</span>
      </div>
      <div className="budget-track" role="img" aria-label={t.budgetUsed(Math.round(used))}>
        <div className="budget-fill" style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

function Row({ conversation, active, onOpen, onRename, onRemove }: {
  conversation: ConversationMeta;
  active: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onRemove: () => void;
}) {
  const t = useStrings();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const title = conversation.title?.trim() || t.untitled;

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);
  useEffect(() => {
    if (!menu) setConfirming(false);
  }, [menu]);

  if (renaming) {
    return (
      <li className="row editing">
        <input
          autoFocus
          defaultValue={title}
          aria-label={t.conversationTitle}
          maxLength={200}
          onFocus={(e) => e.target.select()}
          onBlur={() => setRenaming(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setRenaming(false);
            if (e.key === 'Enter') {
              const next = e.currentTarget.value.trim();
              if (next && next !== title) onRename(next);
              setRenaming(false);
            }
          }}
        />
      </li>
    );
  }

  return (
    <li ref={ref} className={`row${active ? ' active' : ''}${menu ? ' menu-open' : ''}`}>
      <button type="button" className="row-title" onClick={onOpen} aria-current={active ? 'page' : undefined} title={title}>
        {title}
      </button>
      <button type="button" className="row-more ghost" aria-label={t.optionsFor(title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((open) => !open)}>
        <MoreIcon />
      </button>
      {menu && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setMenu(false); setRenaming(true); }}>{t.rename}</button>
          <button type="button" role="menuitem" className="danger" onClick={() => (confirming ? (setMenu(false), onRemove()) : setConfirming(true))}>
            {confirming ? t.confirmDelete : t.delete}
          </button>
        </div>
      )}
    </li>
  );
}

export function Sidebar({ conversations, loaded, activeId, me, onNew, onOpen, onRename, onRemove, onSettings, settingsOpen, onCollapse }: Props) {
  const t = useStrings();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groupByRecency(q ? conversations.filter((c) => (c.title ?? '').toLowerCase().includes(q)) : conversations, Date.now());
  }, [conversations, query]);

  return (
    <aside className="sidebar" aria-label={t.conversations}>
      <div className="sidebar-head">
        <span className="brand">parley</span>
        <button type="button" className="ghost" onClick={onCollapse} aria-label={t.hideSidebar} title={t.hideSidebar}><SidebarIcon /></button>
      </div>
      <label className="search">
        <SearchIcon />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.searchChats} aria-label={t.searchChats} />
      </label>
      <button type="button" className="new-chat" onClick={onNew}>
        <PlusIcon />
        <span className="label">{t.newChat}</span>
        <kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘⇧O' : 'Ctrl⇧O'}</kbd>
      </button>

      <nav className="history" aria-label={t.history}>
        {groups.map((group) => (
          <section key={group.label}>
            <h2>{t[group.label]}</h2>
            <ul>
              {group.items.map((c) => (
                <Row key={c.id} conversation={c} active={c.id === activeId && !settingsOpen} onOpen={() => onOpen(c.id)} onRename={(title) => onRename(c.id, title)} onRemove={() => onRemove(c.id)} />
              ))}
            </ul>
          </section>
        ))}
        {loaded && !groups.length && <p className="history-empty">{query ? t.noMatch : t.historyEmpty}</p>}
      </nav>

      {me && (
        <div className="sidebar-foot">
          <Budget me={me} t={t} />
          <button type="button" className={`account${settingsOpen ? ' active' : ''}`} data-action="settings" onClick={onSettings} aria-label={`${t.settings}: ${me.name}`} title={t.settings} aria-current={settingsOpen ? 'page' : undefined}>
            <span className="avatar" aria-hidden="true">{me.name.trim().charAt(0).toUpperCase() || '?'}</span>
            <span className="account-name">{me.name}</span>
            <GearIcon />
          </button>
        </div>
      )}
    </aside>
  );
}
