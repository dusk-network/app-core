/**
 * A withdrawal's start on DuskEVM, and an account's withdrawals found again:
 * in the bridge's logs, or on DuskEVM's explorer. Not an entry point.
 *
 * @module
 */

import { addCoverage, topGap } from "@dusk-network/archive";
import type { Network, NetworkRef } from "@dusk-network/networks";
import { U32_MAX, U64_MAX, WEI_PER_LUX, accountToRawKey, wholeOf, type EvmAddress } from "@dusk-network/primitives";
import { decodeAbiParameters, decodeFunctionData, encodeFunctionData, pad, parseAbi, toHex } from "viem";

import { STAGE } from "./create.js";
import { WITHDRAWAL_MIN_GAS_LIMIT, duskRecipientOf, type DuskRecipient } from "../duskevm.js";
import { isObject, listOf, prop } from "../internal/util.js";
import { asError, evmAddress, hexOf, isHex, withdrawalNetwork } from "./core.js";
import { evmRpc, type Rpc } from "./reads.js";
import type { DuskEvmClient, ExplorerWithdrawal, FoundWithdrawal, Hex, WithdrawalCallInput, WithdrawalScan, WithdrawalStage } from "./types.js";

/** The blocks one search of DuskEVM's logs asks for at first. */
export const L2_WINDOW = 100_000;
/** The RPC requests one sync makes at most. */
export const L2_RUN_REQUESTS = 8;
/** Where DuskEVM's RPC has no finalized block: the blocks under the latest a sync leaves to a later run. */
export const UNFINALIZED_MARGIN = 1_800;
/** Pages of the explorer's lists one lookup reads at most. */
export const EXPLORER_PAGES = 10;
/** Withdrawals one lookup of an address gives at most. */
export const EXPLORER_ITEMS = 12;
/** The bridge's `ETHBridgeInitiated(from, to, amount, extraData)`. */
export const ETH_BRIDGE_INITIATED_TOPIC = "0x2849b43074093a05396b6f2a937dee8565b15a48a7b3d4bffb732a5017380af5";

/** The low 240 bits of a withdrawal's nonce: its count, under its version. */
const NONCE_COUNT = (1n << 240n) - 1n;

// The newest final blocks a sync reads again on each run, the new ones
// among them, and how long after it first covered all the final blocks it
// reads them all again: each pass after waits as long again as it has been
// since.
const L2_OVERLAP = 50_000;
const L2_RECHECK_MS = 60 * 60_000;
// The ranges of blocks read only under a head the RPC didn't call final that
// a sync keeps to read again, the newest: older ones are left to its passes
// over all the blocks.
const L2_OPEN_RANGES = 16;

const BRIDGE_ETH_TO = parseAbi(["function bridgeETHTo(address _to, uint32 _minGasLimit, bytes _extraData)"]);
const BRIDGE_ETH_TO_SELECTOR = "0xe11013dd";
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

type Recheck = NonNullable<WithdrawalScan["recheck"]>;

/**
 * The call that starts a withdrawal on DuskEVM: the bridge's `bridgeETHTo`,
 * paying the Dusk account `to`, from `sender`, with `amountWei` as its
 * value.
 */
