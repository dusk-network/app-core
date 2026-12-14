/**
 * Safe text display, number warnings and normalized search keys.
 * @module
 */

/**
 * What a text held:
 * - "bidi_control": a control that reorders what follows it;
 * - "invisible_format": a character that renders as nothing: a zero-width
 *   space or joiner, a soft hyphen, a tag, a Hangul filler, a variation
 *   selector on what it can't change the look of;
 * - "line_separator": a line break, where line breaks aren't kept;
 * - "control_chars": another control character, a tab among them;
 * - "invalid_surrogate": half a character, shown as the replacement mark;
 * - "non_nfc": combining marks that look like one precomposed character. The
 *   text isn't changed: it's for the app to say;
 * - "mixed_digits": a number whose digits are of more than one system, as
 *   "1٠5", whose Arabic-Indic zero looks like a point. A number goes on past
 *   one decimal or group mark between its digits, not past a space, and holds
 *   an emoji's selector or a keycap's mark on its digits; a
 *   numeral that's no decimal digit, as ½, is a system of its own. The text
 *   isn't changed: it's for the app to say;
 * - "rtl_digits": numerals that read right to left, as N'Ko's and Adlam's
 *   digits: N'Ko's 0001 shows as 1000 to someone who reads left to right.
 *   Arabic-Indic and Persian digits read left to right and aren't flagged.
 *   The text isn't changed: it's for the app to say;
 * - "lookalike_digits": a number with digits that look like other Latin
 *   digits than they are, by Unicode's confusables (UTS #39): Bengali's ৪, a
 *   4, looks like an 8, Gurmukhi's ੪੪ like 88, Oriya's ୨ and Malayalam's ൭
 *   like a 9. Digits that look like the Latin digits they are, as the
 *   Devanagari ३ or a math font's, aren't flagged. The text isn't changed:
 *   it's for the app to say;
 * - "truncated": it was cut at `maxChars`.
 */
export type TextFlag =
  | "bidi_control"
  | "invisible_format"
  | "line_separator"
  | "control_chars"
  | "invalid_surrogate"
  | "non_nfc"
  | "mixed_digits"
  | "rtl_digits"
  | "lookalike_digits"
  | "truncated";

/**
 * Escape hidden characters and, by default, line breaks. `maxChars` counts input
 * characters. Flags can occur without a change to the text. For screens, use isolate to
 * preserve the order of right-to-left runs inside an isolated left-to-right element. Leave
 * isolate off for files because it inserts control characters.
 */
export declare function displayText(
  raw: unknown,
  options?: { maxChars?: number; lineBreaks?: boolean; isolate?: boolean }
): { text: string; neutralized: boolean; flags: TextFlag[] };

/**
 * What a text's numbers ask a person to check, in the words both wallets
 * show under a memo or a message to sign, from `displayText`'s `flags`; ""
 * where they ask nothing: "A number here uses digits that look like other
 * digits. Check it digit by digit." for Bengali's ৪, a 4 that looks like an
 * 8; "… uses digits that read right to left …" for N'Ko's; "… mixes digits of
 * different scripts …" for 1٠5; and all a number does, where it does more.
 */
export declare function numbersNote(flags: Iterable<TextFlag | string> | null | undefined): string;

/**
 * Text as a search compares it, for both wallets: without accents and other
 * marks, case or what can't be seen, with compatibility forms as their plain
 * letters (ﬁ as fi), ß as ss, and spaces, line breaks and controls of any kind
 * as one space, its ends trimmed. A field holds a query when its key holds
 * the query's: `searchKey(memo).includes(searchKey(query))`, so "ilustracion"
 * finds "Factura Ilustración" and "Ilustración" finds "ilustracion". For a
 * search only: show and send the text as it is.
 */
export declare function searchKey(text: unknown): string;

