import { type ContractId, type EvmAddress } from "@dusk-network/primitives";
import {
  addressAt, addressBytes, aligned, contractAt, contractBytes, decodeBool, decodeU32, decodeU64, decodeU256,
  encodeU32, encodeU256, isUint8Array, positiveAmount, prefix, rootOf, unsigned, vector, view, type Bytes, type Integer,
} from "./bytes.ts";

// Portal, factory, registry and game hub methods sharing a scalar ABI.

/** Encode arguments for `finalizedWithdrawals(withdrawalHash)`. */
export const encodeFinalizedWithdrawals: (id: string) => Bytes = contractBytes;
/** Decode the boolean result of `finalizedWithdrawals`. */
export const decodeFinalizedWithdrawals: (bytes: Uint8Array) => boolean = decodeBool;
/** Encode arguments for `numProofSubmitters(withdrawalHash)`. */
export const encodeNumProofSubmitters: (id: string) => Bytes = contractBytes;
/** Decode the count returned by `numProofSubmitters`. */
export const decodeNumProofSubmitters: (bytes: Uint8Array) => bigint = decodeU256;
/** Encode arguments for `disputeGameBlacklist(gameProxy)`. */
export const encodeDisputeGameBlacklist: (address: string) => Bytes = addressBytes;
/** Decode the boolean result of `disputeGameBlacklist`. */
export const decodeDisputeGameBlacklist: (bytes: Uint8Array) => boolean = decodeBool;
/** Decode the game type returned by `respectedGameType`. */
export const decodeRespectedGameType: (bytes: Uint8Array) => number = decodeU32;
/** Decode the delay in seconds returned by `proofMaturityDelaySeconds`. */
export const decodeProofMaturityDelaySeconds: (bytes: Uint8Array) => bigint = decodeU256;
/** Decode the delay in seconds returned by `disputeGameFinalityDelaySeconds`. */
export const decodeDisputeGameFinalityDelaySeconds: (bytes: Uint8Array) => bigint = decodeU256;
/** Decode the total dispute game count returned by `gameCount`. */
export const decodeGameCount: (bytes: Uint8Array) => bigint = decodeU256;
/** Encode arguments for `gameAtIndex(index)`. */
export const encodeGameAtIndex: (value: Integer) => Bytes = encodeU256;
/** Encode arguments for `gameMetadataAtIndex(index)`. */
export const encodeGameMetadataAtIndex: (value: Integer) => Bytes = encodeU256;
/** Encode arguments for `gameContractId(gameProxy)`. */
export const encodeGameContractId: (address: string) => Bytes = addressBytes;
/** Encode arguments for `virtualGameHubId(gameType)`. */
export const encodeVirtualGameHubId: (value: Integer) => Bytes = encodeU32;
/** Encode arguments for `isGameProper(gameProxy)`. */
export const encodeIsGameProper: (address: string) => Bytes = addressBytes;
/** Decode the boolean result of `isGameProper`. */
export const decodeIsGameProper: (bytes: Uint8Array) => boolean = decodeBool;
/** Encode arguments for `isGameRespected(gameProxy)`. */
export const encodeIsGameRespected: (address: string) => Bytes = addressBytes;
/** Decode the boolean result of `isGameRespected`. */
export const decodeIsGameRespected: (bytes: Uint8Array) => boolean = decodeBool;
/** Decode the Unix timestamp returned by `respectedGameTypeUpdatedAt`. */
export const decodeRespectedGameTypeUpdatedAt: (bytes: Uint8Array) => bigint = decodeU64;
/** Decode the maximum clock duration in seconds returned by `maxClockDuration`. */
export const decodeMaxClockDuration: (bytes: Uint8Array) => bigint = decodeU64;
/** Encode arguments for `createdAtForGame(gameProxy)`. */
export const encodeCreatedAtForGame: (address: string) => Bytes = addressBytes;
/** Decode the creation timestamp returned by `createdAtForGame`. */
export const decodeCreatedAtForGame: (bytes: Uint8Array) => bigint = decodeU64;
/** Encode arguments for `resolvedAtForGame(gameProxy)`. */
export const encodeResolvedAtForGame: (address: string) => Bytes = addressBytes;
/** Decode the resolution timestamp returned by `resolvedAtForGame`. */
export const decodeResolvedAtForGame: (bytes: Uint8Array) => bigint = decodeU64;
/** Encode arguments for `statusForGame(gameProxy)`. */
export const encodeStatusForGame: (address: string) => Bytes = addressBytes;

