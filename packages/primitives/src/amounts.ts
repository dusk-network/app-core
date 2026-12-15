/**
 * How the apps write and read amounts, with Intl only: what's shown, and what
 * a field reads back, follow the browser's language together, so an amount
 * reads back as itself or is refused, never as another.
 *
 * @module
 */

import { DUSK_ASSET } from "./asset.ts";
import { U64_MAX } from "./values.ts";

const LUX_DECIMALS = DUSK_ASSET.decimals;
const LUX_PER_DUSK = 10n ** BigInt(LUX_DECIMALS);

/** A currency the apps' price source gives DUSK's price in, by its ISO 4217 code. */
export type PriceCurrency =
  | "AED" | "ARS" | "AUD" | "BDT" | "BHD" | "BMD" | "BRL" | "CAD" | "CHF" | "CLP" | "CNY" | "CZK" | "DKK" | "EUR" | "GBP"
  | "GEL" | "HKD" | "HUF" | "IDR" | "ILS" | "INR" | "JPY" | "KRW" | "KWD" | "LKR" | "MMK" | "MXN" | "MYR" | "NGN" | "NOK"
  | "NZD" | "PHP" | "PKR" | "PLN" | "RUB" | "SAR" | "SEK" | "SGD" | "THB" | "TRY" | "TWD" | "UAH" | "USD" | "VND" | "ZAR";

/** One of two amounts a text could mean: as a field writes it, so it reads back as that amount, and in lux. */
export type AmountChoice = { field: string; lux: bigint };

/** What `readAmount` reads: the amount, or what's wrong; and where it could be two, the question and the two. */
export type AmountRead =
  | { lux: bigint | null; problem: string | null; question?: undefined; choices?: undefined }
  | { lux: null; problem: string; question: string; choices: [AmountChoice, AmountChoice] };

/** The browser's language, English where there's no browser. */
const browserLanguage = (): string => globalThis.navigator?.language || "en-US";

/** Decimals a short amount shows, when it's 0.01 or more. */
const SHORT_DECIMALS = 4;

const MINUS = "−";

/**
 * What separates a language's groups of digits, wherever one can't be taken
 * for a decimal: its spaces, the no-break and narrow ones as well, and its
 * apostrophes, straight or not.
 */
const SPACES = /[ \u00a0\u2009\u202f]/g;
const APOSTROPHES = /['\u2019]/g;

type LocaleParts = { decimal: string; digits: string[]; groups: Intl.NumberFormat; whole: Intl.NumberFormat };

/** How an amount's size is cut to fewer decimals. */
export type Rounding = "down" | "up" | "nearest";

/** An amount as a row shows it, and exactly. */
export type AmountText = { text: string; exact: string };

const partsByLocale = new Map<string, LocaleParts>();

/**
 * How a locale writes a number: its decimal separator, its digits from 0 to
 * 9 and its grouping of whole numbers.
 */
function localeParts(locale: string | undefined): LocaleParts {
  const key = locale ?? "";
  const known = partsByLocale.get(key);

  if (known) {
    return known;
  }

  const plain = new Intl.NumberFormat(locale, { useGrouping: false });
  const oneToZero = Array.from(plain.format(1234567890));
  const parts: LocaleParts = {
    decimal:
      plain.formatToParts(1.5).find((part) => part.type === "decimal")?.value ??
      ".",
    digits: [...oneToZero.slice(9), ...oneToZero.slice(0, 9)],
    // Every group, as Polish and Spanish leave a thousand's out when they write one.
    groups: new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: true }),
    whole: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
  };

  partsByLocale.set(key, parts);

  return parts;
}

function unitsOf(value: unknown): bigint {
  if (typeof value === "bigint") return value;

  if (
    (typeof value === "number" && Number.isSafeInteger(value)) ||
    (typeof value === "string" && /^\s*-?\d+\s*$/.test(value))
  ) {
    return BigInt(value);
  }

  throw new TypeError("An amount is a whole number of its smallest unit");
}

/**
 * The whole part and the digits after the separator, in the locale's writing.
 */
function written(negative: boolean, whole: bigint, fraction: string, locale: string | undefined): string {
  const { decimal, digits, whole: grouped } = localeParts(locale);
  const decimals = Array.from(fraction, (d) => digits[Number(d)]).join("");

  return `${negative ? MINUS : ""}${grouped.format(whole)}${decimals ? `${decimal}${decimals}` : ""}`;
}

/**
 * `amount` (not negative), in units of `places` decimals, to `decimals`
 * decimals, rounded as `round` says.
 */
