/**
 * JSON with its integers kept exactly. Rusk writes a u64 as a bare number,
 * and `JSON.parse` rounds one past 2^53: 9007199254740993 becomes
 * 9007199254740992.
 *
 * @module
 */

export type ParseJsonOptions = {
  /**
   * Every number stays the text it was written as, so a u64's check refuses
   * 1e9, 1.0 and -0 too: for an answer whose numbers are all amounts. Left
   * out, only an integer a JavaScript number can't hold is text.
   */
  numbersAsText?: boolean;
  /** Reject bare numbers other than safe integers, preserving the distinction between large decimal strings and numbers. */
  safeIntegersOnly?: boolean;
  /**
   * Throws for a key that two fields of the same object share, as one
   * reader takes the first and another the last, and for `__proto__`,
   * `constructor` or `prototype` anywhere.
   */
  strictKeys?: boolean;
};

const INTEGER = /^-?\d+$/;

const PROTOTYPE_KEYS: ReadonlySet<unknown> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * JSON's value, where an integer past ±(2^53 − 1) is its decimal text, never
 * a rounded number and never a bigint: a field that can be large reads as
 * `number | string`, which `luxOf` takes as a u64. A number with a fraction
 * or an exponent is a JavaScript number, as in `JSON.parse`. Throws a
 * SyntaxError for what isn't JSON.
 */
export function parseJsonExact(text: string, { numbersAsText = false, safeIntegersOnly = false, strictKeys = false }: ParseJsonOptions = {}): unknown {
  const json = String(text);

  // No integer here is long enough to be rounded, and nothing else is asked.
  if (!numbersAsText && !safeIntegersOnly && !strictKeys && !/\d{16}/.test(json)) return JSON.parse(json);

  // A character escaped, a quote, a bracket, or a number in JSON's grammar. Escapes are read one by one: one pattern
  // for a whole string overflows the regular expression's stack on a long one.
  const tokens = /\\.|"|[{}[\]]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  const colon = /\s*:/y;
  const isKey = (): boolean => {
    colon.lastIndex = tokens.lastIndex;

    return colon.test(json);
  };
  const frames: Array<Set<unknown> | null> = [];
  let exact = "";
  let copied = 0;
  let quote = -1;

  for (let match = tokens.exec(json); match; match = tokens.exec(json)) {
    const token = match[0];

    if (token === '"') {
      if (quote < 0) {
        quote = match.index;
        continue;
      }

      if (strictKeys && isKey()) {
        const key: unknown = JSON.parse(json.slice(quote, tokens.lastIndex));

        if (PROTOTYPE_KEYS.has(key)) throw new SyntaxError(`A key of this JSON is ${String(key)}`);

        const frame = frames.at(-1);

        if (frame) {
          if (frame.has(key)) throw new SyntaxError("This JSON has a key twice");
          frame.add(key);
        }
      }

      quote = -1;
    } else if (quote >= 0 || token.startsWith("\\")) {
      continue;
    } else if (token === "{") {
      frames.push(new Set());
    } else if (token === "[") {
      frames.push(null);
    } else if (token === "}" || token === "]") {
      frames.pop();
    } else if (safeIntegersOnly && (!INTEGER.test(token) || token === "-0" || !Number.isSafeInteger(Number(token)))) {
      throw new SyntaxError("A number of this JSON isn't a safe integer");
    } else if (numbersAsText || (INTEGER.test(token) && !Number.isSafeInteger(Number(token)))) {
      // A number isn't a key, and quoting it must not make it one.
      if (isKey()) throw new SyntaxError("A key of this JSON isn't quoted");

      exact += `${json.slice(copied, match.index)}"${token}"`;
      copied = tokens.lastIndex;
    }
  }

  return JSON.parse(exact + json.slice(copied));
}

/** What parsed JSON has at a path of keys and indexes, each the value's own, or undefined. */
export function fieldOf(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  let at = value;

  for (const key of path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return undefined;

    at = Reflect.get(at, key);
  }

  return at;
}

/** A height, a time or a count: a whole number from 0 that a JavaScript number holds exactly, or null. */
export const countOf = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
