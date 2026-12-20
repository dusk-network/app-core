/**
 * How a bridge route is doing before someone sends: whether it's paying out,
 * its last payout, and what it can pay, as far as the chains say, read once and
 * kept. Not an entry point.
 *
 * @module
 */

import { createArchive, type Archive, type HistoryEntry } from "@dusk-network/archive";
import type { Route } from "@dusk-network/networks";
import { fromHex } from "@dusk-network/primitives";

import { fetchTxDetails, parseHistoryEntry } from "../history.ts";
import { isObject, listOf, oneOf, prop } from "../internal/util.ts";
import {
  ETH_BRIDGE_FINALIZED_TOPIC,
  EVM_ADDRESS,
  EVM_HASH,
  LOGS_GONE,
  RANGE_REFUSED,
  TIMEOUT_MS,
  TRANSFER_TOPIC,
  WEI_PER_LUX,
  asFetch,
  hex,
  messageOf,
  networkOf,
  quantityOf,
  reader,
  routesOf,
  topicOf,
  urlOf,
  type BridgeNet,
  type Reader,
} from "./common.ts";
import type { BridgeStatus, BridgeStatusOptions } from "./types.ts";

/** How long a status is kept before it's read again: 10 minutes. */
export const STATUS_MAX_AGE_MS: number = 10 * 60_000;

/** A Dusk block every 10 seconds: a day, a week and 30 days of them, newest first. */
const DUSK_WINDOWS: readonly number[] = Object.freeze([8_640, 60_480, 259_200]);
/** The widest of them. */
const DUSK_REACH = 259_200;
/** Each of an account's lists is read so far at most, before its newest is taken as near enough. */
const PAGE = 50;
const MAX_PAGES = 3;
/** How many times a list too full to read is narrowed to a newer stretch. */
const MAX_NARROWINGS = 2;
/** Log searches one read makes, and the blocks each covers, as public RPCs take. */
const LOG_WINDOWS = 8;
const LOG_SIZE = 5_000n;
/** A payout older than this isn't looked for. */
const LOOK_BACK_MS = 30 * 86_400_000;
const MIN_LOG_SIZE = 50n;
/** How long after its usual time a transfer in is overdue, without one: a day. */
const NO_USUAL_MS = 86_400_000;
const WEEK_MS = 7 * 86_400_000;

type Payout = { at: number | null; hash: string; amount: bigint; block: number | null };
type LogScan = { from: bigint; to: bigint; size: bigint; last: Payout | null; head?: bigint; ended?: boolean };
type Kept = { at: number; status: BridgeStatus | null; scan?: LogScan | null };

/** A list an answer gives, or none. */

// ---------------------------------------------------------------------------
// On Dusk
// ---------------------------------------------------------------------------

/**
 * The newest entries of an account's history that `isOne` says are the ones
 * asked for, as far back as 30 days, newest first: one request for its three
 * windows, and further pages of the first that has any, where it's fuller.
 * `complete` says whether the newest was really reached.
 */
async function newestOn(
  archive: Archive,
  { account, finalized, isOne, side }: { account: string; side: "sender" | "receiver"; finalized: number; isOne: (entry: HistoryEntry) => boolean }
): Promise<{ entries: HistoryEntry[]; complete: boolean }> {
  const field = (blocks: number, page: number): string => `${side}: ${JSON.stringify(account)}, fromBlock: ${Math.max(0, finalized - blocks)}, maxCount: ${PAGE}${page > 1 ? `, pageCount: ${page}` : ""}`;
  const data = await archive.query(`query { ${DUSK_WINDOWS.map((blocks, i) => `w${i}: moonlightHistory(${field(blocks, 1)}) { json }`).join(" ")} }`);
  const entriesOf = (list: unknown): HistoryEntry[] => listOf(list).flatMap((raw) => parseHistoryEntry(account, raw) ?? []).filter(isOne);
  const pages = async (blocks: number, first: unknown): Promise<{ capped: boolean; found: HistoryEntry[] }> => {
    let found = entriesOf(first);
    let last = first;

    for (let page = 2; page <= MAX_PAGES && Array.isArray(last) && last.length >= PAGE; page += 1) {
      last = prop((await archive.query(`query { w: moonlightHistory(${field(blocks, page)}) { json } }`)).w, "json");
      found = [...found, ...entriesOf(last)];
    }

    return { capped: Array.isArray(last) && last.length >= PAGE, found };
  };

  for (const [i, blocks] of DUSK_WINDOWS.entries()) {
    const first = prop(data[`w${i}`], "json");

    if (!entriesOf(first).length && !(Array.isArray(first) && first.length >= PAGE)) continue;

    let { capped, found } = await pages(blocks, first);
    let complete = !capped;
    let narrow = blocks;

    // Lists run oldest first, so one still full at the last page hasn't reached
    // its newest: read a newer, narrower stretch.
    for (let round = 0; capped && round < MAX_NARROWINGS; round += 1) {
      narrow = Math.floor(narrow / 4);

      const more = await pages(narrow, prop((await archive.query(`query { w: moonlightHistory(${field(narrow, 1)}) { json } }`)).w, "json"));

      if (more.found.length) found = more.found;

      capped = more.capped;
      complete = !more.capped && more.found.length > 0;
    }

    if (found.length || !complete) return { complete, entries: found.reverse() };
  }

  return { complete: true, entries: [] };
}

