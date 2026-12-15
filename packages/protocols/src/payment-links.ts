/**
 * Links that ask for a payment: a `dusk:` link for a wallet that reads them,
 * as in a QR code, and an https link to the web wallet's Send, which survives
 * email and chat. One function reads both, and a link is only made for what
 * Send will take. Send fills in a link pasted alone, never one among other
 * words: the words around a link aren't checked against it.
 *
 * @module
 */

import { blockedReason, networkFor, networks, type Network } from "@dusk-network/networks";
import {
  U64_MAX,
  amountForField,
  decimalSeparator,
  decodeBase58,
  displayText,
  formatDuskPlain,
  identifierKind,
  isEvmAddress,
  parseDusk,
  readAmount,
  type AmountRead,
} from "@dusk-network/primitives";

import { prop } from "./internal/util.ts";
import { looksAlike } from "./names.ts";

/** The longest memo the network takes, in bytes. */
export const MAX_MEMO_BYTES = 512;

/** A link read: what it asks for, its fields as text, "" for those it doesn't say. */
export type PaymentLink = {
  /** What was read, as it was given. */
  raw: string;
  /** "dusk": a `dusk:` link; "https": a link to the web wallet's Send; "raw": anything else, taken for a recipient as it is. */
  form: "dusk" | "https" | "raw";
  /** "public" or "shielded" where the link says, or the recipient shows; "unknown" otherwise. */
  kind: "public" | "shielded" | "unknown";
  to: string;
  /** The network it's for, "dusk:1": a wallet's link says its network's. */
  chainId: string;
  /** The amount in plain DUSK, as the link says it; `linkAmount` writes it for a field, as Send reads it. */
  amountDusk: string;
  /** An exact amount in lux, when the link says one: then `amountDusk` is what it comes to. */
  amountLux: string;
  /**
   * What `amountDusk` is in lux as a plain number, a point its decimal mark,
   * or null where it isn't one: for checking amounts agree, not for showing.
   * Send reads `amountDusk` in the person's language: what it fills in and
   * reads is `linkAmount`'s.
   */
  lux: bigint | null;
  memo: string;
  label: string;
};

/**
 * A link as Send reads it on the wallet's network: what it fills in, or why it
 * fills in nothing, and the network it's for either way.
 */
export type LinkRead = {
  /** What it asks of Send; null where it's refused. */
  link: PaymentLink | null;
  /** A user-facing reason the link cannot fill Send, or an empty string on success. */
  problem: string;
  /**
   * "unreadable": not a link that can be read, `problem` saying why;
   * "two-amounts": it says amounts that differ (`LINK_TWO_AMOUNTS`);
   * "other-network": it's for another network than the wallet's
   * (`networkMismatch`'s words); "several-links": the text holds more than
   * one payment link (`LINK_SEVERAL`); "words-after": words after its link
   * may be part of it (`LINK_UNCLEAR`); "words-before": words before its
   * link, which aren't checked against it (`LINK_ALONE`); "" when it fills
   * in `link`.
   */
  reason: "" | "unreadable" | "two-amounts" | "other-network" | "several-links" | "words-after" | "words-before";
  /** The network it's for, "dusk:1", where it says one; "" otherwise. */
  chainId: string;
  /** That network's name, "Mainnet", as `chainLabel` says it; "" for none. */
  network: string;
};

/** What `makePaymentLink` takes. */
export type PaymentRequest = {
  /** The account or shielded address that's paid. */
  to: string;
  /** The amount as a person typed it, read in `language`: optional, the payer fills it in then. */
  amount?: string | null | undefined;
  /** The amount in lux, in place of `amount`. */
  amountLux?: bigint | number | string | null | undefined;
  memo?: string | null | undefined;
  label?: string | null | undefined;
  /** The network it's for: a network, its chain ID, "dusk:2", or its name. */
  network?: Network | number | bigint | string | null | undefined;
  /** The browser's, unless given. */
  language?: string | undefined;
  /** The web wallet's address, where it isn't the network's. */
  walletUrl?: string | undefined;
};

