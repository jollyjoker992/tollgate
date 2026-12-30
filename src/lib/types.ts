/** A message as the gateway's OpenAI-compatible endpoint takes and returns it. */
export type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface WireMessage {
  role: string;
  content: string | Part[] | null;
  images?: { type?: string; image_url?: { url?: string } }[];
  [key: string]: unknown;
}

/** A message as the app shows it. */
export interface ChatMessage {
  key: string;
  role: 'user' | 'assistant';
  text: string;
  /** Images as URLs the browser can show (data URLs). */
  images: string[];
  /** Documents attached to the message, as the text that was read out of them. */
  files: { name: string; text: string }[];
  /** Images the conversation had that the gateway no longer stores. */
  lostImages: number;
  state: 'done' | 'streaming' | 'stopped' | 'error';
  error?: string;
  model?: string | null;
  /**
   * The exact message to send back as history. Kept verbatim: the gateway
   * recognises unchanged messages by their bytes, so rebuilding one from
   * `text` and `images` could make it look edited.
   */
  wire: WireMessage;
}

export interface ConversationMeta {
  id: string;
  title: string | null;
  model: string | null;
  message_count: number;
  updated_at: number;
}

export interface Model {
  id: string;
  owned_by: string;
}

export interface Me {
  id: string;
  name: string;
  period: string;
  budget_usd: number;
  spent_usd: number;
  remaining_usd: number;
  rpm: number;
  max_output_tokens: number | null;
  allowed_models: string[];
  storage_used_bytes: number;
  storage_limit_bytes: number;
}

export interface Session {
  server: string;
  key: string;
}
