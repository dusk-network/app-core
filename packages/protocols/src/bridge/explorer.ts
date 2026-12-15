/**
 * Where a deposit to DuskEVM arrived, followed on DuskEVM's explorer alone:
 * what `/bridge`'s `depositArrivals` does with `via: "explorer"`, for an
 * app that reads only the explorer, without the RPC path and `/history`.
 * Not an entry point.
 *
 * @module
 */

import { isObject, prop } from "../internal/util.js";
import {
  CREDIT_WINDOW_MS,
  EXPLORER_PAGES,
  TIMEOUT_MS,
  WAIT_MS,
  WEI_PER_LUX,
  allOpen,
  depositsIn,
  evmHashOf,
  firstOf,
  groupBy,
  inOrder,
  messageOf,
  quantityOf,
  queued,
  reader,
  settle,
  urlOf,
  withPast,
  type Credit,
  type DepositItem,
  type Reader,
} from "./common.js";
import type { Arrival, ExplorerDepositOptions } from "./types.js";

/** A Blockscout time ("2026-10-27T05:52:13.000000Z") in milliseconds. */
const timeOf = (text: unknown): number => Date.parse(String(text ?? "").replace(/(\.\d{3})\d+/, "$1"));

/**
 * Match credits in send order, keyed by lowercase Dusk transaction hash. Read up to
 * `maxPages` per recipient after the first credit window closes. Invalid deposits,
 * networks or missing explorer configuration throw `TypeError`.
 */
export async function depositArrivalsFromExplorer({
  network,
  deposits,
  fetch: fetchFn,
  explorerUrl,
  taken,
  now = Date.now(),
  waitMs = WAIT_MS,
  windowMs = CREDIT_WINDOW_MS,
  maxPages = EXPLORER_PAGES,
  timeoutMs = TIMEOUT_MS,
}: ExplorerDepositOptions): Promise<{ arrivals: Map<string, Arrival>; requests: number }> {
  const { evm, list, live, past, results, used } = depositsIn({ deposits, network, now, taken, waitMs });
  const read = reader(fetchFn, timeoutMs);

  if (evm) {
    const api = urlOf(explorerUrl, evm.blockscoutApiUrl, "DuskEVM explorer");

    await onExplorer(read, live, { api, bridge: evm.predeploys.l2StandardBridge.toLowerCase(), maxPages, now, past, results, used, windowMs });
  }

  return { arrivals: inOrder(list, results), requests: read.counter.requests };
}

/**
 * The L2 bridge's payments to an address, as DuskEVM's explorer lists its
 * incoming calls: newest first, a page at a time (the explorer's
 * `next_page_params`), back past `since`, at most `maxPages`. `complete`
 * once they reach it, or there are no more.
 */
async function explorerPayments(
  read: Reader,
  { api, bridge, maxPages, since, to }: { api: string; bridge: string; maxPages: number; since: number; to: string }
): Promise<{ complete: boolean; payments: Credit[] }> {
  const base = `${api.replace(/\/+$/, "")}/addresses/${to}/internal-transactions`;
  const items: unknown[] = [];
  let next: object | null = null;
  let complete = false;

  for (let page = 0; page < Math.max(1, Math.floor(maxPages)) && !complete; page += 1) {
    const query = new URLSearchParams({ filter: "to" });

    for (const [key, value] of Object.entries(next ?? {})) query.set(key, String(value));

    const body = await read.getJson(`${base}?${query}`);
    const listed = prop(body, "items");
    const calls: unknown[] = Array.isArray(listed) ? listed : [];
    const oldest = Math.min(...calls.map((call) => timeOf(prop(call, "timestamp"))).filter(Number.isFinite));
    const params = prop(body, "next_page_params");

    items.push(...calls);
    next = params && isObject(params) ? params : null;
    complete = !next || !calls.length || oldest < since;
  }

  const payments = new Map<string, Credit>();

  for (const call of items) {
    const hash = evmHashOf(prop(call, "transaction_hash"));
    const at = timeOf(prop(call, "timestamp"));
    const value = String(prop(call, "value") ?? "");
    const payee = prop(prop(call, "to"), "hash");

    if (!hash || payments.has(hash) || !Number.isFinite(at) || !/^\d+$/.test(value)) continue;
    if (String(prop(prop(call, "from"), "hash") ?? "").toLowerCase() !== bridge) continue;
    if (payee !== undefined && payee !== null && String(payee).toLowerCase() !== to) continue;

    payments.set(hash, { at, block: quantityOf(prop(call, "block_number")), from: null, hash, success: prop(call, "success") !== false, wei: BigInt(value) });
  }

  return { complete, payments: [...payments.values()] };
}

/**
 * Deposits followed on DuskEVM's explorer: each recipient's incoming calls
 * read once for all its deposits, and matched as where the credits can't be
 * told apart, as they don't say who deposited. Equal deposits past their
 * wait just before them take their payments first, their results kept.
 */
async function onExplorer(
  read: Reader,
  live: ReadonlyArray<DepositItem & { at: number }>,
  {
    api,
    bridge,
    maxPages,
    now,
    past,
    results,
    used,
    windowMs,
  }: { api: string; bridge: string; maxPages: number; now: number; past: ReadonlyArray<DepositItem & { at: number }>; results: Map<string, Arrival>; used: Set<string>; windowMs: number }
): Promise<void> {
  for (const [to, items] of groupBy(live, (item) => item.to)) {
    const polled = new Set(items.map((item) => item.hash));
    const groups = [...groupBy(items, (item) => item.amount.toString()).values()].map((group) => {
      const { amount } = firstOf(group);

      return {
        queue: withPast(
          group.map(queued),
          past.filter((item) => item.to === to && item.amount === amount).map(queued),
          windowMs
        ),
        wei: amount * WEI_PER_LUX,
      };
    });

    // Nothing can be told apart before a window is over: nothing is asked.
    if (groups.every(({ queue }) => allOpen(queue, windowMs, now))) {
      for (const item of items) results.set(item.hash, { state: "waiting" });
      continue;
    }

    let page: { complete: boolean; payments: Credit[] };

    try {
      page = await explorerPayments(read, { api, bridge, maxPages, since: Math.min(...groups.flatMap(({ queue }) => queue.map((item) => item.at))) - windowMs, to });
    } catch (error) {
      for (const item of items) results.set(item.hash, { error: messageOf(error), reason: "error", state: "unknown" });
      continue;
    }

    // Not back to the oldest: a payment of an older one may be a newer one's.
    if (!page.complete) {
      for (const item of items) results.set(item.hash, { reason: "beyond", state: "unknown" });
      continue;
    }

    for (const { queue, wei } of groups) {
      const { assigned, verdicts } = settle(
        queue,
        page.payments.filter((payment) => payment.wei === wei),
        { guarded: true, now, slackMs: windowMs, used, windowMs }
      );

      for (const item of queue.filter((each) => polled.has(each.hash))) {
        const credit = assigned.get(item.hash);
        const verdict = verdicts.get(item.hash);

        if (credit && verdict === "arrived") {
          used.add(credit.hash);
          results.set(item.hash, { amount: credit.wei / WEI_PER_LUX, at: credit.at, block: credit.block === null ? null : Number(credit.block), hash: credit.hash, state: "arrived" });
        } else {
          results.set(item.hash, verdict === "waiting" ? { state: "waiting" } : { reason: verdict === "unsure" ? "unsure" : "late", state: "unknown" });
        }
      }
    }
  }
}
