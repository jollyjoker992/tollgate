import type { ConversationMeta } from './types';

/** A heading in the history list; the text for it comes from the language files. */
export type Recency = 'today' | 'yesterday' | 'last7' | 'last30' | 'older';

export interface Group {
  label: Recency;
  items: ConversationMeta[];
}

const DAY = 86_400_000;

/** Groups conversations (already newest first) under the headings chat apps use. */
export function groupByRecency(conversations: ConversationMeta[], now: number): Group[] {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const label = (at: number): Recency => {
    if (at >= midnight) return 'today';
    if (at >= midnight - DAY) return 'yesterday';
    if (at >= midnight - 7 * DAY) return 'last7';
    if (at >= midnight - 30 * DAY) return 'last30';
    return 'older';
  };
  const groups: Group[] = [];
  for (const conversation of conversations) {
    const name = label(conversation.updated_at);
    const last = groups.at(-1);
    if (last?.label === name) last.items.push(conversation);
    else groups.push({ label: name, items: [conversation] });
  }
  return groups;
}
