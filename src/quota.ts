import { DurableObject } from 'cloudflare:workers';
import * as core from './quota-core';
import type { Env } from './types';

const KEY = 'state';

/**
 * One instance per user. Because a Durable Object handles its calls one at a
 * time, this is the single counter for a user's spend: two requests arriving
 * together cannot both pass a check that only one of them should.
 */
export class QuotaDO extends DurableObject<Env> {
  private state?: core.QuotaState;
  /** Recent request times for the per-minute limit. Kept in memory only. */
  private hits: number[] = [];

  private async load(now: number): Promise<core.QuotaState> {
    this.state ??= (await this.ctx.storage.get<core.QuotaState>(KEY)) ?? core.newState(now);
    return this.state;
  }

  private save(): Promise<void> {
    return this.ctx.storage.put(KEY, this.state);
  }

  async reserve(req: core.ReserveRequest): Promise<core.ReserveResult> {
    const now = Date.now();
    const result = core.reserve(await this.load(now), this.hits, req, now);
    await this.save();
    return result;
  }

  async commit(id: string, actual: number): Promise<void> {
    const now = Date.now();
    core.commit(await this.load(now), id, actual, now);
    await this.save();
  }

  async status(): Promise<core.QuotaStatus> {
    const now = Date.now();
    return core.status(await this.load(now), now);
  }

  /** Clears this period's spend (admin action). */
  async reset(): Promise<void> {
    this.state = core.newState(Date.now());
    await this.save();
  }
}

export function quotaFor(env: Env, userId: string): DurableObjectStub<QuotaDO> {
  return env.QUOTA.get(env.QUOTA.idFromName(userId));
}
