/**
 * Names a person gives, as a contact's or a profile's: whether two read as
 * the same name, or look alike though they're written differently, by
 * Unicode's confusables (UTS #39). Only for what a person reads: a name never
 * stands for an address.
 *
 * @module
 */

import { displayText, lettersOf, nameSkeleton, ownerOf, plainChar, shortAccount } from "@dusk-network/primitives";

import { prop } from "./internal/util.js";

export { nameSkeleton };

type NameKeys = { same: string; written: string; paired: string; lower: string; digits: string; strokes: string };

/** What a wallet's name lookup said of a .dusk name: what it resolves to, or null where it isn't registered. */
export type DuskNameOwner = { account?: string | null | undefined; address?: string | null | undefined } | string | null;

/** `DuskNameOwner`s by the names `nameDuskNames` gives: one left out wasn't looked up, or its lookup failed. */
export type DuskNameOwners = ReadonlyMap<string, DuskNameOwner> | Readonly<Record<string, DuskNameOwner>>;

/** What `profileNameCheck` says of a profile's name: refused or asked, in words, and whose name it's about. */
export type ProfileNameCheck<P, C> =
  | { refused: true; words: typeof NAME_HIDES; kind: "hides"; entry: null; name: ""; dusk: false }
  | { refused: boolean; words: string; kind: "dusk"; entry: null; name: string; dusk: true }
  | { refused: boolean; words: string; kind: "profile"; entry: P; name: string; dusk: boolean }
  | { refused: boolean; words: string; kind: "contact"; entry: C; name: string; dusk: boolean };

/** What `contactNameCheck` says of a contact's name: refused or asked, in words, and whose name it's about. */
export type ContactNameCheck<P, C> =
  | { refused: true; words: typeof NAME_HIDES; kind: "hides"; entry: null; name: ""; dusk: false }
  | { refused: boolean; words: string; kind: "profile"; entry: P; name: string; dusk: boolean }
  | { refused: false; words: string; kind: "contact"; entry: C; name: string; dusk: false };

/** A name another entry takes, or looks like. */
export type NameClash<P, C> = { kind: "profile"; same: boolean; entry: P; name: string } | { kind: "contact"; same: boolean; entry: C; name: string };

/** A name another entry's starts as, or that starts as it. */
export type NameStart<P, C> = { kind: "profile"; entry: P; name: string } | { kind: "contact"; entry: C; name: string };

// What can't be seen: what renders as nothing, and controls, which turn text
// around or break it. A name is read without them.
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;
// What a name is read by: its letters and digits.
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu;
// The letters two others look like in most fonts, as Unicode's table has an m as rn: a w as vv, a d as cl.
const PAIRS = /[wWd]/g;
const PAIRED: Readonly<Record<string, string>> = Object.freeze({ W: "VV", d: "cl", w: "vv" });
// What's written for a letter: a 0 for an o, a 5 or a $ for an s, an @ for an a and a € for an e.
const STANDS_IN = /[05$@€]/g;
const STOOD_FOR: Readonly<Record<string, string>> = Object.freeze({ $: "s", 0: "o", 5: "s", "@": "a", "€": "e" });
// What Unicode's table reads as a thin upright stroke, an i, an l or a !, as it reads a 1, an I, a | and a ¡: each
// looks like the others, so "Davld", "Dav!d" and "Dav1d" look like "David".
const STROKES = /[il!]/g;

/** What a 1 in a name's digits key can stand in for, where the other name has it: an i, an l, or a 1. */
const isOne = (char: string | undefined): boolean => char === "1" || char === "i" || char === "l";

/** "This name has hidden characters. Type it again without them.": what an app says of a name it refuses for what can't be seen in it. */
export const NAME_HIDES = "This name has hidden characters. Type it again without them.";

/**
 * "Yes, save it": what answers the question a name asks at Save
 * (`profileNameCheck`, `contactNameCheck`), in both wallets. A name asked
 * about isn't saved until it's answered so; changed, it's checked again.
 */
export const NAME_SAVE_YES = "Yes, save it";

/**
 * Whether a name holds what can't be seen as it's shown, which can make it
 * read as another: a control that turns text around, a character that
 * renders as nothing, a line break, another control, or half a character.
 * Refuse a new or changed contact's or profile's name that does
 * (`NAME_HIDES`), and show one kept from before with
 * `displayText(name).text`, which shows them as codes.
 */
export const nameHides = (name: unknown): boolean => displayText(name ?? "").neutralized;

/** What's left to tell names apart once their case, accents, spaces and punctuation are off, and what can't be seen. */
const folded = (text: string): string => text.normalize("NFD").replace(UNSEEN, "").replace(NOT_LETTER_OR_DIGIT, "").toLowerCase();

/**
 * A skeleton with each letter that two others look like as those two, as
 * the name is written: "Wendy" as "VVendy" and "David" as "Davicl". As
 * written only: "Dara" in lower case looks like "clara", but "Dara" doesn't
 * look like "Clara".
 */
