/**
 * An archive entry as an account sees it, as the store keeps it, and as the
 * app reads it.
 *
 * @module
 */

import { fieldOf } from "@dusk-network/dusk-node";
import { networkFor, networks, routeForAccount, type Network, type NetworkRef, type Route } from "@dusk-network/networks";
import { decodeUtf8, duskChainId, u64 } from "@dusk-network/primitives";

/** The transfer contract, whose events say what moved: the same on every Dusk network. */
export const TRANSFER_CONTRACT: string = networks.mainnet.contracts.transfer;

/** The stake contract: the same on every Dusk network. */
export const STAKE_CONTRACT: string = networks.mainnet.contracts.stake;

const kinds = {
  TRANSFER: "transfer",
  SHIELD: "shield",
  UNSHIELD: "unshield",
  CONTRACT_CALL: "contract_call",
  STAKE: "stake",
  UNSTAKE: "unstake",
  WITHDRAW_REWARD: "withdraw_reward",
} as const;

/** What an entry did, as `kind` names it. */
export const ENTRY_KIND: Readonly<typeof kinds> = Object.freeze(kinds);

/** What an entry did: a transfer, a shield or an unshield, a contract call, or a stake operation. */
export type EntryKind = (typeof kinds)[keyof typeof kinds];

/** Which way the value went for the account: "self" for a transfer to itself. */
export type Direction = "in" | "out" | "self";

/** One archive entry as an account sees it (`parseHistoryEntry`). */
export type HistoryEntry = {
  /** The transaction's hash: 64 lower-case hex digits. */
  hash: string;
  blockHeight: number;
  direction: Direction;
  kind: EntryKind;
  /**
   * Who the value went to or came from: an account, a contract ID (lower
   * case), or a shielded address for a shield. The account itself for
   * "self"; null when no one is named.
   */
  counterparty: string | null;
  /**
   * What left or reached the account, in lux, fees aside. A gas refund the
   * transaction paid to another account than its sender is what left the
   * sender, beside its fee, and what reached that account (`refund`).
   */
  value: bigint;
  /** Of `value`, the unspent gas paid to another account than its sender, in lux; left out when there's none. */
  refund?: bigint;
  /** The memo as text, or as 0x hex when it isn't text; "" for none. */
  memo: string;
  /** True when `memo` is bytes that aren't text, given as 0x hex, so a memo typed as 0x text isn't taken for them; left out otherwise. */
  memoBinary?: boolean;
  /** Whether the account paid the fee. */
  payer: boolean;
};

/**
 * What a call to DuskEVM's bridge or Portal did: a deposit's amount and the
 * DuskEVM address it pays; a withdrawal's proof or claim, its amount, its
 * hash (which the Portal keys it by), whom it pays on Dusk (an account, or a
 * contract's ID) and its nonce, the same in its proof and its claim.
 * Amounts in lux, as decimal strings.
 */
export type BridgeFacts =
  | { kind: "deposit"; amount: string; to: `0x${string}` }
  | { kind: "prove" | "claim"; amount: string; hash: `0x${string}`; recipient: string | null; withdrawal: string };

/** A transaction's time, outcome, fee and call, from its details request (`fetchTxDetails`). */
export type EntryDetails = {
  /** The block's time, in milliseconds; null when the archive gave none. */
  timestamp: number | null;
  success: boolean;
  /** The transaction's error, as text; undefined when it went through. */
  error?: string | undefined;
  /** Lux amounts and gas, as decimal strings: the fee is `gasSpent × gasPrice`. */
  gasSpent: string;
  gasPrice: string;
  gasLimit: string;
  fee: string;
  blockHash?: string | undefined;
  fnName?: string | undefined;
  contractId?: string | undefined;
  /** When the details were read, in milliseconds. */
  detailsAt: number;
  /**
   * What a call to DuskEVM's bridge or Portal did, read from its arguments:
   * null when it doesn't decode as one of the bridge's calls, or the call
   * the entry was asked about turned out to be another contract's.
   * Undefined until read, and for every other call.
   */
  bridge?: BridgeFacts | null | undefined;
};

/** Details as a request gives them, with the fields the app's hook read beside them. */
export type ReadDetails = EntryDetails & { [field: string]: unknown };

type Optional<T> = { [K in keyof T]?: T[K] | undefined };

