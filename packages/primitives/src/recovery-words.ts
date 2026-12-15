/**
 * Recovery words as the wallets' boxes take them: the list's words that
 * start with what's typed, whether a word is one of them, and the check of
 * the words a person wrote down: whether those typed are the phrase's at the
 * places asked, yes or no, and nothing else.
 *
 * @module
 */

/** What a check that doesn't match says, and all it says, in both wallets. */
export const RECOVERY_WORDS_MISMATCH = "That doesn't match your recovery words. Check the words you wrote down.";

/** What shows the recovery words, apart from a check, behind the password as showing them always is. */
export const RECOVERY_WORDS_SHOW = "Show my recovery words";

/**
 * Text as a word is compared: its compatibility forms as plain letters (NFKD,
 * as BIP-39 reads a phrase), without the accents BIP-39's lists don't tell
 * words apart by ("ábaco" is "abaco"), without the spaces around it, in lower
 * case; "" for what isn't text.
 */
const plain = (text: unknown): string =>
  typeof text === "string"
    ? text
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase()
    : "";

/** How many words a box suggests unless it's told. */
const SUGGESTED = 4;

/**
 * The list's words in its order, each with what it's compared as; none for
 * what isn't a list. What in it isn't text is passed over.
 */
function* listed(wordlist: unknown): Generator<readonly [word: string, read: string]> {
  if (!Array.isArray(wordlist)) return;

  for (let i = 0; i < wordlist.length; i++) {
    const word: unknown = wordlist[i];

    if (typeof word === "string") yield [word, plain(word)];
  }
}

/**
 * Suggest words after two letters, in word-list order, up to limit (default 4). Ignore
 * compatibility variants, accents, case and surrounding whitespace. Return original
 * spellings without retaining or transmitting input.
 */
export function wordSuggestions(prefix: string, wordlist: readonly string[], limit: number = SUGGESTED): string[] {
  const start = plain(prefix);
  const most = Number.isInteger(limit) && limit >= 0 ? limit : SUGGESTED;

  const found: string[] = [];

  // Two letters at least, as they're read: "á" is one.
  if ([...start].length < 2 || most === 0) return found;

  try {
    for (const [word, read] of listed(wordlist)) {
      if (!read.startsWith(start)) continue;

      found.push(word);
      if (found.length === most) break;
    }
  } catch {
    return [];
  }

  return found;
}

/**
 * Whether a word typed is one of `wordlist`'s, read as `wordSuggestions`
 * reads it: in compatibility forms (NFKD), accents aside, in any case, the
 * spaces around it aside, so " Zoo " and "abándon" are, and "sausag",
 * "aban" or "legal winner" aren't. False for nothing typed, for what isn't
 * text, or for a list that isn't an array. A word typed with an accent is
 * the list's word without it: hand on the list's, `wordSuggestions(word,
 * wordlist, 1)[0]`, as BIP-39 checks a phrase by the list's words exactly.
 * It never throws, keeps nothing and logs nothing.
 */
export function isRecoveryWord(word: string, wordlist: readonly string[]): boolean {
  const said = plain(word);

  if (!said) return false;

  try {
    for (const [, read] of listed(wordlist)) if (read === said) return true;
  } catch {
    return false;
  }

  return false;
}

/**
 * A phrase's words, as text or as its words in order: none for what isn't
 * one.
 */
function wordsOf(phrase: unknown): string[] {
  const text = Array.isArray(phrase) ? (phrase.every((word) => typeof word === "string") ? phrase.join(" ") : "") : phrase;
  const words = plain(text);

  return words ? words.split(/\s+/) : [];
}

/**
 * Check all requested one-based positions after NFKD, accent, case and whitespace
 * normalization. Reject empty, duplicate or out-of-range positions. Compare every supplied
 * word and disclose only a boolean. No phrase data is stored or logged.
 */
export function recoveryWordsMatch(phrase: string | readonly string[], typed: Iterable<readonly [place: number, word: string]>): boolean {
  const words = wordsOf(phrase);

  let asked: unknown[];

  try {
    asked = Array.from(typed);
  } catch {
    return false;
  }

  if (!words.length || !asked.length) return false;

  const places = new Set<number>();
  let match = true;

  for (const each of asked) {
    if (!Array.isArray(each)) return false;

    const [place, word]: unknown[] = each;

    if (typeof place !== "number" || !Number.isInteger(place) || place < 1 || place > words.length || places.has(place)) return false;

    places.add(place);

    const said = plain(word);

    // Each word compared, a wrong one or not: the answer comes no sooner for one wrong word than another.
    match = said !== "" && said === words[place - 1] && match;
  }

  return match;
}
