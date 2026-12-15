/**
 * An account's activity: its public history, its shielded history and the
 * wallet's own records of what it sent, merged into rows of facts, one per
 * transaction, newest first. Nothing here keeps state or does any I/O.
 *
 * @module
 */

import { ENTRY_KIND, TRANSFER_CONTRACT, type BridgeFacts, type Direction, type EntryKind, type ReadEntry } from "@dusk-network/archive";
import { routeForAccount, type NetworkRef, type Route } from "@dusk-network/networks";
import { isAccount, msOf as timeOf, parseContractId, u64 as lux } from "@dusk-network/primitives";

import { BRIDGE_FUNCTIONS, isBridgeContract } from "./duskevm.js";
import { resolveNetwork } from "./internal/network.js";
import { isObject, oneOf, prop } from "./internal/util.js";
import type { ShieldedEntry } from "./shielded.js";
import { SOZU_FN, isSozuCall } from "./sozu.js";

/** How long a send the chain's histories don't have yet stays pending, unless the node has it in its queue: 15 minutes, in milliseconds. */
export const PENDING_MS = 900_000;

/** Where a send is, as the wallet last saw it. */
export type SendStatus = "submitted" | "mempool" | "executed" | "failed" | "removed" | "unknown";

/**
 * A DRC20 token's call as the wallet sent it: `/export` writes a transfer's
 * amount, symbol and recipient from it, and an allowance's words.
 */
export type SentToken = {
  type: "DRC20";
  op: "transfer" | "approve";
  /** What a currency column names it by; its contract's ID without one. */
  symbol?: string | null | undefined;
  decimals: number;
  /** Its amount, in the token's smallest units. */
  valueUnits: string | bigint;
  /** Who a transfer pays. */
  to?: string | null | undefined;
  /** Who an allowance is for. */
  spender?: string | null | undefined;
  /** An allowance without a limit. */
  isMax?: boolean | undefined;
};

/**
 * A transaction the wallet sent, as it keeps its record. Amounts are lux,
 * as decimal strings or bigints. Every field but `hash` may be missing; the
 * wallet's own fields pass through on the row (`sent`).
 */
export type SentTransaction = {
  hash: string;
  /** What it does, one of `/history`'s kinds; any other is no kind. */
  kind?: string | undefined;
  /** Which way the value goes, as the chain will say it; by its kind and `to` when not given. */
  direction?: Direction | undefined;
  privacy?: "public" | "shielded" | undefined;
  /**
   * What it transfers: to `to`, or for a call without `to`, back to the
   * account itself. A call that names neither `to` nor `deposit` pays its
   * contract this amount.
   */
  amount?: string | bigint | null | undefined;
  /** What a call pays its contract. */
  deposit?: string | bigint | null | undefined;
  to?: string | null | undefined;
  /** Who paid it, for one the account received. */
  from?: string | null | undefined;
  contractId?: string | null | undefined;
  fnName?: string | null | undefined;
  memo?: string | null | undefined;
  /** The .dusk name the recipient was typed as. */
  toName?: string | null | undefined;
  /** What a call to the bridge does, as the wallet sent it. */
  bridge?: BridgeFacts | null | undefined;
  /** What a call to a token does, as the wallet sent it, which the chain's row doesn't say. */
  asset?: SentToken | Record<string, unknown> | null | undefined;
  /** "submitted" when not given. */
  status?: SendStatus | string | undefined;
  error?: string | null | undefined;
  feePaid?: string | bigint | null | undefined;
  gasLimit?: string | bigint | null | undefined;
  gasPrice?: string | bigint | null | undefined;
  gasSpent?: string | bigint | null | undefined;
  blockHeight?: number | string | null | undefined;
  blockHash?: string | null | undefined;
  /** Times in milliseconds: its block's as the wallet saw it, when it ran, when it was final, when it was sent. */
  timestamp?: number | null | undefined;
  executedAt?: number | null | undefined;
  finalizedAt?: number | null | undefined;
  submittedAt?: number | null | undefined;
  /** The profile that sent it; a record without one shows in every profile. */
  profileIndex?: number | null | undefined;
  /** Kept only for what the chain's row lacks (`settleSends`): it shows with that row alone. */
  settled?: boolean | undefined;
  [field: string]: unknown;
};

/**
 * What the app's hook reads of a call to a name service, from its contract
 * and its function, and what the app keeps of the call. A reservation and a
 * registration are what a reservation's name is found by.
 */
export type NameFacts = {
  /** What the call does, in the app's terms: "registration", "reservation", "renewal", "records", "other", … */
  kind: string;
  /** The name it is for: the name a registration registers; null when its call doesn't read as one. */
  name?: string | null | undefined;
  /**
   * A reservation's own, or the one a registration is for, as text: a
   * reservation and a registration after it with the same one are for the
   * same name.
   */
  reservation?: string | null | undefined;
};

/** What the app read of a proved withdrawal, from DuskEVM's Portal: `claimed` once it is claimed. */
export type WithdrawalRead = { claimed?: boolean | undefined; [field: string]: unknown };

/** A deposit's arrival on DuskEVM: the transaction there that paid it, and when, in milliseconds. */
export type DepositArrival = { hash: string; at: number | null };