/** The newest of the entries that went through, with its time. */
async function newestThatWent(archive: Archive, entries: HistoryEntry[]): Promise<Payout | null> {
  const asked = entries.slice(0, 5);

  if (!asked.length) return null;

  const details = await fetchTxDetails(archive, asked.map((entry) => entry.hash));

  for (const entry of asked) {
    const known = details.get(entry.hash);

    if (known?.success !== false) return { amount: entry.value, at: known?.timestamp ?? null, block: entry.blockHeight, hash: entry.hash };
  }

  return null;
}

/** The block the archive says is final. */
async function finalizedOf(archive: Archive): Promise<number> {
  const height = Number(prop(prop(prop((await archive.query("query { pair: lastBlockPair { json } }")).pair, "json"), "last_finalized_block"), 0));

  if (!Number.isSafeInteger(height) || height < 0) throw new Error("The node gave no final block");

  return height;
}

/**
 * A public account's balance, in lux, as the node writes it: it can be past
 * 2^53, so it's read from the text.
 */
async function accountBalance(read: Reader, nodeUrl: string, account: string): Promise<bigint> {
  const match = /"balance"\s*:\s*"?(\d+)/.exec(await read.postText(`${nodeUrl}/on/account:${account}/status`));
  const digits = match?.[1];

  if (digits === undefined) throw new Error("The node gave no balance");

  return BigInt(digits);
}

/**
 * What a contract holds on Dusk, in lux: the transfer contract's
 * `contract_balance`, a u64.
 */
async function contractBalance(read: Reader, nodeUrl: string, transfer: string, contractId: string): Promise<bigint> {
  const reply = await read.postBytes(`${nodeUrl}/on/contracts:${transfer}/contract_balance`, fromHex(contractId).buffer);

  if (reply.length !== 8) throw new Error("A contract's balance is 8 bytes");

  return new DataView(reply.buffer, reply.byteOffset, 8).getBigUint64(0, true);
}

// ---------------------------------------------------------------------------
// On the other chain
// ---------------------------------------------------------------------------

/**
 * A log's payment: the first word of its data. Nothing paid is no payment, as
 * anyone's transaction can write a Transfer of nothing from any address.
 */
function paymentOf(log: unknown, { address, topics }: { address: string; topics: ReadonlyArray<string> }): Payout | null {
  const got = listOf(prop(log, "topics")).map((topic) => String(topic).toLowerCase());
  const data = String(prop(log, "data") ?? "");

  if (!log || prop(log, "removed") === true || String(prop(log, "address") ?? "").toLowerCase() !== address || topics.some((topic, i) => got[i] !== topic) || !/^0x[0-9a-fA-F]{64,}$/.test(data)) return null;

  const wei = BigInt(data.slice(0, 66));
  const hash = String(prop(log, "transactionHash") ?? "").toLowerCase();
  const block = quantityOf(prop(log, "blockNumber"));

  if (wei === 0n || !EVM_HASH.test(hash) || block === null) return null;

  const seconds = quantityOf(prop(log, "blockTimestamp"));

  return { amount: wei / WEI_PER_LUX, at: seconds === null ? null : Number(seconds) * 1000, block: Number(block), hash };
}

type Ask = { url: string; address: string; topics: ReadonlyArray<string>; kept: LogScan | null; further: boolean };

