import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, streamChat } from './lib/api';
import type { DocFile } from './lib/documents';
import { strings } from './lib/i18n';
import { assistantMessage, toHistory, userMessage } from './lib/messages';
import { settings } from './lib/settings';
import { lastModel, rememberModel } from './lib/storage';
import type { ChatMessage, ConversationMeta, Me, Model } from './lib/types';
import { listConversations, loadConversation, loadDetails, removeConversation, saveConversation, saveDetails, type Details, type Vault } from './lib/vault';

const message = (e: unknown): string => (e instanceof Error && e.message ? e.message : strings().somethingWrong);

/** Messages worth keeping: not a failed reply, not one still being written, not an empty one. */
const keepable = (m: ChatMessage): boolean => m.state !== 'error' && m.state !== 'streaming' && (m.role === 'user' || Boolean(m.text) || m.images.length > 0);

/** What the app knows about a conversation's stored copy. */
interface Stored {
  details: Details;
  /** Keys of the messages already saved, in order: what the server holds. */
  saved: string[];
}

/**
 * All chat state for one signed-in, unlocked session: the conversation list,
 * the open conversation and its messages, the model, and the reply being
 * streamed. Conversations are stored through the vault, encrypted on this
 * device; the gateway only relays each request to the model.
 */
export function useChat(vault: Vault, onSignedOut: (why: string) => void) {
  const { session } = vault;
  const [me, setMe] = useState<Me | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModelState] = useState('');
  const [conversations, setConversations] = useState<ConversationMeta[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** Model of the conversation just opened; applied once the model list knows it. */
  const [wantedModel, setWantedModel] = useState<string | null>(null);

  // The latest values, for callbacks that outlive the render they were made in.
  const live = useRef({
    messages, activeId, model, busy, models,
    abort: null as AbortController | null,
    opens: 0,
    stored: new Map<string, Stored>(),
  });
  Object.assign(live.current, { messages, activeId, model, busy, models });

  /** The model a new chat starts with: the chosen default if there is one and it is still available. */
  const startingModel = (available: Model[]): string => {
    const has = (id: string) => Boolean(id) && available.some((m) => m.id === id);
    const preferred = settings().defaultModel;
    const last = lastModel();
    return has(preferred) ? preferred : has(last) ? last : (available[0]?.id ?? '');
  };

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) onSignedOut(e.message);
      else setNotice(message(e));
    },
    [onSignedOut],
  );

  const refresh = useCallback(async () => {
    try {
      const [who, list] = await Promise.all([api.me(session), listConversations(vault)]);
      setMe(who);
      setConversations(list);
    } catch (e) {
      fail(e);
    }
  }, [session, vault, fail]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [who, list, available] = await Promise.all([api.me(session), listConversations(vault), api.models(session)]);
        if (cancelled) return;
        setMe(who);
        setConversations(list);
        setModels(available);
        setModelState((current) => current || startingModel(available));
      } catch (e) {
        if (!cancelled) fail(e);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
      live.current.abort?.abort();
    };
  }, [session, vault, fail]);

  useEffect(() => {
    if (wantedModel && models.some((m) => m.id === wantedModel)) setModelState(wantedModel);
  }, [wantedModel, models]);

  const setModel = useCallback((id: string) => {
    setModelState(id);
    setWantedModel(null);
    rememberModel(id);
  }, []);

  const stop = useCallback(() => live.current.abort?.abort(), []);

  const newChat = useCallback(() => {
    live.current.abort?.abort();
    live.current.opens++;
    setActiveId(null);
    setMessages([]);
    setOpening(false);
    setNotice(null);
    setWantedModel(null);
    const preferred = settings().defaultModel;
    if (preferred && live.current.models.some((m) => m.id === preferred)) setModelState(preferred);
  }, []);

  const open = useCallback(
    async (id: string) => {
      live.current.abort?.abort();
      const token = ++live.current.opens;
      setActiveId(id);
      setMessages([]);
      setNotice(null);
      setOpening(true);
      try {
        const found = await loadConversation(vault, id);
        if (token !== live.current.opens) return;
        if (!found) {
          setActiveId(null);
          setNotice(strings().conversationGone);
          return;
        }
        live.current.stored.set(id, { details: found.details, saved: found.messages.filter(keepable).map((m) => m.key) });
        setMessages(found.messages);
        setWantedModel(found.details.model);
      } catch (e) {
        if (token === live.current.opens) fail(e);
      } finally {
        if (token === live.current.opens) setOpening(false);
      }
    },
    [vault, fail],
  );

  /**
   * Saves a conversation's current messages, encrypted. Only what changed
   * goes up: messages that are already stored, in the same order, are left.
   */
  const persist = useCallback(
    async (id: string, all: ChatMessage[]) => {
      const record = live.current.stored.get(id);
      if (!record) return;
      const keep = all.filter(keepable);
      const keys = keep.map((m) => m.key);
      let same = 0;
      while (same < keys.length && same < record.saved.length && keys[same] === record.saved[same]) same++;
      try {
        await saveConversation(vault, id, record.details, keep, same);
        record.saved = keys;
      } catch (e) {
        fail(e);
      }
    },
    [vault, fail],
  );

  /** Streams a reply to `history` (which ends with the user's message), then saves the conversation. */
  const run = useCallback(
    async (history: ChatMessage[], conversationId: string) => {
      const record = live.current.stored.get(conversationId);
      const used = live.current.model;
      if (record) record.details = { ...record.details, model: used };
      const reply = assistantMessage('', [], 'streaming', used);
      setMessages([...history, reply]);
      setBusy(true);
      setNotice(null);
      const abort = new AbortController();
      live.current.abort = abort;

      let text = '';
      const images: string[] = [];
      let frame = 0;
      const current = (state: ChatMessage['state'], error?: string): ChatMessage => ({ ...reply, text, images: [...images], state, error, wire: { role: 'assistant', content: text } });
      const paint = (state: ChatMessage['state'], error?: string) => {
        const next = current(state, error);
        setMessages((shown) => shown.map((m) => (m.key === reply.key ? next : m)));
        return next;
      };
      // Text arrives faster than it is worth drawing: draw at most once per frame.
      const schedule = () => {
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          paint('streaming');
        });
      };

      let ended: ChatMessage | null = null;
      try {
        await streamChat(session, {
          model: used,
          messages: [...(record?.details.system ? [record.details.system] : []), ...toHistory(history)],
          signal: abort.signal,
          onText: (chunk) => {
            text += chunk;
            schedule();
          },
          onImage: (url) => {
            images.push(url);
            schedule();
          },
        });
        cancelAnimationFrame(frame);
        ended = paint('done');
      } catch (e) {
        cancelAnimationFrame(frame);
        if (abort.signal.aborted) ended = paint('stopped');
        else if (e instanceof ApiError && e.status === 401) onSignedOut(e.message);
        else ended = paint('error', message(e));
      } finally {
        if (live.current.abort === abort) live.current.abort = null;
        setBusy(false);
        // Even when the reply failed, the question is kept.
        if (ended) await persist(conversationId, [...history, ended]);
        void refresh(); // order, titles and budget
      }
    },
    [session, refresh, onSignedOut, persist],
  );

  const send = useCallback(
    (text: string, images: string[], files: DocFile[] = []) => {
      const now = live.current;
      if (now.busy || !now.model || (!text && !images.length && !files.length)) return;
      let id = now.activeId;
      if (!id) {
        id = crypto.randomUUID();
        const title = (text.replace(/\s+/g, ' ').slice(0, 80) || files.map((f) => f.name).join(', ').slice(0, 80) || strings().imageTitle).trim();
        // Custom instructions are fixed when a chat starts, so later changes only reach new chats.
        const instructions = settings().instructions.trim();
        now.stored.set(id, { details: { title, model: now.model, system: instructions ? { role: 'system', content: instructions } : null }, saved: [] });
        setActiveId(id);
        setConversations((list) => [{ id: id!, title, model: now.model, message_count: 0, updated_at: Date.now() }, ...list]);
      }
      void run([...now.messages.filter((m) => m.state !== 'error'), userMessage(text, images, files)], id);
    },
    [run],
  );

  /** Asks again for the last reply. */
  const retry = useCallback(() => {
    const now = live.current;
    const lastUser = now.messages.findLastIndex((m) => m.role === 'user');
    if (now.busy || !now.activeId || lastUser < 0) return;
    void run(now.messages.slice(0, lastUser + 1), now.activeId);
  }, [run]);

  /** Replaces a message the user sent and continues the conversation from there. */
  const edit = useCallback(
    (key: string, text: string) => {
      const now = live.current;
      const index = now.messages.findIndex((m) => m.key === key);
      const original = now.messages[index];
      if (now.busy || !now.activeId || !original || original.role !== 'user') return;
      void run([...now.messages.slice(0, index), userMessage(text, original.images, original.files)], now.activeId);
    },
    [run],
  );

  const rename = useCallback(
    async (id: string, title: string) => {
      setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
      try {
        const record = live.current.stored.get(id);
        const details = record?.details ?? (await loadDetails(vault, id));
        if (!details) return;
        const next = { ...details, title };
        if (record) record.details = next;
        await saveDetails(vault, id, next);
      } catch (e) {
        fail(e);
        void refresh();
      }
    },
    [vault, fail, refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await removeConversation(vault, id);
        live.current.stored.delete(id);
        setConversations((list) => list.filter((c) => c.id !== id));
        if (live.current.activeId === id) newChat();
      } catch (e) {
        fail(e);
      }
    },
    [vault, fail, newChat],
  );

  /** After the user deletes everything: an empty app, with fresh numbers. */
  const startAfresh = useCallback(() => {
    newChat();
    live.current.stored.clear();
    setConversations([]);
    void refresh();
  }, [newChat, refresh]);

  return {
    startAfresh,
    me, models, model, setModel, conversations, loaded,
    activeId, messages, opening, busy, notice, dismissNotice: () => setNotice(null), setNotice,
    newChat, open, send, stop, retry, edit, rename, remove,
  };
}

export type Chat = ReturnType<typeof useChat>;