/** What a row's call to DuskEVM's bridge or Portal did, as `bridge.step` names it. */
export type BridgeStep = "deposit" | "withdrawal" | "proof" | "claim" | "call";

/** What a call to DuskEVM's bridge or Portal did for the account. */
export type ActivityBridge = {
  /**
   * "deposit": DUSK sent to DuskEVM; "withdrawal": DUSK a withdrawal from
   * DuskEVM paid the account; a withdrawal's "proof" or "claim"; or another
   * "call" of the bridge's contracts.
   */
  step: BridgeStep;
  /** The deposit's or the withdrawal's amount, in lux, as its call says; null until its call is read. */
  amount: bigint | null;
  /** The DuskEVM address a deposit pays. */
  to: `0x${string}` | null;
  /** A proof's or a claim's withdrawal hash, lower case: what the Portal keys it by. */
  hash: `0x${string}` | null;
  /** Whom the withdrawal pays on Dusk: an account, or a contract's ID. */
  recipient: string | null;
  /** The withdrawal's nonce, the same in its proof and its claim. */
  nonce: string | null;
  /**
   * For a proof: its withdrawal is claimed, by a claim of this activity that
   * went through, is on its way or is on chain, or as `claims` says.
   */
  claimed: boolean;
  /** For a proof: what the app read of its withdrawal (`claims`). */
  claim: WithdrawalRead | null;
  /** For a deposit that went through to a DuskEVM address: where it arrived there (`arrivals`). */
  arrival: { hash: `0x${string}`; at: number | null } | null;
};

/** Where a row's facts come from. */
export type ActivitySource = "public" | "shielded" | "sent";

/** Where a transaction is. */
export type ActivityStatus = "pending" | "executed" | "failed" | "unknown";

/** Which of the wallets' filters a row is under, beside All. */
export type ActivityCategory = "sent" | "received" | "staking" | "bridge" | "other";

/** One transaction of an account's activity, as facts. Amounts are lux, as bigints. */
export type ActivityRow = {
  /** The transaction's hash, lower case. */
  hash: string;
  /**
   * "public" or "shielded": the chain's history of that side has it, and it
   * is final; "sent": only the wallet's own record has it so far.
   */
  source: ActivitySource;
  /** The wallet's own record of it, as given; null when the wallet didn't send it. */
  sent: SentTransaction | null;
  /** Its public history entry, as given. */
  entry: ReadEntry | null;
  /**
   * The side it was sent from: the wallet's record says; else the shielded
   * one for an unshield the shielded history has; else the side of the
   * chain's history that has it.
   */
  privacy: "public" | "shielded";
  /**
   * What it did: the chain's kind when it names a shield, an unshield or a
   * stake operation; else the kind the wallet sent it as, which the chain
   * may name less closely; else the chain's. A call the account made reads
   * as a contract call once its details came, and a call of the transfer
   * contract's `convert` as a shield; null for a send of a kind there's no
   * name for.
   */
  kind: EntryKind | null;
  /**
   * The filter it is under: native staking and Sozu's are "staking"; a
   * shield, an unshield and a transfer to the account itself, "other";
   * DuskEVM's bridge and the routes to other chains, "bridge"; else "sent"
   * or "received" by its direction ("other" for a send without a kind).
   */
  category: ActivityCategory;
  /** Which way the value went: the chain's, else the send's. A call that sent its value to its own account moved nothing out. */
  direction: Direction;
  /** What it moved for the account, fees aside: the chain's once it went through, until then what the wallet sent. */
  value: bigint;
  /**
   * The fee the account paid: the chain's, from the shielded side when the
   * public one has none; the send's until the chain's details come.
   */
  fee: bigint | null;
  /**
   * "pending": sent, and the chain's histories don't have it yet: for 15
   * minutes at most, unless the node has it in its queue; "executed" or
   * "failed": the chain's outcome, else the one the wallet saw it end with;
   * "unknown": the chain has it and its outcome isn't looked up yet, or the
   * wallet stopped waiting for it.
   */
  status: ActivityStatus;
  /** An unknown send the node dropped from its queue, as the wallet saw it. */
  dropped: boolean;
  /** The chain's outcome; null until its details come, and for a send the chain doesn't have. */
  success: boolean | null;
  error: string | null;
  /** Its time, outcome or fee are still to be looked up. */
  incomplete: boolean;
  /**
   * Who the value went to or came from: an account, a contract's ID, or a
   * shielded address; the account itself for "self". As the chain names it,
   * else as the send does: a call by the contract it pays a deposit, else
   * the account it pays.
   */
  counterparty: string | null;
  /** The counterparty's verified name (`names`). */
  counterpartyName: string | null;
  /** The .dusk name the send's recipient was typed as. */
  toName: string | null;
  /** The contract it called, lower case, without 0x. */
  contractId: string | null;
  fnName: string | null;
  /** The chain's memo, else the one the wallet sent it with. */
  memo: string | null;
  /** The bridge route a transfer with one of the bridge's accounts is on (`routeForAccount`). */
  route: Route | null;
  /** A call of Sozu's pool (`isSozuCall`): whether it staked or unstaked. */
  sozu: "stake" | "unstake" | null;
  /**
   * A call to DuskEVM's bridge or Portal. What came in from an account has
   * none, whatever its transaction called: a gas refund from another
   * account's call to the bridge is a transfer from that account.
   */
  bridge: ActivityBridge | null;
  /**
   * A call of the name service, as the app's hook reads it; a reservation
   * has the name of a registration after it with the same reservation.
   */
  nameCall: { kind: string; name: string | null; reservation: string | null } | null;
  blockHeight: number | null;
  blockHash: string | null;
  /**
   * When it happened, in milliseconds: its block's time, else the wallet's
   * own record of it, else the time another row of the same block has.
   */
  time: number | null;
  submittedAt: number | null;
  /** When its details were read. */
  detailsAt: number | null;
  gasLimit: bigint | null;
  gasPrice: bigint | null;
  /** The chain's, the send's until the chain's details come. */
  gasSpent: bigint | null;
  /** The profile that sent it. */
  profileIndex: number | null;
};

