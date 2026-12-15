/**
 * What the archive is asked: an account's entries between heights, the head,
 * and transactions' details.
 *
 * @module
 */

import { fieldOf, parseJsonExact } from "@dusk-network/dusk-node";
import type { NetworkRef } from "@dusk-network/networks";
import { Fault, WEI_PER_LUX, errorText, luxOf } from "@dusk-network/primitives";

import type { Archive } from "./archive.js";
import { entriesOf, resolveNetwork, uniqueByHash, type BridgeFacts, type HistoryEntry, type KeptEntry, type ProtocolReaders, type ReadDetails } from "./entries.js";

/** Entries one history request gives per direction: the archive's page. */
export const PAGE = 50;

/** The first window of a sync, in blocks: about a day of 10-second blocks. */
export const FIRST_WINDOW = 8_640;

/** Transactions one details request looks up. */
export const DETAILS_BATCH = 50;

const MAX_WINDOW = 2 ** 40;

const HASH = /^[0-9a-f]{64}$/;

/** A direction's list of an answer. Throws a Fault "bad_response" on missing or malformed pages so coverage is never committed over unreadable data. */
export function listOf(field: unknown): unknown[] {
  if (field === null) return [];
  if (field === undefined || typeof field !== "object" || Array.isArray(field)) {
    throw new Fault("The archive gave a history page that can't be read", { code: "bad_response", phase: "read" });
  }

  const json = fieldOf(field, "json");

  if (json === null) return [];
  if (Array.isArray(json)) return json;

  throw new Fault("The archive gave a history page that can't be read", { code: "bad_response", phase: "read" });
}

const HEAD_FIELDS = "pair: lastBlockPair { json } genesis: block(height: 0) { header { hash } }";

export const HEAD_QUERY: string = `query { ${HEAD_FIELDS} }`;

type Alias = "in" | "out";

/** The query alias and the archive's argument for each direction. */
const DIRECTIONS = Object.freeze({ in: "receiver", out: "sender" });

function historyField(alias: Alias, account: string, { from, page, to }: { from: number; to?: number | undefined; page: number }): string {
  const args = [`${DIRECTIONS[alias]}: ${JSON.stringify(account)}`, `fromBlock: ${from}`];

  if (to !== undefined) args.push(`toBlock: ${to}`);
  args.push(`maxCount: ${PAGE}`);
  if (page > 1) args.push(`pageCount: ${page}`);

  return `${alias}: moonlightHistory(${args.join(", ")}) { json }`;
}

/**
 * The range `[from, to]` of the directions asked, `to` open when undefined,
 * in one request; with `head`, the last finalized block and the genesis hash.
 */
function rangeQuery(
  account: string,
  { aliases = ["out", "in"], from, head = false, page = 1, to }: { from: number; to?: number | undefined; page?: number; head?: boolean; aliases?: readonly Alias[] }
): string {
  const fields = aliases.map((alias) => historyField(alias, account, { from, page, to }));

  return `query { ${[head ? HEAD_FIELDS : "", ...fields].filter(Boolean).join(" ")} }`;
}

export type Head = { finalized: number; tip: number; genesis: string };

export function readHead(data: unknown): Head {
  const finalized = Number(fieldOf(data, "pair", "json", "last_finalized_block", 0));
  const tip = Number(fieldOf(data, "pair", "json", "last_block", 0));
  const genesis = String(fieldOf(data, "genesis", "header", "hash") ?? "");

  if (!Number.isSafeInteger(finalized) || finalized < 0) throw new Fault("The archive gave no finalized height", { code: "bad_response", phase: "read" });

  return { finalized, genesis, tip: Number.isSafeInteger(tip) ? tip : finalized };
}

export type RangeRead = { completeTo: number | undefined; count: number; entries: HistoryEntry[]; fullPages: number; head: Head | null };

/**
 * One range of both directions, `to` open when undefined; with `head`, the
 * head in the same request. The range holds `entries`, and is complete
 * from `from` up to `completeTo` (inclusive): `to`, unless a direction
 * filled its page, and then the height under that page's last entry, which
 * may have more.
 */
export async function readRange(archive: Archive, account: string, { from, head = false, to }: { from: number; to?: number; head?: boolean }): Promise<RangeRead> {
  const data = await archive.query(rangeQuery(account, { from, head, to }));
  const out = listOf(data.out);
  const inn = listOf(data.in);
  let completeTo = to;
  let fullPages = 0;

  for (const list of [out, inn]) {
    if (list.length < PAGE) continue;

    const last = Number(fieldOf(list.at(-1), "block_height"));
    const below = Number.isSafeInteger(last) ? last - 1 : from - 1;

    fullPages += 1;
    completeTo = completeTo === undefined ? below : Math.min(completeTo, below);
  }

  return { completeTo, count: Math.max(out.length, inn.length), entries: entriesOf(account, [out, inn]), fullPages, head: head ? readHead(data) : null };
}

