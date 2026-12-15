/**
 * An account's public transactions, newest first, a page at a time, as the
 * explorer lists them.
 *
 * The archive lists the transfers an account sent, and those it received,
 * each oldest first from a height, `PAGE` at a time (`moonlightHistory`).
 * The first read asks for the first of them from the first block, with the
 * last block's height: for most accounts, that is all there is. For one
 * with more, the heights under the last block are read from the top down,
 * in windows: a day of blocks first, then wider while they hold few,
 * narrower where a page fills. Each page's transactions come in one query.
 *
 * @module
 */

import { fieldOf } from "@dusk-network/dusk-node";
import { Fault } from "@dusk-network/primitives";

import { FIRST_WINDOW, PAGE, listOf } from "./reads.ts";

/** A transaction an account's history lists: its block's height, and its hash. */
type Entry = { height: number; origin: string };

/** What one read of both directions gave: their entries, how many the fuller one held, whether one came back full, and the height up to which every entry is in. */
type RangeRead = { completeTo: number; count: number; entries: Entry[]; full: boolean };

/** What the pager reads with: GraphQL, and the transactions of a page by their hashes. */
export type AccountHistoryReader<T> = {
  /** Sends a GraphQL document and gives its data. */
  query: (text: string) => Promise<unknown>;
  /** The transactions with these hashes, in their order. */
  getTransactionsById: (ids: string[]) => Promise<T[]>;
};

/** Cursor-based newest-first pager over a Dusk account's public transaction history. */
export type AccountHistory<T> = Readonly<{
  /** The next `size` transactions, newest first, and whether they were the last; one call at a time. */
  next(size: number): Promise<{ transactions: T[]; done: boolean }>;
}>;

/** The entries of one direction's answer, as the archive lists them. */
const entriesOf = (field: unknown): Entry[] =>
  listOf(field).flatMap((item) => {
    const height = Number(fieldOf(item, "block_height"));
    const origin = String(fieldOf(item, "origin") ?? "");

    return Number.isSafeInteger(height) && /^[0-9a-f]{64}$/i.test(origin) ? [{ height, origin }] : [];
  });

/** Newest block first, and in a block by transaction ID, as a whole history lists them the other way round. */
const newerFirst = (a: Entry, b: Entry): number => (a.height !== b.height ? b.height - a.height : a.origin < b.origin ? -1 : Number(a.origin > b.origin));

/** Entries each once, newest first: a transfer to itself is listed both ways. */
const newestFirst = (entries: readonly Entry[]): Entry[] => [...new Map(entries.map((entry) => [entry.origin, entry])).values()].sort(newerFirst);

/** One read of both directions' lists. `to` is the highest height asked for. */
function rangeOf(answer: unknown, to: number): RangeRead {
  const lists = [entriesOf(fieldOf(answer, "sent")), entriesOf(fieldOf(answer, "received"))];
  const full = lists.filter((list) => list.length >= PAGE);

  return {
    // Under the last entry of each full list, every entry is in.
    completeTo: full.length ? Math.min(...full.map((list) => (list.at(-1)?.height ?? 0) - 1)) : to,
    count: Math.max(...lists.map((list) => list.length)),
    entries: lists.flat(),
    full: full.length > 0,
  };
}

/** The next window after one whose fuller direction held `count` entries: eight times wider under a quarter page, twice under half. */
const wider = (window: number, count: number): number => (count < PAGE / 4 ? window * 8 : count < PAGE / 2 ? window * 2 : window);

/**
 * The query of an account's transfers both ways: the first page each way
 * from height `from`, up to height `to` when it is given, from page `page`
 * on; with `tip`, the last block's height too.
 */
function historyQuery(address: string, { from, page = 1, tip = false, to }: { from: number; page?: number; tip?: boolean; to?: number }): string {
  const range = [`fromBlock: ${from}`, ...(to === undefined ? [] : [`toBlock: ${to}`]), `maxCount: ${PAGE}`, ...(page > 1 ? [`pageCount: ${page}`] : [])].join(", ");
  const account = JSON.stringify(address);

  return `query { ${tip ? "tip: block(height: -1) { header { height } }, " : ""}sent: moonlightHistory(sender: ${account}, ${range}) { json }, received: moonlightHistory(receiver: ${account}, ${range}) { json } }`;
}