export function withdrawalCall(network: NetworkRef, input: WithdrawalCallInput): { to: EvmAddress; data: Hex; value: bigint } {
  const net = withdrawalNetwork(network);
  const bridge = net.duskEvm?.predeploys?.l2StandardBridge;

  if (!bridge) throw new TypeError("The network has no DuskEVM bridge");

  const value = wholeOf(prop(input, "amountWei"), "The amount");

  // Dusk holds whole lux, and its L1 bridge pays out no more than a u64 of them.
  if (value <= 0n || value % WEI_PER_LUX !== 0n || value / WEI_PER_LUX > U64_MAX) {
    throw new RangeError("The amount is whole lux, more than 0 and at most a u64 of lux");
  }

  const to = prop(input, "to");
  const account = typeof to === "string" ? to.trim() : "";
  const raw = accountToRawKey(account);

  if (!raw) throw new TypeError("The recipient isn't a Dusk account");

  const from = evmAddress(prop(input, "sender"), "The sender");
  const gas = wholeOf(prop(input, "minGasLimit") ?? WITHDRAWAL_MIN_GAS_LIMIT, "The minimum gas limit");

  if (gas < 0n || gas > U32_MAX) throw new RangeError("The minimum gas limit fits in a u32");

  // The recipient as Dusk's bridge reads it: tag 2, version 1, an account, its raw key.
  const extraData = hexOf([2, 1, 0, ...raw]);
  const paid = duskRecipientOf(extraData);

  if (paid?.kind !== "account" || paid.account !== account) throw new TypeError("The recipient isn't a Dusk account");

  return {
    data: encodeFunctionData({ abi: BRIDGE_ETH_TO, args: [from, Number(gas), extraData], functionName: "bridgeETHTo" }),
    to: bridge,
    value,
  };
}

/** Whom a withdrawal pays on Dusk, as the wallets keep it: an account, or a contract's ID; null for neither. */
const destinationOf = (recipient: DuskRecipient | null): string | null => (recipient ? (recipient.kind === "account" ? recipient.account : recipient.contractId) : null);

/** A log's transaction hash, lower case, as the wallets key it. */
const lowerTx = (value: unknown): Hex => `0x${String(value).replace(/^0x/i, "").toLowerCase()}`;

/** A block number from the RPC, as a number. */
const blockAt = (value: unknown): number => Number(BigInt(typeof value === "string" || typeof value === "number" || typeof value === "bigint" ? value : Number.NaN));

/** The withdrawal a bridge log records, with whom it pays on Dusk, or null. */
function withdrawalFromLog(log: unknown): FoundWithdrawal | null {
  try {
    const data = prop(log, "data");

    if (!isHex(data)) return null;

    const [amount, extraData] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], data);
    return {
      amountWei: amount.toString(),
      blockNumber: blockAt(prop(log, "blockNumber")),
      destination: destinationOf(duskRecipientOf(extraData)),
      hash: lowerTx(prop(log, "transactionHash")),
    };
  } catch {
    return null;
  }
}

const tooWide = (error: unknown): boolean => /range|limit|too many|exceed/i.test(asError(error).message);

/**
 * The highest DuskEVM block that can't be reorged away, the requests it
 * took, and the margin under it within which the blocks a run reads are
 * read again on a later one: none under the RPC's finalized block. Where
 * the RPC has none, the head is the latest less a margin, and the blocks
 * read within the margin under it are read again, as a deeper reorg could
 * still change them.
 */
async function finalHead(rpc: Rpc): Promise<{ head: number; margin: number; requests: number }> {
  try {
    const number = prop(await rpc("eth_getBlockByNumber", ["finalized", false]), "number");

    if (number) return { head: blockAt(number), margin: 0, requests: 1 };
  } catch {
    // An RPC without "finalized": the latest block, less a margin.
  }

  return { head: Math.max(0, blockAt(await rpc("eth_blockNumber", [])) - UNFINALIZED_MARGIN), margin: UNFINALIZED_MARGIN, requests: 2 };
}

const isTime = (ms: unknown): ms is number => typeof ms === "number" && Number.isFinite(ms);

/** A sync's passes over the blocks it covered, as a state gave them, the one under way no higher than `target`; null for anything else. */
function recheckOf(value: unknown, target: number): Recheck | null {
  const at = prop(value, "at");
  const since = prop(value, "since");
  const from = prop(value, "from");

  if (!isTime(at) || !isTime(since)) return null;
  if (from === null) return { at, from: null, since };
  if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0) return null;

  return { at, from: Math.min(from, target), since };
}

/** A range of blocks a state kept: two safe integers, the first no higher. */
const isRange = (range: unknown): range is [number, number] => {
  const [a, b] = listOf(range);

  return typeof a === "number" && typeof b === "number" && Number.isSafeInteger(a) && Number.isSafeInteger(b) && a <= b;
};

