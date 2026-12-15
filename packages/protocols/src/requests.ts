/**
 * Payment requests, for both wallets: what came in for each request a wallet
 * made, and the payment a send would make again. The app keeps its requests
 * and its words; this says what matched.
 *
 * @module
 */

import type { ActivityRow } from "./activity.js";
import { memoTextOf, movedBy } from "./internal/moved.js";
import { MAX_MEMO_BYTES, recipientKind } from "./payment-links.js";

/**
 * A request as a wallet keeps it: `lux` as a decimal string, null for any
 * amount; `at` when it was first asked, in milliseconds; `paid` the payment
 * that paid it, kept once it did, for it to stay paid once that payment is
 * too far back to be read again, with what it paid (`lux`, as a decimal
 * string).
 */
export type KeptRequest = {
  id: string;
  /** The account or shielded address it asks on. */
  to: string;
  lux: string | null;
  memo: string;
  /** The network it's for, as the wallet names it. */
  network?: string | undefined;
  at: number;
  paid?: { at: number; hash: string; lux?: string | undefined } | undefined;
};

/**
 * What of a request a payment has: "amount-memo", the amount and the memo
 * asked, or the memo of a request that asked no amount; "amount" or "memo",
 * only that.
 */
export type RequestMatched = "amount" | "amount-memo" | "memo";

/** A payment that came in for a request, with what of it matched. */
export type RequestPayment = {
  at?: number | undefined;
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
  anyAmount?: true | undefined;
  at?: number | undefined;
  hash?: string | undefined;
  lux?: bigint | undefined;
  matched?: RequestMatched | undefined;
  memo?: string | undefined;
  more?: RequestPayment[] | undefined;
};

/**
 * How far a device's clock can be out from a block's, 5 minutes, in
 * milliseconds: how far before a request an app reads what came in. A
 * payment made before the request was asked is never its own
 * (`matchRequests`).
 */
export const CLOCK_SKEW_MS = 300_000;

/** How long after it went out a payment just like another, memo aside, is the same one again: 10 minutes, in milliseconds. */
export const AGAIN_MS = 600_000;

const memoOf = (memo: string | null | undefined): string => (memo ?? "").trim();

/**
 * What a payment has of what a request asked: null for nothing, for a payment
 * made before it was asked, however little before, for one whose memo is
 * another of the requests' (`memos`), which it names, or for one to the
 * profile's other address: a request asks on its public account or on its
 * shielded address, not on both. A request of no amount asks for its memo
 * with any amount: its memo is all of it. A payment of nothing, or of a gas
 * refund alone, pays no request: a memo costs a sender nothing.
 */
function matchOf(request: KeptRequest, row: ActivityRow, memos: ReadonlySet<string>): RequestMatched | null {
  const askedOn = recipientKind(request.to) === "shielded" ? "shielded" : "public";

  if (row.privacy !== askedOn || row.time === null || row.time === undefined || row.time < request.at) return null;

  const moved = movedBy(row);
  // As its link sends it: without the spaces around it.
  const asked = memoOf(request.memo);
  const said = memoTextOf(row);

  if (moved <= 0n || (said !== null && said !== asked && memos.has(said))) return null;

  const anyAmount = request.lux === null;
  const sameAmount = request.lux !== null && moved === BigInt(request.lux);
  const sameMemo = asked !== "" && said === asked;

  return (sameAmount || anyAmount) && sameMemo ? "amount-memo" : sameAmount ? "amount" : sameMemo ? "memo" : null;
}

/** A request of no amount, whose payer chose what it paid: one lux pays it as a thousand DUSK do, so what came in is what's said of it, never paid alone. */
const chosen = (request: KeptRequest): { anyAmount?: true } => (request.lux === null ? { anyAmount: true } : {});

/**
 * Assign each executed payment once, after its request and to the requested address kind.
 * Exclude gas refunds. Keep prior matches, then prefer exact matches to the oldest
 * outstanding request. A memo naming another request cannot match this one.
 */