/** Encode an empty (zero-argument) contract read payload. */
function empty(): Bytes {
  return new Uint8Array();
}

/** Encode zero-argument call payload for `respectedGameType()`. */
export const encodeRespectedGameType: () => Bytes = empty;
/** Encode zero-argument call payload for `proofMaturityDelaySeconds()`. */
export const encodeProofMaturityDelaySeconds: () => Bytes = empty;
/** Encode zero-argument call payload for `disputeGameFinalityDelaySeconds()`. */
export const encodeDisputeGameFinalityDelaySeconds: () => Bytes = empty;
/** Encode zero-argument call payload for `gameCount()`. */
export const encodeGameCount: () => Bytes = empty;
/** Encode zero-argument call payload for `respectedGameTypeUpdatedAt()`. */
export const encodeRespectedGameTypeUpdatedAt: () => Bytes = empty;
/** Encode zero-argument call payload for `maxClockDuration()`. */
export const encodeMaxClockDuration: () => Bytes = empty;

/** Encode arguments for `proofSubmitters(withdrawalHash, index)`. */
export function encodeProofSubmitters(hash: string, index: Integer): Bytes {
  return Uint8Array.of(...contractBytes(hash), ...encodeU256(index));
}

/** Decode a 20-byte proof submitter EVM address returned by `proofSubmitters`. */
export function decodeProofSubmitters(bytes: Uint8Array): EvmAddress {
  view(bytes, 20);
  return addressAt(bytes, 0);
}

/** Encode arguments for `provenWithdrawals` / `checkWithdrawal(withdrawalHash, submitter)`. */
export function encodeProvenWithdrawals(hash: string, submitter: string): Bytes {
  return Uint8Array.of(...contractBytes(hash), ...addressBytes(submitter));
}

/** Decode a 32-byte `(disputeGameProxy, timestamp)` tuple returned by `provenWithdrawals`. */
export function decodeProvenWithdrawals(bytes: Uint8Array): [EvmAddress, bigint] {
  const data = view(bytes, 32);
  return [addressAt(bytes, 0), data.getBigUint64(24, true)];
}

/** Encode arguments for `checkWithdrawal(withdrawalHash, submitter)`. */
export const encodeCheckWithdrawal: (hash: string, submitter: string) => Bytes = encodeProvenWithdrawals;

/** Verify an empty 0-byte success return from `checkWithdrawal`. */
export function decodeCheckWithdrawal(bytes: Uint8Array): void {
  view(bytes, 0);
}

/** Decode a 32-byte `(gameType, timestamp, proxy)` tuple returned by `gameAtIndex`. */
export function decodeGameAtIndex(bytes: Uint8Array): [number, bigint, EvmAddress] {
  const data = view(bytes, 32);
  return [data.getUint32(8, true), data.getBigUint64(0, true), addressAt(bytes, 12)];
}

/** Decode a non-zero 32-byte game hub contract ID. */
export function decodeGameContractId(bytes: Uint8Array): ContractId {
  view(bytes, 32);
  if (!bytes.some(Boolean)) throw new RangeError("Zero game hub ID");
  return contractAt(bytes, 0);
}

/** Decode a non-zero 32-byte virtual game hub contract ID. */
export const decodeVirtualGameHubId: (bytes: Uint8Array) => ContractId = decodeGameContractId;

/** Decode a 1-byte dispute game status (`0` in progress, `1` challenger wins, `2` defender wins). */
export function decodeStatusForGame(bytes: Uint8Array): 0 | 1 | 2 {
  const status = view(bytes, 1).getUint8(0);
  if (status !== 0 && status !== 1 && status !== 2) throw new RangeError("Unknown game status");
  return status;
}

function word(bytes: Uint8Array, at: number): Uint8Array {
  return bytes.subarray(at, at + 32);
}

/** Decode `(rootClaim, l2BlockHash, l2SequenceNumber, extraData)` returned by `gameMetadataAtIndex`. */
export function decodeGameMetadataAtIndex(bytes: Uint8Array): [claim: Uint8Array, hash: Uint8Array, sequence: bigint, extra: Uint8Array] {
  const root = rootOf(bytes, 104, 4);
  const extra = bytes.subarray(0, prefix(bytes, root + 96, root, 4));
  const explicit = decodeU256(word(bytes, root + 64));
  const sequence = explicit || (extra.length >= 32 ? decodeU256(word(extra, 0)) : 0n);
  return [word(bytes, root), word(bytes, root + 32), sequence, extra];
}

