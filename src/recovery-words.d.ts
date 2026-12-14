/**
 * Local recovery word checks and suggestions using the caller’s word list.
 * @module
 */

/**
 * "That doesn't match your recovery words. Check the words you wrote down.":
 * all a check that doesn't match says, in both wallets, with Try again, which
 * asks again, and apart from it `RECOVERY_WORDS_SHOW`. Never a word of the
 * phrase, nor which word was wrong.
 */
export declare const RECOVERY_WORDS_MISMATCH: "That doesn't match your recovery words. Check the words you wrote down.";

/**
 * "Show my recovery words": what shows the phrase, for rewriting the paper,
 * apart from a check and never as its answer, behind the password, as
 * showing it always is.
 */
export declare const RECOVERY_WORDS_SHOW: "Show my recovery words";

/**
 * Check all requested one-based positions after NFKD, accent, case and whitespace
 * normalization. Reject empty, duplicate or out-of-range positions. Compare every supplied
 * word and disclose only a boolean. No phrase data is stored or logged.
 */
export declare function recoveryWordsMatch(phrase: string | readonly string[], typed: Iterable<readonly [place: number, word: string]>): boolean;

/**
 * Suggest words after two letters, in word-list order, up to limit (default 4). Ignore
 * compatibility variants, accents, case and surrounding whitespace. Return original
 * spellings without retaining or transmitting input.
 */
export declare function wordSuggestions(prefix: string, wordlist: readonly string[], limit?: number): string[];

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
export declare function isRecoveryWord(word: string, wordlist: readonly string[]): boolean;
