/**
 * Dusk public accounts, raw BLS keys and Phoenix shielded addresses. The
 * base58 codecs handle bytes. Validate a recipient with the key checks
 * before using it for a payment.
 *
 * @module
 */

import { COMPRESSED_BYTES, type Point, compress, decompress, fromRaw, toRaw } from "./bls.ts";
import type { MoonlightKey, PhoenixAddress, SchnorrKey } from "./brands.ts";
import { isPhoenixPoint } from "./jubjub.ts";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const DIGITS: ReadonlyMap<string, bigint> = new Map(Array.from(ALPHABET, (character, digit) => [character, BigInt(digit)]));

/** Bytes as base58, in Dusk's alphabet (Bitcoin's), a "1" for each leading zero byte. Throws a TypeError for anything but bytes. */
export function encodeBase58(bytes: ArrayLike<number>): string {
  const input = Array.from(bytes ?? []);

  if (!input.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    throw new TypeError("Base58 encodes bytes");
  }

  let number = input.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  let out = "";

  while (number > 0n) {
    out = ALPHABET.charAt(Number(number % 58n)) + out;
    number /= 58n;
  }

  let zeros = 0;

  while (zeros < input.length && input[zeros] === 0) zeros += 1;

  return "1".repeat(zeros) + out;
}

/** The bytes a base58 string stands for, trimmed first; null when it's empty or not base58. */
export function decodeBase58(text: unknown): Uint8Array<ArrayBuffer> | null {
  const value = typeof text === "string" ? text.trim() : "";

  if (!value) {
    return null;
  }

  let number = 0n;

  for (const character of value) {
    const digit = DIGITS.get(character);

    if (digit === undefined) return null;
    number = number * 58n + digit;
  }

  const bytes: number[] = [];

  while (number > 0n) {
    bytes.push(Number(number & 0xffn));
    number >>= 8n;
  }

  let zeros = 0;

  while (value[zeros] === "1") zeros += 1;

  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes.reverse()]);
}

/**
 * Cache public validation results, including failures. Bound the text before
 * base58's BigInt arithmetic. 96 bytes take at most 132 digits, 64 at most 88.
 */
function validator<T>(size: number, check: (bytes: Uint8Array) => T | null): (value: unknown) => T | null {
  const cache = new Map<string, T | null>();
  const max = Math.ceil((size * 8) / Math.log2(58));

  return (value) => {
    if (typeof value !== "string" || value.length < size || value.length > max) return null;

    const known = cache.get(value);

    if (known !== undefined) return known;

    const bytes = decodeBase58(value);
    const result = bytes?.length === size ? check(bytes) : null;

    if (cache.size === 512) {
      const oldest = cache.keys().next();

      if (!oldest.done) cache.delete(oldest.value);
    }

    cache.set(value, result);

    return result;
  };
}

const publicKey: (value: unknown) => Point | null = validator(COMPRESSED_BYTES, decompress);
const shieldedKey = validator(64, (bytes) => isPhoenixPoint(bytes.subarray(0, 32)) && isPhoenixPoint(bytes.subarray(32)));
const schnorrKey = validator(32, isPhoenixPoint);

/** Whether a value is a public account exactly: a nonidentity, prime-order BLS12-381 G2 key, with no space around it. */
export const isMoonlightKey = (value: unknown): value is MoonlightKey => typeof value === "string" && value === value.trim() && publicKey(value) !== null;

/** A public account, with no space around it, or null. */
export const parseMoonlightKey = (value: unknown): MoonlightKey | null => (isMoonlightKey(value) ? value : null);

/** Whether a value is a Schnorr key: one canonical, nonidentity prime-order JubJub point in base58. */
export const isSchnorrKey = (value: unknown): value is SchnorrKey => typeof value === "string" && value === value.trim() && schnorrKey(value) === true;

/** A Schnorr key, with no space around it, or null. */
export const parseSchnorrKey = (value: unknown): SchnorrKey | null => (isSchnorrKey(value) ? value : null);

const keyOf = (account: unknown): Point | null => (typeof account === "string" ? publicKey(account.trim()) : null);

/** Trim the input and validate a nonidentity, prime-order BLS12-381 G2 key. `parseMoonlightKey` gives the account itself. */
export const isAccount = (value: unknown): boolean => keyOf(value) !== null;

/** Require two canonical, nonidentity prime-order JubJub points and reject surrounding whitespace. */
export const isAddress = (value: unknown): value is PhoenixAddress => typeof value === "string" && value === value.trim() && shieldedKey(value) === true;

/** A shielded address, with no space around it, or null. */
export const parsePhoenixAddress = (value: unknown): PhoenixAddress | null => (isAddress(value) ? value : null);

/** Which of the two a payment on Dusk can go to: an account or a shielded address, each checked to be a key; null for neither. */
export const identifierKind = (value: unknown): "account" | "address" | null => (isAccount(value) ? "account" : isAddress(value) ? "address" : null);

/**
 * An account's key as `G2Affine::to_raw_bytes` gives it, the form Sozu,
 * Hyperlane's principals and DuskEVM use: x.c0, x.c1, y.c0 and y.c1 in
 * Montgomery form, each as six little-endian u64 limbs, then the identity
 * flag, 0. 193 bytes; null when `account` isn't an account.
 *
 * A contract argument that is a `BlsPublicKey`, as native stake and transfer
 * reads and Hyperlane's `claim_pending_for` take, is rkyv's: these bytes
 * zero-padded to 200, as `encodeStakeKey` of `@dusk-network/contracts` gives.
 */
export function accountToRawKey(account: string): Uint8Array<ArrayBuffer> | null {
  const key = keyOf(account);

  return key ? toRaw(key) : null;
}

/** The account a raw key is, in base58; null when the bytes aren't a key's raw form. */
export function rawKeyToAccount(raw: Uint8Array): MoonlightKey | null {
  const key = fromRaw(raw);

  // `fromRaw` checked the key; the check of its account is the one that makes it a MoonlightKey.
  return key ? parseMoonlightKey(encodeBase58(compress(key))) : null;
}
