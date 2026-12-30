import { sseEvents } from './sse';
import type { ConversationMeta, Me, Model, Session, WireMessage } from './types';

export const CONVERSATION_HEADER = 'x-tollgate-conversation-id';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** A message a person can act on, for the failures the gateway reports by status. */
function explain(status: number, serverMessage: string | undefined): string {
  if (status === 401) return 'This key is not valid any more. Sign in again.';
  if (status === 402) return serverMessage ?? 'Your monthly budget is used up.';
  if (status === 413) return 'That message is too large to send. Try fewer or smaller images.';
  return serverMessage ?? `The server answered with an error (${status}).`;
}

async function failure(res: Response): Promise<ApiError> {
  let message: string | undefined;
  try {
    const body = await res.json();
    message = typeof body?.error?.message === 'string' ? body.error.message : typeof body?.error === 'string' ? body.error : undefined;
  } catch {
    // no readable body
  }
  return new ApiError(res.status, explain(res.status, message));
}

async function request(session: Session, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(session.server + path, {
      ...init,
      headers: { 'x-api-key': session.key, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'Could not reach the server. Check your connection.');
  }
  if (!res.ok) throw await failure(res);
  return res;
}

const json = async <T>(session: Session, path: string, init?: RequestInit): Promise<T> => (await request(session, path, init)).json();

export interface StoredMessage {
  seq: number;
  role: string;
  message: WireMessage;
  model?: string | null;
  complete?: boolean;
}

export interface StoredConversation extends ConversationMeta {
  messages: StoredMessage[];
  next_after: number | null;
}

export const api = {
  me: (s: Session) => json<Me>(s, '/v1/me'),
  models: async (s: Session) => (await json<{ data: Model[] }>(s, '/v1/models')).data,
  conversations: async (s: Session) => (await json<{ conversations: ConversationMeta[] }>(s, '/v1/conversations?limit=200')).conversations,
  /** One conversation with its files in place, so it can be shown and continued. */
  conversation: (s: Session, id: string) => json<StoredConversation>(s, `/v1/conversations/${encodeURIComponent(id)}?files=inline`),
  rename: (s: Session, id: string, title: string) =>
    json<unknown>(s, `/v1/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  remove: (s: Session, id: string) => json<unknown>(s, `/v1/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export interface ChatRequest {
  conversationId: string;
  model: string;
  messages: WireMessage[];
  signal: AbortSignal;
  onText: (chunk: string) => void;
  onImage: (url: string) => void;
}

/** Sends the conversation and streams the reply. Resolves when the reply is complete. */
export async function streamChat(session: Session, req: ChatRequest): Promise<void> {
  const res = await request(session, '/v1/chat/completions', {
    method: 'POST',
    signal: req.signal,
    headers: { [CONVERSATION_HEADER]: req.conversationId },
    body: JSON.stringify({ model: req.model, messages: req.messages, stream: true }),
  });
  if (!res.body) throw new ApiError(0, 'The server sent an empty reply.');

  for await (const event of sseEvents(res.body)) {
    if (event?.error) {
      throw new ApiError(0, typeof event.error?.message === 'string' ? event.error.message : 'The model stopped with an error.');
    }
    const delta = event?.choices?.[0]?.delta;
    if (typeof delta?.content === 'string' && delta.content) req.onText(delta.content);
    if (Array.isArray(delta?.images)) {
      for (const image of delta.images) if (typeof image?.image_url?.url === 'string') req.onImage(image.image_url.url);
    }
  }
}
