/**
 * Mainnet DUSK quotes and localized fiat values.
 * @module
 */

import type { NetworkRef } from "@dusk-network/networks";

/** Where both wallets read DUSK's price now: CoinGecko's coin, its market data alone. */
export declare const PRICE_URL: "https://api.coingecko.com/api/v3/coins/dusk-network?community_data=false&developer_data=false&localization=false&market_data=true&sparkline=false&tickers=false";

/** How long a price read is kept in `cache`: 5 minutes, in milliseconds. */
export declare const PRICE_MAX_AGE_MS: 300000;

/** The app's cache, as text: a Map does. */
export type FactCache = { get(key: string): string | null | undefined; set(key: string, value: string): unknown };

/** A `fetch`, as the price's request uses it: a GET, and the answer's status and text. */
export type FetchLike = (
  input: string,
  init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** What one DUSK was worth in a currency, and when, as the price source said it. */
export type DuskPrice = {
  /** Its code, in capitals: "EUR". */
  currency: string;
  /** What one DUSK was worth in it. */
  price: number;
  /** When the source last set it, in milliseconds: else when it was read. */
  at: number;
};

/**
 * Read a mainnet quote by currency and cache it for `maxAgeMs`. Return null on other
 * networks, missing prices, errors or timeouts (default 15 seconds).
 */
export declare function duskPrice(options: {
  currency: string;
  network: NetworkRef | null | undefined;
  /** The `fetch` to read it with; `globalThis.fetch` when not given. */
  fetch?: FetchLike;
  cache?: FactCache;
  maxAgeMs?: number;
  /** The clock, in milliseconds. */
  now?: number;
  timeoutMs?: number;
}): Promise<DuskPrice | null>;

/**
 * Show the localized value and a timestamped version. Amounts below the smallest currency
 * unit are labeled accordingly. Return null without a price or amount.
 */
export declare function inCurrency(
  lux: bigint | number | string | null | undefined,
  quote: DuskPrice | null | undefined,
  options?: { language?: string; timeZone?: string; now?: number }
): { value: string; text: string } | null;
