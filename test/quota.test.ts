import { describe, expect, it } from 'vitest';
import { commit, newState, reserve, RESERVATION_TTL_MS, status } from '../src/quota-core';

const T0 = Date.UTC(2026, 11, 30, 12);
const req = (id: string, over: Partial<{ budget: number; rpm: number; estimate: number }> = {}) => ({
  id, budget: 1000, rpm: 0, estimate: 100, ...over,
});

describe('quota', () => {
  it('admits a request and holds its estimate until committed', () => {
    const s = newState(T0);
    expect(reserve(s, [], req('a'), T0)).toEqual({ ok: true, spent: 0 });
    expect(status(s, T0)).toEqual({ period: '2026-12', spent: 0, reserved: 100 });
    commit(s, 'a', 37, T0);
    expect(status(s, T0)).toEqual({ period: '2026-12', spent: 37, reserved: 0 });
  });

  it('refuses once the budget is spent', () => {
    const s = newState(T0);
    reserve(s, [], req('a'), T0);
    commit(s, 'a', 1000, T0);
    expect(reserve(s, [], req('b'), T0)).toMatchObject({ ok: false, reason: 'budget', spent: 1000 });
  });

  it('refuses with zero budget', () => {
    expect(reserve(newState(T0), [], req('a', { budget: 0 }), T0)).toMatchObject({ ok: false, reason: 'budget' });
  });

  it('counts in-flight requests so concurrent ones cannot overspend', () => {
    const s = newState(T0);
    expect(reserve(s, [], req('a', { estimate: 600 }), T0).ok).toBe(true);
    expect(reserve(s, [], req('b', { estimate: 600 }), T0).ok).toBe(true);
    // 1200 held against a budget of 1000: the third must wait.
    expect(reserve(s, [], req('c'), T0)).toMatchObject({ ok: false, reason: 'pending' });
    commit(s, 'a', 50, T0);
    commit(s, 'b', 50, T0);
    expect(reserve(s, [], req('c'), T0).ok).toBe(true);
  });

  it('enforces requests per minute and says when to retry', () => {
    const s = newState(T0);
    const hits: number[] = [];
    expect(reserve(s, hits, req('a', { rpm: 2 }), T0).ok).toBe(true);
    expect(reserve(s, hits, req('b', { rpm: 2 }), T0 + 10_000).ok).toBe(true);
    expect(reserve(s, hits, req('c', { rpm: 2 }), T0 + 20_000)).toMatchObject({ ok: false, reason: 'rate', retryAfter: 40 });
    expect(reserve(s, hits, req('c', { rpm: 2 }), T0 + 60_000).ok).toBe(true);
  });

  it('resets spend when the month changes', () => {
    const s = newState(T0);
    reserve(s, [], req('a'), T0);
    commit(s, 'a', 1000, T0);
    const january = Date.UTC(2027, 0, 1);
    expect(reserve(s, [], req('b'), january)).toEqual({ ok: true, spent: 0 });
    expect(status(s, january).period).toBe('2027-01');
  });

  it('drops a reservation that never reported back', () => {
    const s = newState(T0);
    reserve(s, [], req('a', { estimate: 5000 }), T0);
    expect(reserve(s, [], req('b'), T0 + 1000)).toMatchObject({ ok: false, reason: 'pending' });
    expect(reserve(s, [], req('b'), T0 + RESERVATION_TTL_MS + 1).ok).toBe(true);
  });

  it('still charges a commit that arrives after its reservation expired', () => {
    const s = newState(T0);
    reserve(s, [], req('a'), T0);
    commit(s, 'a', 250, T0 + RESERVATION_TTL_MS + 1);
    expect(status(s, T0 + RESERVATION_TTL_MS + 1).spent).toBe(250);
  });
});
