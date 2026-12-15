/**
 * Bytes as hex without 0x, and back, and the 32-byte IDs written so.
 *
 * @module
 */

import type { ContractId, TxHash } from "./brands.js";

const HEX_32 = /^[0-9a-f]{64}$/;

/** Whole bytes: no pattern takes the string itself, as a deployment's hex is megabytes long. */
const isHex = (text: string): boolean => text.length % 2 === 0 && !/[^0-9a-fA-F]/.test(text);

/** The bytes of hex without 0x, in any case. Throws a TypeError for anything else. */
export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (typeof hex !== "string" || !isHex(hex)) throw new TypeError("Not bytes in hex");

  const bytes = new Uint8Array(hex.length / 2);

  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);

  return bytes;
}

/** Bytes as lower-case hex without 0x. */
export const toHex = (bytes: ArrayLike<number>): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** 32 bytes in hex, with or without 0x and in any case, as 64 lower-case digits; null for anything else, spaces around it too. */
function hex32(value: unknown): string | null {
  const hex = typeof value === "string" ? value.toLowerCase().replace(/^0x/, "") : "";

  return HEX_32.test(hex) ? hex : null;
}

/** Whether a value is a contract ID as this package writes one: 64 lower-case hex digits, without 0x. */
export const isContractId = (value: unknown): value is ContractId => typeof value === "string" && HEX_32.test(value);

/** A contract ID from hex, with or without 0x and in any case, or null. Spaces around it aren't taken: that's the caller's to decide. */
export function parseContractId(value: unknown): ContractId | null {
  const hex = hex32(value);

  return isContractId(hex) ? hex : null;
}

/** Whether a value is a transaction's hash as this package writes one: 64 lower-case hex digits, without 0x. */
export const isTxHash = (value: unknown): value is TxHash => typeof value === "string" && HEX_32.test(value);

/** A transaction's hash from hex, with or without 0x and in any case, or null. */
export function parseTxHash(value: unknown): TxHash | null {
  const hex = hex32(value);

  return isTxHash(hex) ? hex : null;
}

/** An ID as the wallets' RPC and some contracts' JSON write it, with 0x. */
export const toWireHex = (id: ContractId | TxHash): `0x${string}` => `0x${id}`;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The text of UTF-8 bytes in hex. Throws a TypeError for what isn't hex or isn't UTF-8. */
export const decodeUtf8 = (hex: string): string => utf8.decode(fromHex(hex));

/**
 * Where an rkyv `Vec<T>`'s items start, and how many there are: a relative
 * pointer and a length at `at`. Its items must end before `end`, the archive's
 * root. Null when they don't, for the caller to refuse in its own words.
 */
export function archivedVec(bytes: Uint8Array, at: number, end: number, itemSize = 1): { length: number; start: number } | null {
  if (!Number.isSafeInteger(at) || at < 0 || at + 8 > bytes.length) return null;
  if (!Number.isSafeInteger(end) || end < 0 || end > bytes.length || !Number.isSafeInteger(itemSize) || itemSize < 1) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = at + view.getInt32(at, true);
  const length = view.getUint32(at + 4, true);

  return start < 0 || start + length * itemSize > end ? null : { length, start };
}

/**
 * A memo's bytes, given as hex, as UTF-8 text; "" for none, and for bytes
 * that aren't UTF-8: an address or a hash is read from text only.
 */
export function memoText(hex: unknown): string {
  try {
    return decodeUtf8(String(hex ?? "").replace(/^0x/i, ""));
  } catch {
    return "";
  }
}