/** The links asked for, or what's wrong in plain words, by the field it's about. */
export type MadePaymentLink = {
  ok: boolean;
  problems: { to?: string; amount?: string; memo?: string };
  /** The amount read, in lux; null where there's none. */
  lux: bigint | null;
  /** The `dusk:` link, for a QR code: "" with a problem. */
  dusk: string;
  /** The https link: null with a problem, and where the network has no web wallet or none is named. */
  https: string | null;
};

/** Where the web wallet's Send is, under the wallet's address. */
const SEND_PATH = "/dashboard/send";
// A chain's number as it's written once: "dusk:02" isn't chain 2's.
const CHAIN_ID = /^dusk:(0|[1-9]\d{0,31})$/i;
// A .dusk name as it can be written: its labels' letters, digits and hyphens, which Send resolves or says more of.
const DUSK_NAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.dusk$/i;

/** What a link may say, each once: the recipient, what's asked, and the network. */
const SAID_ONCE = ["to", "amount", "amountLux", "memo", "label", "network"] as const;

type Field = (typeof SAID_ONCE)[number];

/** Each field by its name in lower case: a field is read by its name in any case, as a reader that ignores case reads it. */
const FIELD_NAMED: ReadonlyMap<string, Field> = new Map(SAID_ONCE.map((name) => [name.toLowerCase(), name]));

// A field's name as links write it, every field's among them: printable ASCII, no space.
const PLAIN_NAME = /^[\x21-\x7e]*$/;

// An amount as a link writes it, after its percent-encoding: digits, with decimals after one point or comma.
const PLAIN_AMOUNT = /^(\d+([.,]\d*)?|[.,]\d+)$/;
// An amount in lux: digits alone.
const PLAIN_LUX = /^\d+$/;
// A line break of any kind.
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;
// Any raw C0 or C1 control character that shouldn't survive outer whitespace trimming in a canonical link.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
// A space or a line break of any kind, which ends a link in text, as a chat ends one: a next line (U+0085) among
// them, which `\s` leaves out.
const SPACES = /[\s\u0085]+/;
// "dusk:" with nothing after it but punctuation, as "Please pay 0.002 DUSK:" ends: a word, no link.
const NO_LINK = /^dusk:[\p{P}\p{S}]*$/iu;

/** "That link can't be read. Ask for a new one." */
export const LINK_UNREADABLE = "That link can't be read. Ask for a new one.";
/** "This link asks for two different amounts. Ask for a new one." */
export const LINK_TWO_AMOUNTS = "This link asks for two different amounts. Ask for a new one.";
/** "This link's address isn't valid. Ask for a new one.": a link whose recipient Send can't pay. */
export const LINK_BAD_ADDRESS = "This link's address isn't valid. Ask for a new one.";
/** "This link's amount can't be read. Ask for a new one.": a link whose amount isn't a plain number once decoded. */
export const LINK_BAD_AMOUNT = "This link's amount can't be read. Ask for a new one.";
/** "This link's memo has a line break. Ask for a new one.": a link whose memo is on more than one line. */
export const LINK_MEMO_LINE_BREAK = "This link's memo has a line break. Ask for a new one.";
/** "That has more than one payment link. Paste just the one to pay.": text with two payment links or more. */
export const LINK_SEVERAL = "That has more than one payment link. Paste just the one to pay.";
/** "The words after that link may be part of it. Paste the link alone.": text with words after its link. */
export const LINK_UNCLEAR = "The words after that link may be part of it. Paste the link alone.";
/** "Paste the payment link alone, without the words before it.": text with words before its link, which aren't checked against it. */
export const LINK_ALONE = "Paste the payment link alone, without the words before it.";
const LINK_NO_RECIPIENT = "This link doesn't say who to pay. Ask for a new one.";
const LINK_USER_PART = "This link has something before the site's address. Ask for a new one.";
const LINK_NETWORK_UNREAD = "This link's network can't be read. Ask for a new one.";
const LINK_SHIELDED_TO_PUBLIC = "This link asks for a shielded payment to a public account. Ask for a new one.";
const LINK_PUBLIC_TO_SHIELDED = "This link asks for a public payment to a shielded address. Ask for a new one.";

