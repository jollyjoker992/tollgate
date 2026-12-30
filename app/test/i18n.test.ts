import { afterAll, describe, expect, it } from 'vitest';
import { readDocument } from '../src/lib/documents';
import { DICTIONARIES, language, setLanguage, strings } from '../src/lib/i18n';

const { en, vi } = DICTIONARIES;
afterAll(() => setLanguage('vi'));

/** Calls a text function with stand-in values, to compare what each language produces. */
const sample = (value: unknown): unknown => {
  if (typeof value !== 'function') return value;
  const args: Record<string, unknown[]> = {
    greeting: [9, 'An'], budgetTitle: ['$1.00', '$5.00', '2026-12'], unreadable: ['a.mp3', 'audio'], tooLong: ['a.txt', 300_001, 300_000],
  };
  return (name: string) => (value as (...a: unknown[]) => unknown)(...(args[name] ?? ['x', 2, 3]));
};
const render = (dict: Record<string, unknown>, key: string): unknown => {
  const v = sample(dict[key]);
  return typeof v === 'function' ? (v as (k: string) => unknown)(key) : v;
};

describe('languages', () => {
  it('starts in Vietnamese', () => {
    expect(language()).toBe('vi');
    expect(strings().signIn).toBe('Đăng nhập');
  });

  it('has every text in both languages, and none left untranslated', () => {
    expect(Object.keys(vi).sort()).toEqual(Object.keys(en).sort());
    const same = Object.keys(en).filter((key) => JSON.stringify(render(vi, key)) === JSON.stringify(render(en, key)));
    expect(same).toEqual([]);
  });

  it('keeps variable parts in every translation', () => {
    for (const dict of [en, vi]) {
      expect(dict.optionsFor('Báo cáo quý')).toContain('Báo cáo quý');
      expect(dict.budgetLeft('$9.95')).toContain('$9.95');
      expect(dict.isProgram('setup.exe')).toContain('setup.exe');
      expect(dict.tooManyImages(6)).toContain('6');
      expect(dict.serverError(418)).toContain('418');
      expect(dict.starters).toHaveLength(4);
    }
  });

  it('greets by time of day, in each language\'s own form', () => {
    expect(en.greeting(9, 'Ann Tran')).toBe('Good morning, Ann.');
    expect(en.greeting(3, 'Ann Tran')).toBe('Still up, Ann?');
    expect(en.greeting(20, undefined)).toBe('Good evening.');
    // Vietnamese names put the family name first, so the name is used as entered.
    expect(vi.greeting(9, 'Trần Thị An')).toBe('Chào buổi sáng, Trần Thị An.');
    expect(vi.greeting(12, 'An')).toBe('Chào buổi trưa, An.');
    expect(vi.greeting(15, 'An')).toBe('Chào buổi chiều, An.');
    expect(vi.greeting(21, undefined)).toBe('Chào buổi tối.');
    expect(vi.greeting(2, 'An')).toBe('Khuya rồi, An vẫn chưa ngủ à?');
    expect(vi.greeting(2, undefined)).toBe('Khuya rồi, bạn vẫn chưa ngủ à?');
  });

  it('writes numbers and dates the way each language does', () => {
    expect(en.tooLong('a.txt', 300_001, 300_000)).toContain('300,001 characters; the limit is 300,000');
    expect(vi.tooLong('a.txt', 300_001, 300_000)).toContain('300.001 ký tự; giới hạn là 300.000');
    expect(en.budgetTitle('$1.00', '$5.00', '2026-12')).toBe('$1.00 of $5.00 used in December 2026');
    expect(vi.budgetTitle('$1.00', '$5.00', '2026-12')).toBe('Đã dùng $1.00 trên $5.00 trong tháng 12/2026');
    expect(vi.lostImages(1)).not.toBe(vi.lostImages(3));
  });

  it('explains a refused file in the language in use', async () => {
    const exe = new File(['x'], 'setup.exe');
    const mp3 = new File([new Uint8Array([0x49, 0x44, 0x33])], 'nhạc.mp3');
    const why = (f: File) => readDocument(f).catch((e: Error) => e.message);
    setLanguage('vi');
    expect(await why(exe)).toBe('setup.exe là tệp chương trình hoặc tệp hệ thống nên không đính kèm được.');
    expect(await why(mp3)).toBe('nhạc.mp3 là tệp âm thanh nên không đọc được.');
    setLanguage('en');
    expect(await why(exe)).toBe("setup.exe is a program or system file. Those can't be attached.");
    expect(await why(mp3)).toBe("nhạc.mp3 is an audio file, which can't be read.");
  });
});