/** What `activityRows` takes. Every list may be empty, or missing. */
export type ActivityInput = {
  /** The account's public history, as `/history`'s `read()` gives it. */
  public?: ReadonlyArray<ReadEntry> | null | undefined;
  /** Its shielded history, as `/shielded` gives it. */
  shielded?: ReadonlyArray<ShieldedEntry> | null | undefined;
  /** The wallet's own records of what it sent, settled ones included. */
  pending?: ReadonlyArray<SentTransaction> | null | undefined;
  /** The public account whose activity it is: a send to it is to itself. */
  account?: string | null | undefined;
  /** The profile's shielded address: a send to it is to itself too. */
  address?: string | null | undefined;
  /** The profile shown: another profile's sends are left out. */
  profileIndex?: number | null | undefined;
  /** The node's network, or its chain ID: none for a node of a network there's no file for. */
  network?: NetworkRef | null | undefined;
  /** The pools Sozu's hub named, beside the network's own. */
  pools?: Iterable<string> | null | undefined;
  /** Counterparties' verified names: null for one checked without a name. */
  names?: ReadonlyMap<string, string | null> | undefined;
  /**
   * The app's hook for the name service's calls: what a call is, from its
   * contract and its function (`""` before its details), and what the app
   * keeps of it, on the entry or the send (`kept`); null for another
   * contract's call. It's asked for each contract call.
   */
  nameCall?: ((call: { contractId: string; fnName: string }, kept: ReadEntry | SentTransaction) => NameFacts | null | undefined) | undefined;
  /** What the app read of proved withdrawals, by their withdrawal hash, lower case. */
  claims?: ReadonlyMap<string, WithdrawalRead> | undefined;
  /** Deposits that arrived on DuskEVM, by the deposit's transaction hash. */
  arrivals?: ReadonlyMap<string, DepositArrival> | undefined;
  /**
   * The public history's head when it was last read (`read()`'s `state`):
   * a row without a time sorts by the time its height gives, a block every
   * 10 seconds.
   */
  state?: { finalized: number; headAt: number } | null | undefined;
  /** The clock, in milliseconds, for sends that waited too long. */
  now?: number | undefined;
};

/** What `settleSends` takes. */
export type SettleInput = {
  public?: ReadonlyArray<ReadEntry> | null | undefined;
  shielded?: ReadonlyArray<ShieldedEntry> | null | undefined;
  pending?: ReadonlyArray<SentTransaction> | null | undefined;
  /**
   * Whether a send adds to the chain's row what the chain doesn't say: by
   * default, the name typed for its recipient, a shielded send's recipient
   * or memo, which the shielded history doesn't have, or a token's amount
   * and recipient (`asset`), which the public one doesn't. A failed
   * send that tried to move an amount is kept too, whatever this says.
   */
  keeps?: ((sent: SentTransaction) => boolean) | undefined;
};

/** Blocks come about every 10 seconds. */
const BLOCK_MS = 10_000;
const KINDS: readonly EntryKind[] = Object.values(ENTRY_KIND);
const DIRECTIONS: readonly Direction[] = ["in", "out", "self"];
const STAKING: readonly EntryKind[] = [ENTRY_KIND.STAKE, ENTRY_KIND.UNSTAKE, ENTRY_KIND.WITHDRAW_REWARD];
const SHIELDING: readonly EntryKind[] = [ENTRY_KIND.SHIELD, ENTRY_KIND.UNSHIELD];
/** Kinds that say no more than that DUSK moved or a contract was called. */
const GENERIC: readonly EntryKind[] = [ENTRY_KIND.TRANSFER, ENTRY_KIND.CONTRACT_CALL];
/** Kinds whose value comes back to the account. */
const COMING_BACK: readonly EntryKind[] = [ENTRY_KIND.UNSHIELD, ENTRY_KIND.UNSTAKE, ENTRY_KIND.WITHDRAW_REWARD];
const CLAIMS: readonly string[] = [BRIDGE_FUNCTIONS.claim, BRIDGE_FUNCTIONS.claimWithProofOf];
const EVM_HASH = /^0x[0-9a-fA-F]{64}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const isHexText = (value: unknown, pattern: RegExp): value is `0x${string}` => typeof value === "string" && pattern.test(value);

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const luxOrNull = (value: unknown): bigint | null => (value === undefined || value === null || value === "" ? null : lux(value));

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

const lower = (hash: unknown): string => String(hash ?? "").trim().toLowerCase();