/**
 * The newest payment asked for, from the newest blocks down: those above what
 * was read before first, then, while none is known, below it (`further`),
 * `LOG_WINDOWS` searches at most. A read long after the last one starts afresh,
 * so as not to leave a stretch unread.
 */
async function newestPayment(read: Reader, { address, further, kept, topics, url }: Ask): Promise<LogScan & { head: bigint }> {
  const head = quantityOf(await read.rpc(url, "eth_blockNumber", []));

  if (head === null) throw new Error("The chain gave no head");

  // A scan that ran out on its way up carries on from there, as long as it's
  // anywhere near: its narrowed size says nothing of how stale it is.
  const unfinished = kept && kept.head !== undefined && kept.to < kept.head;
  const known = kept && kept.to <= head && head - kept.to <= BigInt(LOG_WINDOWS) * (unfinished ? LOG_SIZE : kept.size) ? kept : null;
  let size = known?.size ?? LOG_SIZE;
  let left = LOG_WINDOWS;
  let last = known?.last ?? null;
  let low = known ? known.from : head + 1n;
  // How far up it's been read with no gap: what's newer than the last read is
  // read upward from there, so a read that runs out leaves no stretch unread.
  let top = known ? known.to : head;
  let ended = known?.ended === true;
  const done = (): LogScan & { head: bigint } => (ended ? { ended: true, from: low, head, last, size, to: top } : { from: low, head, last, size, to: top });

  const search = async (from: bigint, to: bigint): Promise<Payout[] | "gone" | null> => {
    let logs: unknown;

    left -= 1;

    try {
      logs = await read.rpc(url, "eth_getLogs", [{ address, fromBlock: hex(from), toBlock: hex(to), topics }]);
    } catch (error) {
      const message = messageOf(error);
      const gone = LOGS_GONE.test(message);

      // Narrow only until the first window at the head is readable.
      if (gone && low <= head) return "gone";

      if ((left > 0 || low <= head) && size > MIN_LOG_SIZE && (gone || RANGE_REFUSED.test(message))) {
        size = size / 4n > MIN_LOG_SIZE ? size / 4n : MIN_LOG_SIZE;

        return null;
      }

      throw error;
    }

    return listOf(logs).flatMap((log) => paymentOf(log, { address, topics }) ?? []);
  };
  const newest = (found: Payout[]): Payout | null => found.reduce<Payout | null>((best, each) => (best === null || Number(each.block) >= Number(best.block) ? each : best), null);

  if (known) {
    while (left > 0 && top < head) {
      const to = top + size < head ? top + size : head;
      const found = await search(top + 1n, to);

      if (found === null) continue;
      if (found === "gone") {
        // We cannot bridge the gap above the checkpoint. Start at the head
        // with the remaining requests, discarding the old payout too.
        if (!left) return done();

        low = head + 1n;
        top = head;
        last = null;
        size = LOG_SIZE;
        ended = false;
        break;
      }
      if (found.length) last = newest(found);

      top = to;
    }

    if (low <= head && (top < head || last || !further || ended || low === 0n)) return done();
  }

  let to = low - 1n;

  while (left > 0) {
    const from = to - size + 1n > 0n ? to - size + 1n : 0n;
    const found = await search(from, to);

    if (found === null) continue;
    if (found === "gone") {
      ended = true;
      break;
    }

    low = from;

    if (found.length) {
      last = newest(found);
      break;
    }

    if (from === 0n) break;

    to = from - 1n;
  }

  return done();
}

/** A block's time, in milliseconds. */
async function timeOfBlock(read: Reader, url: string, block: bigint): Promise<number | null> {
  const seconds = quantityOf(prop(await read.rpc(url, "eth_getBlockByNumber", [hex(block), false]), "timestamp"));

  return seconds === null ? null : Number(seconds) * 1000;
}

/**
 * The newest payout on the other chain, with its time and how far back it's
 * been looked for, where none was found.
 */
async function payoutOnChain(read: Reader, ask: Ask): Promise<{ last: Payout | null; scan: LogScan & { head: bigint }; since: number | null }> {
  const scan = await newestPayment(read, ask);
  const { last } = scan;

  if (last && last.at === null && last.block !== null) last.at = await timeOfBlock(read, ask.url, BigInt(last.block));

  return { last, scan, since: last ? null : await timeOfBlock(read, ask.url, scan.from > scan.head ? scan.head : scan.from) };
}