function rounded(amount: bigint, places: number, decimals: number, round: Rounding): { whole: bigint; fraction: string } {
  const step = 10n ** BigInt(places - decimals);
  const units =
    round === "down"
      ? amount / step
      : round === "up"
        ? (amount + step - 1n) / step
        : (amount + step / 2n) / step;
  const per = 10n ** BigInt(decimals);

  return {
    fraction:
      decimals === 0
        ? ""
        : (units % per).toString().padStart(decimals, "0").replace(/0+$/, ""),
    whole: units / per,
  };
}

/**
 * The decimals a short amount (more than 0) of `places` decimals shows: 4
 * from 0.01, else as many as give 2 significant digits, up to all of them.
 */
function shortDecimals(amount: bigint, places: number): number {
  if (places <= SHORT_DECIMALS || amount >= 10n ** BigInt(places - 2)) {
    return Math.min(SHORT_DECIMALS, places);
  }

  // A number of k digits has its first significant digit at decimal
  // places + 1 − k, so its second at places + 2 − k.
  return Math.min(places, places + 2 - amount.toString().length);
}

/**
 * An amount in units of `decimals` decimals, as `formatAmount` says. `round`
 * applies to the amount's size: down for balances and what can be spent
 * (never more than there is), up for fees' maxima (never less than is paid),
 * else to the nearest, half up.
 */
export function formatAmount(
  units: bigint | number | string,
  {
    decimals = LUX_DECIMALS,
    mode = "short",
    round = "nearest",
    locale = amountLocale(),
  }: { decimals?: number; mode?: "short" | "exact"; round?: Rounding; locale?: string } = {}
): AmountText {
  if (mode !== "short" && mode !== "exact") {
    throw new RangeError("The mode is short or exact");
  }

  if (round !== "down" && round !== "up" && round !== "nearest") {
    throw new RangeError("Rounding is down, up or nearest");
  }

  if (!Number.isSafeInteger(decimals) || decimals < 0) {
    throw new RangeError("An amount's decimals are a whole number");
  }

  const value = unitsOf(units);
  const negative = value < 0n;
  const size = negative ? -value : value;
  const all = rounded(size, decimals, decimals, "down");
  const exact = written(negative && size > 0n, all.whole, all.fraction, locale);

  if (mode === "exact" || size === 0n) {
    return { exact, text: exact };
  }

  const short = rounded(size, decimals, shortDecimals(size, decimals), round);

  return {
    exact,
    text: written(negative, short.whole, short.fraction, locale),
  };
}

/**
 * An amount of DUSK from lux: `formatAmount`'s rule, with DUSK's 9 decimals.
 */
export const formatDusk = (
  lux: bigint | number | string,
  options?: { mode?: "short" | "exact"; round?: Rounding; locale?: string }
): AmountText => formatAmount(lux, { ...options, decimals: LUX_DECIMALS });

