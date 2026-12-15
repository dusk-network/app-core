import { decodeBase58, isMoonlightKey, keccak256, toHex, type ContractId, type MoonlightKey } from "@dusk-network/primitives";
import { addressBytes, contractAt, contractBytes, decodeU32, encodeU32, encodeU64, positiveAmount, rawKey, view, type Bytes, type Integer } from "./bytes.ts";

import { decodeStakeKey, encodeStakeKey } from "./stake.ts";

/** Decode a 200-byte `claim_pending_for` argument into a Moonlight account key. */
export const decodeClaimPendingFor: (bytes: Uint8Array) => MoonlightKey = decodeStakeKey;
/** Encode a Moonlight account as a 200-byte `claim_pending_for` argument. */
export const encodeClaimPendingFor: (account: string) => Bytes = encodeStakeKey;
/** Encode a 32-bit EVM domain ID for `enrolled_router(domain)`. */
export const encodeEnrolledRouter: (value: Integer) => Bytes = encodeU32;
/** Decode the 32-bit `state_version` returned by a Hyperlane warp route contract. */
export const decodeStateVersion: (bytes: Uint8Array) => number = decodeU32;
/** Encode a 32-byte recipient hash argument. */
export const encodeRecipientHash: (id: string) => Bytes = contractBytes;
/** Encode a 32-byte Hyperlane mailbox route ID argument. */
export const encodeMailboxRouteId: (id: string) => Bytes = contractBytes;
/** Encode a 32-byte Hyperlane message ID argument. */
export const encodeMessageId: (id: string) => Bytes = contractBytes;

/** Hyperlane hashes the compressed key. The Portal submitter uses a different representation. */
export function duskRecipientHash(account: string): `0x${string}` {
  const compressed = isMoonlightKey(account) && decodeBase58(account);
  if (!compressed) throw new TypeError("Invalid Moonlight account");
  return `0x${toHex(keccak256(compressed))}`;
}

/** Decode a 32-byte enrolled Hyperlane router identifier as a `0x`-prefixed hex string. */
export function decodeEnrolledRouter(bytes: Uint8Array): `0x${string}` {
  view(bytes, 32);
  return `0x${toHex(bytes)}`;
}

/** Decode a 32-byte wrapped token contract ID. */
export function decodeWrappedToken(bytes: Uint8Array): ContractId {
  view(bytes, 32);
  return contractAt(bytes, 0);
}

/** Encode arguments for Hyperlane `transfer_remote` / `quote_transfer_remote`. */
export function encodeTransferRemote(recipient: string, destination: Integer, amount: Integer): Bytes {
  const address = addressBytes(recipient);
  if (!address.some(Boolean)) throw new RangeError("Zero recipient");
  const bytes = new Uint8Array(48);
  bytes.set(address, 12);
  bytes.set(encodeU32(destination), 32);
  bytes.set(positiveAmount(amount), 40);
  return bytes;
}

/** Encode arguments for Hyperlane `quote_transfer_remote`. */
export const encodeQuoteTransferRemote: (recipient: string, destination: Integer, amount: Integer) => Bytes = encodeTransferRemote;

/** Encode a Moonlight account in Hyperlane's 194-byte account-tagged principal layout. */
export function encodeHyperlaneAccount(account: string): Bytes {
  return Uint8Array.of(0, ...rawKey(account));
}

/** Encode a contract ID in Hyperlane's 194-byte contract-tagged principal layout. */
export function encodeHyperlaneContract(id: string): Bytes {
  const bytes = new Uint8Array(194);
  bytes[0] = 2;
  bytes.set(contractBytes(id), 1);
  return bytes;
}

/** Encode arguments for a Hyperlane token `allowance(account, spender)` read. */
export function encodeAllowanceArgs(account: string, spender: string): Bytes {
  const bytes = new Uint8Array(388);
  bytes.set(encodeHyperlaneContract(spender), 194);
  bytes.set(encodeHyperlaneAccount(account));
  return bytes;
}

/** Encode arguments for a Hyperlane token `approve(spender, amount)` call. */
export function encodeApproveArgs(spender: string, amount: Integer): Bytes {
  const bytes = new Uint8Array(208);
  bytes.set(encodeU64(amount));
  bytes.set(encodeHyperlaneContract(spender), 8);
  return bytes;
}

/** Decode a 32-byte Hyperlane mailbox event payload into a `{ message_id }` byte array. */
export function decodeMailboxEventId(bytes: Uint8Array): { message_id: number[] } {
  view(bytes, 32);
  return { message_id: [...bytes] };
}