// ---------------------------------------------------------------------------
// Kept
// ---------------------------------------------------------------------------

const written = (value: Kept): string => JSON.stringify(value, (_, each: unknown) => (typeof each === "bigint" ? `${each}n` : each));

function readBack(text: string): unknown {
  const kept: unknown = JSON.parse(text, (_, each: unknown) => (typeof each === "string" && /^\d+n$/.test(each) ? BigInt(each.slice(0, -1)) : each));

  return kept;
}

const nullableNumber = (value: unknown): value is number | null => value === null || typeof value === "number";
const nullableBigInt = (value: unknown): value is bigint | null => value === null || typeof value === "bigint";

/** A payout as kept; undefined for anything else. */
function payoutOf(value: unknown): Payout | null | undefined {
  if (value === null) return null;

  const at = prop(value, "at");
  const hash = prop(value, "hash");
  const amount = prop(value, "amount");
  const block = prop(value, "block");

  return nullableNumber(at) && typeof hash === "string" && typeof amount === "bigint" && nullableNumber(block) ? { amount, at, block, hash } : undefined;
}

/** Where a search got to, as kept; null for anything else. */
function logScanOf(value: unknown): LogScan | null {
  const from = prop(value, "from");
  const to = prop(value, "to");
  const width = prop(value, "size");
  const head = prop(value, "head");
  const ended = prop(value, "ended");
  const last = payoutOf(prop(value, "last"));

  if (
    typeof from !== "bigint" ||
    typeof to !== "bigint" ||
    typeof width !== "bigint" ||
    last === undefined ||
    (head !== undefined && typeof head !== "bigint") ||
    (ended !== undefined && typeof ended !== "boolean")
  )
    return null;

  // Older caches used 50,000-block windows. Keep their coverage.
  const size = width > LOG_SIZE ? LOG_SIZE : width;

  return {
    ...(ended ? { ended: true } : {}),
    from,
    ...(head === undefined ? {} : { head }),
    last,
    size,
    to,
  };
}

const PAYING = ["yes", "quiet", "late", "stopped", "on-claim", "unknown"] as const;
const LIMITS = ["balance", "mints"] as const;

/** A status as kept; null for anything else. */
function statusOf(value: unknown): BridgeStatus | null {
  if (!isObject(value)) return null;

  const [route, running, paying, readSince, waitingSince, canPay, limit, readAt, requests, error] = ["route", "running", "paying", "readSince", "waitingSince", "canPay", "limit", "readAt", "requests", "error"].map((key) =>
    prop(value, key)
  );
  const lastPayout = payoutOf(prop(value, "lastPayout"));
  const gas = prop(value, "gas");
  const wei = prop(gas, "wei");
  const coin = prop(gas, "coin");

  if (typeof route !== "string" || typeof running !== "boolean" || !oneOf(PAYING, paying) || lastPayout === undefined || !nullableNumber(readSince) || !nullableNumber(waitingSince)) return null;
  if (!nullableBigInt(canPay) || !oneOf(LIMITS, limit) || typeof readAt !== "number" || typeof requests !== "number" || typeof error !== "string") return null;
  if (gas !== null && (typeof wei !== "bigint" || typeof coin !== "string")) return null;

  return {
    canPay,
    error,
    gas: typeof wei === "bigint" && typeof coin === "string" ? { coin, wei } : null,
    lastPayout,
    limit,
    paying,
    readAt,
    readSince,
    requests,
    route,
    running,
    waitingSince,
  };
}

/** What the cache kept of a route; null for anything else. */
function keptOf(value: unknown): Kept | null {
  const at = prop(value, "at");
  const status = prop(value, "status");
  const scan = prop(value, "scan");

  if (!isObject(value) || typeof at !== "number") return null;

  return { at, scan: scan === undefined || scan === null ? null : logScanOf(scan), status: status === null ? null : statusOf(status) };
}

/** Reads under way, by cache, so two at once make one. */
const underWay = new WeakMap<object, Map<string, Promise<BridgeStatus>>>();

// ---------------------------------------------------------------------------
// The status
// ---------------------------------------------------------------------------

type Read = Pick<BridgeStatus, "canPay" | "error" | "gas" | "lastPayout" | "limit" | "paying" | "readSince" | "waitingSince">;