/** A field a link says twice, as a refusal names it. */
const FIELD_WORDS: Readonly<Record<Field, string>> = Object.freeze({ amount: "the amount", amountLux: "the amount", label: "the label", memo: "the memo", network: "the network", to: "the recipient" });

/** What the apps say of a recipient they won't send to, by the network file's reason. */
const BLOCKED: Readonly<Record<"compromised" | "scam", string>> = Object.freeze({
  compromised: "Transfer restricted: this recipient address has been reported as compromised.",
  scam: "Transfer restricted: this recipient address is associated with reported fraud/scam activity.",
});

const textOf = (value: unknown): string => String(value ?? "").trim();

/** A chain ID as a link writes it, "dusk:2", from a network, its number or that text: "" for anything else. */
function chainIdOf(network: unknown): string {
  if (network && typeof network === "object") return chainIdOf(prop(network, "chainId"));
  if (typeof network === "number" && Number.isSafeInteger(network) && network >= 0) return `dusk:${network}`;
  if (typeof network === "bigint" && network >= 0n) return `dusk:${network}`;

  const text = textOf(network);

  if (CHAIN_ID.test(text)) return text;
  if (CHAIN_ID.test(`dusk:${text}`)) return `dusk:${text}`;

  const named = Object.values(networks).find((each) => each.name === text.toLowerCase());

  return named ? `dusk:${named.chainId}` : "";
}

const referenceOf = (chain: unknown): string => CHAIN_ID.exec(textOf(chain))?.[1] ?? "";

/** A chain by its network's name: "Mainnet", "Local" for 0, "Chain 42" for one there's no file for, and "" for what isn't "dusk:" and a number. */
export function chainLabel(chain: unknown): string {
  const reference = referenceOf(chain);

  if (reference === "0") return "Local";

  return reference ? (networkFor(reference)?.label ?? `Chain ${reference}`) : "";
}

/** "This request is for Mainnet. You are on Testnet.", from a link's network and the wallet's, or "" when they agree or either isn't known. */
export function networkMismatch(linkChain: unknown, walletChain: unknown): string {
  const want = referenceOf(chainIdOf(linkChain));
  const have = referenceOf(chainIdOf(walletChain));

  if (!want || !have || want === have) return "";

  return `This request is for ${chainLabel(`dusk:${want}`)}. You are on ${chainLabel(`dusk:${have}`)}.`;
}

/** A mistyped key still contradicts a payment link. Recognize its shape without treating it as payable. */
function addressHint(text: string): "public" | "shielded" | "unknown" {
  if (text.length < 64 || text.length > 132) return "unknown";

  const length = decodeBase58(text)?.length;

  return length === 96 ? "public" : length === 64 ? "shielded" : "unknown";
}

/** A public-key shape or a validated shielded address. Use `identifierKind` of `@dusk-network/primitives` to validate either key. */
export function recipientKind(recipient: unknown): "public" | "shielded" | "unknown" {
  const to = textOf(recipient);
  const kind = identifierKind(to);

  if (kind) return kind === "account" ? "public" : "shielded";

  return addressHint(to) === "public" ? "public" : "unknown";
}

/**
 * A query with each field named as links write it, whatever its case: "To"
 * and "AMOUNT" are `to` and `amount`. A field said in two cases is said
 * twice, and one said once in another case is still that field, never left
 * out.
 */
function fieldsOf(params: URLSearchParams): URLSearchParams {
  const named = new URLSearchParams();

  params.forEach((value, name) => named.append(FIELD_NAMED.get(name.toLowerCase()) ?? name, value));

  return named;
}

