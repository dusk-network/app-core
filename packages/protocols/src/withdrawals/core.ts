/**
 * A withdrawal's values, its record on DuskEVM, its proof's pieces and the
 * checks a call to the Portal passes before it's handed over. Not an entry
 * point.
 *
 * @module
 */

import { hasZeroProofPadding } from "@dusk-network/contracts/codecs";
import type { Network, NetworkRef } from "@dusk-network/networks";
import { archivedVec, isAccount, isEvmAddress, isUint8Array, toHex } from "@dusk-network/primitives";
import { decodeEventLog, encodeAbiParameters, fromRlp, keccak256, parseAbi, toRlp } from "viem";

import { PROOF_NODES_AT, PROVE_ROOT, decodeBridgeCall, decodeWithdrawal, evmAddressOf, type ClaimCall, type DuskRecipient, type ProveCall, type WithdrawalFacts } from "../duskevm.ts";
import { resolveNetwork } from "../internal/network.ts";
import { listOf, prop } from "../internal/util.ts";
import type { Hex, L2Withdrawal, OutputProof, ReceiptWithdrawal, WaitReason, WithdrawalErrorCode, WithdrawalStatus } from "./types.ts";

/** `MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)`: DuskEVM's message passer recording a withdrawal. */
export const MESSAGE_PASSED_TOPIC = "0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054";

export const ZERO_ADDRESS: Hex = "0x0000000000000000000000000000000000000000";
export const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
export const MESSAGE_PASSER = "0x4200000000000000000000000000000000000016";

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MESSAGE_PASSED = parseAbi([
  "event MessagePassed(uint256 indexed nonce, address indexed sender, address indexed target, uint256 value, uint256 gasLimit, bytes data, bytes32 withdrawalHash)",
]);

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const REFUSALS: Readonly<Record<WithdrawalErrorCode, string>> = {
  "bad-hash": "Not a DuskEVM transaction hash",
  "not-found": "DuskEVM has no receipt of this transaction",
  failed: "The transaction failed on DuskEVM",
  "not-a-withdrawal": "Not a DUSK withdrawal on the bridge's route",
  gas: "The withdrawal's proof and claim need more gas than the bound",
  claimed: "The withdrawal is claimed already",
  proven: "This account has proved the withdrawal already",
  "no-proof": "No dispute game covers the withdrawal yet",
  "not-ready": "The withdrawal isn't ready to claim",
  "bad-call": "The encoded call doesn't read back as what it was built from",
};

/** A refusal, by its code, with the withdrawal's status where one was read. */
export class WithdrawalError extends Error {
  readonly code: WithdrawalErrorCode;
  /** The withdrawal's status, for "claimed", "proven" and "not-ready". */
  readonly status: WithdrawalStatus | null;
  /** Why it waits: the status's, or for "no-proof", "no-games" or "no-output". */
  readonly reason: WaitReason | null;

  constructor(
    code: WithdrawalErrorCode,
    message?: string,
    { cause, reason, status = null }: { status?: WithdrawalStatus | null | undefined; reason?: WaitReason | null | undefined; cause?: unknown } = {}
  ) {
    super(message ?? REFUSALS[code] ?? String(code), cause === undefined ? undefined : { cause });
    this.name = "WithdrawalError";
    this.code = code;
    this.status = status;
    this.reason = reason ?? status?.reason ?? null;
  }
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** A read's outcome, kept rather than thrown, for what reads together and is judged apart. */
export type Settled<T> = { value: T; error: null } | { value: null; error: Error };

export const settle = <T>(promise: Promise<T> | T): Promise<Settled<T>> =>
  Promise.resolve(promise).then(
    (value): Settled<T> => ({ error: null, value }),
    (error: unknown): Settled<T> => ({ error: asError(error), value: null })
  );

/** Whether a value is 0x and whole bytes in hex. */
export const isHex = (value: unknown): value is Hex => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value);

/** Bytes as a driver gives or takes them: 0x hex, a Uint8Array, an ArrayBuffer, or an array of numbers. */
export function bytesOf(value: unknown): number[] {
  if (typeof value === "string") {
    if (!isHex(value)) throw new TypeError("Expected 0x-prefixed byte hex");

    return Array.from({ length: (value.length - 2) / 2 }, (_, i) => parseInt(value.slice(2 + 2 * i, 4 + 2 * i), 16));
  }

  if (isUint8Array(value)) return Array.from(value);
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));

  if (Array.isArray(value)) {
    return listOf(value).map((byte) => {
      const n = Number(byte);

      if (!Number.isInteger(n) || n < 0 || n > 255) throw new TypeError("Expected bytes");

      return n;
    });
  }

  throw new TypeError("Expected bytes or byte hex");
}