/**
 * An entry as the app's store keeps it: amounts as decimal strings, so it
 * stores as JSON, with its details once read, and any fields the app keeps
 * beside them (as its hook's facts).
 */
export type KeptEntry = Omit<HistoryEntry, "value" | "refund"> &
  Optional<EntryDetails> & {
    value: string;
    refund?: string | undefined;
    [field: string]: unknown;
  };

/** A kept entry as the app reads it (`historyEntry`): amounts as bigints, and what the network's rules say of it. */
export type ReadEntry = HistoryEntry &
  Optional<Omit<EntryDetails, "timestamp" | "success" | "fee">> & {
    timestamp: number | null;
    /** Null until its details are read. */
    success: boolean | null;
    /** The fee, in lux, for an entry the account paid for; null for one it received, or before its details. */
    fee: bigint | null;
    /** The bridge route a transfer with one of the bridge's accounts is on (`routeForAccount`), or null. */
    route: Route | null;
    /** Whether the call is a stake or an unstake with Sozu (`isSozuCall`). */
    sozu: boolean;
    [field: string]: unknown;
  };

/** What a bridge call's arguments say, as `decodeBridgeCall` gives it. */
export type BridgeCall =
  | { kind: "deposit"; amountLux: bigint; recipient: `0x${string}` }
  | {
      kind: "prove" | "claim";
      amountWei: bigint;
      hash: `0x${string}`;
      nonce: bigint;
      recipient: { kind: "account"; account: string } | { kind: "contract"; contractId: string };
    };

/**
 * What the network's protocols say of a call, which another package reads:
 * app-core's `isBridgeContract`, `decodeBridgeCall` and `isSozuCall`.
 * Without them, no call is the bridge's, and none is Sozu's.
 */
export type ProtocolReaders = {
  isBridgeContract(net: Network, contractId: unknown): boolean;
  decodeBridgeCall(net: Network, call: { contractId?: unknown; fnName?: unknown; args?: unknown }): BridgeCall | null;
  isSozuCall(net: Network, call: { contractId?: string | null; fnName?: string | null }, options?: { pools?: Iterable<string> }): boolean;
};

/** A network as given, by itself or by its Dusk chain ID, or null for an unknown Dusk chain ID. Throws for anything else. */
export function resolveNetwork(network: NetworkRef | null | undefined): Network | null {
  if (network === null || network === undefined) return null;

  if (typeof network === "object") {
    if (typeof network.chainId !== "number" || !network.display) throw new TypeError("Not one of the networks");

    return network;
  }

  if (duskChainId(network) === null) throw new TypeError("Not one of the networks");

  return networkFor(network);
}

const HASH = /^[0-9a-f]{64}$/;

/** A memo as text when it is UTF-8 without control characters, else as 0x hex (`binary`). */
function memoOf(hex: unknown): { memo: string; binary: boolean } {
  const h = typeof hex === "string" ? hex : String(hex ?? "");

  if (!h || h.length % 2 || !/^[0-9a-f]+$/i.test(h)) return { binary: false, memo: "" };

  try {
    const text = decodeUtf8(h);

    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { binary: false, memo: text };
  } catch {
    // Not text.
  }

  return { binary: true, memo: `0x${h.toLowerCase()}` };
}

const lower = (value: unknown): string => String(value ?? "").toLowerCase();

/**
 * One archive entry as `account` sees it, from the transfer and stake
 * contracts' events; reverted events don't count. Null for an entry of
 * another shape.
 */