const paired = (shape: string): string => shape.replace(PAIRS, (char) => PAIRED[char] ?? char);

/** A name in plain letters (`lettersOf`) with what's written for a letter as that letter. */
const lettered = (text: string): string => lettersOf(text).replace(STANDS_IN, (char) => STOOD_FOR[char] ?? char);

/**
 * A name's skeleton with what's written for letters as those letters
 * (`lettered`), and each small y as the v it looks like, as written. Each 1
 * stays a 1: it stands in for an i or an l, each on its own (`digitsAlike`).
 */
const digitShape = (text: string): string =>
  lettered(text)
    .split("1")
    .map((part) => nameSkeleton(part))
    .join("1")
    .replace(/y/g, "v");

/**
 * Whether two names' digits keys (or words of them) look alike: the same,
 * but where one has a 1 the other may have an i or an l, each 1 on its own,
 * as "L11ian" reads as "Lilian" and "Dav1d" as "David".
 */
function digitsAlike(a: string, b: string): boolean {
  if (a === b) return a !== "";

  const x = Array.from(a);
  const y = Array.from(b);

  return x.length > 0 && x.length === y.length && x.every((char, i) => char === y[i] || (char === "1" && isOne(y[i])) || (y[i] === "1" && isOne(char)));
}

/**
 * A name's skeleton with what's written for letters as those letters
 * (`lettered`), each thin upright stroke as one and the same, and each small
 * y as the v it looks like, as written: "Dav!d" and "Davld" as "David".
 */
const strokeShape = (text: string): string =>
  nameSkeleton(lettered(text))
    .replace(STROKES, "1")
    .replace(/y/g, "v");

/**
 * A name's six keys: as a person reads it, and by what it looks like, as
 * written, as written with its letter pairs, in lower case, with what's
 * written for letters as those letters in any case (`digitShape`), and with
 * every thin stroke as one, as written (`strokeShape`).
 */
function keysOf(name: unknown): NameKeys {
  const text = String(name ?? "");
  const written = nameSkeleton(text);

  return {
    digits: folded(digitShape(text)),
    lower: folded(nameSkeleton(text.toLowerCase())),
    paired: folded(paired(written)),
    same: folded(text),
    strokes: folded(strokeShape(text)),
    written: folded(written),
  };
}

/** The keys two names are alike by where they're the same: all but the digits', which `digitsAlike` compares. */
const KEYS = ["same", "written", "paired", "lower", "strokes"] as const;

const alike = (a: NameKeys, b: NameKeys): boolean => KEYS.some((key) => a[key] !== "" && a[key] === b[key]) || digitsAlike(a.digits, b.digits);

/**
 * Whether two names read as the same name: whatever their case, accents,
 * spaces and punctuation, and without what can't be seen in them. False for
 * a name of none of its letters or digits.
 */
export function sameName(a: unknown, b: unknown): boolean {
  const x = folded(String(a ?? ""));

  return x !== "" && x === folded(String(b ?? ""));
}

/**
 * Compare normalized names and Unicode confusable skeletons. Also recognize common digit,
 * symbol, styled-letter and multi-letter substitutions.
 */
export const looksAlike = (a: unknown, b: unknown): boolean => alike(keysOf(a), keysOf(b));

const given = (each: unknown): boolean => each !== undefined && each !== null && each !== "";

/** The names an entry goes by: its own, and a profile's verified .dusk name. */
const namesOf = (entry: unknown, kind: "profile" | "contact"): unknown[] => (kind === "profile" ? [prop(entry, "name"), prop(entry, "duskName")] : [prop(entry, "name")]).filter(given);

/** The first of a list's entries with a name that reads as `name`, else one that looks like it. */
function clashIn<T>(name: unknown, keys: NameKeys, list: ReadonlyArray<T>, kind: "profile" | "contact"): { entry: T; name: string; same: boolean } | null {
  // Each by every name it goes by, a profile by its .dusk name too.
  const named = list.flatMap((entry) => namesOf(entry, kind).map((each) => ({ entry, name: each })));
  const same = named.find((each) => sameName(name, each.name));
  const hit = same ?? named.find((each) => alike(keys, keysOf(each.name)));

  return hit ? { entry: hit.entry, name: String(hit.name), same: Boolean(same) } : null;
}

/**
 * The name a new or changed contact's name takes, or looks like, of the
 * person's own profiles first, by the name each was given and by its
 * verified .dusk name (`duskName`), then of their other contacts: `except`
 * is the ID of the contact being changed. Null for none.
 */
export function nameClash<P extends { name?: unknown; duskName?: unknown }, C extends { name?: unknown; id?: unknown }>(
  name: unknown,
  { contacts = [], except, profiles = [] }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; except?: unknown } = {}
): NameClash<P, C> | null {
  const keys = keysOf(name);
  const others = contacts.filter((contact) => except === undefined || except === null || prop(contact, "id") !== except);
  const profile = clashIn(name, keys, profiles, "profile");

  if (profile) return { kind: "profile", ...profile };

  const contact = clashIn(name, keys, others, "contact");

  return contact ? { kind: "contact", ...contact } : null;
}

