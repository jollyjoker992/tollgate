import { describe, expect, it } from 'vitest';
import { isSendKey, MAX_INSTRUCTIONS, parseSettings } from '../src/lib/settings';

const key = (over: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; composing: boolean }> = {}) => ({
  key: over.key ?? 'Enter', shiftKey: over.shiftKey ?? false, metaKey: over.metaKey ?? false, ctrlKey: over.ctrlKey ?? false,
  nativeEvent: { isComposing: over.composing ?? false },
});

describe('settings', () => {
  it('starts from sensible defaults when nothing is saved or the saved value is unreadable', () => {
    const defaults = { theme: 'system', textSize: 'default', sendKey: 'enter', defaultModel: '', instructions: '' };
    expect(parseSettings(null)).toEqual(defaults);
    expect(parseSettings('not json')).toEqual(defaults);
    expect(parseSettings('[1,2]')).toEqual(defaults);
  });

  it('keeps what it understands and drops what it does not', () => {
    expect(parseSettings(JSON.stringify({ theme: 'dark', textSize: 'huge', sendKey: 'mod-enter', defaultModel: 'a/b', instructions: 'Be brief.', extra: 1 }))).toEqual({
      theme: 'dark', textSize: 'default', sendKey: 'mod-enter', defaultModel: 'a/b', instructions: 'Be brief.',
    });
    expect(parseSettings(JSON.stringify({ instructions: 'x'.repeat(MAX_INSTRUCTIONS + 50) })).instructions).toHaveLength(MAX_INSTRUCTIONS);
  });
});

describe('isSendKey', () => {
  it('with Enter to send: Enter sends, Shift+Enter and Ctrl+Enter do not', () => {
    expect(isSendKey(key(), 'enter')).toBe(true);
    expect(isSendKey(key({ shiftKey: true }), 'enter')).toBe(false);
    expect(isSendKey(key({ ctrlKey: true }), 'enter')).toBe(false);
  });

  it('with Ctrl/Cmd+Enter to send: only that sends, so Enter is free for new lines', () => {
    expect(isSendKey(key(), 'mod-enter')).toBe(false);
    expect(isSendKey(key({ ctrlKey: true }), 'mod-enter')).toBe(true);
    expect(isSendKey(key({ metaKey: true }), 'mod-enter')).toBe(true);
    expect(isSendKey(key({ shiftKey: true }), 'mod-enter')).toBe(false);
  });

  it('never sends while an input method is composing (as when typing Vietnamese with Telex), or on other keys', () => {
    expect(isSendKey(key({ composing: true }), 'enter')).toBe(false);
    expect(isSendKey(key({ composing: true, ctrlKey: true }), 'mod-enter')).toBe(false);
    expect(isSendKey(key({ key: 'a' }), 'enter')).toBe(false);
  });
});