export function parseHistoryEntry(account: string, raw: unknown): HistoryEntry | null {
  const hash = lower(fieldOf(raw, "origin"));
  const blockHeight = Number(fieldOf(raw, "block_height"));

  if (!HASH.test(hash) || !Number.isSafeInteger(blockHeight) || blockHeight < 0) return null;

  let inValue = 0n;
  let outValue = 0n;
  // Of those, unspent gas paid to another account than its sender.
  let refunded = 0n;
  let selfValue: bigint | null = null;
  let payer = false;
  let memo = "";
  let memoBinary = false;
  let kind: EntryKind | null = null;
  // As the archive gives them, whatever they are, until the end: who's named decides the kind.
  let counterparty: unknown = null;
  // The first counterparty each way, for kinds that don't name their own.
  let sentTo: unknown = null;
  let receivedFrom: unknown = null;
  const stakeTopics = new Set<string>();
  const events = fieldOf(raw, "events");

  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== "object" || fieldOf(event, "reverted") === true) continue;

    const target = lower(fieldOf(event, "target"));
    const topic = String(fieldOf(event, "topic") ?? "");

    if (target === STAKE_CONTRACT) {
      stakeTopics.add(topic);
      continue;
    }

    const d = fieldOf(event, "data");

    if (target !== TRANSFER_CONTRACT || !d || typeof d !== "object") continue;

    const sender = fieldOf(d, "sender");
    const given = fieldOf(d, "receiver");

    if (topic === "moonlight") {
      const value = u64(fieldOf(d, "value"));
      // No receiver means the sender's own account, as for a contract call.
      const receiver = given ?? sender;
      const ours = sender === account || receiver === account;
      const refund = fieldOf(d, "refund_info");

      if (sender === account) payer = true;
      if (ours) ({ binary: memoBinary, memo } = memoOf(fieldOf(d, "memo")));

      if (sender === account && receiver === account) {
        selfValue = (selfValue ?? 0n) + value;
      } else if (sender === account) {
        outValue += value;
        sentTo ??= receiver;
      } else if (receiver === account) {
        inValue += value;
        receivedFrom ??= sender;
      }

      // Unspent gas paid to another account than the sender: what reached
      // that account, and what left the sender beside its fee.
      if (Array.isArray(refund) && refund[0] !== sender) {
        const amount = u64(refund[1]);

        if (refund[0] === account) {
          inValue += amount;
          refunded += amount;
          receivedFrom ??= sender;
        } else if (sender === account) {
          outValue += amount;
          refunded += amount;
        }
      }
    } else if (topic === "convert") {
      const value = u64(fieldOf(d, "value"));

      if (sender === account) {
        outValue += value;
        kind = ENTRY_KIND.SHIELD;
        counterparty = fieldOf(given, "Phoenix") ?? null;
      } else if (fieldOf(given, "Moonlight") === account) {
        inValue += value;
        kind = ENTRY_KIND.UNSHIELD;
      }
    } else if (topic === "deposit") {
      if (sender !== account) continue;

      outValue += u64(fieldOf(d, "value"));

      const to = lower(given);

      kind ??= to === STAKE_CONTRACT ? ENTRY_KIND.STAKE : ENTRY_KIND.CONTRACT_CALL;
      counterparty ??= to || null;
    } else if (topic === "withdraw" || topic === "mint") {
      if (fieldOf(given, "Moonlight") !== account) continue;

      inValue += u64(fieldOf(d, "value"));

      const from = lower(sender);

      if (from === STAKE_CONTRACT) kind ??= topic === "mint" ? ENTRY_KIND.WITHDRAW_REWARD : ENTRY_KIND.UNSTAKE;
      receivedFrom ??= from || null;
    } else if (topic === "contract_to_account") {
      if (given !== account) continue;

      inValue += u64(fieldOf(d, "value"));
      receivedFrom ??= lower(sender) || null;
    }
  }

  // The stake contract's own events say which stake operation a withdraw was.
  if (kind === ENTRY_KIND.UNSTAKE && stakeTopics.has("withdraw") && !stakeTopics.has("unstake")) kind = ENTRY_KIND.WITHDRAW_REWARD;

  const net = inValue - outValue;
  let direction: Direction;
  let value: bigint;

  if (net > 0n) {
    direction = "in";
    value = net;
  } else if (net < 0n) {
    direction = "out";
    value = -net;
  } else if (selfValue !== null && selfValue > 0n && inValue === 0n) {
    direction = "self";
    value = selfValue;
  } else {
    // Nothing moved but the fee: a contract call without a deposit, or one that failed.
    direction = payer ? "out" : "in";
    value = 0n;
  }

  kind ??= direction === "self" || sentTo || receivedFrom || !payer ? ENTRY_KIND.TRANSFER : ENTRY_KIND.CONTRACT_CALL;
  counterparty ||= direction === "self" ? account : direction === "out" ? sentTo : receivedFrom;

  return {
    blockHeight,
    // Text alone names someone: the archive writes an account or an ID as text.
    counterparty: typeof counterparty === "string" && counterparty ? counterparty : null,
    direction,
    hash,
    kind,
    memo,
    ...(memoBinary ? { memoBinary: true } : {}),
    payer,
    value,
    ...(refunded ? { refund: refunded } : {}),
  };
}