/**
 * The profiles and contacts that aren't the profile named: it, and a
 * contact saved with either of its addresses, are its own. With the profile
 * named, where it's among them (`self`).
 */
function othersThan<P, C>({ contacts, profiles, self }: { profiles: ReadonlyArray<P>; contacts: ReadonlyArray<C>; self?: unknown }): { contacts: C[]; profiles: P[]; self: P | undefined } {
  const named = profiles.find((profile) => given(self) && (prop(profile, "account") === self || prop(profile, "address") === self));
  const own = new Set([self, prop(named, "account"), prop(named, "address")].filter(given));
  const itself = (entry: unknown): boolean => own.has(prop(entry, "account")) || own.has(prop(entry, "address"));

  return { contacts: contacts.filter((contact) => !itself(contact)), profiles: profiles.filter((profile) => profile !== named && !itself(profile)), self: named };
}

/**
 * The name a profile's new name takes, or looks like, as `nameClash` says it
 * for a contact's: of the person's other profiles first, then of their
 * contacts. `self` is the account or address of the profile named: it, its
 * own .dusk name and a contact saved with its address take nothing from it.
 * Null for none.
 */
export function profileNameClash<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown }>(
  name: unknown,
  { contacts = [], profiles = [], self }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; self?: unknown } = {}
): NameClash<P, C> | null {
  const others = othersThan({ contacts, profiles, self });

  return nameClash<P, C>(name, { contacts: others.contacts, profiles: others.profiles });
}

/**
 * A skeleton as the look-alike checks compare one, its points and hyphens
 * kept: without what can't be seen or the marks over its letters, in lower
 * case.
 */
const plainShape = (shape: string): string => shape.normalize("NFD").replace(UNSEEN, "").replace(/\p{M}/gu, "").toLowerCase();

/** A name's words, as the look-alike rules read a name: without its case, accents and what can't be seen, split at its spaces and punctuation. */
const wordsOf = (text: string): string[] => plainShape(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A name's words as a person reads them, and by what they look like, as `keysOf` reads the whole name. */
function wordKeys(name: unknown): string[][] {
  const text = String(name ?? "");
  const written = nameSkeleton(text);

  return [wordsOf(text), wordsOf(written), wordsOf(paired(written)), wordsOf(nameSkeleton(text.toLowerCase())), wordsOf(digitShape(text)), wordsOf(strokeShape(text))];
}

/** Which of `wordKeys`' lists is its digits', whose words are compared by `digitsAlike`. */
const DIGIT_WORDS = 4;

/**
 * Whether the words of one are the first words of the other, which has more:
 * each the same, or for the digits' words (`digits`), alike by `digitsAlike`.
 */
function begins(short: readonly string[] | undefined, long: readonly string[] | undefined, digits = false): boolean {
  if (!short || !long) return false;

  return (
    short.length > 0 &&
    short.length < long.length &&
    short.every((word, i) => {
      const other = long[i];

      return other !== undefined && (digits ? digitsAlike(word, other) : word === other);
    })
  );
}

/** Whether one name's words are the first words of the other's, either way, as the look-alike rules read them. */
function startsAs(keys: ReadonlyArray<readonly string[]>, other: unknown): boolean {
  const theirs = wordKeys(other);

  return keys.some((words, i) => begins(words, theirs[i], i === DIGIT_WORDS) || begins(theirs[i], words, i === DIGIT_WORDS));
}

/**
 * Find a whole-word prefix in either direction, profiles first, including verified .dusk
 * names. This is a prompt for confirmation. Use `nameClash` for equal names.
 */
export function nameStarts<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown }>(
  name: unknown,
  { contacts = [], profiles = [], self }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; self?: unknown } = {}
): NameStart<P, C> | null {
  const keys = wordKeys(name);
  const others = othersThan({ contacts, profiles, self });

  for (const entry of others.profiles) {
    for (const each of namesOf(entry, "profile")) if (startsAs(keys, each)) return { entry, kind: "profile", name: String(each) };
  }

  for (const entry of others.contacts) {
    for (const each of namesOf(entry, "contact")) if (startsAs(keys, each)) return { entry, kind: "contact", name: String(each) };
  }

  return null;
}

/** A name as the words of a check show it: what can't be seen in it as its codes, so one kept from before can't read as another. */
const shown = (name: unknown): string => (nameHides(name) ? displayText(name).text : String(name ?? ""));

// The end of a .dusk name, after at least one character of its own: what a word's keys end with to read as one;
// with the letter pairs, as a d looks like cl, .clusk.
const DUSK_ENDING = /[^.\s]\.dusk$/u;
const PAIRED_DUSK_ENDING = /[^.\s]\.clusk$/u;