/** A block height from a number or its text, or null. */
function heightOf(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;

  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** A contract ID as the histories keep them, lower case without 0x; any other text as it is. */
function contractIdOf(id: unknown): string | null {
  const text = textOf(id)?.trim() ?? null;

  return parseContractId(text) ?? text;
}

const kindOf = (kind: unknown): EntryKind | null => (oneOf(KINDS, kind) ? kind : null);

const directionOf = (direction: unknown): Direction => (oneOf(DIRECTIONS, direction) ? direction : "out");

/** A bridge call's decoded facts, as given: what's read of them is checked where it's read. */
type CallFacts = { kind: "deposit" | "prove" | "claim"; amount: unknown; to: unknown; hash: unknown; recipient: unknown; withdrawal: unknown };

const CALL_KINDS = ["deposit", "prove", "claim"] as const;

/** Decoded facts of a bridge call, or null for anything else. */
function bridgeFactsOf(facts: unknown): CallFacts | null {
  const kind = prop(facts, "kind");

  if (!isObject(facts) || !oneOf(CALL_KINDS, kind)) return null;

  const field = (key: string): unknown => prop(facts, key);

  return { amount: field("amount"), hash: field("hash"), kind, recipient: field("recipient"), to: field("to"), withdrawal: field("withdrawal") };
}

// ---------------------------------------------------------------------------
// What each source says
// ---------------------------------------------------------------------------

type ChainFacts = {
  kind: EntryKind | null;
  direction: Direction;
  value: bigint;
  counterparty: string | null;
  contractId: string | null;
  fnName: string | null;
  fee: bigint | null;
  success: boolean | null;
  error: string | null;
  memo: string | null;
  time: number | null;
  blockHeight: number | null;
  blockHash: string | null;
  detailsAt: number | null;
  gasLimit: bigint | null;
  gasPrice: bigint | null;
  gasSpent: bigint | null;
  bridge: CallFacts | null;
  route: Route | null | undefined;
  sozu: boolean;
  privacy: "public" | "shielded";
};

/**
 * What the public history says of a transaction, and the fee its shielded
 * side paid where the public side paid none. A call this account made reads
 * as a transfer until its details come, and then as the call: its value sent
 * to its own account moved nothing.
 */
function publicFacts(entry: ReadEntry, shielded: ShieldedEntry | undefined): ChainFacts {
  const read = kindOf(entry.kind);
  const contractId = contractIdOf(entry.contractId);
  const fnName = textOf(entry.fnName);
  const call = read === ENTRY_KIND.TRANSFER && entry.direction !== "in" && Boolean(contractId && fnName);
  const self = call && entry.direction === "self";
  const kind = call ? ENTRY_KIND.CONTRACT_CALL : read;
  const counterparty = textOf(entry.counterparty);
  // Before its details, a call is known by the contract it paid a deposit.
  const paid = kind === ENTRY_KIND.CONTRACT_CALL ? contractIdOf(counterparty) : null;

  return {
    blockHash: textOf(entry.blockHash),
    blockHeight: heightOf(entry.blockHeight),
    bridge: bridgeFactsOf(entry.bridge),
    contractId: contractId ?? (paid && /^[0-9a-f]{64}$/.test(paid) ? paid : null),
    counterparty,
    detailsAt: timeOf(entry.detailsAt),
    direction: self ? "out" : directionOf(entry.direction),
    error: entry.success === false ? textOf(entry.error) : shielded?.success === false && typeof entry.success !== "boolean" ? textOf(shielded.error) : null,
    fee: luxOrNull(entry.fee) ?? (shielded ? luxOrNull(shielded.fee) : null),
    fnName,
    gasLimit: luxOrNull(entry.gasLimit),
    gasPrice: luxOrNull(entry.gasPrice),
    gasSpent: luxOrNull(entry.gasSpent),
    kind,
    memo: textOf(entry.memo),
    privacy: "public",
    route: entry.route,
    sozu: entry.sozu === true,
    // Until the public side's details are read, the shielded side's outcome and time.
    success: typeof entry.success === "boolean" ? entry.success : typeof shielded?.success === "boolean" ? shielded.success : null,
    time: timeOf(entry.timestamp) ?? (shielded ? timeOf(shielded.timestamp) : null),
    value: self ? 0n : lux(entry.value),
  };
}

/** What the shielded history says of a transaction. */
function shieldedFacts(entry: ShieldedEntry): ChainFacts {
  return {
    blockHash: null,
    blockHeight: heightOf(entry.blockHeight),
    bridge: null,
    contractId: null,
    counterparty: null,
    detailsAt: null,
    direction: directionOf(entry.direction),
    error: entry.success === false ? textOf(entry.error) : null,
    fee: luxOrNull(entry.fee),
    fnName: null,
    gasLimit: null,
    gasPrice: null,
    gasSpent: null,
    kind: kindOf(entry.kind),
    memo: null,
    privacy: "shielded",
    route: undefined,
    sozu: false,
    success: typeof entry.success === "boolean" ? entry.success : null,
    time: timeOf(entry.timestamp),
    value: lux(entry.value),
  };
}

/**
 * The status a send shows by itself: on its way until the wallet stops
 * waiting for the chain, after PENDING_MS; dropped when the node took it
 * out of its queue.
 */
function sentStatus(sent: SentTransaction, now: number): { status: ActivityStatus; dropped: boolean } {
  const status = String(sent.status ?? "submitted").toLowerCase();

  if (status === "executed" || status === "failed") return { dropped: false, status };
  if (status === "removed") return { dropped: true, status: "unknown" };
  if (status === "unknown") return { dropped: false, status: "unknown" };

  const at = timeOf(sent.submittedAt);
  // Any status still waiting stops after PENDING_MS, but one seen in the node's queue.
  const waited = status !== "mempool" && !sent.settled && at !== null && now - at >= PENDING_MS;

  return { dropped: false, status: waited ? "unknown" : "pending" };
}

type SentFacts = Omit<ChainFacts, "counterparty" | "privacy" | "route" | "sozu" | "success" | "detailsAt"> & {
  counterparty: (way: Direction) => string | null;
  hasValue: boolean;
  privacy: "public" | "shielded" | null;
  profileIndex: number | null;
  submittedAt: number | null;
  toName: string | null;
  status: ActivityStatus;
  dropped: boolean;
};

/**
 * What the wallet's record of a send says: its direction, by its kind and
 * its receiver when the record doesn't say; what it moved, a call's deposit
 * and what it transfers to another account; and, for the row's direction,
 * whom it pays or who paid it, as the chain will name them.
 */
function sentFacts(sent: SentTransaction, own: ReadonlySet<string>, now: number): SentFacts {
  const kind = kindOf(sent.kind);
  const contractId = contractIdOf(sent.contractId);
  const fnName = textOf(sent.fnName);
  const to = textOf(sent.to);
  const from = textOf(sent.from);
  const direction: Direction = oneOf(DIRECTIONS, sent.direction)
    ? sent.direction
    : (kind !== null && COMING_BACK.includes(kind)) || fnName === SOZU_FN.UNSTAKE
      ? "in"
      : kind === ENTRY_KIND.TRANSFER && to !== null && own.has(to)
        ? "self"
        : "out";
  const amount = lux(sent.amount);
  const named = sent.deposit !== undefined && sent.deposit !== null;
  let deposit = lux(sent.deposit);
  let value: bigint;

  if (kind === ENTRY_KIND.CONTRACT_CALL) {
    // What a call moves: its deposit, and what it transfers to another
    // account. A record that names neither pays its contract its amount.
    if (!named && to === null) deposit = amount;
    value = deposit + (to !== null && !own.has(to) ? amount : 0n);
  } else {
    value = deposit > 0n ? deposit : amount;
  }

  const counterparty = (way: Direction): string | null => {
    if (way === "in") return from;
    if (kind === ENTRY_KIND.CONTRACT_CALL) return deposit > 0n && contractId ? contractId : to !== null && !own.has(to) ? to : null;

    return to;
  };

  return {
    blockHash: textOf(sent.blockHash),
    blockHeight: heightOf(sent.blockHeight),
    bridge: bridgeFactsOf(sent.bridge),
    contractId,
    counterparty,
    direction,
    error: textOf(sent.error),
    fee: luxOrNull(sent.feePaid),
    fnName,
    gasLimit: luxOrNull(sent.gasLimit),
    gasPrice: luxOrNull(sent.gasPrice),
    gasSpent: luxOrNull(sent.gasSpent),
    // Whether it says what it moves: else the chain's value stands.
    hasValue: (sent.amount !== undefined && sent.amount !== null) || named,
    kind,
    memo: textOf(sent.memo),
    privacy: sent.privacy === "public" || sent.privacy === "shielded" ? sent.privacy : null,
    profileIndex: typeof sent.profileIndex === "number" && Number.isFinite(sent.profileIndex) ? sent.profileIndex : null,
    submittedAt: timeOf(sent.submittedAt),
    time: timeOf(sent.timestamp) ?? timeOf(sent.finalizedAt) ?? timeOf(sent.executedAt) ?? timeOf(sent.submittedAt),
    toName: textOf(sent.toName),
    value,
    ...sentStatus(sent, now),
  };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** The filter a row is under. */
function categoryOf({ bridge, direction, kind, route, sozu }: { kind: EntryKind | null; direction: Direction; sozu: unknown; bridge: unknown; route: unknown }): ActivityCategory {
  if (kind !== null && STAKING.includes(kind)) return "staking";
  if (kind !== null && SHIELDING.includes(kind)) return "other";
  if (sozu) return "staking";
  if (bridge || route) return "bridge";
  if (kind === null || direction === "self") return "other";

  return direction === "in" ? "received" : "sent";
}

/**
 * What a call to DuskEVM's bridge or Portal did for the account: DUSK it
 * received is a withdrawal's, DUSK it sent a deposit, as is a call that
 * reads as one; else the proof or the claim its call, or its function,
 * names.
 */
function bridgeOf({ call, direction, fnName, value }: { direction: Direction; value: bigint; fnName: string | null; call: CallFacts | null }): ActivityBridge {
  const step: BridgeStep =
    direction === "in"
      ? "withdrawal"
      : value > 0n || call?.kind === "deposit"
        ? "deposit"
        : call?.kind === "prove" || fnName === BRIDGE_FUNCTIONS.prove
          ? "proof"
          : call?.kind === "claim" || (fnName !== null && CLAIMS.includes(fnName))
            ? "claim"
            : "call";
  const withdrawal = call && call.kind !== "deposit" ? call : null;
  const hash = withdrawal ? String(withdrawal.hash ?? "").toLowerCase() : "";
  const to = call?.kind === "deposit" ? call.to : null;

  return {
    amount: call ? luxOrNull(call.amount) : null,
    arrival: null,
    claim: null,
    claimed: false,
    hash: isHexText(hash, EVM_HASH) ? hash : null,
    nonce: withdrawal ? textOf(withdrawal.withdrawal) : null,
    recipient: withdrawal ? textOf(withdrawal.recipient) : null,
    step,
    to: isHexText(to, EVM_ADDRESS) ? to : null,
  };
}

/** What the app's hook says of a call, its own error a call it doesn't read. */
function nameFactsOf(hook: ActivityInput["nameCall"], call: { contractId: string; fnName: string }, kept: ReadEntry | SentTransaction): NameFacts | null {
  try {
    const facts = hook?.(call, kept);

    return facts && typeof facts === "object" && typeof facts.kind === "string" ? facts : null;
  } catch {
    return null;
  }
}

/**
 * Whether `later` comes after `row` in the account's activity: by their
 * blocks, else by their times, else a row not in a block yet comes after
 * one that is.
 */
function comesAfter(later: ActivityRow, row: ActivityRow): boolean {
  if (later.blockHeight !== null && row.blockHeight !== null) return later.blockHeight > row.blockHeight;
  if (later.time !== null && row.time !== null) return later.time > row.time;

  return later.blockHeight === null && row.blockHeight !== null;
}

/**
 * The account's rows, one per transaction, newest first: by time, else by
 * the time its height gives, then by height, then by hash. A send of
 * another profile is left out, and a settled one shows with the chain's row
 * alone.
 */
export function activityRows({
  public: entries,
  shielded,
  pending,
  account = null,
  address = null,
  profileIndex = null,
  network = null,
  pools,
  names,
  nameCall,
  claims,
  arrivals,
  state = null,
  now = Date.now(),
}: ActivityInput = {}): ActivityRow[] {
  const net = resolveNetwork(network);
  const poolList = pools === undefined || pools === null ? [] : Array.from(pools);
  const own: ReadonlySet<string> = new Set([account, address].flatMap((id) => (typeof id === "string" && id !== "" ? [id] : [])));
  const chain = new Map<string, { entry?: ReadEntry; shielded?: ShieldedEntry }>();

  for (const entry of entries ?? []) {
    const hash = lower(entry?.hash);

    if (hash && !chain.has(hash)) chain.set(hash, { entry });
  }

  for (const entry of shielded ?? []) {
    const hash = lower(entry?.hash);
    const known = hash ? chain.get(hash) : undefined;

    if (!hash) continue;
    if (!known) chain.set(hash, { shielded: entry });
    else known.shielded ??= entry;
  }

  const sends = new Map<string, SentTransaction>();

  for (const sent of pending ?? []) {
    const hash = lower(sent?.hash);
    const idx = sent?.profileIndex;
    const otherProfile = idx !== undefined && idx !== null && profileIndex !== undefined && profileIndex !== null && Number(idx) !== Number(profileIndex);

    // A send kept only for what the chain's row lacks shows with that row.
    if (!hash || otherProfile || sends.has(hash) || (sent.settled && !chain.has(hash))) continue;
    sends.set(hash, sent);
  }

  const rows: ActivityRow[] = [];
  const calls = new Map<ActivityRow, CallFacts | null>();
  const blockTimes = new Map<number, number>();

  for (const hash of new Set([...chain.keys(), ...sends.keys()])) {
    const known = chain.get(hash);
    const sent = sends.get(hash) ?? null;
    const c = known?.entry ? publicFacts(known.entry, known.shielded) : known?.shielded ? shieldedFacts(known.shielded) : null;
    const s = sent ? sentFacts(sent, own, now) : null;
    const contractId = c?.contractId ?? s?.contractId ?? null;
    const fnName = c?.fnName ?? s?.fnName ?? null;
    const direction: Direction = c ? c.direction : (s?.direction ?? "out");
    // The chain's kind when it names a shield, an unshield or a stake
    // operation; else what the wallet sent, which the chain may name less
    // closely. A call of the transfer contract's convert that isn't coming
    // back is a shield.
    let kind = c?.kind && !GENERIC.includes(c.kind) ? c.kind : (s?.kind ?? c?.kind ?? null);

    if (kind === ENTRY_KIND.CONTRACT_CALL && contractId === TRANSFER_CONTRACT && fnName === "convert" && direction !== "in") kind = ENTRY_KIND.SHIELD;

    const counterparty = c?.counterparty ?? s?.counterparty(direction) ?? null;
    // Unless it went through, its value didn't move on chain: what it was sent with shows.
    const value = !c ? (s?.value ?? 0n) : c.success === true || !s?.hasValue ? c.value : s.value;
    let status: ActivityStatus = "unknown";
    let error: string | null = null;
    let dropped = false;

    if (c && c.success !== null) {
      status = c.success ? "executed" : "failed";
      error = c.error;
    } else if (s && c) {
      // Final on chain: the outcome the wallet saw it end with, else unknown until its details come.
      status = s.status === "executed" || s.status === "failed" ? s.status : "unknown";
      error = s.status === "failed" ? s.error : null;
    } else if (s) {
      ({ dropped, status } = s);
      error = s.error;
    }

    const route =
      kind !== ENTRY_KIND.TRANSFER || (direction !== "in" && direction !== "out") || !counterparty
        ? null
        : c?.route !== null && c?.route !== undefined && c.kind === ENTRY_KIND.TRANSFER && c.direction === direction && c.counterparty === counterparty
          ? c.route
          : net
            ? routeForAccount(net, counterparty, direction)
            : null;
    const sozuCall = Boolean(c?.sozu) || Boolean(net && isSozuCall(net, { contractId, fnName }, { pools: poolList }));
    const call = c?.bridge ?? s?.bridge ?? null;
    const touchesBridge =
      (Boolean(call) || Boolean(net && [contractId, counterparty].some((id) => isBridgeContract(net, id)))) &&
      // What came in from an account isn't the bridge's, whatever its
      // transaction called: a gas refund from another account's call to the
      // bridge is a transfer from that account.
      !(direction === "in" && isAccount(counterparty));
    const bridge = touchesBridge ? bridgeOf({ call, direction, fnName, value }) : null;
    let named: ActivityRow["nameCall"] = null;

    if (nameCall && kind === ENTRY_KIND.CONTRACT_CALL && contractId) {
      const asked = { contractId, fnName: fnName ?? "" };
      const fromChain = known?.entry ? nameFactsOf(nameCall, asked, known.entry) : null;
      const fromSent = sent ? nameFactsOf(nameCall, asked, sent) : null;
      const facts = fromChain ?? fromSent;
      const pick = (field: "name" | "reservation"): string | null => textOf(fromChain?.[field] !== undefined ? fromChain[field] : fromSent?.[field]);

      if (facts) named = { kind: facts.kind, name: pick("name"), reservation: pick("reservation") };
    }

    const verified = counterparty ? names?.get(counterparty) : undefined;
    const sozu = sozuCall ? (fnName === SOZU_FN.UNSTAKE ? "unstake" : "stake") : null;
    const row: ActivityRow = {
      blockHash: c ? c.blockHash : (s?.blockHash ?? null),
      blockHeight: c ? c.blockHeight : (s?.blockHeight ?? null),
      bridge,
      category: categoryOf({ bridge, direction, kind, route, sozu }),
      contractId,
      counterparty,
      counterpartyName: typeof verified === "string" ? verified : null,
      detailsAt: c?.detailsAt ?? null,
      direction,
      dropped,
      entry: known?.entry ?? null,
      error,
      fee: c && c.success !== null ? c.fee : (c?.fee ?? s?.fee ?? null),
      fnName,
      gasLimit: c?.gasLimit ?? s?.gasLimit ?? null,
      gasPrice: c?.gasPrice ?? s?.gasPrice ?? null,
      gasSpent: c && c.success !== null ? c.gasSpent : (c?.gasSpent ?? s?.gasSpent ?? null),
      hash,
      incomplete: false,
      kind,
      memo: c?.memo ?? s?.memo ?? null,
      nameCall: named,
      privacy: s?.privacy ?? (kind === ENTRY_KIND.UNSHIELD && known?.shielded ? "shielded" : c?.privacy) ?? "public",
      profileIndex: s?.profileIndex ?? null,
      route,
      sent,
      source: known?.entry ? "public" : known?.shielded ? "shielded" : "sent",
      sozu,
      status,
      submittedAt: s?.submittedAt ?? null,
      success: c ? c.success : null,
      time: c?.time ?? s?.time ?? null,
      toName: s?.toName ?? null,
      value,
    };

    if (c?.time !== null && c?.time !== undefined && c.blockHeight !== null && !blockTimes.has(c.blockHeight)) blockTimes.set(c.blockHeight, c.time);

    calls.set(row, call);
    rows.push(row);
  }

  // The rows of one block share its time.
  for (const row of rows) {
    if (row.time === null && row.blockHeight !== null) row.time = blockTimes.get(row.blockHeight) ?? null;
    row.incomplete = row.time === null || (row.source === "public" && row.success === null);
  }

  nameReservations(rows);
  settleWithdrawals(rows, calls, claims, arrivals);

    const sortTime = (row: ActivityRow): number =>
    row.time ?? (state && timeOf(state.headAt) !== null && Number.isFinite(state.finalized) && row.blockHeight !== null ? state.headAt - Math.max(0, state.finalized - row.blockHeight) * BLOCK_MS : 0);

  return rows.sort((a, b) => sortTime(b) - sortTime(a) || (b.blockHeight ?? 0) - (a.blockHeight ?? 0) || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
}

/** Names each reservation by a registration after it with the same reservation. */
function nameReservations(rows: ActivityRow[]): void {
  const registrations = rows.filter((row) => row.nameCall?.kind === "registration" && row.nameCall.reservation && row.nameCall.name);

  if (!registrations.length) return;

  for (const row of rows) {
    const reservation = row.nameCall?.kind === "reservation" && !row.nameCall.name ? row.nameCall.reservation : null;
    const by = reservation ? registrations.find((r) => r.nameCall?.reservation === reservation && comesAfter(r, row)) : undefined;

    if (by && row.nameCall) row.nameCall = { ...row.nameCall, name: by.nameCall?.name ?? null };
  }
}

/**
 * A proof's withdrawal, claimed by a claim of this activity that went
 * through, is on its way or is on chain, or as the app read it; and a
 * deposit's arrival on DuskEVM.
 */
function settleWithdrawals(rows: ActivityRow[], calls: Map<ActivityRow, CallFacts | null>, claims: ActivityInput["claims"], arrivals: ActivityInput["arrivals"]): void {
  const claimed = new Set<string>();

  for (const row of rows) {
    const call = calls.get(row);
    // A claim that went through, is on its way, or is on chain, its outcome to be read.
    const claiming = row.status === "executed" || row.status === "pending" || (row.status === "unknown" && row.source !== "sent");

    if (call?.kind === "claim" && claiming && row.bridge?.nonce) claimed.add(row.bridge.nonce);
  }

  for (const row of rows) {
    const { bridge } = row;

    if (!bridge) continue;

    if (calls.get(row)?.kind === "prove") {
      const read = bridge.hash ? (claims?.get(bridge.hash) ?? null) : null;

      bridge.claim = read && typeof read === "object" ? read : null;
      bridge.claimed = Boolean((bridge.nonce && claimed.has(bridge.nonce)) || bridge.claim?.claimed === true);
    }

    const arrival = bridge.step === "deposit" && bridge.to && row.status === "executed" ? arrivals?.get(row.hash) : undefined;
    const arrived = arrival?.hash;

    if (arrival && isHexText(arrived, EVM_HASH)) bridge.arrival = { at: timeOf(arrival.at), hash: arrived };
  }
}

/** Whether a send adds to the chain's row what the chain doesn't say. */
const addsToChainRow = (sent: SentTransaction): boolean =>
  // The shielded history has neither a shielded send's recipient nor its memo, and
  // the public one neither a token's amount nor its recipient.
  Boolean(textOf(sent.toName) || (sent.privacy === "shielded" && (textOf(sent.memo) || textOf(sent.to))) || prop(sent.asset, "type") === "DRC20");

/**
 * The sends the chain's histories now have the outcome of, once: `drop`,
 * the hashes of those its rows say all of, for the app to forget; `keep`,
 * the others, marked settled, for the app to keep for what they add. Sends
 * settled before, those the chain has no outcome of yet, and those `keeps`
 * throws for are in neither.
 */
export function settleSends({ public: entries, shielded, pending, keeps }: SettleInput = {}): { keep: SentTransaction[]; drop: string[] } {
  const adds = typeof keeps === "function" ? keeps : addsToChainRow;
  const chain: ReadonlyArray<{ hash: string; success: boolean | null }> = [...(entries ?? []), ...(shielded ?? [])];
  const outcome = new Set(chain.filter((entry) => typeof entry?.success === "boolean").map((entry) => lower(entry.hash)));
  // A failed transaction moved nothing: its row shows what the send tried to.
  const failed = new Set(chain.filter((entry) => entry?.success === false).map((entry) => lower(entry.hash)));
  const keep: SentTransaction[] = [];
  const drop: string[] = [];

  for (const sent of pending ?? []) {
    if (!sent || sent.settled || !outcome.has(lower(sent.hash))) continue;

    let kept: boolean;

    try {
      kept = Boolean(adds(sent)) || (failed.has(lower(sent.hash)) && (luxOrNull(sent.amount) ?? 0n) > 0n);
    } catch {
      // Not judged: left as it is, for the next run.
      continue;
    }

    if (kept) keep.push({ ...sent, settled: true });
    else drop.push(sent.hash);
  }

  return { drop, keep };
}

/** "From an address not in your contacts": what a memo on a payment from an address that isn't one of the wallet's profiles or contacts is shown under. */
export const MEMO_FROM_UNKNOWN = "From an address not in your contacts";

/**
 * Whether an address is one of the wallet's own or a contact's: a profile's
 * public account or shielded address (`account`, `address`), or the address
 * a contact is saved with (`address`), as written. False for none.
 */
export function knownCounterparty<P extends { account?: unknown; address?: unknown }, C extends { address?: unknown }>(
  address: unknown,
  { contacts = [], profiles = [] }: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined } = {}
): boolean {
  const idOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const id = idOf(address);

  if (!id) return false;

  const is = (each: unknown): boolean => idOf(each) === id;

  return profiles.some((profile) => is(prop(profile, "account")) || is(prop(profile, "address"))) || contacts.some((contact) => is(prop(contact, "address")));
}

/**
 * Attribute an incoming memo from an unknown sender to its verified .dusk name or
 * `MEMO_FROM_UNKNOWN`. Present it as quoted, untrusted text without links. Returns null
 * for known senders, outgoing rows and empty memos.
 */
export function sendersMemo<P extends { account?: unknown; address?: unknown }, C extends { address?: unknown }>(
  row: ActivityRow | null | undefined,
  among: { profiles?: ReadonlyArray<P> | undefined; contacts?: ReadonlyArray<C> | undefined } = {}
): { memo: string; from: string } | null {
  const memo = row?.memo ?? "";

  // A payment that came in, with a memo: one the account sent, or made itself, is in its own words.
  if (!row || row.category !== "received" || !memo.trim() || knownCounterparty(row.counterparty, among)) return null;

  return { from: row.counterpartyName ? `From ${row.counterpartyName}` : MEMO_FROM_UNKNOWN, memo };
}
