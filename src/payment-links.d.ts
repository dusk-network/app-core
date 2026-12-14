/**
 * Create and inspect Dusk payment requests. Use `readPaymentLink` or `readPastedLink` before filling a payment.
 * @module
 */

import type { Network } from "@dusk-network/networks";
import type { AmountRead } from "./amounts.js";
import type { DuskNameOwners } from "./names.js";

/** The longest memo the network takes, in bytes. */
export declare const MAX_MEMO_BYTES: 512;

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
   * Send reads `amountDusk` in the person's language, and asks which is meant
   * of "1.000", where this is 1 DUSK: what it fills in and reads is
   * `linkAmount`'s.
   */
  lux: bigint | null;
  memo: string;
  label: string;
};

/**
 * Parse a `dusk:` URI, a recognized wallet Send URL or raw recipient text. Reject
 * duplicate fields, conflicting networks, mismatched key kinds and ambiguous URLs. This
 * is a syntax parser. Use `readPaymentLink` to validate the destination before payment.
 */
export declare function parsePaymentLink(input: unknown, options?: { walletUrl?: string }): PaymentLink | null;

/** "That link can't be read. Ask for a new one." */
export declare const LINK_UNREADABLE: "That link can't be read. Ask for a new one.";

/** "This link asks for two different amounts. Ask for a new one." */
export declare const LINK_TWO_AMOUNTS: "This link asks for two different amounts. Ask for a new one.";

/** "This link's address isn't valid. Ask for a new one.": a link whose recipient Send can't pay, as `readPaymentLink` refuses it. */
export declare const LINK_BAD_ADDRESS: "This link's address isn't valid. Ask for a new one.";

/** "This link's amount can't be read. Ask for a new one.": a link whose amount isn't a plain number once decoded, as `readPaymentLink` refuses it. */
export declare const LINK_BAD_AMOUNT: "This link's amount can't be read. Ask for a new one.";

/** "This link's memo has a line break. Ask for a new one.": a link whose memo is on more than one line, as `readPaymentLink` refuses it. */
export declare const LINK_MEMO_LINE_BREAK: "This link's memo has a line break. Ask for a new one.";

/**
 * A link as Send reads it on the wallet's network: what it fills in, or why it
 * fills in nothing, and the network it's for either way.
 */
export type LinkRead = {
  /** What it asks of Send; null where it's refused. */
  link: PaymentLink | null;
  /**
   * A user-facing reason the link cannot fill Send, or an empty string on success.
   */
  problem: string;
  /**
   * "unreadable": not a link that can be read, `problem` saying why;
   * "two-amounts": it says amounts that differ (`LINK_TWO_AMOUNTS`);
   * "other-network": it's for another network than the wallet's
   * (`networkMismatch`'s words); "" when it fills in `link`.
   */
  reason: "" | "unreadable" | "two-amounts" | "other-network";
  /** The network it's for, "dusk:1", where it says one; "" otherwise. */
  chainId: string;
  /** That network's name, "Mainnet", as `chainLabel` says it; "" for none. */
  network: string;
};

/**
 * Validate a link for Send on the selected network. Check amounts, memo line breaks, BLS
 * and Phoenix keys, .dusk syntax and EVM checksums before filling the form. Returns null
 * for raw text. A refused link has a reason and a null link.
 */
export declare function readPaymentLink(input: unknown, options?: { network?: unknown; walletUrl?: string }): LinkRead | null;

/** "That has more than one payment link. Paste just the one to pay.": pasted text with two payment links or more, as `readPastedLink` refuses it. */
export declare const LINK_SEVERAL: "That has more than one payment link. Paste just the one to pay.";

/** "The words after that link may be part of it. Paste the link alone.": pasted text with words after its link, as `readPastedLink` refuses it. */
export declare const LINK_UNCLEAR: "The words after that link may be part of it. Paste the link alone.";

/** "The message and its link don't agree.": what `readPastedLink` says of a message whose words say what its link doesn't where no one part does (`Disagreement` "other"). */
export declare const LINK_DISAGREES: "The message and its link don't agree.";

/**
 * What in a pasted message isn't its link's, as `readPastedLink` refuses it,
 * with the message's and the link's, each as given, what can't be seen as
 * its codes (`displayText`), for a wallet that shows more than its words.
 */