/** One page of a block holding more than a page: its entries, and whether there are more after it, as a direction filled the page. */
export async function readBlockPage(archive: Archive, account: string, height: number, page: number): Promise<{ entries: HistoryEntry[]; more: boolean }> {
  const data = await archive.query(rangeQuery(account, { from: height, page, to: height }));
  const out = listOf(data.out);
  const inn = listOf(data.in);

  return { entries: entriesOf(account, [out, inn]), more: out.length >= PAGE || inn.length >= PAGE };
}

/** The next window after one that held `count` entries in its fuller direction: eight times wider under a quarter page, twice under half. */
export function nextWindow(window: number, count: number): number {
  if (count < PAGE / 4) return Math.min(window * 8, MAX_WINDOW);
  if (count < PAGE / 2) return Math.min(window * 2, MAX_WINDOW);

  return window;
}

/** What `historyRange` reads. */
export type RangeOptions = {
  account: string;
  /** The lowest height, 0 by default. */
  from?: number | undefined;
  /** The highest height; open when not given. */
  to?: number | undefined;
  /** "out" for what the account sent, "in" for what it received, "both" by default. */
  direction?: "in" | "out" | "both" | undefined;
  /** The most pages to read, 1 by default. */
  pages?: number | undefined;
  /** The first page to read, 1 by default: a read of the same range carries on where an earlier one stopped. */
  page?: number | undefined;
};

const ASKED: Readonly<Record<string, readonly Alias[]>> = Object.freeze({ both: ["out", "in"], in: ["in"], out: ["out"] });

/**
 * An account's entries between two heights, a page at a time, oldest
 * first, each once: `complete` once a page came back short. Throws a
 * RangeError for any other direction.
 */
export async function historyRange(
  archive: Archive,
  { account, direction = "both", from = 0, page: first = 1, pages = 1, to }: RangeOptions
): Promise<{ entries: HistoryEntry[]; complete: boolean; requests: number }> {
  const aliases = Object.hasOwn(ASKED, direction) ? ASKED[direction] : undefined;

  if (!aliases) throw new RangeError('The direction is "in", "out" or "both"');

  const entries: HistoryEntry[] = [];
  let complete = false;
  let requests = 0;
  const start = Math.max(1, Math.floor(Number(first)) || 1);

  for (let page = start; page < start + Math.max(1, Math.floor(pages)) && !complete; page += 1) {
    requests += 1;

    const data = await archive.query(rangeQuery(account, { aliases, from, page, to }));
    const lists = aliases.map((alias) => listOf(data[alias]));

    entries.push(...entriesOf(account, lists));
    complete = lists.every((list) => list.length < PAGE);
  }

  // Oldest first, as the archive lists them.
  return { complete, entries: uniqueByHash(entries).sort((a, b) => a.blockHeight - b.blockHeight), requests };
}

/** Facts an app reads from some contracts' calls, from their arguments, and keeps with the entries. */
export type CallFacts = {
  /**
   * Whether a kept entry's call is one the app reads and what it reads of
   * it isn't kept yet. It's given the entry as the store keeps it, amounts
   * as decimal strings. Before its details, an entry names its contract
   * only as `counterparty`, when it paid that contract a deposit.
   */
  wants(entry: KeptEntry): boolean;
  /**
   * What the app reads from a call, as fields to keep with the entry's
   * details. It's given every call whose arguments were asked, a bridge
   * call's too: nothing (or `{}`) for one the app doesn't read. What it
   * gives must make `wants` false, or the call is asked again next time.
   */
  read(call: { contractId: string; fnName: string; args: string | null }, account: string): Record<string, unknown> | null | undefined;
};

/** What `fetchTxDetails` takes beside the hashes. */
export type DetailsOptions = {
  /** The node's network, for the bridge's calls. */
  network?: NetworkRef | null | undefined;
  /** The account the history is of, which `callFacts` reads the calls for. */
  account?: string | undefined;
  /** The hashes whose call arguments are asked for, and read. */
  args?: ReadonlySet<string> | undefined;
  callFacts?: CallFacts | undefined;
  /** What reads the bridge's calls: without it, none is read. */
  protocols?: ProtocolReaders | undefined;
  /** The clock, for `detailsAt`. */
  now?: (() => number) | undefined;
};