/**
 * A kept entry as the app reads it: its amounts as bigints, its fee only
 * where the account paid it, and what the network's rules say of it: the
 * bridge route a transfer is on, and whether a call is Sozu's, on the
 * network's own pool or one in `pools`. Fields the store keeps beside the
 * entry pass through. Without a network, there's no route; without
 * `protocols`, no Sozu.
 */
export function historyEntry(
  row: KeptEntry,
  { network = null, pools, protocols }: { network?: NetworkRef | null | undefined; pools?: Iterable<string> | undefined; protocols?: ProtocolReaders | undefined } = {}
): ReadEntry {
  const net = resolveNetwork(network);
  const counterparty = typeof row.counterparty === "string" && row.counterparty ? row.counterparty : null;
  const { direction } = row;
  const route =
    net && counterparty && row.kind === ENTRY_KIND.TRANSFER && (direction === "in" || direction === "out") ? routeForAccount(net, counterparty, direction) : null;
  const sozu = Boolean(net && protocols && row.contractId && row.fnName && protocols.isSozuCall(net, { contractId: row.contractId, fnName: row.fnName }, { pools: pools ?? [] }));
  const { refund, ...fields } = row;

  return {
    ...fields,
    blockHash: row.blockHash,
    blockHeight: row.blockHeight,
    bridge: row.bridge,
    contractId: row.contractId,
    counterparty,
    detailsAt: row.detailsAt,
    direction,
    error: row.error,
    // The fee is the sender's: there's one only on what the account paid for.
    fee: row.payer && row.fee !== null && row.fee !== undefined ? u64(row.fee) : null,
    fnName: row.fnName,
    gasLimit: row.gasLimit,
    gasPrice: row.gasPrice,
    gasSpent: row.gasSpent,
    hash: row.hash,
    kind: row.kind,
    memo: row.memo ?? "",
    payer: Boolean(row.payer),
    route,
    sozu,
    success: row.success ?? null,
    timestamp: row.timestamp ?? null,
    value: u64(row.value),
    ...(refund === undefined ? {} : { refund: u64(refund) }),
  };
}

/**
 * An entry as the store keeps it, from one `historyEntry` read: amounts as
 * decimal strings, its fee from its gas whoever paid it, without what the
 * read adds. A kept entry is given as it is.
 */
export function keptOf(entry: KeptEntry | ReadEntry): KeptEntry {
  if (!isRead(entry)) return entry;

  const { refund, route: _route, sozu: _sozu, fee: _fee, ...rest } = entry;
  const { gasPrice, gasSpent } = rest;

  return {
    ...rest,
    fee: gasSpent !== undefined && gasPrice !== undefined ? (u64(gasSpent) * u64(gasPrice)).toString() : undefined,
    success: rest.success ?? undefined,
    timestamp: rest.detailsAt ? rest.timestamp : undefined,
    value: rest.value.toString(),
    ...(refund === undefined ? {} : { refund: refund.toString() }),
  };
}

const isRead = (entry: KeptEntry | ReadEntry): entry is ReadEntry => typeof entry?.value === "bigint";

/** An entry as the store keeps it, from one just read. */
export const toKept = ({ refund, ...entry }: HistoryEntry): KeptEntry => ({ ...entry, value: entry.value.toString(), ...(refund === undefined ? {} : { refund: refund.toString() }) });

/** Each entry once, by hash: the first one read. */
export function uniqueByHash<T extends { hash: string }>(entries: readonly T[]): T[] {
  const out = new Map<string, T>();

  for (const entry of entries) if (!out.has(entry.hash)) out.set(entry.hash, entry);

  return [...out.values()];
}

/** The entries of the archive's lists, each once. */
export function entriesOf(account: string, lists: ReadonlyArray<readonly unknown[]>): HistoryEntry[] {
  const entries: HistoryEntry[] = [];

  for (const raw of lists.flat()) {
    const entry = parseHistoryEntry(account, raw);

    if (entry) entries.push(entry);
  }

  return uniqueByHash(entries);
}