/**
 * Whether a query's names say what a reader won't read them as: one that
 * isn't printable ASCII, as every field's name is, and one in ASCII that
 * looks like a field's name but isn't one, as `amountIux` with a capital I
 * for the l of `amountLux`, or `Iabel`.
 */
function namesHide(params: URLSearchParams): boolean {
  let hides = false;

  params.forEach((_, name) => {
    hides ||= !PLAIN_NAME.test(name) || (!FIELD_NAMED.has(name.toLowerCase()) && SAID_ONCE.some((field) => looksAlike(name, field)));
  });

  return hides;
}

/**
 * Whether a link's recipient is one Send can pay, or says more of: an
 * account, a shielded address, a `.dusk` name or an EVM address. Anything
 * else is no one to pay.
 */
const payable = (to: string): boolean => identifierKind(to) !== null || DUSK_NAME.test(to) || isEvmAddress(to);

/** The amounts a link's query says: an exact amount in lux decides, and the amount in DUSK is what it comes to. */
function amountsOf(params: URLSearchParams): { amountDusk: string; amountLux: string; lux: bigint | null } {
  const amountLux = textOf(params.get("amountLux"));
  const amount = textOf(params.get("amount"));
  const amountDusk = /^\d+$/.test(amountLux) ? formatDuskPlain(amountLux) : amount || amountLux;

  return { amountDusk, amountLux, lux: parseDusk(amountDusk) };
}

const twiceWords = (field: Field): string => `This link says ${FIELD_WORDS[field]} twice. Ask for a new one.`;

/** Why a query can't be read: a field it says more than once, in any case (`fieldsOf`), as the link could be read two ways. "" for none. */
function saidTwice(params: URLSearchParams): string {
  const field = SAID_ONCE.find((name) => params.getAll(name).length > 1);

  return field ? twiceWords(field) : "";
}

const twoNetworks = (a: string, b: string): string => `This link names two networks, ${chainLabel(a)} and ${chainLabel(b)}. Ask for a new one.`;

type Read = { link: PaymentLink; params: URLSearchParams | null } | { problem: string };

/**
 * A `dusk:` link: `dusk:public-<recipient>[@dusk:<chain>][?amount=…&memo=…&network=…]`,
 * or `shielded-`, or `dusk:<recipient>` with an account or a shielded
 * address as it is, with `//` after the scheme or not, and its query; why
 * it's refused where it names two networks, one that can't be read, says a
 * field twice (a recipient in its query too) or no recipient, asks for one
 * kind of payment to the other kind's recipient, or has a `#`; and null for
 * any other.
 */
function duskForm(raw: string): Read | null {
  // Readers differ on what follows a #, a fragment to leave out or more of the query: it's read as neither.
  if (raw.includes("#") || CONTROL.test(raw)) return { problem: LINK_UNREADABLE };

  const rest = raw.replace(/^dusk:/i, "").replace(/^\/+/, "");
  const q = rest.indexOf("?");
  const given = new URLSearchParams(q >= 0 ? rest.slice(q + 1) : "");
  const params = fieldsOf(given);
  let head = (q >= 0 ? rest.slice(0, q) : rest).trim();
  let atChain = "";
  const at = head.lastIndexOf("@");

  if (at > 0) {
    atChain = head.slice(at + 1).trim();
    head = head.slice(0, at).trim();
  }

  const named = /^public-/i.test(head) ? "public" : /^shielded-/i.test(head) ? "shielded" : null;
  // Without its kind, the recipient is all there is: an account or a shielded address, as it's written.
  const bare = named ? null : recipientKind(head);
  const kind = named ?? (bare === "unknown" ? null : bare);

  if (!kind) return null;

  // The link names its recipient already: one in its query says it twice.
  const twice = saidTwice(params) || (params.has("to") ? twiceWords("to") : "");
  const network = textOf(params.get("network"));
  const queryChain = chainIdOf(network);

  if (twice) return { problem: twice };
  if (namesHide(given)) return { problem: LINK_UNREADABLE };
  if ((atChain && !referenceOf(atChain)) || (network && !queryChain)) return { problem: LINK_NETWORK_UNREAD };
  if (atChain && queryChain && referenceOf(atChain) !== referenceOf(queryChain)) return { problem: twoNetworks(atChain, queryChain) };

  let to = named ? head.slice(named.length + 1) : head;

  try {
    if (named) to = decodeURIComponent(to);
  } catch {
    // Not percent-encoding after all: as it is.
  }

  to = to.trim();

  if (!to) return { problem: LINK_NO_RECIPIENT };

  // The kind it names is the payment it asks for: a recipient of the other kind would be paid the other way.
  const actual = recipientKind(to);

  if (named === "shielded" && actual === "public") return { problem: LINK_SHIELDED_TO_PUBLIC };
  if (named === "public" && actual === "shielded") return { problem: LINK_PUBLIC_TO_SHIELDED };

  return { link: { ...amountsOf(params), chainId: atChain || queryChain, form: "dusk", kind, label: textOf(params.get("label")), memo: textOf(params.get("memo")), raw, to }, params };
}

