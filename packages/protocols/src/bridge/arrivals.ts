/**
 * The other side of the bridge's routes, as facts: whether a deposit to
 * DuskEVM arrived there, whether a migration into Dusk was paid out, and
 * whether a transfer out to another chain arrived there. Each credit pays
 * one transfer, in the order they were sent. The app passes its fetch, the
 * URLs and the archive it reads, and its own caches; nothing here keeps
 * state outside the calls. Not an entry point.
 *
 * @module
 */

import { DETAILS_BATCH, TRANSFER_CONTRACT, historyRange, type Archive, type HistoryEntry, type ReadDetails } from "@dusk-network/archive";
import type { EvmAddress } from "@dusk-network/networks";
import { evmAddressOf, isAccount, memoText, parseContractId, parseJsonExact } from "@dusk-network/primitives";

import { BRIDGE_FUNCTIONS } from "../duskevm.ts";
import { fetchTxDetails } from "../history.ts";
import { bytesOf, depositArgsOf } from "../internal/deposit-args.ts";
import { batches, readInOrder } from "../internal/parallel.ts";
import { isObject, listOf, prop } from "../internal/util.ts";
import {
  CREDIT_WINDOW_MS,
  ETH_BRIDGE_FINALIZED_TOPIC,
  EVM_ADDRESS,
  EVM_HASH,
  RANGE_REFUSED,
  TIMEOUT_MS,
  TRANSFER_TOPIC,
  WAIT_MS,
  WEI_PER_LUX,
  addressOf,
  allOpen,
  bridgeContractsOf,
  byTime,
  depositsIn,
  duskHashOf,
  evmHashOf,
  firstOf,
  groupBy,
  heightOf,
  hex,
  inOrder,
  isMigration,
  isEvmText,
  isService,
  lastOf,
  luxOf,
  messageOf,
  msOf,
  networkOf,
  pays,
  quantityOf,
  queued,
  reader,
  routesOf,
  settle,
  topicOf,
  triage,
  uniqueByHash,
  urlOf,
  usedOf,
  withPast,
  type BridgeNet,
  type Credit,
  type DepositItem,
  type MigrationRoute,
  type Pace,
  type Queued,
  type Reader,
  type ServiceRoute,
} from "./common.ts";
import { depositArrivalsFromExplorer } from "./explorer.ts";
import type {
  Arrival,
  BlockTimes,
  BridgeNetwork,
  Deposit,
  DepositArrivalOptions,
  FactCache,
  HistoryLike,
  HistoryScan,
  MigrationPayout,
  MigrationPayoutOptions,
  NoPayout,
  Scan,
  ServiceArrivalOptions,
  ServiceTransfer,
  ServiceTransferFacts,
} from "./types.ts";

/** How long before its transfer's block a credit still counts: Dusk's clock and the other chain's can differ. 2 minutes, in milliseconds. */
export const CLOCK_SLACK_MS = 120_000;
/**
 * Blocks a search's first log search asks for at once: each one after asks
 * for twice as many as one the RPC answered whole, up to 100,000, and fewer
 * where the RPC asks for it. The width is kept in the search's `scan`.
 */
export const LOG_WINDOW = 5_000;
/** Log searches one call makes for a group of equal transfers, by default: one more where the search ahead takes them all while its blocks are read again. */
export const LOG_WINDOWS = 8;
/** Equal deposits sent within this of each other are paid in their order: 2 hours, in milliseconds. */
export const DEPOSIT_HORIZON_MS: number = 2 * 60 * 60_000;
/** Equal transfers out sent within this of each other are paid in their order, or 4 times the route's usual time: 12 hours, in milliseconds. */
export const SERVICE_HORIZON_MS: number = 12 * 60 * 60_000;
/** Pages of its account's history one call reads for a transfer's earlier equal ones; a longer history is read on in the next call, from its `scan`. */
export const HISTORY_PAGES = 4;

// About one Dusk block every 10 seconds: how far back a sender's history is read.
const DUSK_BLOCK_MS = 10_000;
// The blocks the chain's pace is read over, from a block rounded down to a
// multiple of `PACE_STEP` so that the app's cache keeps its time, and how
// long before the transfer a search starts as the pace says: the block is
// then checked by its time, and stepped back while it's still later.
const PACE_SAMPLE = 100_000n;
const PACE_STEP = 10_000n;
const START_MS = 10 * 60_000;
const MIN_WINDOW = 50n;
// The widest a search's windows grow, while the RPC answers them whole.
const MAX_WINDOW = 100_000n;
// How far back from the head a search's last window reaches: those blocks
// are read again on each call.
const OVERLAP = 1_000n;
// How long after a search first reaches the head it reads its blocks again
// from its first one; each pass after waits as long again as it has been
// since then, so the waits about double each time.
const RECHECK_MS = 60_000;
// How many passes over the blocks before a credit, since it was found, a
// transfer waits for before it takes the credit where a later equal one,
// still without its own, could have had it instead.
const CONFIRM_PASSES = 8;
const WORDS = /^0x(?:[0-9a-fA-F]{64})+$/;

/** A list an answer gives, or none. */

const isEvmHash = (value: string): value is `0x${string}` => EVM_HASH.test(value);

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** How far a transfer's history is read, as a result gave it; null for anything else. */
function historyScanOf(read: unknown): HistoryScan | null {
  const of = prop(read, "of");
  const listed = prop(read, "found");

  if (!isObject(read) || typeof of !== "string" || !Array.isArray(listed)) return null;

  const given = prop(read, "lo");
  const ahead = prop(read, "next");
  const lo = given === null ? null : heightOf(given);
  const next = ahead === null ? null : { from: heightOf(prop(ahead, "from")), page: heightOf(prop(ahead, "page")), to: heightOf(prop(ahead, "to")) };

  if ((given !== null && lo === null) || (lo === null && next === null)) return null;

  let range: HistoryScan["next"] = null;

  if (next) {
    const { from, page, to } = next;

    if (from === null || to === null || page === null || page < 1 || from > to) return null;

    range = { from, page, to };
  }

  const found = listed.flatMap((each: unknown) => {
    const hash = duskHashOf(prop(each, "hash"));
    const height = heightOf(prop(each, "height"));
    const value = prop(each, "value");

    return hash && height !== null && typeof value === "string" && /^\d{1,20}$/.test(value) ? [{ hash, height, value }] : [];
  });

  // One left out could be equal: it's read afresh.
  if (found.length !== listed.length) return null;

  return { found, lo, next: range, of };
}

type Recheck = { at: number; from: bigint | null; passes: number; since: number; size: number | null };

/**
 * A search's passes over its blocks again, as a result gave them: where the
 * one under way is (null between two), when the next begins, how many are
 * done, when the search first reached the head, and the width of the
 * windows it read them in, as an earlier version kept it; null for anything
 * else.
 */
function recheckOf(kept: unknown): Recheck | null {
  const given = prop(kept, "from");
  const from = given === null ? null : quantityOf(given);
  const at = prop(kept, "at");
  const since = prop(kept, "since");
  const passes = prop(kept, "passes");
  const width = prop(kept, "size");
  const size = typeof width === "number" && Number.isSafeInteger(width) && width >= Number(MIN_WINDOW) && width <= LOG_WINDOW ? width : null;

  if (!kept || typeof at !== "number" || !Number.isFinite(at) || typeof since !== "number" || !Number.isFinite(since)) return null;
  if (typeof passes !== "number" || !Number.isSafeInteger(passes) || passes < 0) return null;
  if (given !== null && from === null) return null;

  return { at, from, passes, since, size };
}

/** A search's passes over its blocks again, as its scan keeps them. */
function recheckIn({ at, from, passes, since }: Recheck): NonNullable<Scan["recheck"]> {
  return { at, from: from === null ? null : from.toString(), passes, since };
}

/**
 * Where a search stopped, what it searched for, the credits it found
 * before, the width of its windows, and how far the transfer's history is
 * read, as a result gave them; null for anything else.
 */
function scanOf(scan: unknown): Scan | null {
  const from = quantityOf(prop(scan, "from"));
  const history = historyScanOf(prop(scan, "history"));
  const basis = prop(scan, "basis");
  const search = prop(scan, "search");
  const out: Scan = history ? { history } : {};

  if (from !== null && typeof basis === "number" && Number.isFinite(basis) && typeof search === "string") {
    const seen = listOf(prop(scan, "seen")).flatMap((credit: unknown) => {
      const hash = evmHashOf(prop(credit, "hash"));
      const block = quantityOf(prop(credit, "block"));
      const at = msOf(prop(credit, "at"));
      const given = prop(credit, "sender");
      const sender = given === null ? null : addressOf(given);
      // The passes done before it was found: none where it isn't said.
      const done = prop(credit, "pass");
      const pass = typeof done === "number" && Number.isSafeInteger(done) && done >= 0 ? done : 0;

      return hash && block !== null && at !== null && sender !== "" ? [{ at, block: block.toString(), hash, pass, sender }] : [];
    });
    // Where it began, and its passes over the blocks again: without them,
    // as a search kept by an earlier version.
    const start = quantityOf(prop(scan, "start"));
    const recheck = start === null ? null : recheckOf(prop(scan, "recheck"));
    // The width of its windows, as an earlier version kept it for its passes
    // where it isn't said; and the narrowest the RPC refused.
    const width = prop(scan, "size");
    const narrowest = prop(scan, "refused");
    const size = typeof width === "number" && Number.isSafeInteger(width) && width >= Number(MIN_WINDOW) && width <= Number(MAX_WINDOW) ? width : (recheck?.size ?? null);
    const refused = typeof narrowest === "number" && Number.isSafeInteger(narrowest) && narrowest > 0 ? narrowest : null;

    Object.assign(out, { basis, from: from.toString(), search, seen });
    if (start !== null) out.start = start.toString();
    if (recheck) out.recheck = recheckIn(recheck);
    if (size !== null) out.size = size;
    if (refused !== null) out.refused = refused;
  } else if (!history) {
    return null;
  }

  return out;
}

const minOf = (list: ReadonlyArray<bigint>): bigint => list.reduce((a, b) => (b < a ? b : a));

// ---------------------------------------------------------------------------
// Matching: each credit pays one transfer, in the order they were sent
// ---------------------------------------------------------------------------

