/* @ts-self-types="./account.d.ts" */
/**
 * Dusk's public accounts: the base58 of a BLS12-381 public key, compressed,
 * and the raw form a contract takes that key in. Each is checked to be a
 * key, as Dusk checks one, so DUSK isn't sent to one that could never spend
 * it.
 *
 * @module
 */

import { COMPRESSED_BYTES, compress, decompress, fromRaw, toRaw } from "./bls.js";
import { isPhoenixPoint } from "./jubjub.js";
import { formatEvmAddress } from "./format.js";
import { EVM_ADDRESS } from "./hex.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const DIGITS = new Map(Array.from(ALPHABET, (character, digit) => [character, BigInt(digit)]));

/**
 * @param {Uint8Array | ArrayLike<number>} bytes
 * @returns {string}
 */
export function encodeBase58(bytes) {
  const input = Array.from(/** @type {ArrayLike<number>} */ (bytes ?? []));

  if (!input.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    throw new TypeError("Base58 encodes bytes");
  }

  let number = input.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  let out = "";

  while (number > 0n) {
    out = ALPHABET[Number(number % 58n)] + out;
    number /= 58n;
  }

  let zeros = 0;

  while (zeros < input.length && input[zeros] === 0) zeros += 1;

  return "1".repeat(zeros) + out;
}

/**
 * @param {string} text
 * @returns {Uint8Array | null}
 */
export function decodeBase58(text) {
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

  /** @type {number[]} */
  const bytes = [];

  while (number > 0n) {
    bytes.push(Number(number & 0xffn));
    number >>= 8n;
  }

  let zeros = 0;

  while (value[zeros] === "1") zeros += 1;

  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

/**
 * Cache public validation results, including failures. Bound the text before
 * base58's BigInt arithmetic. 96 bytes take at most 132 digits, 64 at most 88.
 * @template T
 * @param {number} size
 * @param {(bytes: Uint8Array) => T | null} check
 */
function validator(size, check) {
  /** @type {Map<string, T | null>} */
  const cache = new Map();
  const max = Math.ceil(size * 8 / Math.log2(58));

  return (/** @type {unknown} */ value) => {
    if (typeof value !== "string" || value.length < size || value.length > max) return null;
    if (cache.has(value)) return cache.get(value) ?? null;

    const bytes = decodeBase58(value);
    const result = bytes?.length === size ? check(bytes) : null;
    if (cache.size === 512) cache.delete(/** @type {string} */ (cache.keys().next().value));
    cache.set(value, result);
    return result;
  };
}

const publicKey = validator(COMPRESSED_BYTES, decompress);
const shieldedKey = validator(64, (bytes) =>
  isPhoenixPoint(bytes.subarray(0, 32)) && isPhoenixPoint(bytes.subarray(32))
);

/** @param {unknown} account */
const keyOf = (account) => typeof account === "string" ? publicKey(account.trim()) : null;

/** @param {unknown} value */
export const isAccount = (value) => keyOf(value) !== null;

/** @param {unknown} value */
export const isAddress = (value) => typeof value === "string" && value === value.trim() && shieldedKey(value) === true;

/** @param {unknown} value @returns {"account" | "address" | null} */
export const identifierKind = (value) => isAccount(value) ? "account" : isAddress(value) ? "address" : null;

/** @param {unknown} value @returns {value is `0x${string}`} */
export function isEvmAddress(value) {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) return false;
  const hex = value.slice(2);
  return hex === hex.toLowerCase() || hex === hex.toUpperCase() || formatEvmAddress(value) === value;
}

/**
 * @param {string} account
 * @returns {Uint8Array | null}
 */
export function accountToRawKey(account) {
  const key = keyOf(account);

  return key ? toRaw(key) : null;
}

/**
 * @param {Uint8Array} raw
 * @returns {string | null}
 */
export function rawKeyToAccount(raw) {
  const key = fromRaw(raw);

  return key ? encodeBase58(compress(key)) : null;
}
