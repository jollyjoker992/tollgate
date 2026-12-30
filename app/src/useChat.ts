import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, streamChat } from './lib/api';
import { strings } from './lib/i18n';
import { assistantMessage, fromWire, jobMessage, toHistory, userMessage, withJobFiles, withModes } from './lib/messages';
import { settings } from './lib/settings';
import { lastModel, rememberModel } from './lib/storage';
import type { DocFile } from './lib/documents';
import type { Activity, ChatMessage, ConversationMeta, Me, Mode, Model, OutputFile, Session, WireMessage } from './lib/types';

/** Image models make pictures and cannot chat: they are kept out of the model picker and used by "Create image". */
const isImageModel = (m: Model): boolean => m.owned_by === 'openai' && /image/i.test(m.id);

const message = (e: unknown): string => (e instanceof Error && e.message ? e.message : strings().somethingWrong);

/**
 * All chat state for one signed-in session: the conversation list, the open
 * conversation and its messages, the model, and the reply being streamed.
 */
/** Steps are a sentence or two; text longer than this is taken to be the answer and shown as it arrives. */
const STEP_HOLD = 280;

export function useChat(session: Session, onSignedOut: (why: string) => void) {
  const [me, setMe] = useState<Me | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [imageModel, setImageModel] = useState('');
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
    messages, activeId, model, busy, models, conversations,
    abort: null as AbortController | null,
    opens: 0,
    /** The model used by "Create image"; empty if the user has none. */
    imageModel: '',
    /**
     * The open conversation's system message (the user's custom instructions
     * as they were when it started). Sent back unchanged every turn, so the
     * gateway sees the same conversation and later edits to the instructions
     * only reach new chats.
     */
    system: null as WireMessage | null,
  });
  Object.assign(live.current, { messages, activeId, model, busy, models, conversations });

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
        const chatModels = available.filter((m) => !isImageModel(m));
        live.current.imageModel = available.find(isImageModel)?.id ?? '';
        setImageModel(live.current.imageModel);
        setModels(chatModels);
        setModelState((current) => current || startingModel(chatModels));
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
          withModes(stored.messages.map((m) => fromWire(m.message, m.model, m.complete !== false)).filter((m): m is ChatMessage => m !== null)),
        );
        // A chat whose last turn made a picture is continued with the chat model in use, not the image model.
        if (stored.model !== live.current.imageModel) setWantedModel(stored.model);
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

  /**
   * The real files of file jobs sent from this page, by message key. They are
   * kept only in memory (so a job can be tried again), never stored.
   */
  const jobFiles = useRef(new Map<string, File[]>());

  /**
   * Streams a reply to `history` (which ends with the user's message). `title`
   * names a conversation this starts. If that message is a file job, its real
   * files go inside this one request.
   */
  const run = useCallback(
    async (history: ChatMessage[], conversationId: string, title?: string) => {
      const asked = history.at(-1)!;
      let jobLast: WireMessage | undefined;
      if (asked.sent?.length) {
        const files = jobFiles.current.get(asked.key);
        // After a reload the files are no longer here; they were never stored.
        if (!files) return setNotice(strings().attachAgain);
        const dataUrl = (file: File) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).replace(/^data:[^;,]*/, `data:${file.type || 'application/octet-stream'}`));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
        jobLast = withJobFiles(asked.wire, await Promise.all(files.map(async (file) => ({ name: file.name, dataUrl: await dataUrl(file) }))));
      }

      const mode = asked.mode === 'image' && !live.current.imageModel ? undefined : asked.mode;
      const using = mode === 'image' ? live.current.imageModel : live.current.model;
      const reply = assistantMessage('', [], 'streaming', using);
      setMessages([...history, reply]);
      setBusy(true);
      setNotice(null);
      const abort = new AbortController();
      live.current.abort = abort;

      let answered = false;
      let text = '';
      const images: string[] = [];
      const outputs: OutputFile[] = [];
      const steps: string[] = [];
      let sources: { url: string; title: string }[] = [];
      let working: Activity | undefined = mode === 'image' ? 'image' : undefined;
      let frame = 0;
      // While tools are in play, fresh text may turn out to be a step rather than the answer.
      // Hold a short opening back until that is settled, so a step never shows as the answer first.
      const usesTools = Boolean(jobLast) || mode === 'research';
      const paint = (state: ChatMessage['state'], error?: string) =>
        setMessages((current) =>
          current.map((m) =>
            m.key === reply.key
              ? { ...m, text: usesTools && state === 'streaming' && text.length < STEP_HOLD ? '' : text, images: [...images], state, error, wire: { role: 'assistant', content: text }, outputs: outputs.length ? [...outputs] : undefined, steps: steps.length ? [...steps] : undefined, sources: sources.length ? sources : undefined, working: state === 'streaming' ? working : undefined }
              : m,
          ),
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
          model: using,
          research: mode === 'research',
          image: mode === 'image',
          onReplace: (whole) => {
            text = whole;
            schedule();
          },
          onSources: (list) => {
            sources = list;
            schedule();
          },
          messages: [...(live.current.system ? [live.current.system] : []), ...(jobLast ? [...toHistory(history.slice(0, -1)), jobLast] : toHistory(history))],
          codeExecution: Boolean(jobLast),
          onWorking: (what) => {
            // What was said so far was a step on the way, not the answer.
            if (text.trim()) steps.push(text.trim());
            text = '';
            working = what;
            schedule();
          },
          onFiles: (files) => {
            outputs.push(...files);
            schedule();
          },
          signal: abort.signal,
          onText: (chunk) => {
            working = undefined;
            text += chunk;
            schedule();
          },
          onImage: (url) => {
            working = undefined;
            images.push(url);
            schedule();
          },
        });
        cancelAnimationFrame(frame);
        // If nothing followed the last run of code, the last step is the answer.
        if (!text.trim() && steps.length) text = steps.pop()!;
        paint('done');
        answered = true;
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
        // A new conversation starts out named after its first message; once it
        // has an answer, the model names it for what it is about.
        if (title && answered && live.current.model && (asked.text.trim() || text.trim())) {
          void api
            .title(session, live.current.model, asked.text.trim() || title, text)
            .then(async (better) => {
              if (!better || better === title) return;
              // Leave a name the user gave it meanwhile alone.
              if (live.current.conversations.find((c) => c.id === conversationId)?.title !== title) return;
              await api.rename(session, conversationId, better);
              setConversations((list) => list.map((c) => (c.id === conversationId && c.title === title ? { ...c, title: better } : c)));
              void refresh(); // the budget, after the naming request
            })
            .catch(() => {}); // the first-message title stays
        }
      }
    },
    [session, refresh, onSignedOut, nameNew],
  );

  const send = useCallback(
    (text: string, images: string[], files: DocFile[] = [], job: File[] | null = null, mode: Mode | null = null) => {
      const now = live.current;
      if (now.busy || !now.model || (!text && !images.length && !files.length && !job?.length)) return;
      let id = now.activeId;
      let title: string | undefined;
      if (!id) {
        id = crypto.randomUUID();
        const instructions = settings().instructions.trim();
        live.current.system = instructions ? { role: 'system', content: instructions } : null;
        title = (text.replace(/\s+/g, ' ').slice(0, 80) || [...files, ...(job ?? [])].map((f) => f.name).join(', ').slice(0, 80) || strings().imageTitle).trim();
        setActiveId(id);
        const placeholder: ConversationMeta = { id, title, model: now.model, message_count: 0, updated_at: Date.now() };
        setConversations((list) => [placeholder, ...list]);
      }
      let message = userMessage(text, images, files);
      if (job?.length) {
        // A file job: the files go once, as they are, inside the request.
        message = jobMessage(text, images, job.map((f) => ({ name: f.name, size: f.size })));
        jobFiles.current.set(message.key, job);
      }
      if (mode) message.mode = mode;
      void run([...now.messages.filter((m) => m.state !== 'error'), message], id, title);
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
      let edited = userMessage(text, original.images, original.files);
      if (original.sent?.length) {
        edited = jobMessage(text, original.images, original.sent);
        const files = jobFiles.current.get(original.key);
        if (files) jobFiles.current.set(edited.key, files);
      }
      if (original.mode) edited.mode = original.mode;
      void run([...now.messages.slice(0, index), edited], now.activeId);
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
    me, models, model, setModel, imageModel, conversations, loaded,
    activeId, messages, opening, busy, notice, dismissNotice: () => setNotice(null), setNotice,
    newChat, open, send, stop, retry, edit, rename, remove,
  };
}

export type Chat = ReturnType<typeof useChat>;