/** Whether a character is a letter or a digit, or a symbol styled as one, as a circled ⓢ (`lettersOf`). */
const letterLike = (char: string): boolean => /^[\p{L}\p{N}]$/u.test(char) || /^[\p{L}\p{N}]$/u.test(lettersOf(char));

/** A word without what it starts or ends with that's no part of a name in it: brackets, quotes and punctuation. */
function withoutEdges(word: string): string {
  const chars = [...word];
  let start = 0;
  let end = chars.length;

  while (start < end && !letterLike(chars[start] ?? "")) start += 1;
  while (end > start && !letterLike(chars[end - 1] ?? "")) end -= 1;

  return chars.slice(start, end).join("");
}

// What renders as nothing, which a name is read without; a control, as a line break, parts words.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;

// What Unicode's table reads a full stop, a middle dot, an ideographic full stop and a small raised ring as: ".", "·",
// "˳" and "°", as it reads a ring point "⸰", a ring operator "∘" and a white bullet "◦".
const DOT_SHAPES: ReadonlySet<string> = new Set([".", "\u00b7", "\u02f3", "\u00b0"]);
// The points it reads as nothing else, or as another: a raised dot and an Arabic full stop, a dot above "˙" and a
// Devanagari high dot, each Braille pattern of one dot, as "⠄", a Tibetan tsheg, a Z notation spot, Arabic and
// Canadian raised and baseline dots, a sesame dot, the punctuation dots of Brahmi, Manichaean and Kawi, a two dot
// leader "‥", a stenographic full stop "⸼", and black circles, "●" and "⚫".
const DOTS_TOO: ReadonlySet<string> = new Set([
  ..."\u2e33\u06d4\u02d9\u0971\u2801\u2802\u2804\u2808\u2810\u2820\u2840\u2880\u0f0b\u0f0c\u2981\u0887\u0888\u18df\ufe45\ufbb2\ufbb3\u2025\u2e3c\u25cf\u26ab",
  "\u{11049}",
  "\u{10af4}",
  "\u{11f49}",
]);

/**
 * Whether a character reads as a point between a name's labels: a full stop,
 * a middle dot or an ideographic full stop, or what Unicode's table or NFKC
 * reads as one, a small ring, and the points it reads as nothing else
 * (`DOTS_TOO`).
 */
const dotLike = (char: string): boolean => DOTS_TOO.has(char) || DOT_SHAPES.has(nameSkeleton(char)) || DOT_SHAPES.has(nameSkeleton(char.normalize("NFKC")));

// A point or "dot" set in brackets, as a link is written so it doesn't open: "sofiadesign[.]dusk", "(dot)".
const BRACKETED = /[[({][\p{Zs}\t]*(dot|[^\p{Zs}\t])[\p{Zs}\t]*[\])}]/giu;

/** Text with each point or "dot" set in brackets (`BRACKETED`) as a point, a full stop unless another is given. */
const unbracketed = (text: string, point = "."): string =>
  text.replace(BRACKETED, (all: string, inner: string) => (/^dot$/i.test(inner) || inner === "." || dotLike(inner) ? point : all));

// A point read where none is written, as a point in brackets or a dot mark: a one dot leader, which reads as one, so
// the word reads as a .dusk name, but isn't one as written.
const READ_POINT = "\u2024";

// The marks that put a dot or a small ring over or under a letter: a dot above or below, a dot above right, two dots
// below, and a ring above or below.
const DOT_MARKS = /^[\u0307\u0323\u0358\u0324\u0325\u030a]$/u;

/**
 * A word with the last dot mark over or under its letters (`DOT_MARKS`) as a
 * point after that letter (`READ_POINT`), where no point follows it, which is
 * where the eye puts it; "" for a word without one, or with a point after it
 * before those, which reads as it's written.
 */
function markedPoint(word: string): string {
  const chars = Array.from(word.normalize("NFD"));
  let mark = -1;
  // Before the points it ends with, as a sentence's full stop: "alicẹdusk." has one before "dusk".
  let end = chars.length;

  while (end > 0 && dotLike(chars[end - 1] ?? "")) end -= 1;

  for (let at = end - 1; at > 0 && mark < 0; at -= 1) {
    const char = chars[at] ?? "";

    if (dotLike(char)) return "";
    if (DOT_MARKS.test(char)) mark = at;
  }

  if (mark < 0) return "";

  // After the letter's other marks: the point follows the letter.
  let after = mark + 1;

  while (after < chars.length && /^\p{M}$/u.test(chars[after] ?? "")) after += 1;

  return [...chars.slice(0, mark), ...chars.slice(mark + 1, after), READ_POINT, ...chars.slice(after)].join("").normalize("NFC");
}

// A space of any width, or a tab: what a reader reads past either side of a point.
const BLANK = /^[\p{Zs}\t]$/u;

// Spaces of any width, and tabs.
const BLANKS = /[\p{Zs}\t]/gu;

const isBlank = (char: string | undefined): boolean => char !== undefined && BLANK.test(char);