export function fixedBytes(value: unknown, length: number): number[] {
  const bytes = bytesOf(value);

  if (bytes.length !== length) throw new RangeError(`Expected ${length} bytes, got ${bytes.length}`);

  return bytes;
}

export const hexOf = (bytes: ArrayLike<number>): Hex => `0x${toHex(bytes)}`;

/** A U256 as the contracts take it: 32 bytes, big-endian. */
export function u256Bytes(value: bigint): number[] {
  let rest = BigInt(value);

  if (rest < 0n || rest >= 1n << 256n) throw new RangeError("Not a U256");

  const out = new Array<number>(32).fill(0);

  for (let i = 31; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }

  return out;
}

/** A number from 32 big-endian bytes, as a U256 is written. */
export const bigOfBytes = (bytes: ArrayLike<number>): bigint => Array.from(bytes).reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);

/** Hex in lower case. */
export const lowerHex = (value: Hex): Hex => `0x${value.slice(2).toLowerCase()}`;

/** An address in lower case, from 20 bytes or their hex. */
export const addressHex = (value: unknown): Hex => hexOf(fixedBytes(value, 20));

/** An address's 20 bytes, whatever the case of its letters. */
export const addressBytes = (address: string): number[] => fixedBytes(address.toLowerCase(), 20);

/** An EVM address in lower case; a TypeError for anything else, and for a mixed-case one whose checksum is wrong. */
export function evmAddress(value: unknown, what: string): Hex {
  const text = typeof value === "string" ? value.trim() : "";

  if (!EVM_ADDRESS.test(text)) throw new TypeError(`${what} isn't an EVM address`);
  if (!isEvmAddress(text)) throw new TypeError(`${what}'s checksum is wrong`);

  return addressHex(text);
}

/** The Portal's address of the account whose proofs count: an EVM address, or the one DuskEVM gives a Dusk account; null for none. */
export function submitterOf(value: unknown): Hex | null {
  if (value === null || value === undefined || value === "") return null;

  const text = typeof value === "string" ? value.trim() : "";

  if (EVM_ADDRESS.test(text)) return evmAddress(text, "The submitter");
  if (!isAccount(text)) throw new TypeError("The submitter isn't a Dusk account or an EVM address");

  return addressHex(evmAddressOf(text));
}

export function requireSubmitter(value: unknown): Hex {
  const submitter = submitterOf(value);

  if (!submitter) throw new TypeError("A proof or a claim is for one account: pass its submitter");

  return submitter;
}

/** The Portal's address of the account a withdrawal pays, which proves and claims it by default; null for a contract. */
export const recipientSubmitter = (facts: WithdrawalFacts): Hex | null => (facts.recipient.kind === "account" ? addressHex(evmAddressOf(facts.recipient.account)) : null);

/** The network a reference names; a TypeError for one there's no file for. */
export function withdrawalNetwork(network: NetworkRef | null | undefined): Network {
  const net = resolveNetwork(network);

  if (!net || typeof net.chainId !== "number") throw new TypeError("Not one of the networks");

  return net;
}

/** A data driver's input, as JSON: big integers as their text. */
export const driverJson = (args: unknown): string =>
  args === undefined || args === null ? "null" : JSON.stringify(args, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item));

/** A block number as DuskEVM's RPC gives it, a hex quantity, or as a whole number; null for anything else. */
export function blockNumberOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;

  return typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value) ? BigInt(value) : null;
}

// ---------------------------------------------------------------------------
// A withdrawal, as DuskEVM recorded it
// ---------------------------------------------------------------------------

/** The topics of a log, as viem reads them: one at least, each 0x hex. Null for anything else. */
function topicsOf(log: unknown): [Hex, ...Hex[]] | null {
  const [first, ...rest] = listOf(prop(log, "topics"));

  return isHex(first) && rest.every(isHex) ? [first, ...rest] : null;
}

/**
 * The withdrawal a DuskEVM receipt records: its message passer's
 * `MessagePassed`, whose hash must be its own, on the network's bridge
 * route, as Dusk's L1 bridge pays it out. Throws a WithdrawalError:
 * "not-found" without a receipt, "failed" for a reverted one,
 * "not-a-withdrawal" for anything else.
 */
