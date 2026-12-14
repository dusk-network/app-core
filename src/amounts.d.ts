/**
 * Exact DUSK and token amounts, localized fields and explicit ambiguity handling.
 * @module
 */

/**
 * Format base units with 9 decimals by default. Use down for balances, nearest for paid
 * fees and up for maximum fees. The exact field keeps every significant decimal even when
 * text is shortened.
 */
export declare function formatAmount(
  units: bigint | number | string,
  options?: {
    decimals?: number;
    mode?: "short" | "exact";
    round?: "down" | "up" | "nearest";
    locale?: string;
  }
): { text: string; exact: string };

/**
 * An amount of DUSK from lux: `formatAmount`'s rule, with DUSK's 9 decimals.
 */
export declare function formatDusk(
  lux: bigint | number | string,
  options?: {
    mode?: "short" | "exact";
    round?: "down" | "up" | "nearest";
    locale?: string;
  }
): { text: string; exact: string };

/** Every decimal, a point and no grouping: for a file or an input's value. */
export declare function formatDuskPlain(lux: bigint | number | string): string;

/** The browser's language, unless given, with digits a person can type back. */
export declare function amountLocale(language?: string): string;

/** A currency the apps' price source gives DUSK's price in, by its ISO 4217 code. */
export type PriceCurrency =
  | "AED" | "ARS" | "AUD" | "BDT" | "BHD" | "BMD" | "BRL" | "CAD" | "CHF" | "CLP" | "CNY" | "CZK" | "DKK" | "EUR" | "GBP"
  | "GEL" | "HKD" | "HUF" | "IDR" | "ILS" | "INR" | "JPY" | "KRW" | "KWD" | "LKR" | "MMK" | "MXN" | "MYR" | "NGN" | "NOK"
  | "NZD" | "PHP" | "PKR" | "PLN" | "RUB" | "SAR" | "SEK" | "SGD" | "THB" | "TRY" | "TWD" | "UAH" | "USD" | "VND" | "ZAR";

/**
 * The currencies the apps' price source, CoinGecko, gives DUSK's price in,
 * as its list of them said in November 2026, in alphabetical order: all of
 * its own but the bolívar Venezuela no longer pays in (VEF), gold, silver,
 * the IMF's drawing right and coins. What a wallet offers to show values in.
 */
export declare const PRICE_CURRENCIES: ReadonlyArray<PriceCurrency>;

/**
 * Choose a supported currency from the browser region or the language’s likely region.
 * Fall back to USD.
 */
export declare function defaultCurrency(language?: string): PriceCurrency;

/** How a language writes decimals, in digits a person can type back: the browser's, unless given. */
export declare const decimalSeparator: (language?: string) => string;

/** A whole number grouped as a language groups, in digits a person can type back: "1.484" in Dutch. */
export declare const groupDigits: (whole: bigint | number | string, language?: string) => string;

/**
 * Convert a plain amount to a localized field value. Pad ambiguous three-decimal amounts
 * so they read back exactly. Use `linkAmount` for amounts from payment links.
 */
export declare function amountForField(plain: string, decimal?: string): string;

/**
 * A plain amount, such as "10.5", in the language's separators, for an
 * example in a hint: "10,5" in French, "1,234.5" in English. "0.5" unless
 * given. A TypeError for anything but digits and decimals after a point.
 */
export declare function amountExample(plain?: string, language?: string): string;

/**
 * An amount as typed, in the plain form `parseDusk` reads: the language's own
 * groups read too (`language`, the browser's unless given): "1 000,5" with any
 * of French's spaces, "1'000.5" in Swiss German, "12,34,567.89" in Hindi. What
 * could mean either of two amounts (`unclearAmount`), in any language, isn't
 * made plain, so it's refused.
 */
export declare function normalizeAmount(text: string, decimal?: string, language?: string): string;

/**
 * The two amounts a text could mean, as the language writes each, or null:
 * where a lone point or comma stands before three digits, after a whole part
 * of one to three digits that isn't 0, in any language, as a point is often
 * typed for decimals where a comma is the language's, and the other way
 * round. "1.000" and "1,000" are one or a thousand in English and in German
 * alike; "0.500", "1.25" and "1.2345" are what they say.
 */
export declare function unclearAmount(
  text: string,
  decimal?: string
): { grouped: string; decimal: string } | null;

/** A plain amount of DUSK in lux, up to nine decimals; null when it isn't one. */
export declare function parseDusk(plain: string): bigint | null;

/**
 * Read DUSK as lux in the given language. Ambiguous grouping returns a question and two
 * exact choices, decimal first. Each choice’s field reads back unambiguously. Empty input
 * has neither an amount nor a problem.
 */
export declare function readAmount(text: string, language?: string): AmountRead;

/** One of two amounts a text could mean: as a field writes it, so it reads back as that amount, and in lux. */
export type AmountChoice = { field: string; lux: bigint };

/** What `readAmount` reads: the amount, or what's wrong; and where it could be two, the question and the two. */
export type AmountRead =
  | { lux: bigint | null; problem: string | null; question?: undefined; choices?: undefined }
  | { lux: null; problem: string; question: string; choices: [AmountChoice, AmountChoice] };

/**
 * The amounts of DUSK a search can mean, as what a row shows starts with
 * what's typed: "120" is from 120 up to 121 DUSK, and "0.2" from 0.2 up to
 * 0.3, in lux, `to` left out. It's read in the language's way (the
 * browser's, unless given) and with either decimal mark, so "0.2" and "0,2"
 * are the same in German; where a mark could mean either of two
 * (`unclearAmount`), as "1.000" in any language, both are looked for. Empty for
 * what isn't an amount above 0.
 */
export declare function amountsMeant(query: unknown, language?: string): { from: bigint; to: bigint }[];