/**
 * Where text's spaces either side of a point (`dotLike`) between two words
 * are, which a reader reads past: "sofiadesign · dusk" reads as
 * "sofiadesign·dusk". A full stop keeps a space after it, which ends a
 * sentence, and one before it where a space follows it too.
 */
function blanksPast(chars: readonly string[]): Set<number> {
  const past = new Set<number>();
  // The last character that isn't a space.
  let last = "";

  for (let at = 0; at < chars.length; at += 1) {
    const char = chars[at];

    if (!isBlank(char)) {
      last = char ?? "";
      continue;
    }

    let end = at;

    while (end < chars.length && isBlank(chars[end])) end += 1;

    const next = chars[end];
    const before = last !== "" && next !== undefined && dotLike(next) && (next !== "." || (end + 1 < chars.length && !isBlank(chars[end + 1])));
    const after = next !== undefined && last !== "." && last !== "" && dotLike(last);

    for (let each = at; each < end && (before || after); each += 1) past.add(each);
    at = end - 1;
  }

  return past;
}

/** Text without the spaces either side of a point a reader reads past (`blanksPast`). */
function closedUp(text: string): string {
  const chars = Array.from(text);
  const past = blanksPast(chars);

  return chars.filter((_, at) => !past.has(at)).join("");
}

/** Text with each character that reads as a point (`dotLike`) as a point. */
const dotted = (text: string): string => Array.from(text, (char) => (char !== "." && dotLike(char) ? "." : char)).join("");

/**
 * Whether a character can be part of a .dusk name as a person reads one: a
 * letter, a digit or a mark over one, or a symbol styled as a letter, and a
 * point or a hyphen, or what reads as one.
 */
const inDuskName = (char: string): boolean => /^\p{M}$/u.test(char) || letterLike(char) || [lettersOf(char), nameSkeleton(char)].some((shape) => shape === "." || shape === "-");

/** A name's words, parted at each character that can't be in one. */
function wordsOfName(chars: readonly string[], inWord: (char: string, at: number) => boolean): string[] {
  const words: string[] = [];
  let word = "";

  chars.forEach((char, at) => {
    if (inWord(char, at)) {
      word += char;
    } else {
      words.push(word);
      word = "";
    }
  });

  words.push(word);

  return words;
}

/**
 * The words of a name that read as .dusk names, as they're written, split
 * at what can't be in one and without the punctuation around them, by the
 * look-alike rules.
 */
function duskNamesIn(name: unknown): string[] {
  const chars = Array.from(unbracketed(String(name ?? "").replace(INVISIBLE, ""), READ_POINT));
  // A space either side of a point is in the word, as written, and read past.
  const past = blanksPast(chars);
  const words = [...wordsOfName(chars, (char, at) => inDuskName(char) || past.has(at)), ...wordsOfName(chars, (char, at) => inDuskName(char) || dotLike(char) || past.has(at))].map(withoutEdges);

  return [...new Set([...words, ...words.map(markedPoint)])].filter((each) => {
    if (each === "") return false;

    const plain = dotted(each).replace(BLANKS, "");
    const written = nameSkeleton(plain);

    return [nameSkeleton(plain.toLowerCase()), written, digitShape(plain)].some((shape) => DUSK_ENDING.test(plainShape(shape))) || PAIRED_DUSK_ENDING.test(plainShape(paired(written)));
  });
}

/** A .dusk name as the name service tells one from another: trimmed, its ASCII capitals in lower case, all else as written. */
const domainOf = (name: unknown): string =>
  String(name ?? "")
    .trim()
    .replace(/[A-Z]/g, (char) => char.toLowerCase());

// A .dusk name as the name service can register one, in lower case: labels of letters, digits and hyphens.
const REGISTRABLE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.dusk$/;

/**
 * The .dusk name a word that reads as one reads as, in plain letters; "" where
 * it doesn't read as one the name service can register.
 */
function readingOf(word: string): string {
  // Its points as full stops before NFKC too, which reads a dot above as a space and a mark; the spaces by a point
  // read past.
  const chars = [
    ...dotted(lettersOf(dotted(word.replace(BLANKS, ""))))
      .normalize("NFD")
      .replace(UNSEEN, "")
      .replace(/\p{M}/gu, ""),
  ].map(plainChar);
  const point = chars.lastIndexOf(".");
  const reading = point > 0 ? `${chars.slice(0, point).join("")}.dusk` : "";

  return REGISTRABLE.test(reading) ? reading : "";
}

/** Each .dusk name word of a name, as the name service names it (`written`), and as it reads in plain letters (`reading`): "" for one it can't register. */
const duskWordsOf = (name: unknown): { reading: string; word: string; written: string }[] =>
  duskNamesIn(name).map((word) => {
    const written = domainOf(word);

    return { reading: readingOf(word), word, written: REGISTRABLE.test(written) ? written : "" };
  });

/**
 * Extract candidate .dusk names for ownership lookup, including names written with
 * confusable letters, marks, punctuation and spacing. Pass lookup results as owners to
 * `profileNameCheck`.
 */