/**
 * An account's public transactions, a page at a time: `next(size)` gives
 * the next `size` of them, newest first, and whether that was the last.
 * Transactions newer than the last block of the first read come with a
 * new pager.
 */
export function createAccountHistory<T>(api: AccountHistoryReader<T>, address: string): AccountHistory<T> {
  const at: {
    /** Windows read under the cursor. Each starts above the previous one, so the top of the stack is always the next window to reach. */
    below: { lo: number; hi: number; entries: Entry[] }[];
    /** The highest height not read yet; -1 once all are. */
    cursor: number;
    /** Entries read and not given yet, newest first. */
    pending: Entry[];
    started: boolean;
    window: number;
  } = { below: [], cursor: -1, pending: [], started: false, window: FIRST_WINDOW };
  let last: Promise<unknown> = Promise.resolve();

  const read = (range: { from: number; page?: number; tip?: boolean; to?: number }): Promise<unknown> => api.query(historyQuery(address, range));

  /** Gives entries, and moves the cursor under them, to under `lo`, the lowest height they cover. */
  function take(entries: readonly Entry[], lo: number): void {
    at.pending.push(...newestFirst(entries));
    at.cursor = lo - 1;
  }

  function save(lo: number, hi: number, entries: readonly Entry[]): void {
    at.below.push({ entries: entries.filter((e) => e.height <= hi), hi, lo });
  }

  /** The first read: the first page each way from the first block, and the last block's height. */
  async function readStart(): Promise<void> {
    const answer = await read({ from: 0, tip: true });
    const top = Number(fieldOf(answer, "tip", "header", "height"));

    if (!Number.isSafeInteger(top)) throw new Fault("The last block couldn't be read", { code: "bad_response", phase: "read" });

    const { completeTo, entries, full } = rangeOf(answer, top);
    // Newer than the last block read, as the archive may already have them: they come with the next pager.
    const upToTop = entries.filter((entry) => entry.height <= top);

    if (!full) return take(upToTop, 0);

    const hi = Math.min(top, completeTo);

    if (hi >= 0) save(0, hi, upToTop);
    at.cursor = top;
  }

  /** A block with more than a page: its pages, one after another. */
  async function readCrowded(height: number, first: RangeRead): Promise<Entry[]> {
    const entries = [...first.entries];

    for (let n = 2, more = first.full; more; n += 1) {
      const next = rangeOf(await read({ from: height, page: n, to: height }), height);

      entries.push(...next.entries);
      more = next.full;
    }

    return entries;
  }

  /**
   * After a page filled: what is under its last entry is in, and the
   * heights above it are read in windows sized to fill about half a page.
   * One that filled in its lowest block, which holds more than a page, has
   * the heights above that block read first, then its pages.
   */
  function narrow(range: RangeRead, from: number): void {
    if (range.completeTo < from) {
      at.window = Math.max(1, at.cursor - from);

      return;
    }

    const hi = range.completeTo;

    save(from, hi, range.entries);
    at.window = Math.max(1, Math.floor((hi - from + 2) / 2));
  }

  /** One step down from the cursor: heights read already, or a window. */
  async function step(): Promise<void> {
    const reached = at.below.at(-1);

    if (reached?.hi === at.cursor) {
      at.below.pop();
      take(reached.entries, reached.lo);

      return;
    }

    const from = Math.max((reached?.hi ?? -1) + 1, at.cursor - at.window + 1);
    const range = rangeOf(await read({ from, to: at.cursor }), at.cursor);

    if (!range.full) {
      take(range.entries, from);
      at.window = wider(at.window, range.count);
    } else if (from === at.cursor) {
      take(await readCrowded(from, range), from);
    } else {
      narrow(range, from);
    }
  }

  async function nextPage(size: number): Promise<{ transactions: T[]; done: boolean }> {
    if (!at.started) {
      await readStart();
      at.started = true;
    }

    while (at.pending.length < size && at.cursor >= 0) await step();

    const entries = at.pending.slice(0, size);
    const transactions = entries.length ? await api.getTransactionsById(entries.map((entry) => entry.origin)) : [];

    at.pending.splice(0, entries.length);

    return { done: at.cursor < 0 && !at.pending.length && !at.below.length, transactions };
  }

  return Object.freeze({
    next(size: number) {
      const result = last.then(() => nextPage(size));

      last = result.catch(() => {});

      return result;
    },
  });
}
