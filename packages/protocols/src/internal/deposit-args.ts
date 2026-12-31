/**
 * A deposit's arguments to DuskEVM's bridge on Dusk, as history reads them:
 * what `/duskevm` and `/bridge` both read. Not an entry point.
 *
 * @module
 */

import { archivedVec, checksumAddress, fromHex, isUint8Array, toHex, type EvmAddress } from "@dusk-network/primitives";

/** u64 amount, [u8; 20] to, u32 min gas, Vec<u8> extra data. */
const DEPOSIT_ROOT = 40;

/** What a deposit's arguments say: its amount in lux, the DuskEVM address it pays, its minimum gas and its extra data's length. */
export type DepositArgs = { amountLux: bigint; recipient: EvmAddress; minGasLimit: number; extraDataBytes: number };

/** Bytes, or hex with or without 0x; null for anything else. */
export function bytesOf(value: unknown): Uint8Array | null {
  if (isUint8Array(value)) return value;

  const hex = typeof value === "string" ? value.trim().replace(/^0x/i, "") : null;

  return hex !== null && /^(?:[0-9a-fA-F]{2})*$/.test(hex) ? fromHex(hex) : null;
}

/**
 * A deposit as history reads it, as before: its root at the end, aligned to
 * 8, and its extra data's pointer in bounds, wherever it points. Only the
 * extra data's length is read. The bridge's codec (`decodeDepositETHToWithValue`)
 * refuses extra data that doesn't start the buffer, which history has always
 * read; the arguments a deposit is built with are the codec's (`encodeDepositArgs`).
 * Null for anything else.
 */
export function depositArgsOf(args: Uint8Array): DepositArgs | null {
  const root = args.length - DEPOSIT_ROOT;

  if (root < 0 || root % 8 !== 0) return null;

  const extra = archivedVec(args, root + 32, root);

  if (!extra) return null;

  const view = new DataView(args.buffer, args.byteOffset + root, DEPOSIT_ROOT);

  return {
    amountLux: view.getBigUint64(0, true),
    extraDataBytes: extra.length,
    minGasLimit: view.getUint32(28, true),
    recipient: checksumAddress(`0x${toHex(args.subarray(root + 8, root + 28))}`),
  };
}