export function nameDuskNames(name: unknown): string[] {
  const names: string[] = [];

  for (const { reading, written } of duskWordsOf(name)) {
    for (const each of [written, reading]) if (each && !names.includes(each)) names.push(each);
  }

  return names;
}

/**
 * Whether a contact's name passes for a .dusk name it isn't saved from, as
 * both wallets refuse it at Save ("That looks like a .dusk name."). `duskName`
 * is the .dusk name the contact is saved from, if any.
 */
export function passesForDuskName(name: unknown, duskName?: unknown): boolean {
  // A point in brackets as one that isn't a full stop, so the spaces around it are read past: "alice [.] dusk".
  const typedName = unbracketed(String(name ?? ""), READ_POINT);
  const saved = String(duskName ?? "")
    .trim()
    .toLowerCase();

  return [typedName, markedPoint(typedName)].some((each) => {
    const typed = dotted(lettersOf(dotted(closedUp(each))))
      .trim()
      .toLowerCase()
      .replace(/\.$/, "");

    return typed.endsWith(".dusk") && typed !== saved;
  });
}

/**
 * Warn when a single recipient resembles a different .dusk name. Return null for a
 * correctly spelled name in any case, unrelated text or multiple names.
 */
export function duskNameLookAlike(text: unknown): { name: string; words: string } | null {
  const typed = String(text ?? "").trim();

  if (REGISTRABLE.test(domainOf(typed))) return null;

  // One word, as a recipient is, its points' spaces read past, and a point in brackets a full stop.
  const word = closedUp(unbracketed(typed.replace(INVISIBLE, ""), READ_POINT));

  if (!word || /\s/u.test(word)) return null;

  const readings = [...new Set(duskWordsOf(word).map(({ reading }) => reading))];
  const [reading] = readings;

  return readings.length === 1 && reading ? { name: reading, words: `That looks like ${reading}, but it isn't. Check it, or paste it again.` } : null;
}

/** Text as typing compares it: without what can't be seen and the marks over its letters, in lower case, its spaces as one, and without what it ends with. */
const typedAs = (text: unknown): string =>
  plainShape(String(text ?? ""))
    .replace(/\s+/gu, " ")
    .replace(/[\s\p{P}]+$/u, "")
    .trim();

/** Whether text typed can mean a name: the name starts with it, whole, without their spaces, or in one of its words; or it looks like the name. */
function canMean(name: unknown, typed: string, text: unknown): boolean {
  const named = typedAs(name);

  return (
    named !== "" &&
    (named.startsWith(typed) || named.replace(/ /g, "").startsWith(typed.replace(/ /g, "")) || named.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(typed)) || looksAlike(name, text))
  );
}

/**
 * Suggest up to limit matches per list (default 3), profiles before contacts. Exclude self
 * from results while still suppressing guesses for the sender's own names.
 */
export function toSuggestions<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; duskName?: unknown; address?: unknown }>(
  typed: unknown,
  { contacts = [], limit = 3, profiles = [], self }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; self?: unknown; limit?: number | undefined } = {}
): { profiles: P[]; contacts: C[]; guessDusk: boolean } {
  const text = typedAs(typed);

  if (!text) return { contacts: [], guessDusk: false, profiles: [] };

  const means = (entry: unknown): boolean => [prop(entry, "name"), prop(entry, "duskName")].some((name) => name !== undefined && name !== null && canMean(name, text, typed));
  const others = othersThan({ contacts, profiles, self });
  // Any of the person's own names, the profile it sends from among them, keeps a .dusk name from being guessed.
  const own = profiles.some(means) || contacts.some(means);

  return {
    contacts: others.contacts.filter((contact) => String(prop(contact, "address") ?? "").trim() !== "" && means(contact)).slice(0, limit),
    guessDusk: !own,
    profiles: others.profiles.filter(means).slice(0, limit),
  };
}

/** A profile's or a contact's verified .dusk name, as text; "" for none. */
const duskNameOf = (entry: unknown): string => {
  const dusk = prop(entry, "duskName");

  return given(dusk) ? String(dusk) : "";
};

/** What a profile's name is refused for, by the name of another of the person's, as the check's words say it. */
const profileClashWords = (kind: "profile" | "contact", same: boolean, other: string): string =>
  kind === "profile"
    ? same
      ? `Your other profile is called ${other}. Choose another name.`
      : `That looks like ${other}, one of your other profiles. Choose another name.`
    : same
      ? `You have a contact called ${other}. Choose another name.`
      : `That looks like your contact ${other}. Choose another name.`;

/**
 * Check a profile name before saving. Hidden characters, profile or contact name
 * collisions and names owned by another account are refused. Ambiguous prefixes and
 * unverified .dusk names may require explicit confirmation. Pass self and the owners of
 * `nameDuskNames` results. Omit failed lookups and use null for unregistered names. A null
 * result means no prompt.
 */