export function parseWithdrawalReceipt(network: NetworkRef, receipt: unknown): ReceiptWithdrawal {
  const net = withdrawalNetwork(network);

  if (!receipt) throw new WithdrawalError("not-found");

  const status = prop(receipt, "status");

  if (status === "0x0" || status === 0 || status === "reverted") throw new WithdrawalError("failed");

  const passer = String(net.duskEvm?.predeploys?.l2ToL1MessagePasser ?? MESSAGE_PASSER).toLowerCase();

  // The first MessagePassed of DuskEVM's message passer is the withdrawal.
  for (const log of listOf(prop(receipt, "logs"))) {
    if (String(prop(log, "address") ?? "").toLowerCase() !== passer) continue;
    if (String(listOf(prop(log, "topics"))[0] ?? "").toLowerCase() !== MESSAGE_PASSED_TOPIC) continue;

    let args;

    try {
      const data = prop(log, "data");
      const topics = topicsOf(log);

      if (!isHex(data) || !topics) throw new TypeError("Not a log's data and topics");

      args = decodeEventLog({ abi: MESSAGE_PASSED, data, topics }).args;
    } catch (cause) {
      throw new WithdrawalError("not-a-withdrawal", "Its MessagePassed event doesn't decode", { cause });
    }

    const withdrawal: L2Withdrawal = {
      data: lowerHex(args.data),
      gasLimit: args.gasLimit,
      nonce: args.nonce,
      sender: args.sender,
      target: args.target,
      value: args.value,
    };
    const facts = decodeWithdrawal(net, withdrawal);

    if (!facts) throw new WithdrawalError("not-a-withdrawal");

    // The event names its own hash: one that isn't the withdrawal's isn't its record.
    if (facts.hash !== args.withdrawalHash.toLowerCase()) {
      throw new WithdrawalError("not-a-withdrawal", "Its MessagePassed event's hash isn't the withdrawal's");
    }

    const block = prop(log, "blockNumber") ?? prop(receipt, "blockNumber");
    const hash = String(prop(log, "transactionHash") ?? prop(receipt, "transactionHash") ?? "").toLowerCase();

    if (block === undefined || block === null) throw new WithdrawalError("not-a-withdrawal", "Its receipt has no DuskEVM block");
    if (!isHex(hash)) throw new WithdrawalError("not-a-withdrawal", "Its receipt names no DuskEVM transaction");

    return { blockNumber: toBigInt(block), facts, transactionHash: hash, withdrawal, withdrawalHash: facts.hash };
  }

  throw new WithdrawalError("not-a-withdrawal", "It records no MessagePassed event");
}

/** A number as `BigInt` reads it, from what JSON gives. */
export function toBigInt(block: unknown): bigint {
  if (typeof block === "bigint" || typeof block === "number" || typeof block === "string" || typeof block === "boolean") return BigInt(block);

  throw new SyntaxError(`Cannot convert ${String(block)} to a BigInt`);
}

/** The withdrawal as the Portal's data driver takes it: its fields as bytes, the numbers as 32 big-endian bytes. */
export const withdrawalInput = (
  withdrawal: L2Withdrawal
): { data: number[]; gas_limit: number[]; nonce: number[]; sender: number[]; target: number[]; value: number[] } => ({
  data: bytesOf(withdrawal.data),
  gas_limit: u256Bytes(withdrawal.gasLimit),
  nonce: u256Bytes(withdrawal.nonce),
  sender: addressBytes(withdrawal.sender),
  target: addressBytes(withdrawal.target),
  value: u256Bytes(withdrawal.value),
});

/** A proof's arguments: the withdrawal, the game's index, the output root proof and the proof's nodes. */
export const proveInput = (withdrawal: L2Withdrawal, proof: OutputProof): unknown[] => [
  withdrawalInput(withdrawal),
  u256Bytes(proof.disputeGameIndex),
  {
    latest_blockhash: fixedBytes(proof.outputRootProof.latestBlockhash, 32),
    message_passer_storage_root: fixedBytes(proof.outputRootProof.messagePasserStorageRoot, 32),
    state_root: fixedBytes(proof.outputRootProof.stateRoot, 32),
    version: fixedBytes(proof.outputRootProof.version, 32),
  },
  proof.withdrawalProof.map((node) => bytesOf(node)),
];

// ---------------------------------------------------------------------------
// Proofs
// ---------------------------------------------------------------------------

