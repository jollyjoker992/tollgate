import { useEffect, useMemo, useRef, useState } from 'react';
import { groupByRecency } from '../lib/time';
import type { ConversationMeta, Me } from '../lib/types';
import { MoreIcon, PlusIcon, SearchIcon, SidebarIcon, SignOutIcon } from './Icons';

interface Props {
  conversations: ConversationMeta[];
  loaded: boolean;
  activeId: string | null;
  me: Me | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRemove: (id: string) => void;
  onSignOut: () => void;
  onCollapse: () => void;
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Budget({ me }: { me: Me }) {
  const used = me.budget_usd > 0 ? Math.min(100, (me.spent_usd / me.budget_usd) * 100) : 100;
  const state = used >= 100 ? 'bad' : used >= 80 ? 'warn' : '';
  return (
    <div className={`budget ${state}`} title={`${usd(me.spent_usd)} of ${usd(me.budget_usd)} used in ${me.period}`}>
      <div className="budget-text">
        <span>{usd(me.remaining_usd)} left</span>
        <span className="muted">of {usd(me.budget_usd)}</span>
      </div>
      <div className="budget-track" role="img" aria-label={`${Math.round(used)}% of this month's budget used`}>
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
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const title = conversation.title?.trim() || 'New chat';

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
          aria-label="Conversation title"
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
      <button type="button" className="row-more ghost" aria-label={`Options for ${title}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((open) => !open)}>
        <MoreIcon />
      </button>
      {menu && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setMenu(false); setRenaming(true); }}>Rename</button>
          <button type="button" role="menuitem" className="danger" onClick={() => (confirming ? (setMenu(false), onRemove()) : setConfirming(true))}>
            {confirming ? 'Click again to delete' : 'Delete'}
          </button>
        </div>
      )}
    </li>
  );
}

export function Sidebar({ conversations, loaded, activeId, me, onNew, onOpen, onRename, onRemove, onSignOut, onCollapse }: Props) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groupByRecency(q ? conversations.filter((c) => (c.title ?? '').toLowerCase().includes(q)) : conversations, Date.now());
  }, [conversations, query]);

  return (
    <aside className="sidebar" aria-label="Conversations">
      <div className="sidebar-head">
        <span className="brand">parley</span>
        <button type="button" className="ghost" onClick={onCollapse} aria-label="Hide sidebar" title="Hide sidebar"><SidebarIcon /></button>
      </div>
      <button type="button" className="new-chat" onClick={onNew}><PlusIcon /> New chat</button>
      <label className="search">
        <SearchIcon />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
      </label>

      <nav className="history">
        {groups.map((group) => (
          <section key={group.label}>
            <h2>{group.label}</h2>
            <ul>
              {group.items.map((c) => (
                <Row key={c.id} conversation={c} active={c.id === activeId} onOpen={() => onOpen(c.id)} onRename={(title) => onRename(c.id, title)} onRemove={() => onRemove(c.id)} />
              ))}
            </ul>
          </section>
        ))}
        {loaded && !groups.length && <p className="history-empty">{query ? 'No chats match.' : 'Your chats will appear here.'}</p>}
      </nav>

      {me && (
        <div className="sidebar-foot">
          <Budget me={me} />
          <div className="account">
            <span className="avatar" aria-hidden="true">{me.name.trim().charAt(0).toUpperCase() || '?'}</span>
            <span className="account-name" title={me.name}>{me.name}</span>
            <button type="button" className="ghost" onClick={onSignOut} aria-label="Sign out" title="Sign out"><SignOutIcon /></button>
          </div>
        </div>
      )}
    </aside>
  );
}