/**
 * The blocks a state kept as read only under a head the RPC didn't call
 * final, as far as they're still covered, as ranges, highest first; none
 * for anything else.
 */
function openOf(value: unknown, covered: readonly (readonly number[])[]): number[][] {
  let out: number[][] = [];

  for (const [a, b] of listOf(value).filter(isRange)) {
    for (const [c = 0, d = -1] of covered) {
      if (Math.max(a, c) <= Math.min(b, d)) out = addCoverage(out, Math.max(a, c), Math.min(b, d));
    }
  }

  return out;
}

/** Ranges of blocks, highest first, without blocks `lo` to `hi`. */
const without = (ranges: readonly (readonly number[])[], lo: number, hi: number): number[][] =>
  ranges.flatMap(([a = 0, b = -1]) => [...(b > hi ? [[Math.max(a, hi + 1), b]] : []), ...(a < lo ? [[a, Math.min(b, lo - 1)]] : [])]);

/**
 * An address's withdrawals in DuskEVM's bridge's logs, a few requests a
 * run: the final blocks it hasn't read yet, newest first, and the newest
 * read again each run; once all are covered, all of them again, a pass at a
 * time. `state` is where the last run got to, as it returned it.
 */
export async function syncWithdrawals(options: {
  /** The DuskEVM address that sent them. */
  address: string;
  duskEvm: DuskEvmClient;
  /** The network, for its bridge on DuskEVM; or the bridge's address. */
  network?: NetworkRef | undefined;
  bridge?: string | undefined;
  state?: WithdrawalScan | null | undefined;
  maxRequests?: number | undefined;
  now?: (() => number) | undefined;
}): Promise<{ found: FoundWithdrawal[]; requests: number; state: WithdrawalScan }> {
  const { address, bridge, duskEvm, maxRequests = L2_RUN_REQUESTS, network, now = Date.now, state } = options;
  const net: Network | null = network === undefined || network === null ? null : withdrawalNetwork(network);
  const sender = evmAddress(address, "The address");
  const contract = bridge ?? net?.duskEvm?.predeploys?.l2StandardBridge;

  if (!contract) throw new TypeError("No DuskEVM bridge to read");

  const rpc = evmRpc(duskEvm, net);
  const { head: target, margin, requests: asked } = await finalHead(rpc);
  const time = now();
  // Coverage kept above the final head, as an older run read the latest, is
  // read again, and what was found there is dropped with it: it may have
  // been reorged away, or into another block.
  let covered = listOf(state?.covered)
    .filter(isRange)
    .map(([lo, hi]) => [lo, Math.min(hi, target)])
    .filter(([lo = 0, hi = -1]) => hi >= lo);
  let window = Number(state?.window) || L2_WINDOW;
  const entries: Record<string, FoundWithdrawal> = Object.fromEntries(Object.entries(state?.entries ?? {}).filter(([, entry]) => Number(prop(entry, "blockNumber")) <= target));
  const found: FoundWithdrawal[] = [];
  let requests = asked;
  let recheck = recheckOf(state?.recheck, target);
  const topics = [ETH_BRIDGE_INITIATED_TOPIC, pad(sender)];
  // Blocks read only under a head the RPC didn't call final, within its
  // margin, are read again once they're under a run's margin too: a deeper
  // reorg could still change them. Those kept above the final head go with
  // its coverage.
  let open = openOf(state?.open, covered);

  /**
   * The address's withdrawals in blocks `lo` to `hi`, those blocks covered;
   * false where the RPC asks for a narrower window, which it then is.
   */
  const read = async (lo: number, hi: number): Promise<boolean> => {
    let logs: unknown;

    requests += 1;

    try {
      logs = await rpc("eth_getLogs", [{ address: contract, fromBlock: toHex(lo), toBlock: toHex(hi), topics }]);
    } catch (error) {
      if (window > 1_000 && tooWide(error)) {
        window = Math.floor(window / 4);
        return false;
      }

      throw error;
    }

    for (const log of listOf(logs)) {
      // One found before, read again, is kept as it was.
      if (entries[lowerTx(prop(log, "transactionHash"))]) continue;

      const entry = withdrawalFromLog(log);

      if (!entry) continue;

      entries[entry.hash] = entry;
      found.push(entry);
    }

    covered = addCoverage(covered, lo, hi);
    // Read under this run's margin, they're as final as its head; within it,
    // under a head the RPC didn't call final, they're open.
    open = without(open, lo, hi);
    if (margin && hi > target - margin) open = addCoverage(open, Math.max(lo, target - margin + 1), hi);

    return true;
  };

  // The newest final blocks, read again on each run, from the newest down,
  // so the new ones first: in as many windows as they take, though no more
  // than half the requests the run has left (one at least, where nothing
  // else is to be read). While older blocks are still to be read, a run
  // under the same final head as the last leaves them all to those.
  const lowest = Math.max(0, target - L2_OVERLAP + 1);
  const due = recheck !== null && (recheck.from !== null || time >= recheck.at);
  const older = topGap(addCoverage(covered, lowest, target), target) !== null;
  const half = Math.floor((maxRequests - requests) / 2);
  const share = older && state?.target === target ? 0 : older || due ? half : Math.max(1, half);
  let top = target;

  for (let windows = 0; windows < share && top >= lowest && requests < maxRequests; windows += 1) {
    const lo = Math.max(0, top - window + 1);

    if (await read(lo, top)) top = lo - 1;
  }

  while (requests < maxRequests) {
    const gap = topGap(covered, target);

    if (gap) {
      const [a, b] = gap;

      await read(Math.max(a, b - window + 1), b);
      continue;
    }

    // All the final blocks covered: those read only under a head the RPC
    // didn't call final, and under this run's margin now, are read again
    // first, the newest first. Then all of them, a pass at a time, from the
    // newest down, with what a run has left.
    const settling = open.find(([a = 0]) => a <= target - margin);

    if (settling) {
      const [a = 0, b = -1] = settling;
      const hi = Math.min(b, target - margin);

      await read(Math.max(a, hi - window + 1), hi);
      continue;
    }

    if (recheck === null) recheck = { at: time + L2_RECHECK_MS, from: null, since: time };
    if (recheck.from === null && time < recheck.at) break;

    const from = recheck.from ?? target;
    const lo = Math.max(0, from - window + 1);

    if (!(await read(lo, from))) continue;

    recheck = lo > 0 ? { ...recheck, from: lo - 1 } : { at: time + Math.max(L2_RECHECK_MS, time - recheck.since), from: null, since: recheck.since };
  }

  if (recheck === null && !topGap(covered, target)) recheck = { at: time + L2_RECHECK_MS, from: null, since: time };

  return { found, requests, state: { covered, entries, ...(open.length ? { open: open.slice(0, L2_OPEN_RANGES) } : {}), ...(recheck ? { recheck } : {}), target, updatedAt: now(), window } };
}