/** Where the message passer keeps a withdrawal: its `sentMessages` slot. */
export const storageKey = (withdrawalHash: Hex): Hex => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [withdrawalHash, 0n]));

/** An output's root: the hash of its version, state root, message passer storage root and block hash. */
export const outputRootOf = (proof: OutputProof["outputRootProof"]): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
      [proof.version, proof.stateRoot, proof.messagePasserStorageRoot, proof.latestBlockhash]
    )
  );

type Rlp = Hex | readonly Rlp[];

function embeddedNode(item: Rlp): { node: readonly Rlp[]; rlp: Hex } | null {
  if (typeof item !== "string") return { node: item, rlp: toRlp(item) };
  if (!item.startsWith("0x") || item === "0x") return null;

  try {
    const decoded: Rlp = fromRlp(item);

    return typeof decoded === "string" ? null : { node: decoded, rlp: item };
  } catch {
    return null;
  }
}

/**
 * A storage proof that ends in a branch node gets the terminal node the
 * branch embeds for the key appended, as OP Stack clients do: the Portal's
 * verifier walks the same trie.
 */
export function withEmbeddedNode(path: Hex, proof: ReadonlyArray<Hex>): Hex[] {
  const tail = proof.at(-1);
  const last: Rlp | null = tail === undefined ? null : fromRlp(tail);

  if (last === null || typeof last === "string" || last.length !== 17) return [...proof];

  const nodes = [...proof];

  for (const item of last) {
    const embedded = embeddedNode(item);
    const head = embedded?.node[0];
    const suffix = typeof head === "string" ? head.slice(3) : null;

    if (embedded && suffix !== null && path.endsWith(suffix)) nodes.push(embedded.rlp);
  }

  return nodes;
}

/** The DuskEVM block an output of a game's extra data is of: its first 32 bytes; 0 without them. */
export const l2SequenceOf = (extraData: Uint8Array): bigint => (extraData.length < 32 ? 0n : bigOfBytes(extraData.subarray(0, 32)));

export function badCall(): never {
  throw new WithdrawalError("bad-call");
}

const sameRecipient = (a: DuskRecipient, b: DuskRecipient): boolean =>
  a.kind === "account" ? b.kind === "account" && a.account === b.account : b.kind === "contract" && a.contractId === b.contractId;

/**
 * What a Portal call's arguments say, as Dusk Wallet reads them: the
 * withdrawal they were built from, by its hash, on the bridge's route, and
 * for a proof the game, the output root proof and the proof's nodes too.
 * Anything else is no call to sign.
 */
export function checkedCall(
  net: Network,
  portal: string,
  fnName: string,
  fnArgs: Uint8Array,
  { facts, proof }: { facts: WithdrawalFacts; proof: OutputProof | null }
): ProveCall | ClaimCall {
  const call = decodeBridgeCall(net, { args: fnArgs, contractId: portal, fnName });

  if (
    !call ||
    call.kind === "deposit" ||
    call.kind !== (proof ? "prove" : "claim") ||
    call.hash !== facts.hash ||
    call.nonce !== facts.nonce ||
    call.amountWei !== facts.amountWei ||
    call.gasLimit !== facts.gasLimit ||
    call.from !== facts.from ||
    call.target !== facts.target ||
    !sameRecipient(call.recipient, facts.recipient) ||
    "proofSubmitter" in call
  ) {
    badCall();
  }

  if (proof) {
    if (call.kind !== "prove" || call.disputeGameIndex !== proof.disputeGameIndex || call.proofNodes !== proof.withdrawalProof.length) badCall();
    if (!hasZeroProofPadding(fnArgs)) badCall();

    const root = fnArgs.length - PROVE_ROOT;
    const { latestBlockhash, messagePasserStorageRoot, stateRoot, version } = proof.outputRootProof;

    [version, stateRoot, messagePasserStorageRoot, latestBlockhash].forEach((word, i) => {
      if (hexOf(fnArgs.subarray(root + 32 * i, root + 32 * (i + 1))) !== word.toLowerCase()) badCall();
    });

    const nodes = archivedVec(fnArgs, root + PROOF_NODES_AT, root, 8) ?? badCall();

    proof.withdrawalProof.forEach((node, i) => {
      const { length, start } = archivedVec(fnArgs, nodes.start + 8 * i, root) ?? badCall();

      if (hexOf(fnArgs.subarray(start, start + length)) !== node.toLowerCase()) badCall();
    });
  }

  return call;
}
