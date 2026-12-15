/**
 * How the apps write times and IDs, with Intl only. The locale and the zone
 * default to the browser's.
 *
 * @module
 */

import { checksumAddress } from "./evm.ts";
import { parseContractId } from "./hex.ts";

const ELLIPSIS = "…";

function dateOf(date: Date | number | string): Date {
  const at = date instanceof Date ? new Date(date.getTime()) : new Date(date);

  if (Number.isNaN(at.getTime())) {
    throw new RangeError("Not a date");
  }

  return at;
}

/** What a format is asked for; undefined is what the locale or the browser picks. */
type DateOptions = { [Option in keyof Intl.DateTimeFormatOptions]?: Intl.DateTimeFormatOptions[Option] | undefined };

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function dateFormat(locale: string | undefined, options: DateOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}\n${JSON.stringify(options)}`;
  let format = dateFormats.get(key);

  if (!format) {
    // Intl reads an option that's undefined as one left out, which its types don't say of every option.
    format = new Intl.DateTimeFormat(locale, Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)));
    dateFormats.set(key, format);
  }

  return format;
}

/**
 * How the locale tells the time: its clock (12 or 24 hours) and its digits.
 */
function clockOf(locale: string | undefined): { hourCycle: Intl.LocaleHourCycleKey; numberingSystem: string } {
  const resolved = dateFormat(locale, { hour: "numeric" }).resolvedOptions();
  const hourCycle = resolved.hourCycle ?? (resolved.hour12 ? "h12" : "h23");

  return { hourCycle, numberingSystem: resolved.numberingSystem };
}

/**
 * The zone's name at `at` as a locale gives it: "CET", "EST", or else a
 * "GMT+1" form.
 */
function zoneName(locale: string | undefined, timeZone: string | undefined, at: Date): string {
  return (
    dateFormat(locale, { timeZone, timeZoneName: "short" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

/**
 * A short name for the zone, in letters, as English writes it where it can:
 * the locale's own when the locale is English, then British and American
 * English ("CET", "EST"), then a non-English locale's own letters where
 * English has none ("JST"); else a "GMT+9" form.
 */
function zoneLabel(locale: string | undefined, timeZone: string | undefined, at: Date): string {
  const english = isEnglish(locale);
  const tried = english ? [locale, "en-GB", "en-US"] : ["en-GB", "en-US", locale];

  for (const each of tried) {
    const name = zoneName(each, timeZone, at);

    if (/^[A-Z]{2,5}$/.test(name)) {
      return name;
    }
  }

  return zoneName("en-GB", timeZone, at) || "GMT";
}

/**
 * Whether a locale (the browser's when none is given) is English.
 */
const isEnglish = (locale: string | undefined): boolean =>
  /^en(-|$)/i.test(dateFormat(locale, {}).resolvedOptions().locale);

/**
 * The calendar day of `at` in the zone, as a day count, for telling today
 * and yesterday apart.
 */
function calendarDay(timeZone: string | undefined, at: Date): { year: number; day: number } {
  const parts = dateFormat("en-GB", {
    day: "numeric",
    month: "numeric",
    timeZone,
    year: "numeric",
  }).formatToParts(at);

  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? NaN);

  const year = part("year");
  return { year, day: Date.UTC(year, part("month") - 1, part("day")) / 86_400_000 };
}

/**
 * "Today, 14:05 CET", "26 Oct, 09:12 CET", or with `date: "full"`, "Wed 28
 * Oct 2026, 14:05 CET": English words, the locale's clock and digits, and
 * seconds only when asked.
 */
export function formatTime(
  date: Date | number | string,
  {
    seconds = false,
    date: dateStyle = "auto",
    locale,
    timeZone,
    now,
  }: {
    seconds?: boolean;
    date?: "auto" | "full";
    locale?: string;
    timeZone?: string;
    now?: Date | number | string;
  } = {}
): string {
  if (dateStyle !== "auto" && dateStyle !== "full") {
    throw new RangeError("The date is auto or full");
  }

  const at = dateOf(date);
  const { hourCycle, numberingSystem } = clockOf(locale);
  const clock = dateFormat(isEnglish(locale) ? locale : "en-US", {
    hour: hourCycle === "h23" || hourCycle === "h24" ? "2-digit" : "numeric",
    hourCycle,
    minute: "2-digit",
    numberingSystem,
    ...(seconds ? { second: "2-digit" } : {}),
    timeZone,
  }).format(at);
  const time = `${clock} ${zoneLabel(locale, timeZone, at)}`;

  let showYear = true;
  if (dateStyle === "auto") {
    const today = calendarDay(timeZone, dateOf(now ?? Date.now()));
    const given = calendarDay(timeZone, at);
    if (given.day === today.day) return `Today, ${time}`;
    if (given.day === today.day - 1) return `Yesterday, ${time}`;
    showYear = given.year !== today.year;
  }

  const words = dateFormat("en-GB", {
    day: "numeric",
    month: "short",
    numberingSystem,
    timeZone,
    weekday: dateStyle === "full" ? "short" : undefined,
    year: showYear ? "numeric" : undefined,
  }).format(at);

  return `${words.replace(",", "")}, ${time}`;
}

/**
 * The middle of `text` cut out, keeping `head` and `tail` characters, when
 * that makes it at least 3 characters shorter.
 */
const middle = (text: string, head: number, tail: number): string =>
  text.length > head + tail + 3
    ? `${text.slice(0, head)}${ELLIPSIS}${text.slice(-tail)}`
    : text;

/** A Dusk contract ID: lower-case hex without 0x, so it doesn't look like the EVM addresses beside it; `short` keeps 6 characters at each end. */
export function formatContractId(hex: string, { short = false }: { short?: boolean } = {}): string {
  const id = parseContractId(typeof hex === "string" ? hex.trim() : null);

  if (!id) {
    throw new TypeError("A contract ID is 32 bytes in hex");
  }

  return short ? middle(id, 6, 6) : id;
}

/** A Dusk account with its middle cut out: 6 characters at each end. */
export function shortAccount(account: string): string {
  if (typeof account !== "string") {
    throw new TypeError("An account is a base58 string");
  }

  return middle(account.trim(), 6, 6);
}

/** An EVM address with its EIP-55 checksum; `short` keeps 0x and 4 characters, and the last 4. */
export function formatEvmAddress(address: string, { short = false }: { short?: boolean } = {}): `0x${string}` {
  const full = checksumAddress(address);

  return short ? `0x${full.slice(2, 6)}${ELLIPSIS}${full.slice(-4)}` : full;
}

/**
 * Rounded up on a scale that reads at a glance: to the minute up to 10
 * minutes, then to 5 minutes, to 10 minutes from an hour to 90 minutes, then
 * to hours, and from 48 hours to days.
 */
export function aboutTime(seconds: number | bigint): string {
  let minutes = Math.max(1, Math.ceil(Number(seconds) / 60));

  if (minutes > 10 && minutes < 60) {
    minutes = Math.ceil(minutes / 5) * 5;
  } else if (minutes > 60 && minutes <= 90) {
    minutes = Math.ceil(minutes / 10) * 10;
  }

  if (minutes < 60) {
    return `~${minutes} min`;
  }

  if (minutes === 60) {
    return "~1 hour";
  }

  if (minutes <= 90) {
    return `~${minutes} min`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `~${hours} hours` : `~${Math.round(minutes / 1_440)} days`;
}

const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A duration in words, to the minute and down: "7 days", "3 days 12
 * hours", "1 hour 30 minutes", "1 minute", "less than a minute".
 */
export function durationWords(seconds: number | bigint): string {
  const total = Math.max(0, Math.floor(Number(seconds) / 60));

  if (total < 1) {
    return "less than a minute";
  }

  const days = Math.floor(total / 1_440);
  const hours = Math.floor((total % 1_440) / 60);
  const minutes = total % 60;

  if (days) {
    return hours ? `${unit(days, "day")} ${unit(hours, "hour")}` : unit(days, "day");
  }

  if (hours) {
    return minutes ? `${unit(hours, "hour")} ${unit(minutes, "minute")}` : unit(hours, "hour");
  }

  return unit(minutes, "minute");
}
