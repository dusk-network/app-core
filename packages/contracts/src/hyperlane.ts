import { decodeBase58, isMoonlightKey, keccak256, toHex, type ContractId } from "@dusk-network/primitives";
import { addressBytes, contractAt, contractBytes, decodeU32, encodeU32, encodeU64, positiveAmount, rawKey, view, type Bytes, type Integer } from "./bytes.js";

export { decodeStakeKey as decodeClaimPendingFor, encodeStakeKey as encodeClaimPendingFor } from "./stake.js";
export {
  encodeU32 as encodeEnrolledRouter, decodeU32 as decodeStateVersion, contractBytes as encodeRecipientHash,
  contractBytes as encodeMailboxRouteId, contractBytes as encodeMessageId,
};

/** Hyperlane hashes the compressed key. The Portal submitter uses a different representation. */
export function duskRecipientHash(account: string): `0x${string}` {
  const compressed = isMoonlightKey(account) && decodeBase58(account);
  if (!compressed) throw new TypeError("Invalid Moonlight account");
  return `0x${toHex(keccak256(compressed))}`;
}

export function decodeEnrolledRouter(bytes: Uint8Array): `0x${string}` {
  view(bytes, 32);
  return `0x${toHex(bytes)}`;
}

export function decodeWrappedToken(bytes: Uint8Array): ContractId {
  view(bytes, 32);
  return contractAt(bytes, 0);
}

export function encodeTransferRemote(recipient: string, destination: Integer, amount: Integer): Bytes {
  const address = addressBytes(recipient);
  if (!address.some(Boolean)) throw new RangeError("Zero recipient");
  const bytes = new Uint8Array(48);
  bytes.set(address, 12);
  bytes.set(encodeU32(destination), 32);
  bytes.set(positiveAmount(amount), 40);
  return bytes;
}

export { encodeTransferRemote as encodeQuoteTransferRemote };

export function encodeHyperlaneAccount(account: string): Bytes {
  return Uint8Array.of(0, ...rawKey(account));
}

export function encodeHyperlaneContract(id: string): Bytes {
  const bytes = new Uint8Array(194);
  bytes[0] = 2;
  bytes.set(contractBytes(id), 1);
  return bytes;
}

export function encodeAllowanceArgs(account: string, spender: string): Bytes {
  const bytes = new Uint8Array(388);
  bytes.set(encodeHyperlaneContract(spender), 194);
  bytes.set(encodeHyperlaneAccount(account));
  return bytes;
}

export function encodeApproveArgs(spender: string, amount: Integer): Bytes {
  const bytes = new Uint8Array(208);
  bytes.set(encodeU64(amount));
  bytes.set(encodeHyperlaneContract(spender), 8);
  return bytes;
}

export function decodeMailboxEventId(bytes: Uint8Array): { message_id: number[] } {
  view(bytes, 32);
  return { message_id: [...bytes] };
}