/** Encode arguments for `findLatestGames(gameType, startIndex, count)`. */
export function encodeFindLatestGames(gameType: Integer, from: Integer, count: Integer): Bytes {
  return Uint8Array.of(...encodeU256(from), ...encodeU32(gameType), ...encodeU256(count));
}

/** Dispute game summary entry decoded from `findLatestGames`. */
export type LatestGame = {
  index: bigint;
  metadata: Uint8Array;
  root_claim: Uint8Array;
  timestamp: bigint;
  extra_data: Uint8Array;
};

/** Inner payloads are packed in order before the array, with a single alignment gap. */
function packed(bytes: Uint8Array, at: number, end: number, expected: number): Uint8Array {
  const { start, length } = vector(bytes, at, end);
  if (start !== expected) throw new RangeError("Overlapping or misplaced vector");
  return bytes.subarray(start, start + length);
}

/** Decode an archived vector of dispute games returned by `findLatestGames`. */
export function decodeLatestGames(bytes: Uint8Array, requestedCount: Integer): LatestGame[] {
  const at = rootOf(bytes, 8, 8);
  const { start, length } = vector(bytes, at, at, 112);
  if (length > unsigned(requestedCount, 256) || start + length * 112 !== at) throw new RangeError("Invalid game count");
  const data = view(bytes);
  const games: LatestGame[] = [];
  let next = 0;
  for (let i = 0; i < length; i++) {
    const record = start + i * 112;
    const extra_data = packed(bytes, record + 104, start, next);
    next += extra_data.length;
    games.push({
      index: decodeU256(word(bytes, record)), metadata: word(bytes, record + 32), root_claim: word(bytes, record + 64),
      timestamp: data.getBigUint64(record + 96, true), extra_data,
    });
  }
  if (aligned(next, 8) !== start) throw new RangeError("Invalid game data prefix");
  return games;
}

/** Decode an archived vector of dispute games returned by `findLatestGames`. */
export const decodeFindLatestGames: (bytes: Uint8Array, requestedCount: Integer) => LatestGame[] = decodeLatestGames;

/** A single byte vector before a zero-padded root. Its relative pointer is signed i32. */
function withData(data: Uint8Array, alignment: number, size: number, header: number): Bytes {
  if (!isUint8Array(data)) throw new TypeError("Expected bytes");
  const root = aligned(data.length, alignment);
  const at = root + header;
  if (at > 0x80000000) throw new RangeError("Data exceeds relative pointer range");
  const bytes = new Uint8Array(root + size);
  bytes.set(data);
  const out = view(bytes);
  out.setInt32(at, -at, true);
  out.setUint32(at + 4, data.length, true);
  return bytes;
}

/** Decoded arguments of a DuskEVM `depositETHToWithValue` bridge deposit call. */
export type Deposit = { amountLux: bigint; to: EvmAddress; minGasLimit: number; extraData: Uint8Array };

/** Encode rkyv arguments for DuskEVM `depositETHToWithValue`. */
export function encodeDepositETHToWithValue({ amountLux, to, minGasLimit = 200000, extraData = new Uint8Array() }: {
  amountLux: Integer; to: string; minGasLimit?: Integer; extraData?: Uint8Array;
}): Bytes {
  const fields = Uint8Array.of(...positiveAmount(amountLux), ...addressBytes(to), ...encodeU32(minGasLimit));
  const bytes = withData(extraData, 8, 40, 32);
  bytes.set(fields, bytes.length - 40);
  return bytes;
}

/** Decode rkyv arguments of a DuskEVM `depositETHToWithValue` bridge call. */
export function decodeDepositETHToWithValue(bytes: Uint8Array): Deposit {
  const root = rootOf(bytes, 40, 8);
  const data = view(bytes);
  const extraData = bytes.subarray(0, prefix(bytes, root + 32, root, 8));
  const amountLux = data.getBigUint64(root, true);
  if (!amountLux) throw new RangeError("Zero deposit");
  return { amountLux, to: addressAt(bytes, root + 8), minGasLimit: data.getUint32(root + 28, true), extraData };
}