/** An address without its trailing slashes. */
const trimmed = (url: string): string => url.replace(/\/+$/, "");

/**
 * An https link to the web wallet's Send, and its query: `undefined` when it's
 * no such link; why it's refused where it has a user part before its host,
 * says a field more than once, names a network that can't be read or another
 * than its wallet's, or no recipient.
 */
function walletForm(raw: string, walletUrl: string | undefined): Read | undefined {
  let url: URL;

  try {
    url = new URL(raw.replace(/^[\u0000-\u001F\u007F-\u009F]+|[\u0000-\u001F\u007F-\u009F]+$/g, ""));
  } catch {
    return undefined;
  }

  const page = `${url.origin}${trimmed(url.pathname)}`;
  const ours = Object.values(networks).find((net) => net.apps.wallet && `${trimmed(net.apps.wallet)}${SEND_PATH}` === page);

  if (!ours && (!walletUrl || `${trimmed(walletUrl)}${SEND_PATH}` !== page)) return undefined;
  if (CONTROL.test(raw)) return { problem: LINK_UNREADABLE };

  // Its fragment is the browser's: the page it opens leaves it out, and so does this.
  const params = fieldsOf(url.searchParams);
  const said = textOf(params.get("network"));
  const chainId = chainIdOf(said);
  const to = textOf(params.get("to"));
  const twice = saidTwice(params);

  if (url.username || url.password) return { problem: LINK_USER_PART };
  if (twice) return { problem: twice };
  if (namesHide(url.searchParams)) return { problem: LINK_UNREADABLE };
  if (said && !chainId) return { problem: LINK_NETWORK_UNREAD };
  // A link that says one network, on another network's wallet.
  if (ours && chainId && referenceOf(chainId) !== String(ours.chainId)) return { problem: twoNetworks(`dusk:${ours.chainId}`, chainId) };
  if (!to) return { problem: LINK_NO_RECIPIENT };

  return {
    link: {
      ...amountsOf(params),
      chainId: chainId || (ours ? `dusk:${ours.chainId}` : ""),
      form: "https",
      kind: recipientKind(to),
      label: textOf(params.get("label")),
      memo: textOf(params.get("memo")),
      raw,
      to,
    },
    params,
  };
}

/**
 * A link and its query, as given, or why it's refused: null for nothing, and
 * for a `dusk:` link of no form a payment's has; a recipient as it is with no
 * query.
 */
function readLink(raw: string, walletUrl: string | undefined): Read | null {
  if (!raw) return null;
  if (/^dusk:/i.test(raw)) return duskForm(raw);
  if (/^[\u0000-\u001F\u007F-\u009F]+dusk:/i.test(raw)) return { problem: LINK_UNREADABLE };

  const https = walletForm(raw, walletUrl);

  // Anything else may be a recipient, as a QR code holds just the address.
  return https === undefined ? { link: { amountDusk: "", amountLux: "", chainId: "", form: "raw", kind: "unknown", label: "", lux: null, memo: "", raw, to: raw }, params: null } : https;
}

