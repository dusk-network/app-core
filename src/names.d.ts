/**
 * Distinguish wallet names, detect look-alikes and verify .dusk ownership.
 * @module
 */

/**
 * A name by what it looks like, as UTS #39 makes its skeleton: decomposed
 * (NFD), without what renders as nothing, each character as the one it looks
 * like, and decomposed again. Case stays: a capital I looks like a small l.
 * Two names with the same skeleton look alike. Unicode's table has an m as
 * rn; the letter pairs `looksAlike` reads too, vv for a w and cl for a d,
 * aren't in it, so a search by it doesn't find every d in "cl".
 */
export declare function nameSkeleton(name: unknown): string;

/**
 * Whether two names read as the same name: whatever their case, accents,
 * spaces and punctuation, as "Estudio Marta" and "estudio marta." do, and
 * without what can't be seen in them (`nameHides`), as "Ali\u200bce" and
 * "Alice". False for a name of none of its letters or digits.
 */
export declare function sameName(a: unknown, b: unknown): boolean;

/**
 * Whether a name holds what can't be seen as it's shown, which can make it
 * read as another: a control that turns text around (U+202E makes
 * "\u202e2 eliforP" read as "Profile 2"), a character that renders as
 * nothing (a zero-width space or joiner, a soft hyphen, a Hangul filler, a
 * joiner between emoji, a variation selector on what it can't change the
 * look of, as U+FE0F after "Alice"), a line break, another control, or half a
 * character. What `displayText` of `/text` shows as codes; an emoji's own
 * selector, a keycap's and accents aren't. Refuse a new or changed contact's
 * or profile's name that does (`NAME_HIDES`), and show one kept from before
 * with `displayText(name).text`, which shows them as codes.
 */
export declare function nameHides(name: unknown): boolean;

/** "This name has hidden characters. Type it again without them." */
export declare const NAME_HIDES: "This name has hidden characters. Type it again without them.";

/**
 * "Yes, save it": what answers the question a name asks at Save
 * (`profileNameCheck`, `contactNameCheck`), in both wallets. A name asked
 * about isn't saved until it's answered so; changed, it's checked again.
 * Only a click or a tap on it answers it: the question and its button never
 * take the focus, and Enter in the name's field (or a second Save) asks
 * again, so a habit's Enter, Enter can't say yes.
 */
export declare const NAME_SAVE_YES: "Yes, save it";

/**
 * Compare normalized names and Unicode confusable skeletons. Also recognize common digit,
 * symbol, styled-letter and multi-letter substitutions.
 */
export declare function looksAlike(a: unknown, b: unknown): boolean;

/**
 * The name a new or changed contact's name takes, or looks like, of the
 * person's own profiles first, by the name each was given and by its
 * verified .dusk name (`duskName`), then of their other contacts: `except`
 * is the ID of the contact being changed. `name` is the name it takes, as
 * that entry goes by it, and `same` says it reads as that name, rather than
 * looking like it in other letters. A contact that takes a profile's name
 * would read as that profile wherever money is confirmed: refuse it. One that
 * takes a contact's can be saved, with the other's address beside it. Null
 * for none.
 */
export declare function nameClash<P extends { name?: unknown; duskName?: unknown }, C extends { name?: unknown; id?: unknown }>(
  name: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; except?: unknown }
): { kind: "profile"; same: boolean; entry: P; name: string } | { kind: "contact"; same: boolean; entry: C; name: string } | null;

/**
 * The name a profile's new name takes, or looks like, as `nameClash` says it
 * for a contact's: of the person's other profiles first, by the name each
 * was given and by its verified .dusk name (`duskName`), as "sofiadesign.dusk"
 * of the wallet's other profile, then of their contacts. `self` is the
 * account or address of the profile named: it, its own .dusk name and a
 * contact saved with its address take nothing from it. Refuse both kinds: a
 * profile named like another, or like a contact, reads as that one in
 * History and on Review. Null for none.
 */
export declare function profileNameClash<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown }>(
  name: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; self?: unknown }
): { kind: "profile"; same: boolean; entry: P; name: string } | { kind: "contact"; same: boolean; entry: C; name: string } | null;

/**
 * Find a whole-word prefix in either direction, profiles first, including verified .dusk
 * names. This is a prompt for confirmation. Use `nameClash` for equal names.
 */
export declare function nameStarts<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown }>(
  name: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; self?: unknown }
): { kind: "profile"; entry: P; name: string } | { kind: "contact"; entry: C; name: string } | null;

/**
 * Check a profile name before saving. Hidden characters, profile or contact name
 * collisions and names owned by another account are refused. Ambiguous prefixes and
 * unverified .dusk names may require explicit confirmation. Pass self and the owners of
 * `nameDuskNames` results. Omit failed lookups and use null for unregistered names. A null
 * result means no prompt.
 */