export function matchRequests(list: ReadonlyArray<KeptRequest>, rows: ReadonlyArray<ActivityRow>): Map<string, RequestMatch> {
  const matches = new Map<string, RequestMatch>();
  const taken = new Set(list.flatMap(({ paid }) => (paid ? [paid.hash] : [])));
  // A payment with one of these memos names that request: it's no other's.
  const memos = new Set(list.map(({ memo }) => memoOf(memo)).filter(Boolean));
  // Only what went through: a row whose outcome isn't read, or a record that timed out unconfirmed, may have failed.
  const incoming = rows.filter(({ category, status }) => category === "received" && status === "executed").sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const oldestFirst = [...list].sort((a, b) => a.at - b.at);

  const take = (row: ActivityRow, matched: RequestMatched): RequestPayment => {
    taken.add(row.hash);

    return { at: row.time ?? undefined, hash: row.hash, lux: movedBy(row), matched, memo: memoOf(row.memo) };
  };

  const answer = (request: KeptRequest, wanted: "amount-memo" | "guess"): void => {
    for (const row of incoming) {
      const matched = taken.has(row.hash) ? null : matchOf(request, row, memos);

      if (matched && (wanted === "guess") === (matched !== "amount-memo")) {
        matches.set(request.id, { ...chosen(request), ...take(row, matched), state: matched === "amount-memo" ? "paid" : "check" });
        return;
      }
    }
  };

  for (const request of oldestFirst) {
    if (request.paid) {
      const { paid } = request;
      // What its payment paid: the chain's, where it's read, else as it was kept with it.
      const row = incoming.find(({ hash }) => hash === paid.hash);
      const kept: unknown = paid.lux;
      const lux = row ? movedBy(row) : typeof kept === "string" && /^\d+$/.test(kept) ? BigInt(kept) : undefined;

      matches.set(request.id, { ...chosen(request), at: paid.at, hash: paid.hash, ...(lux === undefined ? {} : { lux }), matched: "amount-memo", state: "paid" });
    } else {
      answer(request, "amount-memo");
    }
  }

  // What else came in for a request answered: it paid twice, or may have.
  const extra = new Map<string, RequestPayment[]>();

  /** Gives each request answered what else matches it: in full, or (`exact` false) in part. */
  const addMore = (exact: boolean): void => {
    for (const request of oldestFirst) {
      const match = matches.get(request.id);

      for (const row of !match || match.state === "waiting" ? [] : incoming) {
        const matched = taken.has(row.hash) ? null : matchOf(request, row, memos);

        if (matched && (matched === "amount-memo") === exact) {
          const payments = extra.get(request.id) ?? [];

          payments.push(take(row, matched));
          extra.set(request.id, payments);
        }
      }
    }
  };

  // A payment with all of a request paid it again: no other request takes it
  // as a guess.
  addMore(true);

  for (const request of oldestFirst) {
    if (!matches.has(request.id)) answer(request, "guess");
    if (!matches.has(request.id)) matches.set(request.id, { state: "waiting" });
  }

  addMore(false);

  for (const request of oldestFirst) {
    const match = matches.get(request.id);
    const more = (extra.get(request.id) ?? []).sort((x, y) => (x.at ?? 0) - (y.at ?? 0));

    if (match && more.length) matches.set(request.id, { ...match, more });
  }

  return matches;
}

/**
 * What a payment that paid a request again (`more` of its match) is sent back
 * with, for Send to be filled in: to whoever sent it, as `rows` say, what it
 * brought, and the request's memo after "Refund: " where that fits in a
 * memo's 512 bytes, else "Refund". Null where whoever sent it isn't known.
 */
export function refundOf(request: KeptRequest, payment: RequestPayment, rows: ReadonlyArray<ActivityRow>): { to: string; lux: bigint; memo: string } | null {
  const from = rows.find(({ category, hash }) => category === "received" && hash === payment?.hash)?.counterparty;
  const asked = memoOf(request?.memo);
  const said = asked ? `Refund: ${asked}` : "Refund";

  if (!from) return null;

  // Within a memo's bytes: a refund alone where the request's memo leaves no room to say which.
  return { lux: payment.lux, memo: new TextEncoder().encode(said).length <= MAX_MEMO_BYTES ? said : "Refund", to: from };
}

/**
 * The latest payment a send would make again: out from this profile, not
 * failed or dropped (on its way counts), to the same recipient, of the same
 * amount (its transfer's, without a gas refund to another account) and with
 * the same memo, in the last 10 minutes, or at any time with a memo. Null for
 * none.
 */
export function sentAlready(rows: ReadonlyArray<ActivityRow>, { lux, memo, now = Date.now(), to }: { to: string; lux: bigint; memo: string; now?: number | undefined }): ActivityRow | null {
  const said = memoOf(memo);

  if (!to || lux <= 0n) return null;

  return (
    rows
      .filter(
        (row) =>
          row.direction === "out" &&
          row.status !== "failed" &&
          !row.dropped &&
          row.counterparty === to &&
          movedBy(row) === lux &&
          memoTextOf(row) === said &&
          row.time !== null &&
          (said !== "" || now - row.time < AGAIN_MS)
      )
      .sort((a, b) => (b.time ?? 0) - (a.time ?? 0))[0] ?? null
  );
}