/**
 * Parse a `dusk:` URI, a recognized wallet Send URL or raw recipient text. Reject
 * duplicate fields, conflicting networks, mismatched key kinds and ambiguous URLs. This
 * is a syntax parser. Use `readPaymentLink` to validate the destination before payment.
 */
export function parsePaymentLink(input: unknown, { walletUrl }: { walletUrl?: string | undefined } = {}): PaymentLink | null {
  const read = readLink(textOf(input), walletUrl);

  return read && "link" in read ? read.link : null;
}

// A control or a space at either end of a link, which the URL parser drops.
const LINK_ENDS = /^[\u0000- ]+|[\u0000- ]+$/g;

/**
 * A link's query as it's written, its fields named in any case: all after
 * its first `?` up to its first `#`, which a `dusk:` link's reading refuses
 * and an https link's fragment is. An https link's is read as the URL parser
 * reads it, the controls at its ends dropped, as the parser drops them: the
 * link it's read from is one word, without a space or a line break in it.
 */
function queryOf(raw: string): URLSearchParams {
  const dusk = /^dusk:/i.test(raw);
  const [link = ""] = (dusk ? raw : raw.replace(LINK_ENDS, "")).split("#");
  const q = link.indexOf("?");
  const query = q >= 0 ? link.slice(q + 1) : "";

  if (dusk) return fieldsOf(new URLSearchParams(query));

  // An empty fragment after it, so the parser keeps what's at the query's end, as in the link it's read from.
  return fieldsOf(new URL(`https://link.invalid/?${query}#`).searchParams);
}

/** Whether a link says amounts that differ: in DUSK and in lux, or one of them twice. The one in lux would be paid, unlike what's read. */
function amountsDiffer(params: URLSearchParams): boolean {
  const lux = [
    ...params.getAll("amount").map((text) => parseDusk(textOf(text))),
    ...params.getAll("amountLux").map((text) => (/^\d+$/.test(textOf(text)) ? BigInt(textOf(text)) : null)),
  ];

  return new Set(lux.map(String)).size > 1;
}

/**
 * Whether a link's amount, as its percent-encoding gives it, is no plain
 * number: anything in it or around it but digits and one point or comma.
 * A field that drops what's in the way would show an amount the link
 * doesn't say.
 */
const amountUnread = (params: URLSearchParams): boolean =>
  params.getAll("amount").some((text) => text !== "" && !PLAIN_AMOUNT.test(text)) || params.getAll("amountLux").some((text) => text !== "" && !PLAIN_LUX.test(text));

/** A link read, with the name of the network it's for. */
const said = (read: Omit<LinkRead, "network">): LinkRead => ({ ...read, network: chainLabel(read.chainId) });

/** Whether a word of text is a payment link, refused or not: a `dusk:` link, or a link to the web wallet's Send. */
const isLink = (word: string, walletUrl: string | undefined): boolean =>
  !NO_LINK.test(word) && (/^[\u0000-\u001F\u007F-\u009F]*dusk:/i.test(word) || walletForm(word, walletUrl) !== undefined);

/**
 * Validate one whole link for Send on the selected network. Text with more
 * than one payment link, or words before or after its link, is refused
 * whole, before any of it is read as a link: a space or a line break of any
 * kind ends a link, as a chat ends one. Check amounts, memo line breaks, BLS
 * and Phoenix keys, .dusk syntax and EVM checksums before filling the form.
 * Returns null for text without a link, which Send reads as a recipient. A
 * refused link has a reason and a null link.
 */