/**
 * The queue of equal transfers: the app's, and those read from the chain
 * that were sent shortly before one of them, each within `horizonMs` of the
 * next. Older ones were paid before. The app's own win over a read of the
 * same transfer.
 */
function queueOf(given: ReadonlyArray<Queued>, read: ReadonlyArray<Queued>, horizonMs: number): Queued[] {
  const all = [...new Map([...read, ...given].map((item) => [item.hash, item])).values()].sort(byTime);
  const kept = all.map((item) => item.given);

  for (let i = all.length - 1; i > 0; i -= 1) {
    const item = all[i];
    const before = all[i - 1];

    if (item && before && kept[i] && item.at - before.at <= horizonMs) kept[i - 1] = true;
  }

  return all.filter((_, i) => kept[i]);
}

/**
 * The first transfer of the run of equal ones before `item`, each within
 * `horizonMs` of the next.
 */
function runStart(queue: ReadonlyArray<Queued>, item: Queued, horizonMs: number): Queued {
  let i = queue.indexOf(item);

  for (;;) {
    const here = queue[i];
    const before = queue[i - 1];

    if (i <= 0 || !here || !before || here.at - before.at > horizonMs) break;

    i -= 1;
  }

  return queue[Math.max(i, 0)] ?? item;
}

// ---------------------------------------------------------------------------
// EVM logs
// ---------------------------------------------------------------------------

/** `Transfer(address indexed, address indexed, uint256)`'s data: the value, one word. */
function transferValue(data: string): bigint | null {
  return /^0x[0-9a-fA-F]{64}$/.test(data) ? BigInt(data) : null;
}

/**
 * `ETHBridgeFinalized(address indexed from, address indexed to, uint256
 * amount, bytes extraData)`'s data: the amount, then where the extra data
 * starts (0x40), its length, and its words.
 */
function bridgeFinalizedAmount(data: string): bigint | null {
  if (!WORDS.test(data)) return null;

  const words = (data.length - 2) / 64;
  const word = (i: number): bigint => BigInt(`0x${data.slice(2 + i * 64, 2 + (i + 1) * 64)}`);

  if (words < 3 || word(1) !== 0x40n || BigInt(words) !== 3n + (word(2) + 31n) / 32n) return null;

  return word(0);
}

type LogFilter = { address: string; topics: ReadonlyArray<string | null>; wei: bigint; amountOf: (data: string) => bigint | null };

/**
 * A log as one of the credits searched for: not removed, from the contract
 * asked, with the topics asked, in the blocks asked, of the amount asked.
 */
function creditLog(log: unknown, { address, amountOf, from, to, topics, wei }: LogFilter & { from: bigint; to: bigint }): { hash: string; block: bigint; at: number | null; from: string } | null {
  if (!log || typeof log !== "object" || prop(log, "removed") === true) return null;
  if (String(prop(log, "address") ?? "").toLowerCase() !== address) return null;

  const got = listOf(prop(log, "topics")).map((topic) => String(topic).toLowerCase());

  if (got.length !== topics.length || topics.some((topic, i) => topic !== null && got[i] !== topic)) return null;

  const hash = evmHashOf(prop(log, "transactionHash"));
  const block = quantityOf(prop(log, "blockNumber"));

  if (!hash || block === null || block < from || block > to || amountOf(String(prop(log, "data") ?? "")) !== wei) return null;

  const seconds = quantityOf(prop(log, "blockTimestamp"));

  return { at: seconds === null ? null : Number(seconds) * 1000, block, from: `0x${(got[1] ?? "").slice(-40)}`, hash };
}

/** What a call reads once for all its searches on a chain. */
function once<T>(kept: Map<string, Promise<T>>, key: string, get: () => Promise<T>): Promise<T> {
  const known = kept.get(key);

  if (known) return known;

  const got = get();

  kept.set(key, got);
  // One that failed is read again by the next search.
  got.catch(() => kept.delete(key));

  return got;
}

/** A block's time, in milliseconds: from the app's cache, else the chain. */
async function blockTime(read: Reader, url: string, block: bigint, cache: BlockTimes | undefined): Promise<number> {
  const kept = cache?.get(Number(block));

  if (typeof kept === "number" && Number.isFinite(kept)) return kept;

  return once(read.once.times, `time ${url} ${block}`, async () => {
    const seconds = quantityOf(prop(await read.rpc(url, "eth_getBlockByNumber", [hex(block), false]), "timestamp"));

    if (seconds === null) throw new Error(`The chain gave no time for block ${block}`);

    const at = Number(seconds) * 1000;

    cache?.set(Number(block), at);

    return at;
  });
}

/** The chain's head, read once a call: the head its pace was read with, where the call read that. */
async function headOf(read: Reader, url: string): Promise<bigint> {
  const paced = read.once.paces.get(`pace ${url}`);

  if (paced) return (await paced).head;

  return once(read.once.heads, `head ${url}`, async () => {
    const head = quantityOf(await read.rpc(url, "eth_blockNumber", []));

    if (head === null) throw new Error("The chain gave no head");

    return head;
  });
}

/**
 * The chain's head, its time, and its pace (blocks a second) over its last
 * 100,000 blocks or so, read once a call.
 */
function paceOf(read: Reader, url: string, cache: BlockTimes | undefined): Promise<Pace> {
  return once(read.once.paces, `pace ${url}`, async () => {
    const latest = await read.rpc(url, "eth_getBlockByNumber", ["latest", false]);
    const head = quantityOf(prop(latest, "number"));
    const headSeconds = quantityOf(prop(latest, "timestamp"));

    if (head === null || headSeconds === null) throw new Error("The chain gave no head");

    cache?.set(Number(head), Number(headSeconds) * 1000);
    read.once.times.set(`time ${url} ${head}`, Promise.resolve(Number(headSeconds) * 1000));

    const back = head < PACE_SAMPLE ? 0n : ((head - PACE_SAMPLE) / PACE_STEP) * PACE_STEP;
    let pace = 1;

    if (back < head) {
      const span = Number(headSeconds) - (await blockTime(read, url, back, cache)) / 1000;

      if (span > 0) pace = Number(head - back) / span;
    }

    return { head, pace, seconds: Number(headSeconds) };
  });
}

/**
 * The chain's head, and a block from before `atMs`: the block 10 minutes
 * before it, as the chain's pace says, checked by its time, and stepped back
 * while that's still later, twice as far each time, as the chain's pace may
 * have changed.
 */
async function startBefore(read: Reader, url: string, atMs: number, cache: BlockTimes | undefined): Promise<{ head: bigint; start: bigint }> {
  const { head, pace, seconds } = await paceOf(read, url, cache);
  const back = (block: bigint, ms: number, times: number): bigint => {
    const step = BigInt(Math.ceil((Math.max(0, ms) / 1000) * pace * times));

    return block > step ? block - step : 0n;
  };
  let start = back(head, seconds * 1000 - atMs + START_MS, 1);

  for (let times = 2; start > 0n; times *= 2) {
    const at = await blockTime(read, url, start, cache);

    if (at <= atMs) break;

    start = back(start, at - atMs + START_MS, times);
  }

  return { head, start };
}

type Search = LogFilter & {
  url: string;
  start: bigint;
  floor: bigint;
  head: bigint;
  size: bigint;
  refused: bigint | null;
  overlap?: bigint;
  maxWindows: number;
  blockTimes: BlockTimes | undefined;
  enough: (credits: Credit[]) => boolean;
  until: number | null;
  known: Credit[];
};

type Searched = { asked: number; complete: boolean; covered: boolean; credits: Credit[]; low: bigint | null; next: bigint; refused: bigint | null; size: bigint };

/**
 * The credits asked for from block `start`, a window of blocks at a time, at
 * most `maxWindows`, until `head`, `enough`, or a window ending after
 * `until` (`covered`, as the block before `start` may already be, where a
 * search before stopped there): each checked against what was asked, with
 * its block's time. Each window is `size` blocks wide, twice as wide after
 * one the RPC answered whole, up to `MAX_WINDOW`, and narrower than any it
 * refused (`refused`, the narrowest). One it won't search at once, or one
 * wider than `LOG_WINDOW` that isn't answered, is asked again a quarter as
 * wide, or as wide as the widest it answered where that's wider: `size` and
 * `refused` are as the search leaves them. The window ending at `head`
 * reaches back up to `overlap` blocks from it, no wider than `size`, though
 * not under `floor`: those blocks are read again (from `low`). `asked`: the
 * windows asked.
 */