export type Disagreement = {
  /**
   * "amount": an amount the message states, or none, as "for a payment in
   * DUSK", that isn't the one the link asks; "network": a network it names
   * that isn't the one the link pays on; "memo": a request's line's memo that
   * isn't the link's; "name": who a request's line says asks, which isn't
   * the link's label, or a .dusk name it gives that isn't who the link pays,
   * as the name service says (`owners`); "address": a Dusk address it gives,
   * a public account or a shielded address, that isn't the one the link
   * pays; "other": no one part, as a message that turns what's shown around,
   * one longer than any the wallets write, or a request's line that isn't
   * the wallet's own for its link in some other way.
   */
  part: "amount" | "network" | "memo" | "name" | "address" | "other";
  /**
   * What the message says: an amount as it's written, " DUSK" after it where
   * it's beside "DUSK" ("0.002 DUSK", or "0.15" for "Total 0.15"); a
   * network's name ("Mainnet"); a memo; who asks, or the .dusk name, as it
   * reads ("sofiadesign.dusk" for "sofiadesign . dusk"); an address whole;
   * "" for none, as no amount or memo, and for "other".
   */
  message: string;
  /**
   * What its link says of it: the amount it asks ("0.15 DUSK"), the network
   * it pays on ("Testnet"), its memo, its label where who asks or a name not
   * looked up is held to that, else who it pays, a .dusk name or an address
   * whole; "" for none, and for "other".
   */
  link: string;
};

/** What's pasted in Send's To as Send reads it: a link as `readPaymentLink` reads it, or why the text fills in nothing. */
export type PastedLinkRead = Omit<LinkRead, "reason"> & {
  /**
   * As `readPaymentLink`'s, and "several-links": the text has more than one
   * payment link (`LINK_SEVERAL`); "words-after": words after its link may
   * be part of it (`LINK_UNCLEAR`); "disagrees": it's a message whose words
   * say what its link doesn't, `problem` saying what (`disagrees`). For
   * those three, `link` is null, and `chainId`, `network` and `text` are "".
   */
  reason: LinkRead["reason"] | "several-links" | "words-after" | "disagrees";
  /** The link read, as it's written in what was pasted: its last word. */
  text: string;
  /** Where `reason` is "disagrees", and only there: what isn't the link's, `problem` saying it. */
  disagrees?: Disagreement;
};

/**
 * Read one payment link at the end of a paste. Reject multiple links, trailing words or
 * preceding text that conflicts with the payment, even on another network. Check amounts,
 * networks, memos, names and addresses, including confusable forms. Look up
 * `pastedDuskNames` first and provide owners. Omit failed lookups and use null for an
 * unregistered name. A refusal fills nothing and may identify the conflicting values in
 * disagrees.
 */
export declare function readPastedLink(input: unknown, options?: { network?: unknown; walletUrl?: string; owners?: DuskNameOwners }): PastedLinkRead | null;

/**
 * Names to resolve before `readPastedLink`, including a named recipient when the
 * surrounding words give an address. Excludes names in the request memo and text already
 * refused for conflicting links, amounts, memos or networks.
 */
export declare function pastedDuskNames(input: unknown, options?: { network?: unknown; walletUrl?: string }): string[];

/**
 * Return the localized Send field and its exact interpretation. Show the question and both
 * choices on ambiguity. A preview must use this result instead of link.lux. No amount
 * means the payer chooses.
 */
export declare function linkAmount(link: PaymentLink | null | undefined, language?: string): { field: string } & AmountRead;

/** What `makePaymentLink` takes. */
export type PaymentRequest = {
  /** The account or shielded address that's paid. */
  to: string;
  /** The amount as a person typed it, read in `language`: optional, the payer fills it in then. */
  amount?: string | null;
  /** The amount in lux, in place of `amount`. */
  amountLux?: bigint | number | string | null;
  memo?: string | null;
  label?: string | null;
  /** The network it's for: a network, its chain ID, "dusk:2", or its name. */
  network?: Network | number | bigint | string | null;
  /** The browser's, unless given. */
  language?: string;
  /** The web wallet's address, where it isn't the network's. */
  walletUrl?: string;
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

/**
 * Both links for a request, once it's one a payer can use. An amount and a
 * memo are optional, and a request can be made from what's typed as it's typed.
 * An amount with three decimals has a fourth, a zero, as "2.1250", so Send
 * reads it as it is, without the question typing "2.125" asks.
 */
export declare function makePaymentLink(request: PaymentRequest): MadePaymentLink;

/**
 * Write the shareable request line and the unchanged payment link. The amount is
 * unambiguous in the requested language. Hidden characters are escaped and right-to-left
 * runs isolated.
 */
export declare function requestMessage(request: { link: string; name?: string | null; lux?: bigint | number | string | null; memo?: string | null; network?: string | null; language?: string }): string;

/** A chain by its network's name: "Mainnet", "Local" for 0, "Chain 42" for one there's no file for, and "" for what isn't "dusk:" and a number. */
export declare function chainLabel(chain: unknown): string;

/** "This request is for Mainnet. You are on Testnet.", from a link's network and the wallet's, or "" when they agree or either isn't known. */
export declare function networkMismatch(linkChain: unknown, walletChain: unknown): string;

/** A public-key shape or a validated shielded address. Use `identifierKind` from /account to validate either key. */
export declare function recipientKind(recipient: unknown): "public" | "shielded" | "unknown";