async function readRoute(
  route: Route,
  net: BridgeNet,
  {
    archive,
    kept,
    nodeUrl,
    now,
    read,
    rpcUrl,
  }: { archive: () => Archive; read: Reader; nodeUrl: () => string; rpcUrl: string | undefined; kept: Kept | null; now: number }
): Promise<{ status: Read; scan: LogScan | null }> {
  const errors: string[] = [];
  const tryTo = async <T>(part: () => Promise<T>): Promise<T | null> => {
    try {
      return await part();
    } catch (error) {
      errors.push(messageOf(error));

      return null;
    }
  };
  let lastPayout: Payout | null = null;
  let since: number | null = null;
  let canPay: bigint | null = null;
  let gas: BridgeStatus["gas"] = null;
  let waitingSince: number | null = null;
  let scan: LogScan | null = kept?.scan ?? null;
  // Whether newer blocks are still unread, so nothing can be said of what isn't there.
  let behind = false;
  let limit: "balance" | "mints" = "mints";
  const typicalMs = (route.typicalSeconds ?? 0) * 1000;
  const readSince = kept?.status?.readSince;
  const further = !(readSince && now - readSince > LOOK_BACK_MS);

  if (route.kind === "migration") {
    limit = "balance";

    if (route.payoutAccount) {
      const account = route.payoutAccount;
      const finalized = await tryTo(() => finalizedOf(archive()));

      if (finalized !== null) {
        const seen = await tryTo(() =>
          newestOn(archive(), { account, finalized, isOne: (entry) => entry.direction === "out" && entry.value > 0n && entry.memoBinary !== true && EVM_HASH.test(entry.memo.trim().toLowerCase()), side: "sender" })
        );
        const found = seen && (await tryTo(() => newestThatWent(archive(), seen.entries)));

        // A list too full to read to its end says nothing of there being no payouts.
        if (found === null && (!seen || !seen.complete)) since = null;
        else if (found !== null || !errors.length) since = found ? null : now - DUSK_REACH * 10_000;

        lastPayout = found;
      }

      canPay = await tryTo(() => accountBalance(read, nodeUrl(), account));
    }
  } else if (route.kind === "service") {
    const url = urlOf(rpcUrl, route.chain.rpcUrl, "RPC");

    if (route.payoutAddress && route.chain.token) {
      const payoutAddress = route.payoutAddress;
      const token = route.chain.token;
      const onChain = await tryTo(() => payoutOnChain(read, { address: token.toLowerCase(), further, kept: scan, topics: [TRANSFER_TOPIC, topicOf(payoutAddress)], url }));

      if (onChain) {
        lastPayout = onChain.last;
        scan = onChain.scan;
        behind = onChain.scan.to < onChain.scan.head;
        since = onChain.since;
      }

      const wei = await tryTo(async () => quantityOf(await read.rpc(url, "eth_getBalance", [payoutAddress, "latest"])));

      gas = wei === null ? null : { coin: route.chain.currency.symbol, wei };

      const finalized = await tryTo(() => finalizedOf(archive()));
      const newest =
        finalized === null
          ? null
          : await tryTo(async () =>
              newestThatWent(
                archive(),
                (await newestOn(archive(), { account: route.account, finalized, isOne: (entry) => entry.direction === "in" && entry.value > route.feeLux && entry.memoBinary !== true && EVM_ADDRESS.test(entry.memo), side: "receiver" })).entries
              )
            );

      if (newest?.at && (!lastPayout?.at || lastPayout.at < newest.at)) waitingSince = newest.at;
    }
  } else if (route.kind === "duskevm-deposit") {
    const url = urlOf(rpcUrl, route.chain.rpcUrl, "RPC");
    const bridge = net.duskEvm?.predeploys.l2StandardBridge;

    if (bridge) {
      const onChain = await tryTo(() => payoutOnChain(read, { address: bridge.toLowerCase(), further, kept: scan, topics: [ETH_BRIDGE_FINALIZED_TOPIC], url }));

      if (onChain) {
        lastPayout = onChain.last;
        scan = onChain.scan;
        behind = onChain.scan.to < onChain.scan.head;
        since = onChain.since;
      }
    }
  } else {
    limit = "balance";

    const bridge = net.duskEvm?.contracts?.["l1_standard_bridge"]?.contractId;
    const transfer = net.contracts?.transfer;

    if (bridge && transfer) canPay = await tryTo(() => contractBalance(read, nodeUrl(), transfer, bridge));
  }

  const overdueAfter = typicalMs > 0 ? 2 * typicalMs : NO_USUAL_MS;
  const overdue = !behind && waitingSince !== null && now - waitingSince > overdueAfter && (lastPayout !== null || (since !== null && since <= waitingSince));
  const recent = lastPayout?.at && now - lastPayout.at <= Math.max(WEEK_MS, 4 * typicalMs);
  const paying = route.kind === "duskevm-withdrawal" ? "on-claim" : overdue ? "late" : recent ? "yes" : behind ? "unknown" : lastPayout || since !== null ? "quiet" : "unknown";

  return {
    scan,
    status: {
      canPay,
      error: errors[0] ?? "",
      gas,
      lastPayout: lastPayout && { amount: lastPayout.amount, at: lastPayout.at, block: lastPayout.block, hash: lastPayout.hash },
      limit,
      paying,
      readSince: since,
      waitingSince,
    },
  };
}

