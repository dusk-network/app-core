/**
 * What a row of `/activity` moved for its transfer, and its memo as text: the
 * one rule `/requests`, `/bridge` and `/export` read them by. What it moved is
 * its value, less the gas refund its transaction paid to another account than
 * its sender, which isn't the transfer's. Only a value the chain gives holds
 * such a refund: one from the wallet's record, as a send's on chain before its
 * details are read, holds none. Not an entry point.
 *
 * @module
 */

import type { ActivityRow } from "../activity.ts";

/** What a row moved for its transfer, in lux: its value, less a gas refund its transaction paid to another account. */
export function movedBy(row: ActivityRow): bigint {
  const sentAmount = row.sent?.amount;
  // The chain's value: no record of the wallet's, the chain says it went through, or the record has no amount.
  const chains = !row.sent || row.entry?.success === true || sentAmount === undefined || sentAmount === null;
  const raw: unknown = chains ? row.entry?.refund : undefined;
  const refund = typeof raw === "bigint" ? raw : /^\d+$/.test(String(raw ?? "")) ? BigInt(String(raw)) : 0n;

  return row.value > refund ? row.value - refund : 0n;
}

/** A row's memo as text, without the spaces around it: null for a memo of bytes, which `/history` gives as 0x hex, as no text is those bytes. */
export function memoTextOf(row: ActivityRow | null | undefined): string | null {
  return row?.entry?.memoBinary === true ? null : String(row?.memo ?? "").trim();
}