async function searchLogs(
  read: Reader,
  { address, amountOf, blockTimes, enough, floor, head, known, maxWindows, overlap = OVERLAP, refused: kept, size: width, start, topics, until, url, wei }: Search
): Promise<Searched> {
  // What an earlier search found before `start`.
  const credits: Credit[] = [...known];
  const seen = new Set(known.map((credit) => credit.hash));
  let from = start;
  let size = width;
  let refused = kept;
  let covered = false;
  let asked = 0;
  let low: bigint | null = null;
  let took: bigint | null = null;

  if (until !== null && start > floor && start <= head) covered = (await blockTime(read, url, start - 1n, blockTimes)) > until;

  while (!covered && asked < maxWindows && from <= head) {
    const to = from + size - 1n < head ? from + size - 1n : head;
    const back = head + 1n - (size < overlap ? size : overlap);
    const lo = to === head && back < from ? (back > floor ? back : floor) : from;
    const blocks = to - lo + 1n;
    let logs: unknown;

    asked += 1;

    try {
      logs = await read.rpc(url, "eth_getLogs", [{ address, fromBlock: hex(lo), toBlock: hex(to), topics }]);
    } catch (error) {
      if (blocks > MIN_WINDOW && (blocks > BigInt(LOG_WINDOW) || RANGE_REFUSED.test(messageOf(error)))) {
        const fits = took !== null && took < blocks && took > blocks / 4n ? took : blocks / 4n;

        if (refused === null || blocks < refused) refused = blocks;
        size = fits > MIN_WINDOW ? fits : MIN_WINDOW;
        continue;
      }

      throw error;
    }

    if (to === head) low = lo;
    if (took === null || blocks > took) took = blocks;

    // Answered whole: the next one twice as wide, while narrower than any refused.
    if (blocks === size) {
      const wider = size * 2n < MAX_WINDOW ? size * 2n : MAX_WINDOW;

      if (refused === null || wider < refused) size = wider;
    }

    const matches = [];
    const missing = new Map<bigint, number | undefined>();
    const stamps = new Map<bigint, number>();

    for (const log of listOf(logs)) {
      const found = creditLog(log, { address, amountOf, from: lo, to, topics, wei });

      if (!found || seen.has(found.hash)) continue;
      seen.add(found.hash);

      // Only earlier stamps are visible to a cache lookup in log order.
      const { at, block } = found;
      let write = at !== null;

      if (at === null) {
        const kept = stamps.get(block) ?? blockTimes?.get(Number(block));

        if (typeof kept === "number" && Number.isFinite(kept)) found.at = kept;
        else if (!missing.has(block)) {
          missing.set(block, undefined);
          write = true;
        }
      } else if (blockTimes) stamps.set(block, at);

      matches.push({ found, write });
    }

    try {
      await readInOrder(
        missing.keys(),
        (block) => blockTime(read, url, block, undefined),
        (time, block) => missing.set(block, time)
      );
    } finally {
      // Even on failure the cache keeps exactly the prefix before the failed lookup.
      for (const { found, write } of matches) {
        const { at, block, from, hash } = found;
        const time = at ?? missing.get(block);

        if (time === undefined) break;
        if (write) blockTimes?.set(Number(block), time);
        credits.push({ at: time, block, from, hash, success: true, wei });
      }
    }

    from = to + 1n;

    if (enough(credits)) break;
    if (until !== null && from <= head && (await blockTime(read, url, to, blockTimes)) > until) {
      covered = true;
      break;
    }
  }

  return { asked, complete: from > head, covered, credits, low, next: from, refused, size };
}

type Group = { given: Queued[]; queue: Queued[]; guarded: boolean; unsure: ReadonlySet<string>; rivals?: ReadonlySet<string> | undefined; filter: LogFilter };
type FollowOptions = { url: string; maxWindows: number; blockTimes: BlockTimes | undefined; now: number; slackMs: number; windowMs: number; used: Set<string> };
type Resumed = { basis: number; from: string; seen?: Scan["seen"] | undefined; start?: string | undefined; recheck?: Scan["recheck"] | undefined; size?: number | undefined; refused?: number | undefined };

/**
 * One group of equal transfers followed to their credits in a chain's logs:
 * from where the last search for the same logs stopped when it began no
 * later than the group's first transfer, else from the block the first was
 * sent at (as the app saw the chain's head then), else from about when it
 * was sent.
 *
 * Each block is read more than once: on each call, those up to `OVERLAP`
 * under the head, and once the search has reached the head with a transfer
 * not arrived, all of them again from where the search began, a pass at a
 * time: the first a minute later, each after as long again as it has been
 * since then, and one after the other, as far as its credit, while an
 * arrival is held back. A pass under way takes what the search ahead leaves
 * of a call's windows, one at least. A pass counts once it read the blocks
 * again, as does a call whose window at the head reached back to where the
 * search began. Both go on in windows as wide as the searches before left
 * them, narrower than the narrowest the RPC refused.
 */
