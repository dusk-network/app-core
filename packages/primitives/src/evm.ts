/**
 * EVM addresses and their EIP-55 checksums.
 *
 * @module
 */

import type { EvmAddress } from "./brands.ts";
import { keccak256 } from "./keccak.ts";

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const hasForm = (value: unknown): value is `0x${string}` => typeof value === "string" && EVM_ADDRESS.test(value);

/** An address's hex digits as its checksum writes them: a letter is upper case where its nibble of the hash is 8 or more. */
function checksumOf(address: `0x${string}`): string {
  const lower = address.slice(2).toLowerCase();
  const hash = keccak256(new TextEncoder().encode(lower));

  return Array.from(lower, (c, i) => ((((hash[i >> 1] ?? 0) >> (i % 2 === 0 ? 4 : 0)) & 0xf) >= 8 ? c.toUpperCase() : c)).join("");
}

/** Whether an address is written with its EIP-55 checksum, every letter's case included. */
const isChecksummed = (address: `0x${string}`): address is EvmAddress => address.slice(2) === checksumOf(address);

/** An address with its checksum. */
function checksummed(address: `0x${string}`): EvmAddress {
  const written: `0x${string}` = `0x${checksumOf(address)}`;

  if (!isChecksummed(written)) throw new Error("An address's checksum is its checksum");

  return written;
}

/**
 * Whether a value is a 20-byte 0x address as a person may give one: all in
 * lower or all in upper case, or with its EIP-55 checksum where it mixes them.
 */
export function isEvmAddress(value: unknown): value is `0x${string}` {
  if (!hasForm(value)) return false;

  const hex = value.slice(2);

  return hex === hex.toLowerCase() || hex === hex.toUpperCase() || isChecksummed(value);
}

/** An address `isEvmAddress` takes, with its EIP-55 checksum, or null: mixed case that isn't its checksum is a mistyped address. */
export const parseEvmAddress = (value: unknown): EvmAddress | null => (isEvmAddress(value) ? checksummed(value) : null);

/**
 * An address with its EIP-55 checksum whatever the case of its letters, for
 * one that's on record already, as a deposit's. What a person gives goes
 * through `parseEvmAddress`. Throws a TypeError for what isn't one.
 */
export function checksumAddress(address: string): EvmAddress {
  const hex = typeof address === "string" ? address.trim() : "";

  if (!hasForm(hex)) throw new TypeError("An EVM address is 0x and 20 bytes in hex");

  return checksummed(hex);
}