export function readPaymentLink(input: unknown, { network, walletUrl }: { network?: unknown; walletUrl?: string | undefined } = {}): LinkRead | null {
  const words = String(input ?? "")
    .split(SPACES)
    .filter(Boolean);
  const links = words.filter((word) => isLink(word, walletUrl));

  if (links.length > 1) return said({ chainId: "", link: null, problem: LINK_SEVERAL, reason: "several-links" });
  if (links.length === 1 && words.length > 1) {
    return words.at(-1) === links[0]
      ? said({ chainId: "", link: null, problem: LINK_ALONE, reason: "words-before" })
      : said({ chainId: "", link: null, problem: LINK_UNCLEAR, reason: "words-after" });
  }

  const [raw = ""] = words;
  const read = words.length === 1 ? readLink(raw, walletUrl) : null;
  const link = read && "link" in read ? read.link : null;

  if (!links.length && (!raw || words.length > 1 || link?.form === "raw")) return null;

  const chainId = link?.chainId ?? "";
  const query = queryOf(raw);

  if (amountUnread(query)) return said({ chainId, link: null, problem: LINK_BAD_AMOUNT, reason: "unreadable" });
  if (amountsDiffer(query)) return said({ chainId, link: null, problem: LINK_TWO_AMOUNTS, reason: "two-amounts" });
  if (!link) return said({ chainId, link: null, problem: (read && "problem" in read && read.problem) || LINK_UNREADABLE, reason: "unreadable" });
  // A recipient that can't be paid on any network, before which network the link is for.
  if (!payable(link.to)) return said({ chainId, link: null, problem: LINK_BAD_ADDRESS, reason: "unreadable" });
  // A memo is one line, as both wallets' requests write it: one with a line break would be read one way by one and another by the other.
  if (LINE_BREAK.test(link.memo)) return said({ chainId, link: null, problem: LINK_MEMO_LINE_BREAK, reason: "unreadable" });

  const otherNetwork = networkMismatch(chainId, network);

  return said(otherNetwork ? { chainId, link: null, problem: otherNetwork, reason: "other-network" } : { chainId, link, problem: "", reason: "" });
}

/**
 * Return the localized Send field and its exact interpretation. Show the question and both
 * choices on ambiguity. A preview must use this result instead of link.lux. No amount
 * means the payer chooses.
 */
export function linkAmount(link: PaymentLink | null | undefined, language?: string): { field: string } & AmountRead {
  const decimal = decimalSeparator(language);
  // As Send's field holds it once filled in from the link, and reads it back, as typing reads it: an amount in DUSK as
  // the link writes it, its point the language's mark, so "2.125" asks as typed 2.125 does; an exact one in lux as
  // the amount it is, which a fourth decimal keeps from asking.
  const field = !link?.amountDusk ? "" : PLAIN_LUX.test(textOf(link.amountLux)) ? amountForField(link.amountDusk, decimal) : link.amountDusk.replace(".", decimal);

  return { field, ...readAmount(field, language) };
}

/** An amount given in lux, as `readAmount` reads a typed one. */
function readLux(amount: bigint | number | string): { lux: bigint | null; problem: string | null } {
  // A number past the safe integers has already lost its last digits.
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) return { lux: null, problem: "That amount is too large." };

  const text = String(amount).trim();
  const lux = /^\d+$/.test(text) ? BigInt(text) : null;

  if (lux === null || lux === 0n) return { lux: null, problem: "Enter an amount greater than 0." };

  return lux > U64_MAX ? { lux: null, problem: "That amount is too large." } : { lux, problem: null };
}

/** What's wrong with a recipient a link would pay, in the words of Send. */
function recipientProblem(to: string, net: Network | null): string | null {
  if (isEvmAddress(to)) return "That's an EVM address, not a Dusk account.";

  const kind = identifierKind(to);

  if (!kind) return "Not a valid address. Check it and try again.";

  const blocked = kind === "account" ? (net ? [net] : Object.values(networks)).map((each) => blockedReason(each, to)).find((reason) => reason !== null) : null;

  return blocked ? BLOCKED[blocked] : null;
}

/**
 * Both links for a request, once it's one a payer can use. An amount and a
 * memo are optional, and a request can be made from what's typed as it's typed.
 * An amount with three decimals has a fourth, a zero, as "2.1250", so Send
 * reads it as it is, without the question typing "2.125" asks.
 */