export declare function profileNameCheck<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; duskName?: unknown; address?: unknown }>(
  name: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; self?: unknown; owners?: DuskNameOwners }
): ProfileNameCheck<P, C> | null;

/** What a wallet's name lookup said of a .dusk name: what it resolves to, or null where it isn't registered. */
export type DuskNameOwner = { account?: string | null; address?: string | null } | string | null;

/** `DuskNameOwner`s by the names `nameDuskNames` gives: one left out wasn't looked up, or its lookup failed. */
export type DuskNameOwners = ReadonlyMap<string, DuskNameOwner> | Readonly<Record<string, DuskNameOwner>>;

/**
 * Extract candidate .dusk names for ownership lookup, including names written with
 * confusable letters, marks, punctuation and spacing. Pass lookup results as owners to
 * `profileNameCheck`.
 */
export declare function nameDuskNames(name: unknown): string[];

/**
 * Whether a contact's name passes for a .dusk name it isn't saved from, as
 * both wallets refuse it at Save ("That looks like a .dusk name."): one that
 * ends with ".dusk", in any case, a last point aside, read in plain letters
 * and points first, so a .dusk in small capitals, circled or mathematical
 * letters, or after any point `nameDuskNames` reads as a full stop, counts
 * too: "sofiadesign.ᴅᴜꜱᴋ", "ⓢⓞⓕⓘⓐⓓⓔⓢⓘⓖⓝ.dusk", "sofiadesign．dusk",
 * "sofiadesign·dusk", "sofiadesign˙dusk", "sofiadesign⸰dusk",
 * "sofiadesign[.]dusk", "sofiadesigṇdusk", and with the spaces around a point
 * `nameDuskNames` reads past, "sofiadesign · dusk". `duskName` is the .dusk
 * name the contact is saved from, if any: its own name, so written, doesn't
 * pass for another.
 */
export declare function passesForDuskName(name: unknown, duskName?: unknown): boolean;

/**
 * Warn when a single recipient resembles a different .dusk name. Return null for a
 * correctly spelled name in any case, unrelated text or multiple names.
 */
export declare function duskNameLookAlike(text: unknown): { name: string; words: string } | null;

/**
 * Suggest up to limit matches per list (default 3), profiles before contacts. Exclude self
 * from results while still suppressing guesses for the sender’s own names.
 */
export declare function toSuggestions<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; duskName?: unknown; address?: unknown }>(
  typed: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; self?: unknown; limit?: number }
): { profiles: P[]; contacts: C[]; guessDusk: boolean };

/** What `profileNameCheck` says of a profile's name: refused or asked, in words, and whose name it's about. */
export type ProfileNameCheck<P, C> =
  | { refused: true; words: "This name has hidden characters. Type it again without them."; kind: "hides"; entry: null; name: ""; dusk: false }
  | { refused: boolean; words: string; kind: "dusk"; entry: null; name: string; dusk: true }
  | { refused: boolean; words: string; kind: "profile"; entry: P; name: string; dusk: boolean }
  | { refused: boolean; words: string; kind: "contact"; entry: C; name: string; dusk: boolean };

/**
 * Check `passesForDuskName` first. Refuse hidden characters and profile collisions.
 * Contact collisions or overlapping name prefixes require explicit confirmation. Supply
 * except for the edited contact and address to exclude its own profile. Return null when
 * no prompt is needed.
 */
export declare function contactNameCheck<P extends { name?: unknown; duskName?: unknown; account?: unknown; address?: unknown }, C extends { name?: unknown; address?: unknown; id?: unknown }>(
  name: unknown,
  among?: { profiles?: ReadonlyArray<P>; contacts?: ReadonlyArray<C>; except?: unknown; address?: unknown }
): ContactNameCheck<P, C> | null;

/** What `contactNameCheck` says of a contact's name: refused or asked, in words, and whose name it's about. */
export type ContactNameCheck<P, C> =
  | { refused: true; words: "This name has hidden characters. Type it again without them."; kind: "hides"; entry: null; name: ""; dusk: false }
  | { refused: boolean; words: string; kind: "profile"; entry: P; name: string; dusk: boolean }
  | { refused: false; words: string; kind: "contact"; entry: C; name: string; dusk: false };

/**
 * The entries whose name looks like another's of another address, profiles
 * and contacts alike: a list or a picker shows each with its address, so two
 * that read the same can be told apart.
 */
export declare function lookAlikes<T extends { name?: unknown; address?: unknown }>(entries: Iterable<T>): Set<T>;
