import { useSyncExternalStore } from 'react';

/** The user's preferences for this browser. The language is kept separately, in i18n.ts. */
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  textSize: 'small' | 'default' | 'large';
  /** 'enter': Enter sends and Shift+Enter makes a new line. 'mod-enter': Ctrl/Cmd+Enter sends and Enter makes a new line. */
  sendKey: 'enter' | 'mod-enter';
  /** Model for new chats; empty means whichever was used last. */
  defaultModel: string;
  /** Sent as the system message of every new chat. */
  instructions: string;
}

export const MAX_INSTRUCTIONS = 4000;
const STORAGE_KEY = 'parley.settings';
const DEFAULTS: Settings = { theme: 'system', textSize: 'default', sendKey: 'enter', defaultModel: '', instructions: '' };

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);

/** Reads saved settings, ignoring anything missing or not understood. */
export function parseSettings(json: string | null): Settings {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(json ?? '{}');
    if (parsed && typeof parsed === 'object') raw = parsed;
  } catch {
    // unreadable: start from the defaults
  }
  return {
    theme: oneOf(raw.theme, ['system', 'light', 'dark'], DEFAULTS.theme),
    textSize: oneOf(raw.textSize, ['small', 'default', 'large'], DEFAULTS.textSize),
    sendKey: oneOf(raw.sendKey, ['enter', 'mod-enter'], DEFAULTS.sendKey),
    defaultModel: typeof raw.defaultModel === 'string' ? raw.defaultModel : '',
    instructions: typeof raw.instructions === 'string' ? raw.instructions.slice(0, MAX_INSTRUCTIONS) : '',
  };
}

function load(): Settings {
  try {
    return parseSettings(localStorage.getItem(STORAGE_KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

let current = load();
const listeners = new Set<() => void>();

/** Theme and text size are applied as attributes on the page, which the stylesheet reads. */
function apply(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (current.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = current.theme;
  if (current.textSize === 'default') delete root.dataset.size;
  else root.dataset.size = current.textSize;
}
apply();

export const settings = (): Settings => current;

export function updateSettings(change: Partial<Settings>): void {
  current = { ...current, ...change };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // not saved; still applies for this visit
  }
  apply();
  for (const listener of listeners) listener();
}

/** On sign-out: what is about the person goes; how the app looks on this device stays. */
export const forgetPersonalSettings = (): void => updateSettings({ instructions: '', defaultModel: '' });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, settings);
}

/** Whether a key press in a message box means "send", under the chosen send key. */
export function isSendKey(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; nativeEvent?: { isComposing?: boolean } }, sendKey: Settings['sendKey']): boolean {
  if (e.key !== 'Enter' || e.nativeEvent?.isComposing) return false;
  const mod = e.metaKey || e.ctrlKey;
  // An on-screen keyboard has no Shift+Enter: there Enter starts a new line and the button sends.
  if (touchOnly()) return mod;
  return sendKey === 'enter' ? !e.shiftKey && !mod : mod;
}

/** A phone or tablet used by touch alone, with no mouse or trackpad. */
export function touchOnly(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}
