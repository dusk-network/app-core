/**
 * Match incoming payments to saved requests and identify repeat payments.
 * @module
 */

import type { ActivityRow } from "./activity.js";

/**
 * How far a device's clock can be out from a block's, 5 minutes, in
 * milliseconds: how far before a request an app reads what came in. A
 * payment made before the request was asked is never its own
 * (`matchRequests`).
 */
export declare const CLOCK_SKEW_MS: 300000;

/** How long after it went out a payment just like another, memo aside, is the same one again: 10 minutes, in milliseconds. */
export declare const AGAIN_MS: 600000;

/**
 * A request as a wallet keeps it: `lux` as a decimal string, null for any
 * amount; `at` when it was first asked, in milliseconds; `paid` the payment
 * that paid it, kept once it did, for it to stay paid once that payment is
 * too far back to be read again, with what it paid (`lux`, as a decimal
 * string, its match's), for that to be said then too.
 */
export type KeptRequest = {
  id: string;
  /** The account or shielded address it asks on. */
  to: string;
  lux: string | null;
  memo: string;
  /** The network it's for, as the wallet names it. */
  network?: string;
  at: number;
  paid?: { at: number; hash: string; lux?: string };
};

/**
 * What of a request a payment has: "amount-memo", the amount and the memo
 * asked, or the memo of a request that asked no amount; "amount" or "memo",
 * only that.
 */
export type RequestMatched = "amount" | "amount-memo" | "memo";

/** A payment that came in for a request, with what of it matched. */
export type RequestPayment = {
  at?: number;
  hash: string;
  lux: bigint;
  matched: RequestMatched;
  memo: string;
};

/**
 * Only an exact amount and memo match is paid. Check partial matches and display the
 * actual lux received for `anyAmount` requests. Additional payments appear in more, oldest
 * first.
 */
export type RequestMatch = {
  state: "check" | "paid" | "waiting";
  anyAmount?: true;
  at?: number;
  hash?: string;
  lux?: bigint;
  matched?: RequestMatched;
  memo?: string;
  more?: RequestPayment[];
};

/**
 * Assign each executed payment once, after its request and to the requested address kind.
 * Exclude gas refunds. Keep prior matches, then prefer exact matches to the oldest
 * outstanding request. A memo naming another request cannot match this one.
 */
export declare function matchRequests(requests: ReadonlyArray<KeptRequest>, rows: ReadonlyArray<ActivityRow>): Map<string, RequestMatch>;

/**
 * What a payment that paid a request again (`more` of its match) is sent back
 * with, for Send to be filled in: to whoever sent it, as `rows` say, what it
 * brought, and the request's memo after "Refund: " where that fits in a
 * memo's 512 bytes, else "Refund". Null where whoever sent it isn't known, as
 * for a shielded payment or one not among `rows`.
 */
export declare function refundOf(
  request: KeptRequest,
  payment: RequestPayment,
  rows: ReadonlyArray<ActivityRow>
): { to: string; lux: bigint; memo: string } | null;

/**
 * The latest payment a send would make again: out from this profile, not
 * failed or dropped (on its way counts), to the same recipient, of the same
 * amount (its transfer's, without a gas refund to another account) and with the same memo,
 * in the last 10 minutes, or at any time with a memo, as a request paid
 * already. Null for none, and for no recipient or no amount.
 */
export declare function sentAlready(
  rows: ReadonlyArray<ActivityRow>,
  payment: { to: string; lux: bigint; memo: string; now?: number }
): ActivityRow | null;
