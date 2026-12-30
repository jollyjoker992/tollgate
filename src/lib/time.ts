import type { ConversationMeta } from './types';

export interface Group {
  label: string;
  items: ConversationMeta[];
}

const DAY = 86_400_000;

/** Groups conversations (already newest first) under the headings chat apps use. */
export function groupByRecency(conversations: ConversationMeta[], now: number): Group[] {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const label = (at: number): string => {
    if (at >= midnight) return 'Today';
    if (at >= midnight - DAY) return 'Yesterday';
    if (at >= midnight - 7 * DAY) return 'Previous 7 days';
    if (at >= midnight - 30 * DAY) return 'Previous 30 days';
    return 'Older';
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

export function greeting(now: Date): string {
  const hour = now.getHours();
  return hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