async function followLogs(read: Reader, { filter, given, guarded, queue, rivals, unsure }: Group, { blockTimes, maxWindows, now, slackMs, url, used, windowMs }: FollowOptions): Promise<Map<string, Arrival>> {
  const out = new Map<string, Arrival>();
  const live = given.filter((item) => !unsure.has(item.hash));

  for (const item of given) if (unsure.has(item.hash)) out.set(item.hash, { reason: "unsure", state: "unknown" });

  if (!live.length) return out;

  if (guarded && allOpen(queue, windowMs, now)) {
    for (const item of live) out.set(item.hash, { state: "waiting" });

    return out;
  }

  const rules = { guarded, now, rivals, slackMs, used, windowMs };
  const first = firstOf(queue);
  const reach = first.at - (guarded ? windowMs : slackMs);
  // The logs searched for: a search for others, as for another sender or
  // amount, isn't carried on.
  const search = [filter.address, ...filter.topics.map((topic) => topic ?? "*"), filter.wei.toString()].join(":");
  const resumed: Resumed[] = live.flatMap(({ scan }) =>
    scan?.from !== undefined && scan.search === search && scan.basis !== undefined && scan.basis <= first.at
      ? [{ basis: scan.basis, from: scan.from, recheck: scan.recheck, refused: scan.refused, seen: scan.seen, size: scan.size, start: scan.start }]
      : []
  );
  const carried = new Map<string, Credit>();

  // The credits found before where an earlier search stopped: every one
  // counts again, as the transfer it paid may be among the queue's.
  for (const scan of resumed) {
    for (const credit of scan.seen ?? []) {
      if (credit.at >= reach) carried.set(credit.hash, { at: credit.at, block: BigInt(credit.block), from: credit.sender, hash: credit.hash, pass: credit.pass ?? 0, success: true, wei: filter.wei });
    }
  }

  let head: bigint;
  let start: bigint;
  // The block the search began at, and its passes over the blocks before.
  let floor: bigint;
  let recheck: Recheck | null = null;
  const starts = resumed.flatMap((scan) => (scan.start === undefined ? [] : [BigInt(scan.start)]));

  if (resumed.length && resumed.every((scan) => scan.basis === first.at)) {
    const kept = resumed.reduce((a, b) => (BigInt(b.from) < BigInt(a.from) ? b : a));

    start = BigInt(kept.from);
    recheck = recheckOf(kept.recheck);

    if (starts.length === resumed.length) {
      floor = minOf(starts);
      head = await headOf(read, url);
    } else {
      // Kept without where it began: from where a search from the first
      // begins.
      const fresh = first.notBefore !== null ? { head: await headOf(read, url), start: first.notBefore } : await startBefore(read, url, reach, blockTimes);

      floor = fresh.start;
      head = fresh.head;
    }
  } else if (resumed.length) {
    // Begun from a transfer before the first now, as one that since
    // arrived: none of the queue's credits is before where a search from
    // the first starts, which it skips to.
    const from = minOf(resumed.map((scan) => BigInt(scan.from)));
    const fresh = first.notBefore !== null ? { head: await headOf(read, url), start: first.notBefore } : await startBefore(read, url, reach, blockTimes);

    head = fresh.head;
    start = from > fresh.start ? from : fresh.start;
    floor = fresh.start;
  } else if (first.notBefore !== null) {
    start = first.notBefore;
    floor = start;
    head = await headOf(read, url);
  } else {
    ({ head, start } = await startBefore(read, url, reach, blockTimes));
    floor = start;
  }

  if (floor > start) floor = start;

  // No later than a credit found before: the blocks are read again from it.
  for (const credit of carried.values()) if (credit.block !== null && credit.block < floor) floor = credit.block;

  // The width of the windows, and the narrowest the RPC refused, as the
  // searches before left them: the narrowest of each.
  const sizes = resumed.flatMap((scan) => (scan.size === undefined ? [] : [BigInt(scan.size)]));
  const refusals = resumed.flatMap((scan) => (scan.refused === undefined ? [] : [BigInt(scan.refused)]));
  const width = sizes.length ? minOf(sizes) : BigInt(LOG_WINDOW);

  /**
   * The given transfers' credits with `found`: those that arrived, by their
   * credits, and those held back (`held`), with the last of their credits'
   * blocks (`top`). One a later transfer of the queue, still without a
   * credit, could have had the credit of instead is held back until the
   * blocks before it are read again `CONFIRM_PASSES` times since it was
   * found: its own may yet be found there.
   */
  const settled = (found: Credit[], seen: boolean): { arrived: Set<string>; assigned: Map<string, Credit>; held: Set<string>; top: bigint | null; verdicts: ReturnType<typeof settle>["verdicts"] } => {
    const { assigned, verdicts } = settle(queue, found, rules);
    const passes = recheck?.passes ?? 0;
    const mine = new Set(live.map((item) => item.hash));
    const arrived = new Set<string>();
    const held = new Set<string>();
    let top: bigint | null = null;

    queue.forEach((item, i) => {
      const credit = assigned.get(item.hash);

      if (!credit || !mine.has(item.hash) || verdicts.get(item.hash) !== "arrived" || !(seen || !guarded)) return;

      // A later one without a credit could have had this one instead.
      const doubt = !guarded && passes - (credit.pass ?? 0) < CONFIRM_PASSES && queue.slice(i + 1).some((later) => !assigned.has(later.hash) && pays(later, credit, rules));

      if (!doubt) {
        arrived.add(credit.hash);
      } else {
        held.add(item.hash);
        if (credit.block !== null && (top === null || credit.block > top)) top = credit.block;
      }
    });

    return { arrived, assigned, held, top, verdicts };
  };
  /** The credits found in this call, with the passes done before the next one to begin. */
  const mark = (found: Credit[]): Credit[] => {
    const pass = recheck === null ? 0 : recheck.passes + (recheck.from !== null ? 1 : 0);

    return found.map((credit) => (credit.pass === undefined ? { ...credit, pass } : credit));
  };
  // Where the credits can't be told apart, only those in the transfers'
  // windows count: once they're all over, read no further than the last.
  const last = lastOf(queue).at + windowMs;
  const until = guarded && now >= last ? last : null;
  const due = recheck !== null && (recheck.from !== null || now >= recheck.at);
  const ahead = await searchLogs(read, {
    ...filter,
    blockTimes,
    // Once every transfer of the queue has its credit: read no further.
    enough: (found) => !guarded && settle(queue, found, rules).assigned.size === queue.length,
    floor,
    head,
    known: [...carried.values()],
    maxWindows,
    refused: refusals.length ? minOf(refusals) : null,
    size: width,
    start,
    until,
    url,
  });
  const { complete, covered, next } = ahead;
  const seen = complete || covered;
  // Its window at the head reached back to where the search began: every
  // block read before this call is read again, as by a pass.
  const again = recheck !== null && ahead.low !== null && ahead.low <= floor && start > floor;

  if (again && recheck !== null) recheck = { ...recheck, passes: recheck.passes + 1 };

  let credits = mark(ahead.credits);
  const before = settled(credits, seen);
  let { refused, size } = ahead;

  if ((seen || before.held.size) && recheck === null) recheck = { at: before.held.size ? now : now + RECHECK_MS, from: null, passes: 0, since: now, size: null };

  // A transfer not arrived yet: the blocks read before this call, again, as
  // far as the search ahead reads; while an arrival is held back, as far as
  // its credit. With what the search ahead leaves of a call's windows, one
  // at least.
  if (recheck !== null && (due || before.held.size) && before.arrived.size < live.length) {
    const from = recheck.from !== null && recheck.from > floor ? recheck.from : floor;
    const below = ahead.low !== null && ahead.low < start ? ahead.low : start;
    const pass = await searchLogs(read, {
      ...filter,
      blockTimes,
      // Read through: a credit further on, still before those found ahead,
      // could be a transfer's first.
      enough: () => false,
      floor: from,
      head: before.top !== null && before.top < below ? before.top : below - 1n,
      known: credits,
      maxWindows: maxWindows < 1 ? 0 : Math.max(1, maxWindows - ahead.asked),
      refused,
      size,
      start: from,
      until,
      url,
    });
    const done = pass.complete || pass.covered;
    // A pass that read no block is none: only one that read the blocks again
    // counts, and not twice in a call.
    const counted = done && !again && pass.next > floor;

    recheck = done ? { ...recheck, at: now + Math.max(RECHECK_MS, now - recheck.since), from: null, passes: recheck.passes + (counted ? 1 : 0) } : { ...recheck, from: pass.next };
    credits = mark(pass.credits);
    ({ refused, size } = pass);
  }

  const { arrived, assigned, held, verdicts } = settled(credits, seen);

  // Passes go on one after the other while an arrival is held back; once one
  // arrives with others still waiting, theirs begin again a minute later,
  // the waits growing from there.
  if (recheck !== null && held.size) recheck = { ...recheck, at: Math.min(recheck.at, now) };
  else if (recheck !== null && arrived.size && arrived.size < live.length) recheck = { ...recheck, at: Math.min(recheck.at, now + RECHECK_MS), since: now };

  // The next search carries on from where this one stopped, with the
  // credits found so far: a transfer that arrived may come back from the
  // chain among those before the next one, and takes its own again.
  const scan: Scan = {
    basis: first.at,
    from: next.toString(),
    ...(recheck ? { recheck: recheckIn(recheck) } : {}),
    ...(refused === null ? {} : { refused: Number(refused) }),
    search,
    seen: credits.flatMap((credit) => (credit.at >= reach && credit.block !== null ? [{ at: credit.at, block: credit.block.toString(), hash: credit.hash, pass: credit.pass ?? 0, sender: credit.from }] : [])),
    size: Number(size),
    start: floor.toString(),
  };

  for (const item of live) {
    const credit = assigned.get(item.hash);
    const verdict = verdicts.get(item.hash);

    if (held.has(item.hash)) {
      out.set(item.hash, { scan, state: "waiting" });
    } else if (credit && arrived.has(credit.hash)) {
      used.add(credit.hash);
      out.set(item.hash, {
        amount: credit.wei / WEI_PER_LUX,
        at: credit.at,
        block: credit.block === null ? null : Number(credit.block),
        hash: credit.hash,
        state: "arrived",
      });
    } else if (guarded ? !seen : verdict === "waiting" && !complete) {
      out.set(item.hash, { reason: "searching", scan, state: "unknown" });
    } else if (verdict === "waiting") {
      out.set(item.hash, { scan, state: "waiting" });
    } else {
      out.set(item.hash, { reason: verdict === "unsure" ? "unsure" : "late", scan, state: "unknown" });
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// The archive
// ---------------------------------------------------------------------------

type Counter = { requests: number };

/** The transfers whose memo is exactly each of `memos`, as the archive lists them: one request. */
async function byMemo(archive: Archive, memos: Iterable<string>, counter: Counter): Promise<Map<string, readonly unknown[]>> {
  const list = [...new Set(memos)];

  if (!list.length) return new Map();

  counter.requests += 1;

  const data = await archive.query(`query { ${list.map((memo, i) => `m${i}: transactionsByMemo(memo: ${JSON.stringify(memo)}) { json }`).join(" ")} }`);

  return new Map(list.map((memo, i) => [memo, listOf(prop(data[`m${i}`], "json"))]));
}

/**
 * A transaction as `tx(hash) { blockHeight blockTimestamp err tx { memo
 * json } }` gives it: its block's height and time, whether it failed, its
 * kind, and as a public transfer, whom it paid how much and its memo as the
 * route's bridge reads it. Null for none; `kind` null when its JSON can't be
 * read.
 */
type TransferFacts = { at: number | null; failed: boolean; height: number | null; kind: string | null; memo: string; receiver: string | null; value: bigint | null };

function transferFacts(raw: unknown): TransferFacts | null {
  if (!raw || typeof raw !== "object") return null;

  let json: unknown = null;

  try {
    json = parseJsonExact(String(prop(prop(raw, "tx"), "json") ?? ""));
  } catch {
    json = null;
  }

  const seconds = Number(prop(raw, "blockTimestamp"));
  const err = prop(raw, "err");
  const blockHeight = prop(raw, "blockHeight");
  const type = prop(json, "type");
  const receiver = prop(json, "receiver");

  return {
    at: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
    failed: err !== null && err !== undefined,
    height: /^\d+$/.test(String(blockHeight)) ? heightOf(Number(blockHeight)) : null,
    kind: typeof type === "string" ? type : null,
    memo: memoText(prop(prop(raw, "tx"), "memo")),
    receiver: typeof receiver === "string" ? receiver : null,
    value: luxOf(prop(json, "value")),
  };
}

/** Count only the batches started, including any that fail. */
function readTransactions<T>(hashes: string[], counter: Counter, read: (batch: string[]) => Promise<T>, apply: (data: T, batch: string[]) => void): Promise<void> {
  return readInOrder(
    batches(hashes, DETAILS_BATCH),
    (batch) => {
      counter.requests += 1;

      return read(batch);
    },
    apply
  );
}

/** Transactions as `transferFacts` reads them, by hash, a batch per request: those the archive has. */
async function transfersOf(archive: Archive, hashes: ReadonlyArray<string>, counter: Counter): Promise<Map<string, TransferFacts>> {
  const out = new Map<string, TransferFacts>();

  await readTransactions(
    [...new Set(hashes)],
    counter,
    (batch) => archive.query(`query { ${batch.map((hash, j) => `x${j}: tx(hash: "${hash}") { blockHeight blockTimestamp err tx { memo json } }`).join(" ")} }`),
    (data, batch) => {
      batch.forEach((hash, j) => {
        const facts = transferFacts(data[`x${j}`]);

        if (facts) out.set(hash, facts);
      });
    }
  );

  return out;
}

/** Details of transactions, a batch per request. */
async function detailsOf(archive: Archive, hashes: ReadonlyArray<string>, counter: Counter): Promise<Map<string, ReadDetails>> {
  const out = new Map<string, ReadDetails>();

  await readTransactions(
    [...new Set(hashes)],
    counter,
    (batch) => fetchTxDetails(archive, batch),
    (data) => {
      for (const [hash, found] of data) out.set(hash, found);
    }
  );

  return out;
}

/**
 * A deposit's call, as `tx(hash) { blockHeight blockTimestamp err tx {
 * callData { contractId fnName data } } }` gives it: whether it went
 * through, its block's time, its function, and for a call of DuskEVM's
 * bridge or Portal on Dusk, what it did (`bridge`: a deposit's amount and
 * DuskEVM address; null for any other call of theirs, or one whose
 * arguments don't read as one, which leaves no DUSK for DuskEVM all the
 * same). Null for none.
 */
type Call = { bridge?: { kind: string; amount?: string; to?: string } | null; fnName: string | undefined; success: boolean; timestamp: number | null };

function callOf(net: BridgeNet, raw: unknown): Call | null {
  if (!raw || typeof raw !== "object") return null;

  const call = prop(prop(raw, "tx"), "callData");
  const id = prop(call, "contractId");
  const fn = prop(call, "fnName");
  const contractId = id ? String(id) : undefined;
  const fnName = fn ? String(fn) : undefined;
  const seconds = Number(prop(raw, "blockTimestamp"));
  const out: Call = { fnName, success: !failedTx(raw), timestamp: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null };
  const contracts = bridgeContractsOf(net);
  const called = parseContractId(contractId?.trim());

  if (contracts && called && (called === contracts.bridge || called === contracts.portal)) {
    const data = prop(call, "data");
    const args = called === contracts.bridge && fnName === BRIDGE_FUNCTIONS.deposit ? bytesOf(typeof data === "string" ? data : null) : null;
    const deposit = args && depositArgsOf(args);

    out.bridge = deposit ? { amount: String(deposit.amountLux), kind: "deposit", to: deposit.recipient } : null;
  }

  return out;
}

/** Whether a transaction, as the archive gives it, failed. */
const failedTx = (raw: unknown): boolean => {
  const err = prop(raw, "err");

  return err !== null && err !== undefined && err !== "";
};

/** A transaction's block height, as the archive gives it; null for none. */
const heightIn = (raw: unknown): number | null => {
  const height = prop(raw, "blockHeight");

  return /^\d+$/.test(String(height)) ? heightOf(Number(height)) : null;
};

/**
 * Whether a deposit's call, as `callOf` reads it, says all a match reads of
 * it: its time, and that it failed, that it's another call of DuskEVM's
 * bridge or Portal than a deposit, or a deposit's amount and DuskEVM
 * address. One that doesn't, as one whose arguments the archive gave cut
 * short, is asked for again: the archive may give it whole later.
 */
function decided(call: Call | null): boolean {
  if (!call || call.timestamp === null) return false;
  if (!call.success) return true;
  // Not a call of the bridge's contracts, as the network names them.
  if (call.bridge === undefined) return false;
  if (call.bridge === null) return call.fnName !== undefined && call.fnName !== BRIDGE_FUNCTIONS.deposit;

  return call.bridge.kind !== "deposit" || (luxOf(call.bridge.amount) !== null && addressOf(call.bridge.to) !== "");
}

/**
 * The calls of deposits a sender's history lists, by hash, as `callOf` reads
 * them: a batch a request, with the last finalized block. One that can't
 * change any more, in a block at or under that one, and that says all a
 * match reads of it (`decided`), is kept in the app's `cache`, by the
 * network, its bridge and the transaction's hash, and isn't asked for
 * again; others are asked for each time.
 */
async function depositCalls(archive: Archive, net: BridgeNet, hashes: ReadonlyArray<string>, cache: FactCache | undefined, counter: Counter): Promise<Map<string, Call>> {
  const out = new Map<string, Call>();
  const keyOf = (hash: string): string => `deposit:${net.chainId}:${bridgeContractsOf(net)?.bridge ?? ""}:${hash}`;
  const missing: string[] = [];

  for (const hash of new Set(hashes)) {
    const kept = cache ? keptCall(net, cache, keyOf(hash), hash) : null;

    if (kept) out.set(hash, kept);
    else missing.push(hash);
  }

  await readTransactions(
    missing,
    counter,
    (batch) =>
      archive.query(
        `query { pair: lastBlockPair { json } ${batch.map((hash, j) => `t${j}: tx(hash: "${hash}") { blockHeight blockTimestamp err tx { callData { contractId fnName data } } }`).join(" ")} }`
      ),
    (data, batch) => {
      const finalized = Number(prop(prop(prop(data["pair"], "json"), "last_finalized_block"), 0));

      batch.forEach((hash, j) => {
        const raw = data[`t${j}`];
        const call = callOf(net, raw);

        if (!call) return;

        out.set(hash, call);

        const height = heightIn(raw);

        if (cache && height !== null && Number.isSafeInteger(finalized) && height <= finalized && decided(call)) {
          try {
            cache.set(keyOf(hash), JSON.stringify({ hash, tx: raw }));
          } catch {
            // Not kept: asked for again next time.
          }
        }
      });
    }
  );

  return out;
}

/**
 * A deposit's call kept in the app's cache, as `callOf` reads it; null where
 * none is kept, or what is kept isn't this transaction's call, in a block,
 * saying all a match reads of it.
 */
function keptCall(net: BridgeNet, cache: FactCache, key: string, hash: string): Call | null {
  try {
    const text = cache.get(key);

    if (typeof text !== "string" || !text) return null;

    const kept: unknown = JSON.parse(text);
    const tx = prop(kept, "tx");
    const call = prop(kept, "hash") === hash && heightIn(tx) !== null ? callOf(net, tx) : null;

    return decided(call) ? call : null;
  } catch {
    return null;
  }
}

/**
 * A transfer whose history is read: its hash, its Dusk block's time and
 * height, the block on the other chain its credit can't be before, and its
 * scan.
 */
type Reading = { hash: string; at: number; height: number; notBefore: bigint | null; scan: Scan | null };

type HistoryRead<T extends Reading> = {
  account: string;
  direction: "in" | "out";
  horizonMs: number;
  reach: number;
  pages: number;
  keep: (entry: HistoryEntry) => boolean;
  of: (item: T) => string;
  peersOf: (found: HistoryScan["found"]) => Promise<{ peers: Queued[]; unread: ReadonlyArray<{ hash: string; height: number }> }>;
};

type Histories<T extends Reading> = { covered: T[]; given: Queued[]; queue: Queued[]; states: Map<string, HistoryScan>; unread: Map<string, number[]> };

/**
 * The history a group of equal transfers needs, each transfer's read on
 * from where its scan stopped: its account's history from `reach` blocks
 * under its block up to it, and `reach` further down at a time while the
 * run of equal transfers it is in reaches within `horizonMs` of the bottom.
 * The transfer itself must be listed there: until it is, the archive
 * hasn't read its block. Each transfer reads `pages` pages at most, so a
 * later one's history never keeps an earlier one waiting.
 *
 * Those whose history is all read are `covered`, and `given` as the queue
 * holds them, with `queue`: theirs and the equal transfers found
 * (`peersOf`), and `unread`: by transfer, the heights it read of those that
 * could be equal but can't be read. Each one's reading, done or not, is in
 * `states`.
 */
async function readHistories<T extends Reading>(
  archive: Archive,
  items: ReadonlyArray<T>,
  { account, direction, horizonMs, keep, of, pages, peersOf, reach }: HistoryRead<T>,
  counter: Counter
): Promise<Histories<T>> {
  const walks = items.map((item) => {
    const kept = item.scan?.history;
    const state: { of: string; lo: number | null; next: HistoryScan["next"]; found: HistoryScan["found"][number][] } =
      kept && kept.of === of(item)
        ? structuredClone({ found: [...kept.found], lo: kept.lo, next: kept.next, of: kept.of })
        : { found: [], lo: null, next: { from: Math.max(0, item.height - reach), page: 1, to: item.height }, of: of(item) };

    return { item, left: pages, state };
  });
  let covered: T[] = [];
  let given: Queued[] = [];
  let queue: Queued[] = [];
  const unread = new Map<string, number[]>();

  for (;;) {
    // Each one's next range, as far as its pages go.
    for (const walk of walks) {
      const { state } = walk;

      for (let next = state.next; next && walk.left > 0; next = state.next) {
        const range = await historyRange(archive, { account, direction, from: next.from, page: next.page, pages: walk.left, to: next.to });
        const { found } = state;

        counter.requests += range.requests;
        walk.left -= range.requests;

        for (const entry of range.entries) {
          if (keep(entry) && !found.some((each) => each.hash === entry.hash)) found.push({ hash: entry.hash, height: entry.blockHeight, value: String(entry.value) });
        }

        if (!range.complete) {
          state.next = { ...next, page: next.page + range.requests };
        } else if (state.lo === null && !found.some((each) => each.hash === walk.item.hash)) {
          // Its own block isn't read yet: its last page is read again.
          state.next = { ...next, page: next.page + range.requests - 1 };
          walk.left = 0;
        } else {
          state.lo = next.from;
          state.next = null;
        }
      }
    }

    const done = walks.filter((walk) => !walk.state.next);

    if (!done.length) {
      covered = [];
      given = [];
      break;
    }

    given = done.map((walk) => queued(walk.item)).sort(byTime);

    const mine = new Set(given.map((item) => item.hash));
    // The others found: those given are in the queue as they are.
    const { peers, unread: unknown } = await peersOf(uniqueByHash(done.flatMap((walk) => walk.state.found)).filter((entry) => !mine.has(entry.hash)));
    let deeper = false;

    queue = queueOf(given, peers, horizonMs);

    // A run reaching within a horizon of the bottom may go on under it: the
    // history is read further down.
    for (const walk of done) {
      const lo = walk.state.lo ?? 0;
      const bottomAt = lo === 0 ? -Infinity : walk.item.at - (walk.item.height - lo) * DUSK_BLOCK_MS;
      const self = given.find((each) => each.hash === walk.item.hash);

      if (self && runStart(queue, self, horizonMs).at - bottomAt < horizonMs) {
        walk.state.next = { from: Math.max(0, lo - reach), page: 1, to: lo - 1 };
        deeper = true;
      } else {
        unread.set(
          walk.item.hash,
          unknown.flatMap((each) => (each.height >= lo && each.height <= walk.item.height ? [each.height] : []))
        );
      }
    }

    if (!deeper) {
      covered = done.map((walk) => walk.item);
      break;
    }
  }

  return { covered, given, queue, states: new Map(walks.map((walk) => [walk.item.hash, walk.state])), unread };
}

type DepositGroup = { amount: bigint; to: string; bounds: ReadonlyMap<string, bigint | null>; cache: FactCache | undefined; calls: Map<string, Call | null>; supplied: ReadonlyMap<string, DepositItem> };

/**
 * Of the deposits a sender's history lists, those equal to the group's
 * (`to`, `amount`), from their calls: each with the block the app gave it
 * its credit can't be before; and those whose call or time the archive
 * doesn't give, which could be any deposit of up to what they paid, but
 * for one the app gave: its own facts tell. `calls` keeps each call read,
 * and the app's `cache` those that can't change any more.
 */
async function depositPeers(
  archive: Archive,
  net: BridgeNet,
  found: ReadonlyArray<{ hash: string; height: number }>,
  { amount, bounds, cache, calls, supplied, to }: DepositGroup,
  counter: Counter
): Promise<{ peers: Queued[]; unread: { hash: string; height: number }[] }> {
  const missing = found.flatMap((entry) => (calls.has(entry.hash) ? [] : [entry.hash]));
  const read = await depositCalls(archive, net, missing, cache, counter);

  for (const hash of missing) calls.set(hash, read.get(hash) ?? null);

  const peers: Queued[] = [];
  const unread: { hash: string; height: number }[] = [];

  for (const entry of found) {
    const call = calls.get(entry.hash);
    const bridged = call?.bridge;

    // Failed, or a call that isn't a deposit: no DUSK left for DuskEVM. A
    // deposit whose arguments can't be read could be any.
    if (call?.success === false || (bridged && bridged.kind !== "deposit") || (bridged === null && call?.fnName !== BRIDGE_FUNCTIONS.deposit)) continue;

    const own = supplied.get(entry.hash);
    let at = msOf(call?.timestamp);
    let paid = luxOf(bridged?.amount);
    let recipient = addressOf(bridged?.to);

    // One the app gave whose call can't be read: its own facts.
    if (own && (!call || at === null || paid === null || !recipient)) ({ amount: paid, at, to: recipient } = own);

    if (at === null || paid === null || !recipient) unread.push(entry);
    else if (recipient === to && paid === amount) peers.push({ at, given: false, hash: entry.hash, notBefore: bounds.get(entry.hash) ?? null, scan: null });
  }

  return { peers, unread };
}

/** Where a scan's search stopped, with the width of its windows, without its history. */
function searchOf(scan: Scan | null | undefined): Scan {
  if (scan?.from === undefined) return {};

  const out: Scan = { from: scan.from };

  if (scan.basis !== undefined) out.basis = scan.basis;
  if (scan.search !== undefined) out.search = scan.search;
  if (scan.seen !== undefined) out.seen = scan.seen;
  if (scan.start !== undefined) out.start = scan.start;
  if (scan.recheck !== undefined) out.recheck = scan.recheck;
  if (scan.size !== undefined) out.size = scan.size;
  if (scan.refused !== undefined) out.refused = scan.refused;

  return out;
}

/**
 * The transfers whose history isn't all read yet wait, with where their
 * reading stopped beside where their last search did.
 */
function waitForHistory(items: ReadonlyArray<{ hash: string; scan: Scan | null }>, { covered, states }: { covered: ReadonlyArray<{ hash: string }>; states: ReadonlyMap<string, HistoryScan> }, results: Map<string, Arrival>): void {
  const read = new Set(covered.map((item) => item.hash));

  for (const item of items) {
    const history = states.get(item.hash);

    if (!read.has(item.hash)) results.set(item.hash, { scan: history ? { ...searchOf(item.scan), history } : searchOf(item.scan), state: "waiting" });
  }
}

/**
 * A result, with how far its transfer's history is read, which every one
 * but an arrival keeps in its scan for the next call.
 */
function withHistory(hash: string, arrival: Arrival, given: ReadonlyArray<Queued>, states: ReadonlyMap<string, HistoryScan>): Arrival {
  const history = states.get(hash);

  if (!history || arrival.state === "arrived") return arrival;

  return { ...arrival, scan: { ...(arrival.scan ?? searchOf(given.find((each) => each.hash === hash)?.scan)), history } };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/**
 * A transfer out as given, checked: its route, the fee the app gives where
 * it gives one, and where an earlier search stopped.
 */
type TransferItem = { fee: bigint | null; hash: string; notBefore: bigint | null; route: ServiceRoute | undefined; scan: Scan | null };

/** A transfer out on a route that pays out, its payout address and token known. */
type RoutedItem = TransferItem & { route: ServiceRoute; payoutAddress: string; token: string };

/**
 * A transfer out as the chain has it, which pays out: its block's time and
 * height, the bridge's fee, what it pays out, and the address it pays.
 */
type SentItem = RoutedItem & { at: number; fee: bigint; height: number; net: bigint; to: string };

function transferIn(transfer: ServiceTransfer, services: ReadonlyArray<ServiceRoute>): TransferItem {
  const hash = duskHashOf(prop(transfer, "hash"));
  const asked = prop(transfer, "route");
  const route = services.find((each) => each.id === asked);
  const fee: unknown = prop(transfer, "fee");
  const given = fee !== undefined && fee !== null;
  const lux = given ? luxOf(fee) : null;

  if (!hash) throw new TypeError("A transfer's hash is its Dusk transaction's: 64 hex digits");
  if (given && lux === null) throw new TypeError("A transfer's fee is lux: at most a u64");

  return { fee: lux, hash, notBefore: quantityOf(transfer.notBefore), route, scan: scanOf(transfer.scan) };
}

/**
 * How long apart equal transfers out on a route are still paid in their
 * order: 12 hours, or four times the route's usual time.
 */
const horizonOf = (route: ServiceRoute): number => Math.max(SERVICE_HORIZON_MS, 4 * (route.typicalSeconds ?? 0) * 1000);

const failed = (error: unknown): Arrival => ({ error: messageOf(error), reason: "error", state: "unknown" });

const hasHeight = <T extends { height: number | null }>(item: T): item is T & { height: number } => item.height !== null;

// ---------------------------------------------------------------------------
// Deposits to DuskEVM
// ---------------------------------------------------------------------------

/**
 * Match each credit once in send order, keyed by lowercase Dusk transaction hash. Explorer
 * reads are bounded by `maxPages` per recipient. RPC searches use `maxWindows` plus a
 * possible recheck. Networks without DuskEVM make no requests. Invalid deposits, networks
 * or missing endpoints throw `TypeError`.
 */
export async function depositArrivals(options: DepositArrivalOptions): Promise<{ arrivals: Map<string, Arrival>; requests: number }> {
  const {
    network,
    deposits,
    via = "explorer",
    fetch: fetchFn,
    rpcUrl,
    archive,
    taken,
    blockTimes,
    cache,
    now = Date.now(),
    waitMs = WAIT_MS,
    windowMs = CREDIT_WINDOW_MS,
    maxWindows = LOG_WINDOWS,
    timeoutMs = TIMEOUT_MS,
  } = options;

  if (via !== "explorer" && via !== "rpc") throw new RangeError('A deposit is followed on the "explorer" or the "rpc"');
  if (via === "explorer") return depositArrivalsFromExplorer(options);

  const { evm, list, live, net, past, results, used } = depositsIn({ deposits, network, now, taken, waitMs }, scanOf);
  const read = reader(fetchFn, timeoutMs);

  if (evm) {
    const url = urlOf(rpcUrl, evm.rpcUrl, "DuskEVM RPC");

    await onRpc(read, live, { archive, blockTimes, bridge: evm.predeploys.l2StandardBridge.toLowerCase(), cache, list, maxWindows, net, now, past, results, url, used, windowMs });
  }

  return { arrivals: inOrder(list, results), requests: read.counter.requests };
}

type Live = DepositItem & { at: number };

type RpcOptions = {
  archive: Archive | undefined;
  blockTimes: BlockTimes | undefined;
  bridge: string;
  cache: FactCache | undefined;
  list: DepositItem[];
  maxWindows: number;
  net: BridgeNet;
  now: number;
  past: Live[];
  results: Map<string, Arrival>;
  url: string;
  used: Set<string>;
  windowMs: number;
};

/**
 * Deposits followed on DuskEVM's RPC, by the bridge's events from each
 * sender's DuskEVM address: a group of equal deposits from one sender at a
 * time, with the sender's equal deposits shortly before, from its history,
 * when there's an archive and the network names DuskEVM's bridge on Dusk;
 * without them, or while the archive can't be read, with the equal ones
 * given that are past their wait just before them.
 */
async function onRpc(read: Reader, live: Live[], { archive, blockTimes, bridge, cache, list, maxWindows, net, now, past, results, url, used, windowMs }: RpcOptions): Promise<void> {
  // Equal deposits (the same DuskEVM address and amount) from a known sender
  // first, a sender at a time, its events telling its credits apart; then
  // those whose sender isn't known, which take none from the senders of the
  // app's other equal deposits, looked for or not: those could be theirs.
  const keyOf = (item: DepositItem): string => `${item.to}:${item.amount}`;
  const senderOf = (item: DepositItem): string => item.sender ?? "";
  const aliases = new Map(
    [...groupBy(list.filter((item) => item.sender !== null), keyOf)].map(([key, items]) => [key, new Set(items.map((item) => evmAddressOf(senderOf(item)).toLowerCase()))])
  );
  const known: { items: Live[]; rivals: Set<string> }[] = [];
  const unknown: { items: Live[]; rivals: Set<string> }[] = [];

  for (const [key, items] of groupBy(
    live.filter((item) => !results.has(item.hash)),
    keyOf
  )) {
    const rest = items.filter((item) => item.sender === null);

    for (const group of groupBy(
      items.filter((item) => item.sender !== null),
      senderOf
    ).values()) {
      known.push({ items: group, rivals: new Set() });
    }

    if (rest.length) unknown.push({ items: rest, rivals: aliases.get(key) ?? new Set() });
  }

  // The block each deposit given can't be credited before, the app's own,
  // the deposits given, and the deposits' calls, read once.
  const bounds = new Map(list.map((item) => [item.hash, item.notBefore]));
  const supplied = new Map(list.map((item) => [item.hash, item]));
  const calls = new Map<string, Call | null>();
  // DuskEVM's bridge on Dusk, which a sender's history lists its deposits to.
  const contract = bridgeContractsOf(net)?.bridge ?? null;

  for (const { items, rivals } of [...known, ...unknown]) {
    const { amount, sender, to } = firstOf(items);
    let given = items.map(queued).sort(byTime);
    let queue: Queued[] = [];
    const unsure = new Set<string>();
    let states = new Map<string, HistoryScan>();
    // Whether the sender's history tells its equal deposits' order.
    let vouched = false;

    if (archive && contract && sender !== null && items.every(hasHeight)) {
      // Each deposit's own hours of its sender's history, with its sender's
      // equal deposits there, the app's no longer looked for among them.
      let history: Histories<Live & { height: number }> | null = null;

      try {
        history = await readHistories(
          archive,
          [...items].sort((a, b) => a.height - b.height),
          {
            account: sender,
            direction: "out",
            horizonMs: DEPOSIT_HORIZON_MS,
            keep: (entry) => entry.counterparty === contract && entry.value >= amount,
            of: (item) => `${sender}:${item.height}:${amount}`,
            pages: HISTORY_PAGES,
            peersOf: (found) => depositPeers(archive, net, found, { amount, bounds, cache, calls, supplied, to }, read.counter),
            reach: Math.ceil((3 * DEPOSIT_HORIZON_MS) / DUSK_BLOCK_MS),
          },
          read.counter
        );
      } catch {
        // The archive can't be read now: followed as without it, its history
        // read on by a later call from where it stopped.
        states = new Map(items.flatMap((item) => (item.scan?.history ? [[item.hash, item.scan.history] as const] : [])));
      }

      if (history) {
        vouched = true;
        states = history.states;
        waitForHistory(items, history, results);

        if (!history.covered.length) continue;

        given = history.given;
        queue = history.queue;

        // One before it whose call can't be read could be equal: the credits'
        // order can't be told.
        for (const item of given) if (history.unread.get(item.hash)?.length) unsure.add(item.hash);
      }
    }

    if (!vouched) {
      queue = withPast(
        given,
        past.filter((item) => item.to === to && item.amount === amount && item.sender === sender).map(queued),
        windowMs
      );
    }

    try {
      const found = await followLogs(
        read,
        {
          filter: {
            address: bridge,
            amountOf: bridgeFinalizedAmount,
            topics: [ETH_BRIDGE_FINALIZED_TOPIC, sender === null ? null : topicOf(evmAddressOf(sender)), topicOf(to)],
            wei: amount * WEI_PER_LUX,
          },
          given,
          guarded: !vouched,
          queue,
          rivals,
          unsure,
        },
        { blockTimes, maxWindows, now, slackMs: CLOCK_SLACK_MS, url, used, windowMs }
      );

      for (const [hash, arrival] of found) results.set(hash, withHistory(hash, arrival, given, states));
    } catch (error) {
      for (const item of given) results.set(item.hash, withHistory(item.hash, failed(error), given, states));
    }
  }
}

// ---------------------------------------------------------------------------
// Transfers out to another chain
// ---------------------------------------------------------------------------

/**
 * Match each token transfer from the payout address to one Dusk transfer after fees,
 * oldest first. The archive establishes payment order. Missing history can leave a
 * transfer waiting or uncertain. Persist scan across calls. An archive and valid network
 * are required.
 */
export async function serviceArrivals({
  network,
  transfers,
  archive,
  fetch: fetchFn,
  rpcUrl,
  taken,
  blockTimes,
  now = Date.now(),
  waitMs = WAIT_MS,
  maxWindows = LOG_WINDOWS,
  timeoutMs = TIMEOUT_MS,
}: ServiceArrivalOptions): Promise<{ arrivals: Map<string, Arrival>; requests: number }> {
  if (!archive || typeof archive.query !== "function") {
    throw new TypeError("An archive is required: it gives each transfer, and those that named the same address before it");
  }

  const net = networkOf(network);
  const services = routesOf(net).filter(isService);
  const list = uniqueByHash(Array.from(transfers ?? [], (transfer) => transferIn(transfer, services)));
  const read = reader(fetchFn, timeoutMs);
  const results = new Map<string, Arrival>();
  const used = usedOf(taken, evmHashOf);
  const done = (): { arrivals: Map<string, Arrival>; requests: number } => ({ arrivals: inOrder(list, results), requests: read.counter.requests });
  const routed: RoutedItem[] = list.flatMap((item) => {
    const { route } = item;
    const payoutAddress = route?.payoutAddress;
    const token = route?.chain.token;

    if (!route || !payoutAddress || !token) {
      results.set(item.hash, { reason: "no-route", state: "unknown" });

      return [];
    }

    return [{ ...item, payoutAddress, route, token }];
  });
  let sent: Map<string, TransferFacts>;

  // Each transfer as the chain has it: whom it paid, what the route's
  // account received, and the address its memo gives, as the route's
  // bridge reads them, not as the app does.
  try {
    sent = await transfersOf(
      archive,
      routed.map((item) => item.hash),
      read.counter
    );
  } catch (error) {
    for (const item of routed) results.set(item.hash, failed(error));

    return done();
  }

  const known: SentItem[] = [];

  for (const item of routed) {
    const { route } = item;
    const facts = sent.get(item.hash);
    const fee = item.fee ?? route.feeLux;

    // Not in a final block yet, as far as the archive knows.
    if (!facts) {
      results.set(item.hash, { state: "waiting" });
      continue;
    }

    if (facts.kind === null || facts.at === null || facts.height === null || (facts.kind === "moonlight" && (facts.value === null || facts.receiver === null))) {
      results.set(item.hash, { reason: "unsure", state: "unknown" });
      continue;
    }

    // What the route's account received: a public transfer's value, to it.
    const value = !facts.failed && facts.kind === "moonlight" && facts.receiver === route.account ? facts.value : null;
    const problem: NoPayout | null = facts.failed ? "failed" : value === null ? "elsewhere" : value <= fee ? "under-fee" : EVM_ADDRESS.test(facts.memo) ? null : "no-address";

    if (problem) results.set(item.hash, { problem, reason: "no-payout", state: "unknown" });
    else if (value !== null) known.push({ ...item, at: facts.at, fee, height: facts.height, net: value - fee, route, to: facts.memo.toLowerCase() });
  }

  const live = triage(known, results, { now, waitMs });
  // The block times the app keeps for a route's chain: by its chain ID, or
  // the one cache given, where the network's service routes are all on one
  // chain.
  const oneChain = new Set(services.map((route) => route.chain.chainId)).size === 1;
  const timesOf = (route: ServiceRoute): BlockTimes | undefined => (typeof blockTimes === "function" ? (blockTimes(route.chain.chainId) ?? undefined) : oneChain ? blockTimes : undefined);
  // The fee of each transfer the app gave, those no longer looked for too,
  // and the block its payout can't be before.
  const feeOf = new Map(routed.map((item) => [item.hash, item.fee ?? item.route.feeLux]));
  const bounds = new Map(routed.map((item) => [item.hash, item.notBefore]));
  // What each transfer to a route's account paid whom, its memo and its
  // time, from its own transaction, read once.
  const facts = new Map<string, TransferFacts | null>(sent);

  for (const items of groupBy(live, (item) => `${item.route.id}:${item.to}:${item.net}`).values()) {
    const { net: payout, payoutAddress, route, to, token } = firstOf(items);
    const horizonMs = horizonOf(route);
    const fees = new Set(items.map((item) => item.fee));
    const least = payout + [...fees].reduce((a, fee) => (fee < a ? fee : a));
    // Each transfer's own hours of the route's account's history: every
    // transfer that named the same address, in any case, and could be paid
    // before, the app's no longer looked for among them. Of those, the ones
    // that could pay out as much under the group's fees, or under their own.
    let history: Histories<SentItem>;

    try {
      history = await readHistories(
        archive,
        [...items].sort((a, b) => a.height - b.height),
        {
          account: route.account,
          direction: "in",
          horizonMs,
          keep: (entry) => entry.kind === "transfer" && entry.direction === "in" && entry.memo.toLowerCase() === to && entry.value >= payout,
          of: (item) => `${route.account}:${item.height}:${to}:${payout}`,
          pages: HISTORY_PAGES,
          peersOf: (found) =>
            servicePeers(
              archive,
              found.filter((entry) => BigInt(entry.value) >= least || feeOf.has(entry.hash)),
              { bounds, facts, feeOf, fees, payout, route, to },
              read.counter
            ),
          reach: Math.ceil((3 * horizonMs) / DUSK_BLOCK_MS),
        },
        read.counter
      );
    } catch (error) {
      for (const item of items) results.set(item.hash, failed(error));
      continue;
    }

    waitForHistory(items, history, results);

    if (!history.covered.length) continue;

    const { given } = history;
    // One before it that can't be read could be equal: the payouts' order
    // can't be told.
    const unsure = new Set(given.flatMap((item) => (history.unread.get(item.hash)?.length ? [item.hash] : [])));

    try {
      const found = await followLogs(
        read,
        {
          filter: {
            address: token.toLowerCase(),
            amountOf: transferValue,
            topics: [TRANSFER_TOPIC, topicOf(payoutAddress), topicOf(to)],
            wei: payout * WEI_PER_LUX,
          },
          given,
          guarded: false,
          queue: history.queue,
          unsure,
        },
        { blockTimes: timesOf(route), maxWindows, now, slackMs: CLOCK_SLACK_MS, url: String(rpcUrl ?? route.chain.rpcUrl), used, windowMs: CREDIT_WINDOW_MS }
      );

      for (const [hash, arrival] of found) results.set(hash, withHistory(hash, arrival, given, history.states));
    } catch (error) {
      for (const item of given) results.set(item.hash, withHistory(item.hash, failed(error), given, history.states));
    }
  }

  return done();
}

type ServiceGroup = {
  bounds: ReadonlyMap<string, bigint | null>;
  facts: Map<string, TransferFacts | null>;
  feeOf: ReadonlyMap<string, bigint>;
  fees: ReadonlySet<bigint>;
  payout: bigint;
  route: ServiceRoute;
  to: string;
};

/**
 * Of the transfers a route's account received naming a group's address,
 * those equal to the group's, from their own transactions: one the app
 * gave pays out what its own fee leaves, one it didn't what the group's
 * fees do; each with the block the app gave it its payout can't be before.
 * And those whose transaction can't be read. `facts` keeps each
 * transaction read.
 */
async function servicePeers(
  archive: Archive,
  found: ReadonlyArray<{ hash: string; height: number }>,
  { bounds, facts, feeOf, fees, payout, route, to }: ServiceGroup,
  counter: Counter
): Promise<{ peers: Queued[]; unread: { hash: string; height: number }[] }> {
  const missing = found.flatMap((entry) => (facts.has(entry.hash) ? [] : [entry.hash]));
  const read = await transfersOf(archive, missing, counter);

  for (const hash of missing) facts.set(hash, read.get(hash) ?? null);

  const peers: Queued[] = [];
  const unread: { hash: string; height: number }[] = [];

  for (const entry of found) {
    const fact = facts.get(entry.hash);

    if (!fact || fact.kind === null || fact.at === null || (fact.kind === "moonlight" && (fact.value === null || fact.receiver === null))) {
      unread.push(entry);
    } else if (!fact.failed && fact.kind === "moonlight" && fact.receiver === route.account && fact.memo.toLowerCase() === to && fact.value !== null) {
      const value = fact.value;
      const own = feeOf.get(entry.hash);

      if (own === undefined ? [...fees].some((fee) => value - fee === payout) : value - own === payout) {
        peers.push({ at: fact.at, given: false, hash: entry.hash, notBefore: bounds.get(entry.hash) ?? null, scan: null });
      }
    }
  }

  return { peers, unread };
}

// ---------------------------------------------------------------------------
// Migrations into Dusk
// ---------------------------------------------------------------------------

/**
 * The migration routes an account pays out. More than one where a
 * deployment has one account pay out both chains' migrations: then a
 * payout of it doesn't say which route it is on.
 */
const paidOutBy = (net: BridgeNet, account: string): MigrationRoute[] =>
  routesOf(net)
    .filter(isMigration)
    .filter((route) => Boolean(route.payoutAccount) && route.payoutAccount === account.trim());

/**
 * The payouts of migrations a transfer the archive lists holds for
 * `account`, read from its own events: from a migration route's payout
 * account, with a transaction hash as the memo, each of its own amount, a
 * gas refund aside.
 */
function payoutsIn(raw: unknown, account: string, net: BridgeNet): MigrationPayout[] {
  const payout = duskHashOf(prop(raw, "origin"));
  const block = heightOf(Number(prop(raw, "block_height")));

  if (!payout || block === null) return [];

  return listOf(prop(raw, "events")).flatMap((event: unknown) => {
    const data = prop(event, "data");
    const sender = prop(data, "sender");
    const paying =
      data && prop(event, "reverted") !== true && prop(event, "topic") === "moonlight" && String(prop(event, "target") ?? "").toLowerCase() === TRANSFER_CONTRACT && prop(data, "receiver") === account && typeof sender === "string"
        ? paidOutBy(net, sender)
        : [];
    const memo = memoText(prop(data, "memo")).trim().toLowerCase();
    const amount = luxOf(prop(data, "value"));
    const [only] = paying;

    return paying.length && typeof sender === "string" && isEvmHash(memo) && amount !== null
      ? [{ amount, at: null, block, hash: memo, payer: sender.trim(), payout, route: paying.length === 1 && only ? only.id : null }]
      : [];
  });
}

/**
 * Each migration's payout on Dusk, by the migration's hash (lower case), in
 * the order given; with `entries`, the payouts there of migrations not given
 * (`unlisted`: sent from another device, or before); and the requests it
 * took. Each payout pays one migration, of the route it was given with:
 * from that route's payout account, even where that account pays out
 * another route's too. A payout of the migration of another amount leaves
 * it unsure, not waiting: the value of an entry an earlier version kept
 * holds any gas refund paid to the account (`refund` tells it apart now);
 * the memo index gives each payout's own.
 */
export async function migrationPayouts({
  network,
  migrations,
  entries,
  archive,
  account,
  taken,
  now = Date.now(),
  waitMs = WAIT_MS,
}: MigrationPayoutOptions): Promise<{ payouts: Map<string, Arrival>; unlisted: MigrationPayout[]; requests: number }> {
  const net = networkOf(network);
  const kinds = routesOf(net).filter(isMigration);
  const list = uniqueByHash(
    Array.from(migrations ?? [], (migration) => {
      const hash = evmHashOf(prop(migration, "hash"));
      const amount = luxOf(prop(migration, "amount"));
      const route = prop(migration, "route");

      if (!hash) throw new TypeError("A migration's hash is its transaction's on its chain: 0x and 64 hex digits");
      if (amount === null) throw new TypeError("A migration's amount is lux: at most a u64");

      return { amount, at: msOf(migration.at), hash, route: kinds.find((each) => each.id === route) };
    })
  );
  const results = new Map<string, Arrival>();
  const counter = { requests: 0 };
  const used = usedOf(taken, duskHashOf);
  const payable = list.filter((item) => {
    if (!item.route || !item.route.payoutAccount) results.set(item.hash, { reason: "no-route", state: "unknown" });

    return !results.has(item.hash);
  });
  let candidates: MigrationPayout[];

  if (entries) {
    candidates = Array.from(entries, (entry) => payoutOf(entry, net)).filter((payout) => payout !== null);
  } else {
    if (!archive || typeof archive.query !== "function") throw new TypeError("Either the account's entries or an archive is required");
    if (typeof account !== "string" || !isAccount(account)) throw new TypeError("The archive is read for a Dusk account: the one the migrations pay");

    // Not looked for once waited for too long.
    const asked = payable.filter((item) => item.at === null || now - item.at <= waitMs);

    try {
      const listed = await byMemo(
        archive,
        asked.map((item) => item.hash),
        counter
      );
      const found = [...listed.values()].flat().flatMap((raw) => payoutsIn(raw, account, net));
      // Their times, and whether they went through.
      const details = await detailsOf(
        archive,
        found.map((payout) => payout.payout),
        counter
      );

      candidates = found.flatMap((payout) => {
        const known = details.get(payout.payout);

        return known?.success === false ? [] : [{ ...payout, at: msOf(known?.timestamp) }];
      });
    } catch (error) {
      for (const item of asked) results.set(item.hash, failed(error));
      candidates = [];
    }
  }

  // Each payout pays one migration: the migration its memo names, of the
  // amount it paid, from its route's payout account.
  const byBlock = [...candidates].sort((a, b) => a.block - b.block || (a.payout < b.payout ? -1 : 1));

  for (const item of [...payable].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))) {
    if (results.has(item.hash)) continue;

    const named = byBlock.filter((each) => !used.has(each.payout) && each.hash === item.hash && each.payer === item.route?.payoutAccount);
    const payout = named.find((each) => each.amount === item.amount);

    if (payout) {
      used.add(payout.payout);
      results.set(item.hash, { amount: payout.amount, at: payout.at, block: payout.block, hash: payout.payout, state: "arrived" });
    } else if (named.length) {
      // Its payout, of another amount: another amount was paid, or the value
      // of an entry an earlier version kept holds a gas refund paid to the
      // account. Not waiting: unsure.
      results.set(item.hash, { reason: "unsure", state: "unknown" });
    } else {
      results.set(item.hash, item.at !== null && now - item.at > waitMs ? { reason: "expired", state: "unknown" } : { state: "waiting" });
    }
  }

  // Payouts of migrations the app didn't list: sent from another device, or before.
  const named = new Set(list.map((item) => item.hash));
  const unlisted = entries ? byBlock.filter((payout) => !named.has(payout.hash) && !used.has(payout.payout)) : [];

  return { payouts: inOrder(list, results), requests: counter.requests, unlisted };
}

// ---------------------------------------------------------------------------
// History entries as the bridge's transfers
// ---------------------------------------------------------------------------

const factsOf = (entry: HistoryLike): { hash: string; value: bigint | null; at: number | null; height: number | null } => ({
  at: msOf(prop(entry, "timestamp")),
  hash: duskHashOf(prop(entry, "hash")),
  height: heightOf(prop(entry, "blockHeight")),
  value: luxOf(prop(entry, "value")),
});

/**
 * A deposit to DuskEVM the account sent, from its entry, once its details
 * read its call: its amount and DuskEVM address, its block's time and
 * height, and `account` as its sender. Null for any other entry, and for one
 * that failed.
 */
export function depositOf(entry: HistoryLike, account?: string): (Deposit & { amount: bigint; to: EvmAddress }) | null {
  const bridge = prop(entry, "bridge");
  const { at, hash, height } = factsOf(entry);
  const amount = luxOf(prop(bridge, "amount"));
  const to = prop(bridge, "to");

  if (prop(bridge, "kind") !== "deposit" || !entry.payer || entry.success === false || !hash || amount === null || amount === 0n || !isEvmText(to)) return null;

  return { amount, at, hash, height, sender: account && isAccount(account) ? account : null, to };
}

/** The service route whose account a transfer out pays, or null. */
function serviceRouteFor(net: BridgeNet, account: string): ServiceRoute | null {
  const key = account.trim();

  return key ? (routesOf(net).filter(isService).find((route) => route.account === key) ?? null) : null;
}

/**
 * A transfer the account sent to a service route's account, as its entry
 * says it; null for any other entry. The memo is read as the route's bridge
 * reads it: 0x and 40 hex digits, any case, nothing around them, as text. A
 * memo of bytes that aren't text (`memoBinary`) gives no address.
 */
export function serviceTransferOf(entry: HistoryLike, network: BridgeNetwork): ServiceTransferFacts | null {
  const net = networkOf(network);
  const counterparty = prop(entry, "counterparty");
  const route = prop(entry, "kind") === "transfer" && prop(entry, "direction") === "out" && typeof counterparty === "string" ? serviceRouteFor(net, counterparty) : null;
  const { at, hash, height, value } = factsOf(entry);

  if (!route || !hash || value === null) return null;

  // What left the account holds any gas refund it paid another account,
  // which the entry doesn't tell apart: what the route's account received
  // is known only where no gas was left to refund.
  const limit = luxOf(entry.gasLimit);
  const spent = luxOf(entry.gasSpent);
  const price = luxOf(entry.gasPrice);
  const amount = limit !== null && spent !== null && price !== null && (limit - spent) * price <= 0n ? value : null;
  // The address the memo gives, exactly as the bridge reads it: from text.
  // A memo of bytes that aren't text, which /history gives as 0x hex, gives none.
  const memo = typeof entry.memo === "string" && entry.memoBinary !== true ? entry.memo : "";
  const to = EVM_ADDRESS.test(memo) ? memo : null;
  const problem = entry.success === false ? "failed" : value <= route.feeLux ? "under-fee" : to === null ? "no-address" : null;

  return { amount, at, fee: route.feeLux, hash, height, problem, route: route.id, sent: value, to };
}

/** A payout of a migration, from its entry, on a network as a read takes it. */
function payoutOf(entry: HistoryLike, net: BridgeNet): MigrationPayout | null {
  const counterparty = prop(entry, "counterparty");
  const paying = prop(entry, "kind") === "transfer" && prop(entry, "direction") === "in" && typeof counterparty === "string" ? paidOutBy(net, counterparty) : [];
  const { at, hash, height, value } = factsOf(entry);
  const given = prop(entry, "refund");
  // What the transfer paid: a gas refund paid to the account with it aside.
  const refund = given === undefined || given === null ? 0n : luxOf(given);
  // The migration's hash, as text: a memo of bytes that aren't text names none.
  const memo = prop(entry, "memoBinary") === true ? "" : String(prop(entry, "memo") ?? "").trim().toLowerCase();
  const [only] = paying;

  if (!paying.length || typeof counterparty !== "string" || entry.success === false || !hash || height === null || value === null || refund === null || refund > value || !isEvmHash(memo)) {
    return null;
  }

  return {
    amount: value - refund,
    at,
    block: height,
    hash: memo,
    payer: counterparty.trim(),
    payout: hash,
    route: paying.length === 1 && only ? only.id : null,
  };
}

/**
 * A payout of a migration, from its entry: a transfer the account received
 * from a migration route's payout account, with a transaction hash as the
 * memo as text, of its value less any gas `refund` paid to the account with
 * it. Its route is null where that account pays out more than one route.
 * Null for any other entry, a memo of bytes that aren't text included, and
 * on a route without its payout account.
 */
export function migrationPayoutOf(entry: HistoryLike, network: BridgeNetwork): MigrationPayout | null {
  return payoutOf(entry, networkOf(network));
}

/**
 * The deposits that arrived, as `/activity`'s `arrivals` takes them: by the
 * deposit's hash, the DuskEVM transaction that paid it and when.
 */
export function arrivalsOf(arrivals: ReadonlyMap<string, Arrival>): Map<string, { hash: string; at: number | null }> {
  const out = new Map<string, { hash: string; at: number | null }>();

  for (const [hash, arrival] of arrivals) if (arrival.state === "arrived") out.set(hash, { at: arrival.at, hash: arrival.hash });

  return out;
}