export function profileNameCheck<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; duskName?: unknown; address?: unknown }>(
  name: unknown,
  { contacts = [], owners, profiles = [], self }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; self?: unknown; owners?: DuskNameOwners | undefined } = {}
): ProfileNameCheck<P, C> | null {
  if (nameHides(name)) return { dusk: false, entry: null, kind: "hides", name: "", refused: true, words: NAME_HIDES };

  const clash = profileNameClash<P, C>(name, { contacts, profiles, self });

  if (clash) {
    const words = profileClashWords(clash.kind, clash.same, shown(clash.name));

    return clash.kind === "profile"
      ? { dusk: clash.name === duskNameOf(clash.entry), entry: clash.entry, kind: "profile", name: clash.name, refused: true, words }
      : { dusk: false, entry: clash.entry, kind: "contact", name: clash.name, refused: true, words };
  }

  const others = othersThan({ contacts, profiles, self });
  // The profile's own: its verified .dusk name, that of a contact saved with its address, and those the name
  // service says are registered to it (`owners`), as each is written in the name.
  const mine = new Set([self, prop(others.self, "account"), prop(others.self, "address")].map((id) => String(id ?? "").trim()).filter(Boolean));
  const own: unknown[] = [prop(others.self, "duskName"), ...contacts.filter((each) => !others.contacts.includes(each)).map(duskNameOf)].filter(given);
  const isMine = (owner: ReadonlySet<string>): boolean => [...owner].some((id) => mine.has(id));

  // A .dusk name in it the name service says is registered to another account, or one it looks like: refused,
  // as History would show this profile by that account's name.
  for (const { reading, written } of duskWordsOf(name)) {
    const writtenOwner = ownerOf(owners, written);

    if (writtenOwner && isMine(writtenOwner)) {
      own.push(written);
      continue;
    }

    const readings: ReadonlyArray<readonly [string, Set<string> | null | undefined]> = [
      [written, writtenOwner],
      [reading, reading === written ? undefined : ownerOf(owners, reading)],
    ];

    for (const [dusk, owner] of readings) {
      if (!owner || isMine(owner)) continue;

      const theirs = others.profiles.find((each) => owner.has(String(prop(each, "account") ?? "")) || owner.has(String(prop(each, "address") ?? "")));
      const known = theirs ? undefined : others.contacts.find((each) => owner.has(String(prop(each, "address") ?? "").trim()));
      const as = shown(dusk);
      const same = dusk === written;

      if (theirs) {
        const words = same ? `Your other profile is called ${as}. Choose another name.` : `That looks like ${as}, one of your other profiles. Choose another name.`;

        return { dusk: true, entry: theirs, kind: "profile", name: dusk, refused: true, words };
      }

      if (known) {
        const contact = shown(prop(known, "name"));
        const words = same ? `You have a contact called ${contact}, at ${as}. Choose another name.` : `That looks like ${as}, your contact ${contact}'s. Choose another name.`;

        return { dusk: true, entry: known, kind: "contact", name: dusk, refused: true, words };
      }

      const words = same ? `${as} belongs to another account. Choose another name.` : `That looks like ${as}, which belongs to another account. Choose another name.`;

      return { dusk: true, entry: null, kind: "dusk", name: dusk, refused: true, words };
    }
  }

  const isOwn = (dusk: unknown): boolean => own.some((each) => domainOf(each) === domainOf(dusk));
  const keys = keysOf(name);
  const words = wordKeys(name);
  const contactAt = (contact: C, dusk: string): ProfileNameCheck<P, C> => ({
    dusk: true,
    entry: contact,
    kind: "contact",
    name: dusk,
    refused: false,
    words: `You have a contact called ${shown(prop(contact, "name"))}, at ${shown(dusk)}. Is this someone else?`,
  });
  const profileAt = (profile: P): ProfileNameCheck<P, C> => ({
    dusk: true,
    entry: profile,
    kind: "profile",
    name: String(prop(profile, "duskName")),
    refused: false,
    words: `Your other profile is called ${shown(prop(profile, "duskName"))}. Is this someone else?`,
  });

  // A contact's .dusk name it is, or looks like: the contact it is, by name, as History shows that name for them.
  // Not one the profile's own: the name service says whose that is.
  const named = others.contacts.find((contact) => duskNameOf(contact) !== "" && !isOwn(duskNameOf(contact)) && alike(keys, keysOf(duskNameOf(contact))));

  if (named) return contactAt(named, duskNameOf(named));

  // A .dusk name it starts as, or that starts as it, word for word: another profile's, then a contact's.
  const profile = others.profiles.find((each) => Boolean(prop(each, "duskName")) && !isOwn(prop(each, "duskName")) && startsAs(words, prop(each, "duskName")));

  if (profile) return profileAt(profile);

  const at = others.contacts.find((contact) => duskNameOf(contact) !== "" && !isOwn(duskNameOf(contact)) && startsAs(words, duskNameOf(contact)));

  if (at) return contactAt(at, duskNameOf(at));

  // Any other .dusk name it holds, but the profile's own: whose it is where the wallet knows, else anyone's, as
  // History would show this profile by the name it shows that name's owner by.
  for (const dusk of duskNamesIn(name)) {
    if (isOwn(dusk)) continue;

    const theirs = keysOf(dusk);
    const other = others.profiles.find((each) => Boolean(prop(each, "duskName")) && alike(theirs, keysOf(prop(each, "duskName"))));

    if (other) return profileAt(other);

    const known = others.contacts.find((each) => duskNameOf(each) !== "" && alike(theirs, keysOf(duskNameOf(each))));

    if (known) return contactAt(known, duskNameOf(known));

    return { dusk: true, entry: null, kind: "dusk", name: dusk, refused: false, words: `${shown(dusk)} is a .dusk name. Is it this profile's?` };
  }

  // Then a contact's own name, as before.
  const contact = others.contacts.find((each) => namesOf(each, "contact").some((one) => startsAs(words, one)));

  return contact
    ? { dusk: false, entry: contact, kind: "contact", name: String(prop(contact, "name")), refused: false, words: `You have a contact called ${shown(prop(contact, "name"))}. Is this someone else?` }
    : null;
}