/** Every decimal, a point and no grouping: for a file or an input's value. */
export function formatDuskPlain(lux: bigint | number | string): string {
  const value = unitsOf(lux);
  const size = value < 0n ? -value : value;
  const { fraction, whole } = rounded(size, LUX_DECIMALS, LUX_DECIMALS, "down");

  return `${value < 0n ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

const amountLocales = new Map<string, string>();

/**
 * The browser's language with digits a person can type back: an amount is
 * written in it where it's read back too.
 */
export function amountLocale(language: string = browserLanguage()): string {
  let locale = amountLocales.get(language);

  if (!locale) {
    try {
      locale = new Intl.Locale(language, { numberingSystem: "latn" }).toString();
    } catch {
      // A language Intl can't read: English.
      locale = "en-US";
    }

    amountLocales.set(language, locale);
  }

  return locale;
}

/** How a language writes decimals, in digits a person can type back: the browser's, unless given. */
export const decimalSeparator = (language?: string): string => localeParts(amountLocale(language)).decimal;

/**
 * The regions that pay in euros: the euro area, Bulgaria in it since 2026;
 * the states that use it by agreement or on their own; France's overseas
 * regions and the collectivities that use it; and the parts of Finland and
 * Spain that are regions of their own to a browser.
 */
const EURO_REGIONS: ReadonlySet<string> = new Set([
  ...["AT", "BE", "BG", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"],
  ...["AD", "MC", "SM", "VA", "ME", "XK"],
  ...["GF", "GP", "MQ", "RE", "YT", "BL", "MF", "PM", "TF"],
  ...["AX", "IC", "EA"],
]);

/**
 * The currencies the apps' price source, CoinGecko, gives DUSK's price in,
 * as its list of them said in November 2026: all of its own but the
 * bolívar Venezuela no longer pays in, gold, silver, the IMF's drawing
 * right and coins.
 */
export const PRICE_CURRENCIES: ReadonlyArray<PriceCurrency> = Object.freeze([
  ...(["AED", "ARS", "AUD", "BDT", "BHD", "BMD", "BRL", "CAD", "CHF", "CLP", "CNY", "CZK", "DKK", "EUR", "GBP"] as const),
  ...(["GEL", "HKD", "HUF", "IDR", "ILS", "INR", "JPY", "KRW", "KWD", "LKR", "MMK", "MXN", "MYR", "NGN", "NOK"] as const),
  ...(["NZD", "PHP", "PKR", "PLN", "RUB", "SAR", "SEK", "SGD", "THB", "TRY", "TWD", "UAH", "USD", "VND", "ZAR"] as const),
]);

/**
 * The regions that pay in one of those, by their own currency, but the euro's
 * and the dollar's: a country, and the territories that pay in its currency.
 */
const REGION_CURRENCIES: Readonly<Record<string, PriceCurrency>> = Object.freeze({
  ...{ AE: "AED", AR: "ARS", BD: "BDT", BH: "BHD", BM: "BMD", BR: "BRL", CA: "CAD", CL: "CLP", CN: "CNY", CZ: "CZK" },
  ...{ AU: "AUD", CC: "AUD", CX: "AUD", HM: "AUD", KI: "AUD", NF: "AUD", NR: "AUD", TV: "AUD", CH: "CHF", LI: "CHF" },
  ...{ DK: "DKK", FO: "DKK", GL: "DKK", GB: "GBP", GG: "GBP", GS: "GBP", IM: "GBP", JE: "GBP", TA: "GBP", GE: "GEL" },
  ...{ HK: "HKD", HU: "HUF", ID: "IDR", IL: "ILS", PS: "ILS", IN: "INR", JP: "JPY", KR: "KRW", KW: "KWD", LK: "LKR" },
  ...{ MM: "MMK", MX: "MXN", MY: "MYR", NG: "NGN", BV: "NOK", NO: "NOK", SJ: "NOK", CK: "NZD", NU: "NZD", NZ: "NZD" },
  ...{ PN: "NZD", TK: "NZD", PH: "PHP", PK: "PKR", PL: "PLN", RU: "RUB", SA: "SAR", SE: "SEK", SG: "SGD", TH: "THB" },
  ...{ TR: "TRY", TW: "TWD", UA: "UAH", VN: "VND", ZA: "ZAR" },
});

/**
 * Choose a supported currency from the browser region or the language’s likely region.
 * Fall back to USD.
 */
export function defaultCurrency(language: string = browserLanguage()): PriceCurrency {
  try {
    const locale = new Intl.Locale(language);
    // A language alone: the region it's most spoken in.
    const region = (locale.region ?? locale.maximize().region ?? "").toUpperCase();

    return EURO_REGIONS.has(region) ? "EUR" : (REGION_CURRENCIES[region] ?? "USD");
  } catch {
    return "USD";
  }
}

/** A whole number grouped as a language groups, in digits a person can type back: "1.484" in Dutch. */
export const groupDigits = (whole: bigint | number | string, language?: string): string =>
  localeParts(amountLocale(language)).whole.format(BigInt(whole));

// A plain amount as `formatDuskPlain` writes one: no zero before its whole part, none after its decimals.
const WRITTEN_PLAIN = /^(0|[1-9]\d*)(\.\d*[1-9])?$/;

/**
 * A plain amount, such as `formatDuskPlain` gives, for an amount field: in
 * the decimal separator the field reads back. One as `formatDuskPlain` writes
 * it, with three decimals that would read as a group of thousands, has a
 * fourth, a zero, so the field reads it as it is: "1.234" is "1.2340". One
 * written otherwise, as "1.000", stays as it's written, for the field to ask
 * which is meant.
 */
export function amountForField(plain: string, decimal: string = decimalSeparator()): string {
  const text = String(plain ?? "");
  const field = text.replace(".", decimal);

  return WRITTEN_PLAIN.test(text) && unclearAmount(field, decimal) ? `${field}0` : field;
}

/**
 * A plain amount, such as "10.5", written with the language's separators, for
 * an example in a hint: "10,5" in French, "1,234.5" in English, "1.234,5" in
 * Dutch. It reads back as that amount where it's more than a lone separator
 * could leave unclear, as anything with decimals is.
 */
export function amountExample(plain: string = "0.5", language?: string): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(plain));

  if (!match?.[1]) throw new TypeError("An example is digits, and decimals after a point");

  const { decimal, digits, whole } = localeParts(amountLocale(language));
  const fraction = Array.from(match[2] ?? "", (d) => digits[Number(d)]).join("");

  return `${whole.format(BigInt(match[1]))}${fraction ? `${decimal}${fraction}` : ""}`;
}

/**
 * A text's whole part with its groups as the language writes them, in the
 * plain form, with its decimals: "1 000,5" in French, however the space was
 * typed, "1\u2019000.5" in Swiss German, "12,34,567.89" in Hindi. Null for
 * anything else: another group's size, or another language's separators.
 */
function languageGrouped(value: string, decimal: string, language: string | undefined): string | null {
  const [wholeText = "", fraction, ...rest] = value.split(decimal);
  const digits = wholeText.replace(SPACES, "").replace(APOSTROPHES, "").replaceAll(",", "").replaceAll(".", "");

  if (rest.length || digits === wholeText || !/^[1-9]\d*$/.test(digits) || !/^\d*$/.test(fraction ?? "")) return null;

  const same = (text: string): string => text.replace(SPACES, " ").replace(APOSTROPHES, "'");
  const { groups } = localeParts(amountLocale(language));

  return same(groups.format(BigInt(digits))) === same(wholeText) ? `${digits}${fraction === undefined ? "" : `.${fraction}`}` : null;
}

/**
 * An amount as typed, in the plain form `parseDusk` reads: a decimal comma
 * made a point, and digit grouping left out where it can't be decimals. "1,5"
 * is 1.5, "1.000,5" and "1,000.5" are 1000.5, and "1,000,000" is a million;
 * so are the language's own groups: "1 000" in French, "1'000" in Swiss
 * German, "12,34,567" in Hindi. A lone point or comma before three digits,
 * after a whole part that isn't 0, could mean either in any language
 * (`unclearAmount`): "1.000" is one to an English reader and a thousand to a
 * German one, and "1,000" the other way round. So it isn't made plain, and
 * `parseDusk` refuses it, as it does what isn't an amount.
 */
export function normalizeAmount(text: string, decimal?: string, language?: string): string {
  const separator = decimal ?? decimalSeparator(language);
  const value = String(text ?? "").trim();
  const commaDecimals = separator === ",";

  // Groups of three after a first group that doesn't start with a zero.
  if (/^[1-9]\d{0,2}(,\d{3})+\.\d*$/.test(value)) return value.replaceAll(",", "");
  if (/^[1-9]\d{0,2}(\.\d{3})+,\d*$/.test(value)) return value.replaceAll(".", "").replace(",", ".");
  if (/^[1-9]\d{0,2}(,\d{3}){2,}$/.test(value)) return value.replaceAll(",", "");
  if (commaDecimals && /^[1-9]\d{0,2}(\.\d{3}){2,}$/.test(value)) return value.replaceAll(".", "");

  // Written with a comma, which `parseDusk` refuses.
  if (unclearAmount(value, separator)) return value.replace(".", ",");

  return languageGrouped(value, separator, language) ?? (/^\d*,\d*$/.test(value) ? value.replace(",", ".") : value);
}

/**
 * A lone point or comma before three digits, after a whole part of one to
 * three digits that doesn't start with a zero: its whole part and the three.
 */
function unclearParts(text: unknown): { whole: string; three: string } | null {
  const [, whole, three] = /^([1-9]\d{0,2})[.,](\d{3})$/.exec(String(text ?? "").trim()) ?? [];

  return whole && three ? { three, whole } : null;
}

/** The two amounts those parts could be, as the language writes each. */
const inLanguage = ({ three, whole }: { whole: string; three: string }, decimal: string): { grouped: string; decimal: string } => ({
  decimal: `${whole}${decimal}${three}`,
  grouped: `${whole}${three}`,
});

/**
 * The two amounts a text could mean, where a lone point or comma stands
 * before three digits, after a whole part that isn't 0, or null: in any
 * language, as a point is often typed for decimals where a comma is the
 * language's, and the other way round. "1.001" could be a thousand and one
 * or just over one, in Dutch or in English.
 */
export function unclearAmount(text: string, decimal: string = decimalSeparator()): { grouped: string; decimal: string } | null {
  const either = unclearParts(text);

  return either && inLanguage(either, decimal);
}

/**
 * What an unclear amount is with its separator as a decimal mark, as the
 * question says it: exactly, and as it reads back without the question, as
 * the person can write it: its trailing zeros go, so "1,000" is 1 and
 * "1,500" is 1,5, and three decimals that stay have a fourth, a zero, so
 * "2.125" is 2.1250, never three after the mark, which would read as a group
 * again.
 */
function decimalMeant(either: { decimal: string }, decimal: string): string {
  const [whole = "", three = ""] = either.decimal.split(decimal);
  const fraction = three.replace(/0+$/, "");

  if (fraction.length < 3) return fraction ? `${whole}${decimal}${fraction}` : whole;

  return `${whole}${decimal}${fraction}0`;
}

/** The lux of a whole part and up to nine decimals, each of them digits or empty. */
const luxFrom = (whole: string, fraction: string): bigint => BigInt(whole || "0") * LUX_PER_DUSK + BigInt(fraction.padEnd(LUX_DECIMALS, "0"));

/**
 * A plain amount of DUSK in lux: digits, with up to nine decimals after a
 * point. Null when it isn't one.
 */
export function parseDusk(plain: string): bigint | null {
  const value = String(plain ?? "").trim();

  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(value)) return null;

  const [whole = "", fraction = ""] = value.split(".");

  if (fraction.length > LUX_DECIMALS) return null;

  return luxFrom(whole, fraction);
}

/**
 * The amounts of DUSK a search can mean, as what a row shows starts with
 * what's typed: "120" is from 120 up to 121 DUSK, and "0.2" from 0.2 up to
 * 0.3, in lux, `to` left out. It's read in the language's way (the
 * browser's, unless given) and with either decimal mark, so "0.2" and "0,2"
 * are the same in German; where a mark could mean either of two
 * (`unclearAmount`), as "1.000" in any language, both are looked for. Empty for
 * what isn't an amount above 0.
 */
export function amountsMeant(query: unknown, language?: string): { from: bigint; to: bigint }[] {
  const decimal = decimalSeparator(language);
  const typed = String(query ?? "").trim();
  const either = unclearParts(typed);

  // Where a mark could mean either, both: the plain forms, as nothing else reads them.
  return (either ? [`${either.whole}${either.three}`, `${either.whole}.${either.three}`] : [normalizeAmount(typed, decimal, language)]).flatMap((plain) => {
    const lux = parseDusk(plain);
    const decimals = plain.split(".")[1]?.length ?? 0;

    // What's typed is how a row's amount starts: up to its next digit.
    return lux === null ? [] : [{ from: lux, to: lux + 10n ** BigInt(LUX_DECIMALS - decimals) }];
  });
}

/**
 * An amount of DUSK as a person typed it, in the language's reading: the lux
 * it is, or what's wrong with it in plain words; and where it could be two,
 * the question alone and each of the two, as a field writes it and in lux,
 * to choose from. Nothing typed is neither.
 */
export function readAmount(text: string, language?: string): AmountRead {
  const typed = String(text ?? "").trim();

  if (!typed) return { lux: null, problem: null };

  const decimal = decimalSeparator(language);
  const parts = unclearParts(typed);

  // Each as no reader takes for the other, and as it's written to be meant: "1 or 1000", never "1.000" for one, which
  // reads as a thousand to a German, and "2.1250 or 2125", exact, for 2.125. Each as a field reads it back as that
  // amount, the question gone: the decimal one first.
  if (parts) {
    const either = inLanguage(parts, decimal);
    const meant = decimalMeant(either, decimal);
    const question = `Is that ${meant} or ${either.grouped}?`;

    return {
      choices: [
        { field: meant, lux: luxFrom(parts.whole, parts.three) },
        { field: either.grouped, lux: luxFrom(either.grouped, "") },
      ],
      lux: null,
      problem: `${question} Write the one you mean.`,
      question,
    };
  }

  const plain = normalizeAmount(typed, decimal, language);
  const lux = parseDusk(plain);
  const spaces = typed.match(SPACES)?.length ?? 0;
  const unspaced = typed.replace(SPACES, "");

  // Spaces between groups the language doesn't write with them, as "1 234,5" in Spanish: say so.
  if (lux === null && spaces && readAmount(unspaced, language).lux !== null) return { lux: null, problem: `Leave out the space${spaces > 1 ? "s" : ""}: ${unspaced}.` };

  if (lux === null) {
    return {
      lux: null,
      problem: /^\d*\.\d+$/.test(plain) ? `DUSK has ${LUX_DECIMALS} decimals at most.` : `Enter an amount such as 10 or ${amountExample("10.5", language)}.`,
    };
  }

  if (lux === 0n) return { lux: null, problem: "Enter an amount greater than 0." };
  if (lux > U64_MAX) return { lux: null, problem: "That amount is too large." };

  return { lux, problem: null };
}