const detailsQuery = (hashes: readonly string[], args: ReadonlySet<string>): string =>
  `query { ${hashes
    .map((hash, i) => `t${i}: tx(hash: "${hash}") { err gasSpent blockHash blockTimestamp tx { gasPrice gasLimit callData { contractId fnName${args.has(hash) ? " data" : ""} } } }`)
    .join(" ")} }`;

/** What a call to the bridge's contracts did, as an entry keeps it; null for a call that doesn't decode as one of the bridge's. */
function bridgeFactsOf(call: ReturnType<ProtocolReaders["decodeBridgeCall"]>): BridgeFacts | null {
  if (!call) return null;
  if (call.kind === "deposit") return { amount: String(call.amountLux), kind: "deposit", to: call.recipient };

  return {
    amount: String(call.amountWei / WEI_PER_LUX),
    hash: call.hash,
    kind: call.kind,
    recipient: call.recipient.kind === "account" ? call.recipient.account : call.recipient.contractId,
    withdrawal: call.nonce.toString(16).padStart(64, "0"),
  };
}

const textOf = (value: unknown): string | undefined => (value ? String(value) : undefined);

/**
 * Times, outcomes, fees and calls of up to 50 transactions, in one aliased
 * request, by hash, for those the archive has. For the hashes in `args`,
 * the call's arguments too: what a call to DuskEVM's bridge did, and the
 * fields `callFacts` reads. Other hashes, and those that aren't 64
 * lower-case hex digits, are left out.
 */
export async function fetchTxDetails(
  archive: Archive,
  hashes: readonly string[],
  { account = "", args = new Set(), callFacts, network = null, now = Date.now, protocols }: DetailsOptions = {}
): Promise<Map<string, ReadDetails>> {
  const net = resolveNetwork(network);
  const list = [...new Set(hashes.filter((h) => typeof h === "string" && HASH.test(h)))].slice(0, DETAILS_BATCH);
  const out = new Map<string, ReadDetails>();

  if (!list.length) return out;

  const data = await archive.query(detailsQuery(list, args));

  list.forEach((hash, i) => {
    const tx = data[`t${i}`];

    if (!tx || typeof tx !== "object") return;

    const gasSpent = luxOf(fieldOf(tx, "gasSpent"));
    const inner = fieldOf(tx, "tx");
    const gasPrice = luxOf(fieldOf(inner, "gasPrice"));
    const gasLimit = luxOf(fieldOf(inner, "gasLimit"));

    if (gasSpent === null || !inner || typeof inner !== "object" || gasPrice === null || gasLimit === null) return;

    const seconds = Number(fieldOf(tx, "blockTimestamp"));
    const err = errorText(fieldOf(tx, "err"));
    const call = fieldOf(inner, "callData");
    const contractId = textOf(fieldOf(call, "contractId"));
    const fnName = textOf(fieldOf(call, "fnName"));
    const blockHash = String(fieldOf(tx, "blockHash") ?? "");
    let read: Record<string, unknown> = {};
    const bridge: { bridge?: BridgeFacts | null } = {};

    if (args.has(hash)) {
      const data = fieldOf(call, "data");
      const callArgs = typeof data === "string" ? data : null;

      if (net && protocols?.isBridgeContract(net, contractId)) bridge.bridge = bridgeFactsOf(protocols.decodeBridgeCall(net, { args: callArgs, contractId, fnName }));

      if (callFacts) {
        try {
          read = callFacts.read({ args: callArgs, contractId: contractId ?? "", fnName: fnName ?? "" }, account) ?? {};
        } catch {
          read = {};
        }
      }
    }

    out.set(hash, {
      ...read,
      ...bridge,
      blockHash: HASH.test(blockHash) ? blockHash : undefined,
      contractId,
      detailsAt: now(),
      error: err || undefined,
      fee: (gasSpent * gasPrice).toString(),
      fnName,
      gasLimit: gasLimit.toString(),
      gasPrice: gasPrice.toString(),
      gasSpent: gasSpent.toString(),
      success: !err,
      timestamp: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
    });
  });

  return out;
}

/** A public transaction's nonce, as a decimal string; null for a shielded one, or one the archive doesn't have. */
export async function fetchTxNonce(archive: Archive, hash: string): Promise<string | null> {
  if (typeof hash !== "string" || !HASH.test(hash)) return null;

  const data = await archive.query(`query { tx(hash: "${hash}") { tx { json } } }`);

  try {
    const nonce = fieldOf(parseJsonExact(String(fieldOf(data, "tx", "tx", "json") ?? "")), "nonce");

    return typeof nonce === "number" || typeof nonce === "string" ? String(nonce) : null;
  } catch {
    return null;
  }
}