/** Where a contact is, for the words of a check: ", at " and its address cut short, as every Dusk app cuts it; "" for one without an address. */
const atAddress = (entry: unknown): string => {
  const address = String(prop(entry, "address") ?? "").trim();

  return address ? `, at ${shortAccount(address)}` : "";
};

/**
 * Check `passesForDuskName` first. Refuse hidden characters and profile collisions.
 * Contact collisions or overlapping name prefixes require explicit confirmation. Supply
 * except for the edited contact and address to exclude its own profile. Return null when
 * no prompt is needed.
 */
export function contactNameCheck<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown; id?: unknown }>(
  name: unknown,
  { address, contacts = [], except, profiles = [] }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined; except?: unknown; address?: unknown } = {}
): ContactNameCheck<P, C> | null {
  if (nameHides(name)) return { dusk: false, entry: null, kind: "hides", name: "", refused: true, words: NAME_HIDES };

  const saved = String(address ?? "").trim();
  // A profile takes nothing from a contact saved with its own address, and the contact changed nothing from itself.
  const own = profiles.filter((profile) => !saved || (String(prop(profile, "account") ?? "") !== saved && String(prop(profile, "address") ?? "") !== saved));
  const rest = contacts.filter((contact) => except === undefined || except === null || prop(contact, "id") !== except);
  const isDusk = (hit: { entry: P; name: string }): boolean => hit.name === String(prop(hit.entry, "duskName") ?? "");
  const clash = nameClash<P, C>(name, { contacts: rest, profiles: own });

  // A profile's name, or its .dusk name, or one like it: refused, as Review would read the contact as that profile.
  if (clash?.kind === "profile") {
    const other = shown(clash.name);
    const words = clash.same ? `One of your profiles is called ${other}. Choose another name.` : `That looks like ${other}, one of your profiles. Choose another name.`;

    return { dusk: isDusk(clash), entry: clash.entry, kind: "profile", name: clash.name, refused: true, words };
  }

  // Another contact's name, or one like it: asked, with that contact's address, as only it tells the two apart.
  if (clash) {
    const other = `${shown(clash.name)}${atAddress(clash.entry)}`;
    const words = clash.same ? `You have a contact called ${other}. Is this someone else?` : `That looks like your contact ${other}. Is this someone else?`;

    return { dusk: false, entry: clash.entry, kind: "contact", name: clash.name, refused: false, words };
  }

  // A name a profile's or a contact's starts as, or that starts as theirs, word for word: asked.
  const starts = nameStarts<P, C>(name, { contacts: rest, profiles: own });

  if (starts?.kind === "profile") {
    return { dusk: isDusk(starts), entry: starts.entry, kind: "profile", name: starts.name, refused: false, words: `One of your profiles is called ${shown(starts.name)}. Is this someone else?` };
  }

  return starts
    ? { dusk: false, entry: starts.entry, kind: "contact", name: starts.name, refused: false, words: `You have a contact called ${shown(starts.name)}${atAddress(starts.entry)}. Is this someone else?` }
    : null;
}

/**
 * The entries whose name looks like another's of another address, profiles
 * and contacts alike: a list or a picker shows each with its address, so two
 * that read the same can be told apart.
 */
export function lookAlikes<T extends { name?: unknown; address?: unknown }>(entries: Iterable<T>): Set<T> {
  const list = [...entries].map((entry) => ({ address: String(prop(entry, "address") ?? ""), entry, keys: keysOf(prop(entry, "name")) }));
  const found = new Set<T>();

  list.forEach((one, i) => {
    for (const other of list.slice(i + 1)) {
      if (one.address !== other.address && alike(one.keys, other.keys)) {
        found.add(one.entry);
        found.add(other.entry);
      }
    }
  });

  return found;
}
