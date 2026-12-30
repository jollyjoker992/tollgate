/** Pure quota bookkeeping for one user. QuotaDO wraps this with storage. */

export interface QuotaState {
  /** Calendar month in UTC, "YYYY-MM". Spend resets when it changes. */
  period: string;
  spent: number;
  /** In-flight requests: money held until the real cost is known. */
  reservations: Record<string, { amount: number; at: number }>;
}

export interface ReserveRequest {
  id: string;
  budget: number;
  rpm: number;
  estimate: number;
}

export type ReserveResult =
  | { ok: true; spent: number }
  /** budget: spent it all. pending: in-flight requests hold the rest. rate: too many requests. */
  | { ok: false; reason: 'budget' | 'pending' | 'rate'; spent: number; retryAfter: number };

export interface QuotaStatus {
  period: string;
  spent: number;
  reserved: number;
}

/** A reservation whose request never reported back is dropped after this long. */
export const RESERVATION_TTL_MS = 15 * 60_000;
const MINUTE_MS = 60_000;

export const periodOf = (now: number): string => new Date(now).toISOString().slice(0, 7);

export function newState(now: number): QuotaState {
  return { period: periodOf(now), spent: 0, reservations: {} };
}

/** Rolls the period over and drops stale reservations. Returns true if anything changed. */
export function refresh(state: QuotaState, now: number): boolean {
  let changed = false;
  const period = periodOf(now);
  if (state.period !== period) {
    state.period = period;
    state.spent = 0;
    changed = true;
  }
  for (const [id, r] of Object.entries(state.reservations)) {
    if (now - r.at > RESERVATION_TTL_MS) {
      delete state.reservations[id];
      changed = true;
    }
  }
  return changed;
}

export function reserved(state: QuotaState): number {
  let total = 0;
  for (const r of Object.values(state.reservations)) total += r.amount;
  return total;
}

/**
 * Admits a request if the user is under their rate limit and has budget left
 * after counting what in-flight requests may still cost. `hits` is the list
 * of recent request times and is updated in place.
 */
export function reserve(state: QuotaState, hits: number[], req: ReserveRequest, now: number): ReserveResult {
  refresh(state, now);

  while (hits.length && now - hits[0]! >= MINUTE_MS) hits.shift();
  if (req.rpm > 0 && hits.length >= req.rpm) {
    const retryAfter = Math.max(1, Math.ceil((MINUTE_MS - (now - hits[0]!)) / 1000));
    return { ok: false, reason: 'rate', spent: state.spent, retryAfter };
  }

  if (state.spent >= req.budget) {
    return { ok: false, reason: 'budget', spent: state.spent, retryAfter: 0 };
  }
  if (state.spent + reserved(state) >= req.budget) {
    return { ok: false, reason: 'pending', spent: state.spent, retryAfter: 5 };
  }

  hits.push(now);
  state.reservations[req.id] = { amount: Math.max(0, req.estimate), at: now };
  return { ok: true, spent: state.spent };
}

/** Releases a reservation and records what the request really cost. */
export function commit(state: QuotaState, id: string, actual: number, now: number): void {
  refresh(state, now);
  delete state.reservations[id];
  state.spent += Math.max(0, Math.ceil(actual));
}

export function status(state: QuotaState, now: number): QuotaStatus {
  refresh(state, now);
  return { period: state.period, spent: state.spent, reserved: reserved(state) };
}
