import type { ModelRow } from './types';
import type { Usage } from './usage';

export type Pricing = Pick<
  ModelRow,
  'input_price' | 'output_price' | 'cache_read_price' | 'cache_write_price' | 'tier_threshold_tokens' | 'tier_multiplier'
>;

/**
 * Cost of a request in micro-USD. Prices are USD per million tokens, so
 * tokens * price is already micro-USD.
 *
 * Cache writes are priced at one rate; a vendor's longer-lived cache tiers
 * (e.g. Anthropic's 1-hour writes) cost more upstream than is charged here.
 */
export function costMicro(usage: Usage, price: Pricing): number {
  let cost =
    usage.input * price.input_price +
    usage.output * price.output_price +
    usage.cacheRead * (price.cache_read_price ?? price.input_price) +
    usage.cacheWrite * (price.cache_write_price ?? price.input_price);

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
  if (price.tier_threshold_tokens && price.tier_multiplier && prompt > price.tier_threshold_tokens) {
    cost *= price.tier_multiplier;
  }
  return Math.ceil(cost);
}

export const microToUsd = (micro: number): number => Math.round(micro) / 1_000_000;
export const usdToMicro = (usd: number): number => Math.round(usd * 1_000_000);
