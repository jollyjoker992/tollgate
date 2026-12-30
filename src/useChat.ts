import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, streamChat } from './lib/api';
import { strings } from './lib/i18n';
import { assistantMessage, fromWire, toHistory, userMessage } from './lib/messages';
import { settings } from './lib/settings';
import { lastModel, rememberModel } from './lib/storage';
import type { DocFile } from './lib/documents';
import type { ChatMessage, ConversationMeta, Me, Model, Session, WireMessage } from './lib/types';

const message = (e: unknown): string => (e instanceof Error && e.message ? e.message : strings().somethingWrong);

/**
 * All chat state for one signed-in session: the conversation list, the open
 * conversation and its messages, the model, and the reply being streamed.
 */
export function useChat(session: Session, onSignedOut: (why: string) => void) {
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
    /**
     * The open conversation's system message (the user's custom instructions
     * as they were when it started). Sent back unchanged every turn, so the
     * gateway sees the same conversation and later edits to the instructions
     * only reach new chats.
     */
    system: null as WireMessage | null,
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
      const [who, list] = await Promise.all([api.me(session), api.conversations(session)]);
      setMe(who);
      setConversations(list);
    } catch (e) {
      fail(e);
    }
  }, [session, fail]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [who, list, available] = await Promise.all([api.me(session), api.conversations(session), api.models(session)]);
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
  }, [session, fail]);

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
    live.current.system = null;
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
        const stored = await api.conversation(session, id);
        if (token !== live.current.opens) return;
        const first = stored.messages[0]?.message;
        live.current.system = first?.role === 'system' ? first : null;
        setMessages(
          stored.messages.map((m) => fromWire(m.message, m.model, m.complete !== false)).filter((m): m is ChatMessage => m !== null),
        );
        setWantedModel(stored.model);
      } catch (e) {
        if (token !== live.current.opens) return;
        if (e instanceof ApiError && e.status === 404) {
          setActiveId(null);
          setNotice(strings().conversationGone);
        } else fail(e);
      } finally {
        if (token === live.current.opens) setOpening(false);
      }
    },
    [session, fail],
  );

  /**
   * Names a conversation the app just started. The gateway's own default is
   * the first message's text, which for a message with documents would be the
   * documents' contents. The conversation exists only once its first turn is
   * stored, shortly after the reply ends, so this waits for it.
   */
  const nameNew = useCallback(
    async (id: string, title: string) => {
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          await api.rename(session, id, title);
          return;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) return;
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      }
    },
    [session],
  );

  /** Streams a reply to `history` (which ends with the user's message). `title` names a conversation this starts. */
  const run = useCallback(
    async (history: ChatMessage[], conversationId: string, title?: string) => {
      const reply = assistantMessage('', [], 'streaming', live.current.model);
      setMessages([...history, reply]);
      setBusy(true);
      setNotice(null);
      const abort = new AbortController();
      live.current.abort = abort;

      let text = '';
      const images: string[] = [];
      let frame = 0;
      const paint = (state: ChatMessage['state'], error?: string) =>
        setMessages((current) =>
          current.map((m) => (m.key === reply.key ? { ...m, text, images: [...images], state, error, wire: { role: 'assistant', content: text } } : m)),
        );
      // Text arrives faster than it is worth drawing: draw at most once per frame.
      const schedule = () => {
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          paint('streaming');
        });
      };

      try {
        await streamChat(session, {
          conversationId,
          model: live.current.model,
          messages: [...(live.current.system ? [live.current.system] : []), ...toHistory(history)],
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
        paint('done');
      } catch (e) {
        cancelAnimationFrame(frame);
        if (abort.signal.aborted) paint('stopped');
        else if (e instanceof ApiError && e.status === 401) onSignedOut(e.message);
        else paint('error', message(e));
      } finally {
        if (live.current.abort === abort) live.current.abort = null;
        setBusy(false);
        if (title) await nameNew(conversationId, title);
        void refresh(); // new title, order and budget
      }
    },
    [session, refresh, onSignedOut, nameNew],
  );

  const send = useCallback(
    (text: string, images: string[], files: DocFile[] = []) => {
      const now = live.current;
      if (now.busy || !now.model || (!text && !images.length && !files.length)) return;
      let id = now.activeId;
      let title: string | undefined;
      if (!id) {
        id = crypto.randomUUID();
        const instructions = settings().instructions.trim();
        live.current.system = instructions ? { role: 'system', content: instructions } : null;
        title = (text.replace(/\s+/g, ' ').slice(0, 80) || files.map((f) => f.name).join(', ').slice(0, 80) || strings().imageTitle).trim();
        setActiveId(id);
        const placeholder: ConversationMeta = { id, title, model: now.model, message_count: 0, updated_at: Date.now() };
        setConversations((list) => [placeholder, ...list]);
      }
      void run([...now.messages.filter((m) => m.state !== 'error'), userMessage(text, images, files)], id, title);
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
        await api.rename(session, id, title);
      } catch (e) {
        fail(e);
        void refresh();
      }
    },
    [session, fail, refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await api.remove(session, id);
        setConversations((list) => list.filter((c) => c.id !== id));
        if (live.current.activeId === id) newChat();
      } catch (e) {
        fail(e);
      }
    },
    [session, fail, newChat],
  );

  /** After the user deletes everything: an empty app, with fresh numbers. */
  const startAfresh = useCallback(() => {
    newChat();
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