/** OP Stack withdrawal transaction payload shared by prove and finalize calls. */
export type Withdrawal = { nonce: bigint; value: bigint; gasLimit: bigint; sender: string; target: string; data: Uint8Array };

/** Encode rkyv arguments for `finalizeWithdrawalTransaction`. */
export function encodeFinalizeWithdrawalTransaction(withdrawal: Withdrawal): Bytes {
  const { nonce, value, gasLimit, sender, target, data } = withdrawal;
  const amounts = Uint8Array.of(...encodeU256(nonce), ...encodeU256(value), ...encodeU256(gasLimit));
  const parties = Uint8Array.of(...addressBytes(sender), ...addressBytes(target));
  const bytes = withData(data, 4, 144, 96);
  bytes.set(amounts, bytes.length - 144);
  bytes.set(parties, bytes.length - 40);
  return bytes;
}

function withdrawalAt(bytes: Uint8Array, at: number, root: number, start: number): Withdrawal {
  const data = packed(bytes, at + 96, root, start);
  if (aligned(start + data.length, 4) !== root) throw new RangeError("Invalid withdrawal payload");
  return {
    nonce: decodeU256(word(bytes, at)), value: decodeU256(word(bytes, at + 32)), gasLimit: decodeU256(word(bytes, at + 64)),
    sender: addressAt(bytes, at + 104), target: addressAt(bytes, at + 124), data,
  };
}

/** Decode rkyv arguments of `finalizeWithdrawalTransaction`. */
export function decodeFinalizeWithdrawalTransaction(bytes: Uint8Array): Withdrawal {
  const root = rootOf(bytes, 144, 4);
  return withdrawalAt(bytes, root, root, 0);
}

/** Decode rkyv arguments of `finalizeWithdrawalTransactionExternalProof` including `proofSubmitter`. */
export function decodeFinalizeWithdrawalTransactionExternalProof(bytes: Uint8Array): Withdrawal & { proofSubmitter: EvmAddress } {
  const root = rootOf(bytes, 164, 4);
  return { ...withdrawalAt(bytes, root, root, 0), proofSubmitter: addressAt(bytes, root + 144) };
}

/** Decoded arguments of an OP Stack `proveWithdrawalTransaction` call. */
export type ProveWithdrawalArgs = {
  withdrawal: Withdrawal;
  disputeGameIndex: bigint;
  outputRootProof: { version: Uint8Array; stateRoot: Uint8Array; messagePasserStorageRoot: Uint8Array; latestBlockhash: Uint8Array };
  withdrawalProof: readonly Uint8Array[];
};

/** Node bytes, aligned node headers, withdrawal data, then the 312-byte root. */
export function decodeProveWithdrawalTransaction(bytes: Uint8Array): ProveWithdrawalArgs {
  const root = rootOf(bytes, 312, 4);
  const { start, length } = vector(bytes, root + 304, root, 8);
  const withdrawal = withdrawalAt(bytes, root + 160, root, start + length * 8);
  const withdrawalProof: Uint8Array[] = [];
  let next = 0;
  for (let i = 0; i < length; i++) {
    const node = packed(bytes, start + i * 8, start, next);
    withdrawalProof.push(node);
    next += node.length;
  }
  if (aligned(next, 4) !== start) throw new RangeError("Invalid proof data prefix");
  return {
    withdrawal, withdrawalProof, disputeGameIndex: decodeU256(word(bytes, root + 128)),
    outputRootProof: {
      version: word(bytes, root), stateRoot: word(bytes, root + 32),
      messagePasserStorageRoot: word(bytes, root + 64), latestBlockhash: word(bytes, root + 96),
    },
  };
}

function isZeroRange(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (bytes[i] !== 0) return false;
  return true;
}

/** Whether every alignment padding gap in an encoded `proveWithdrawalTransaction` payload is zero-filled. */
export function hasZeroProofPadding(bytes: Uint8Array, decoded: ProveWithdrawalArgs = decodeProveWithdrawalTransaction(bytes)): boolean {
  const root = bytes.length - 312;
  const { start, length } = vector(bytes, root + 304, root, 8);
  const nodeBytesEnd = decoded.withdrawalProof.reduce((sum, node) => sum + node.length, 0);
  const withdrawalDataEnd = start + length * 8 + decoded.withdrawal.data.length;
  return isZeroRange(bytes, nodeBytesEnd, start) && isZeroRange(bytes, withdrawalDataEnd, root);
}