/** The explorer's API for the network, without a trailing slash. */
function explorerApi(net: Network, url: string | undefined): string {
  const api = String(url ?? net.duskEvm?.blockscoutApiUrl ?? "")
    .trim()
    .replace(/\/+$/, "");

  if (!/^https?:\/\//i.test(api)) throw new TypeError("No DuskEVM explorer to read");

  return api;
}

async function explorerJson(send: typeof fetch, api: string, path: string, params: unknown = {}): Promise<unknown> {
  const url = new URL(`${api}/${path}`);

  for (const [key, value] of Object.entries(isObject(params) ? params : {})) {
    if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
  }

  const response = await send(url.href, { headers: { accept: "application/json" } });

  if (!response.ok) throw new Error(`DuskEVM's explorer answered with HTTP ${response.status}`);

  const body: unknown = await response.json();

  return body;
}

function listedAddress(value: unknown): Hex | null {
  const hash = typeof value === "string" ? value : prop(value, "hash");

  return typeof hash === "string" && EVM_ADDRESS.test(hash) ? lowerTx(hash) : null;
}

const listedHash = (value: unknown): Hex | null => (typeof value === "string" && TX_HASH.test(value) ? lowerTx(value) : null);

function listedTime(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const listedText = (value: unknown): string | null => (typeof value === "string" || typeof value === "number" || typeof value === "bigint" ? String(value) : null);

/** Whom a `bridgeETHTo` call pays on Dusk, from its input; null for any other call. */
function callDestination(input: unknown): string | null {
  try {
    const { args } = decodeFunctionData({ abi: BRIDGE_ETH_TO, data: `0x${String(input).replace(/^0x/i, "")}` });

    return destinationOf(duskRecipientOf(args[2]));
  } catch {
    return null;
  }
}

/** A transaction an address's list gives, as a withdrawal. */
function listedTransaction(transaction: unknown): ExplorerWithdrawal | null {
  const hash = listedHash(prop(transaction, "hash"));

  if (!hash) return null;

  return {
    amountWei: listedText(prop(transaction, "value")),
    blockNumber: listedText(prop(transaction, "block_number")),
    destination: callDestination(prop(transaction, "raw_input") ?? prop(transaction, "input")),
    explorerStatus: null,
    from: listedAddress(prop(transaction, "from")),
    hash,
    l1TransactionHash: null,
    timestamp: listedTime(prop(transaction, "timestamp")),
  };
}

/** The explorer's word for where a withdrawal is, where it gives one. */
const statusText = (withdrawal: unknown): string | null => {
  const status = prop(withdrawal, "status");

  return typeof status === "string" ? status : null;
};

/** A transaction's details, with what the explorer says of its withdrawal. */
function detailedTransaction(details: unknown): ExplorerWithdrawal | null {
  const listed = listedTransaction(details);

  if (!listed) return null;

  const [withdrawal] = listOf(prop(details, "op_withdrawals"));

  return {
    ...listed,
    amountWei: listedText(prop(withdrawal, "msg_value")) ?? listed.amountWei,
    explorerStatus: statusText(withdrawal),
    l1TransactionHash: listedHash(prop(withdrawal, "l1_transaction_hash")),
    timestamp: listedTime(prop(withdrawal, "l2_timestamp")) ?? listed.timestamp,
  };
}

const sendOf = (fetch: typeof globalThis.fetch | undefined): typeof globalThis.fetch => fetch ?? ((input, init) => globalThis.fetch(input, init));

/**
 * An address's withdrawals as DuskEVM's explorer lists them, newest first:
 * its own calls of the bridge's `bridgeETHTo` that went through, each with
 * what the explorer says of it.
 */
export async function explorerWithdrawals(options: {
  network: NetworkRef;
  address: string;
  fetch?: typeof globalThis.fetch | undefined;
  /** The explorer's API: the network file's by default. */
  url?: string | undefined;
  maxPages?: number | undefined;
  maxItems?: number | undefined;
}): Promise<ExplorerWithdrawal[]> {
  const { address, fetch, maxItems = EXPLORER_ITEMS, maxPages = EXPLORER_PAGES, network, url } = options;
  const net = withdrawalNetwork(network);
  const account = evmAddress(address, "The address");
  const bridge = String(net.duskEvm?.predeploys?.l2StandardBridge ?? "").toLowerCase();

  if (!bridge) throw new TypeError("The network has no DuskEVM bridge");

  const api = explorerApi(net, url);
  const send = sendOf(fetch);
  const candidates: unknown[] = [];
  let pageParams: unknown = { filter: "from" };

  for (let page = 0; page < maxPages; page += 1) {
    const body = await explorerJson(send, api, `addresses/${account}/transactions`, pageParams);
    const transactions = listOf(prop(body, "items"));

    for (const transaction of transactions) {
      const raw = prop(transaction, "raw_input");
      const input = typeof raw === "string" ? raw : prop(transaction, "input");
      // Its own call of the bridge's withdrawal that went through.
      const isWithdrawal = typeof input === "string" && input.length >= 10 ? input.slice(0, 10).toLowerCase() === BRIDGE_ETH_TO_SELECTOR : prop(transaction, "method") === "bridgeETHTo";

      if (
        listedHash(prop(transaction, "hash")) &&
        listedAddress(prop(transaction, "from")) === account &&
        listedAddress(prop(transaction, "to")) === bridge &&
        isWithdrawal &&
        prop(transaction, "status") !== "error"
      ) {
        candidates.push(transaction);
      }
    }

    const next = prop(body, "next_page_params");

    if (candidates.length >= maxItems || !next || !transactions.length) break;

    pageParams = { ...(isObject(next) ? next : {}), filter: "from" };
  }

  const items = await Promise.all(
    candidates.slice(0, maxItems).map(async (transaction) => {
      try {
        return detailedTransaction(await explorerJson(send, api, `transactions/${String(prop(transaction, "hash")).toLowerCase()}`));
      } catch {
        return listedTransaction(transaction);
      }
    })
  );

  return items.filter((item) => item !== null);
}

/**
 * The DuskEVM transactions of withdrawals known by their nonces, as their
 * proofs and claims on Dusk carry them, from the explorer's list of all
 * withdrawals, newest first, until each is found or the list passes the
 * oldest.
 */
export async function withdrawalsByNonce(options: {
  network: NetworkRef;
  nonces: ReadonlyArray<bigint>;
  fetch?: typeof globalThis.fetch | undefined;
  url?: string | undefined;
  maxPages?: number | undefined;
}): Promise<Map<string, ExplorerWithdrawal>> {
  const { fetch, maxPages = EXPLORER_PAGES, network, nonces, url } = options;
  const net = withdrawalNetwork(network);
  const api = explorerApi(net, url);
  const send = sendOf(fetch);
  const wanted = new Set(nonces.map(String));
  const oldest = nonces.reduce((low, nonce) => (BigInt(nonce) & NONCE_COUNT) < low ? BigInt(nonce) & NONCE_COUNT : low, NONCE_COUNT);
  const found = new Map<string, ExplorerWithdrawal>();
  let pageParams: unknown = {};

  for (let page = 0; pageParams && page < maxPages && wanted.size; page += 1) {
    const body = await explorerJson(send, api, "optimism/withdrawals", pageParams);
    const withdrawals = listOf(prop(body, "items"));

    for (const withdrawal of withdrawals) {
      const nonce = listedText(prop(withdrawal, "msg_nonce_raw"));
      const hash = listedHash(prop(withdrawal, "l2_transaction_hash"));

      if (nonce && wanted.delete(nonce) && hash) {
        found.set(nonce, {
          amountWei: listedText(prop(withdrawal, "msg_value")),
          blockNumber: null,
          destination: null,
          explorerStatus: statusText(withdrawal),
          from: listedAddress(prop(withdrawal, "from")),
          hash,
          l1TransactionHash: listedHash(prop(withdrawal, "l1_transaction_hash")),
          timestamp: listedTime(prop(withdrawal, "l2_timestamp")),
        });
      }
    }

    const last = withdrawals.at(-1);
    const next = prop(body, "next_page_params");

    // Newest first: past the oldest asked for, none is left to find.
    pageParams = next && last !== undefined && BigInt(listedText(prop(last, "msg_nonce")) ?? 0) > oldest ? next : null;
  }

  return found;
}

/** The stage the explorer's word for a withdrawal stands for; null for one it doesn't have yet. */
export function explorerStage(status: string | null | undefined): WithdrawalStage | null {
  switch (
    String(status ?? "")
      .trim()
      .toLowerCase()
  ) {
    case "waiting for state root":
      return STAGE.WAITING_FOR_OUTPUT;
    case "ready to prove":
      return STAGE.READY_TO_PROVE;
    case "waiting a game to resolve":
    case "in challenge period":
    case "proven":
      return STAGE.PROVEN_WAITING;
    case "ready for relay":
      return STAGE.READY_TO_FINALIZE;
    case "relayed":
      return STAGE.FINALIZED;
    default:
      return null;
  }
}