/**
 * How a route is doing before someone sends. One read when the page opens: what
 * it read is kept in `cache` for `maxAgeMs`, reads the same time make one, and a
 * later read asks only for the blocks since. It's a few small requests: on Dusk
 * the head and the account's newest, and on the other chain at most 8 log searches
 * and the head. A part that can't be read leaves the rest, with `error`, and isn't
 * kept. A route that isn't running asks nothing. Throws a TypeError for a route the
 * network doesn't have.
 */
export async function bridgeStatus({
  archive,
  cache,
  fetch: fetchFn,
  maxAgeMs = STATUS_MAX_AGE_MS,
  network,
  nodeUrl,
  now = Date.now(),
  route,
  rpcUrl,
  timeoutMs = TIMEOUT_MS,
}: BridgeStatusOptions): Promise<BridgeStatus> {
  const net = networkOf(network);
  const chosen = routesOf(net).find((each) => each.id === route);

  if (!chosen) throw new TypeError("That route isn't one of the network's");

  const key = `bridge-status:${net.chainId}:${chosen.id}`;
  let kept: Kept | null = null;

  try {
    const text = cache?.get(key);

    kept = text ? keptOf(readBack(String(text))) : null;
  } catch {
    kept = null;
  }

  if (kept?.status && now - kept.at >= 0 && now - kept.at < maxAgeMs) return { ...kept.status, requests: 0 };

  const under = cache ? underWay.get(cache)?.get(key) : undefined;

  if (under) return under;

  const read = reader(fetchFn, timeoutMs);
  const answer = (async (): Promise<BridgeStatus> => {
    const base = { readAt: now, route: chosen.id, running: chosen.running };

    if (!chosen.running) {
      return {
        ...base,
        canPay: null,
        error: "",
        gas: null,
        lastPayout: null,
        limit: chosen.kind === "migration" || chosen.kind === "duskevm-withdrawal" ? "balance" : "mints",
        paying: "stopped",
        readSince: null,
        requests: 0,
        waitingSince: null,
      };
    }

    const node = (): string => urlOf(nodeUrl, net.urls?.node, "node");
    let own: Archive | undefined;
    // Each of its requests counted with the others.
    const counted = (): Archive => {
      if (!own) {
        const asked = archive ?? createArchive({ fetch: asFetch(fetchFn), timeoutMs, url: node() });

        own = {
          ...asked,
          query: (text, options) => {
            read.counter.requests += 1;

            return asked.query(text, options);
          },
        };
      }

      return own;
    };
    const { scan, status } = await readRoute(chosen, net, { archive: counted, kept, nodeUrl: node, now, read, rpcUrl });
    const whole: BridgeStatus = { ...base, ...status, requests: read.counter.requests };

    // A read that failed is made again next time; where a search got to stays.
    if (cache) cache.set(key, written(whole.error ? { at: 0, scan, status: kept?.status ?? null } : { at: now, scan, status: whole }));

    return whole;
  })();

  if (cache) {
    const reads = underWay.get(cache) ?? new Map<string, Promise<BridgeStatus>>();

    underWay.set(cache, reads);
    reads.set(key, answer);

    try {
      return await answer;
    } finally {
      reads.delete(key);
    }
  }

  return answer;
}