export function makePaymentLink({ amount, amountLux, label, language, memo, network, to, walletUrl }: PaymentRequest): MadePaymentLink {
  const recipient = textOf(to);
  const chainId = chainIdOf(network);
  const reference = referenceOf(chainId);
  const net = reference ? networkFor(reference) : null;
  const message = textOf(memo);
  const read = amountLux === undefined || amountLux === null || amountLux === "" ? readAmount(String(amount ?? ""), language) : readLux(amountLux);
  const problems: MadePaymentLink["problems"] = {};
  const toProblem = recipientProblem(recipient, net);

  if (toProblem) problems.to = toProblem;
  if (read.problem) problems.amount = read.problem;
  if (new TextEncoder().encode(message).length > MAX_MEMO_BYTES) problems.memo = `That memo is too long: ${MAX_MEMO_BYTES} bytes at most.`;
  // A link's memo is one line, as Send reads one (`readPaymentLink`).
  else if (LINE_BREAK.test(message)) problems.memo = "Write the memo on one line.";

  if (Object.keys(problems).length) return { dusk: "", https: null, lux: read.lux, ok: false, problems };

  const asked: [string, string][] = [
    // Read as typing reads it, as Send reads a link's: three decimals have a fourth, a zero, so 2.125 isn't asked about.
    ["amount", read.lux === null ? "" : amountForField(formatDuskPlain(read.lux), ".")],
    ["memo", message],
    ["label", textOf(label)],
  ];
  const says = asked.filter(([, value]) => value);
  const tail = new URLSearchParams(says).toString();
  const dusk = `dusk:${recipientKind(recipient)}-${encodeURIComponent(recipient)}${chainId ? `@${chainId}` : ""}${tail ? `?${tail}` : ""}`;
  const walletAt = walletUrl ?? net?.apps.wallet ?? null;
  // The network last, so a link cut at its last punctuation still reads whole.
  const wallet = new URLSearchParams([["to", recipient], ...says, ["network", net?.name ?? chainId]]);

  return { dusk, https: walletAt && chainId ? `${trimmed(walletAt)}${SEND_PATH}?${wallet}` : null, lux: read.lux, ok: true, problems };
}

/**
 * Write the shareable request line and the unchanged payment link. The amount is
 * unambiguous in the requested language. Hidden characters are escaped and right-to-left
 * runs isolated. Send fills in the link pasted alone: share the link by itself where it's
 * to be pasted.
 */
export function requestMessage({
  language,
  link,
  lux,
  memo,
  name,
  network,
}: {
  link: string;
  name?: string | null | undefined;
  lux?: bigint | number | string | null | undefined;
  memo?: string | null | undefined;
  network?: string | null | undefined;
  language?: string | undefined;
}): string {
  const amount =
    typeof lux === "bigint" ? lux : typeof lux === "number" && Number.isSafeInteger(lux) ? BigInt(lux) : typeof lux === "string" && /^\d+$/.test(lux.trim()) ? BigInt(lux.trim()) : null;
  // As a field writes it, which every reader reads as that amount: no groups, and three decimals with a fourth, a zero.
  const asked = amount !== null && amount > 0n ? `${amountForField(formatDuskPlain(amount), decimalSeparator(language))} DUSK` : "";
  // Right-to-left words set apart, and what can't be seen as its codes, as on a screen.
  const who = displayText(textOf(name), { isolate: true }).text;
  const on = textOf(network) ? ` on ${textOf(network)}` : "";
  const asks = who ? (asked ? `${who} asks you to pay ${asked}` : `${who} asks you for a payment in DUSK`) : asked ? `You're asked to pay ${asked}` : "You're asked for a payment in DUSK";
  const words = textOf(memo) ? ` · ${displayText(textOf(memo), { isolate: true }).text}` : "";

  return `${asks}${on}${words}\nPay here: ${textOf(link)}`;
}
