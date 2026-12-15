/**
 * One account's history, synced by block height from the archive into the
 * app's store: the newest heights first, then older ones, within a budget of
 * requests a run.
 *
 * @module
 */

import type { NetworkRef } from "@dusk-network/networks";
import { isAccount, messageOf } from "@dusk-network/primitives";

import { StaleHistoryError, type Archive } from "./archive.ts";
import { addCoverage, shownDownTo, topGap } from "./coverage.ts";
import { historyEntry, keptOf, resolveNetwork, toKept, uniqueByHash, type HistoryEntry, type KeptEntry, type ProtocolReaders, type ReadDetails, type ReadEntry } from "./entries.ts";
import { DETAILS_BATCH, FIRST_WINDOW, HEAD_QUERY, fetchTxDetails, nextWindow, readBlockPage, readHead, readRange, type CallFacts, type Head } from "./reads.ts";

/** Blocks under the last finalized one that a sync doesn't count as covered yet: the archive may not have indexed them. */
export const FINALITY_MARGIN = 10;

/** History requests one sync run makes by default. */
export const RUN_REQUESTS = 8;

/** Details requests one sync run makes by default. */
export const RUN_DETAIL_REQUESTS = 2;

/** How many pages of kept entries a sync looks through for ones that need details. */
const PENDING_PAGES = 20;

/** An account's sync state: the heights covered, the head, and where the next run carries on. */
export type HistoryState = {
  account: string;
  /** Disjoint `[lo, hi]` ranges of heights whose entries are all kept, highest first. */
  covered: number[][];
  /** A block with more than a page of the account's entries, and the page to read there next. */
  crowded?: { height: number; page: number } | null | undefined;
  /** The last finalized block when the head was last read. */
  finalized: number;
  /** The chain's genesis hash: another one starts the history over. */
  genesis: string;
  /** When the head was last read, in milliseconds. */
  headAt: number;
  /** The height the history covers down from: `finalized - FINALITY_MARGIN`. */
  target: number;
  updatedAt: number;
  /** The next window, in blocks. */
  window: number;
  [field: string]: unknown;
};

/** A store's check before a write, called with the state kept now, in the write's own transaction: when it throws, the store writes nothing, and may reject. */
export type StoreCheck = (kept: HistoryState | null | undefined) => void;

/**
 * Where one account's history is kept on one network: the app's own
 * storage, which the app scopes and keys. Each method may return a value or
 * a promise.
 */
export type HistoryStore = {
  /** The account's sync state, or null before its first sync. */
  getState(): Promise<HistoryState | null | undefined> | HistoryState | null | undefined;
  /**
   * Keep one sync step, in one transaction: `entries`, by hash (an entry
   * kept already keeps the fields these don't carry, as its details), and
   * the state `update` makes from the one kept now, so two pages syncing
   * the same account keep each other's coverage. When `update` throws, as
   * for a step of a run another run overtook, nothing of the step is kept;
   * the store may reject with its own error, as IndexedDB aborts the
   * transaction, and the run rejects with a StaleHistoryError. Gives the
   * state kept.
   */
  commit(entries: KeptEntry[], update: (kept: HistoryState | null | undefined) => HistoryState): Promise<HistoryState | void> | HistoryState | void;
  /** Add details to kept entries, by hash; entries that aren't kept are left alone. A store that calls `check` first keeps no details on a history another run started over since. */
  patch(details: Map<string, ReadDetails>, check?: StoreCheck): Promise<void> | void;
  /** Kept entries, newest first: at most `limit`, below the height `before` when it's given. */
  list(options: { limit: number; before?: number | undefined }): Promise<KeptEntry[]> | KeptEntry[];
  /** Forget what is kept of the old chain. A store that calls `check` first forgets nothing once another run started the history over on the new chain. */
  clear(check?: StoreCheck): Promise<void> | void;
};

/** What `createHistory` takes. */
export type HistoryOptions = {
  archive: Archive;
  /** The public account, base58; a TypeError for anything that isn't a Dusk account. */
  account: string;
  store: HistoryStore;
  /** The node's network, or its chain ID: none for a node of a network there's no file for. */
  network?: NetworkRef | null | undefined;
  /** The app's hook for the calls it reads, as a name service's. */
  callFacts?: CallFacts | undefined;
  /** What reads the bridge's and Sozu's calls: without it, none is read. */
  protocols?: ProtocolReaders | undefined;
  /** The clock, in milliseconds. */
  now?: (() => number) | undefined;
};

/** What a sync run takes. */
export type SyncOptions = {
  /** History requests this run makes, the head's included: 8 by default, 2 at least, as a run with only the head could never read under it. */
  maxRequests?: number | undefined;
  /** Details requests it makes: 2 by default, the first with the first entries it finds. */
  maxDetailRequests?: number | undefined;
  /** Hears each step kept, and each details batch. */
  onStep?: ((state: HistoryState) => void) | undefined;
};

/** Summary returned by one incremental history sync pass. */
export type SyncResult = { state: HistoryState; requests: number; added: number; detailsError?: Error };

/** One account's history on one network. */
export type History = Readonly<{
  account: string;
  /**
   * One sync run: the newest heights first, then older ones, within its
   * budgets. Each step is kept as it lands, so a run that stops anywhere is
   * carried on by the next. A run whose head names another chain than the
   * history kept starts it over, on what is left of its budget. A details
   * request that fails ends the run's details, not the run: it resolves
   * with `detailsError`, and the next run asks for them again. Rejects as
   * the store does; as a history request does; with a NoArchiveError for a
   * node without the archive; with a StaleHistoryError once another run
   * overtook it; and with a RangeError, before any request, for fewer than
   * 2 history requests.
   */
  sync(options?: SyncOptions): Promise<SyncResult>;
  /** Details for kept entries that need them, as those shown before a sync gave them any: one request per 50. */
  fillDetails(entries: ReadonlyArray<KeptEntry | ReadEntry>, options?: { onStep?: (() => void) | undefined }): Promise<void>;
  /** Whether an entry's details are still to read: it has none, a call to DuskEVM's bridge wasn't read yet, a proof or a claim was read without its hash or whom it pays, or `callFacts` wants it. */
  needsDetails(entry: KeptEntry | ReadEntry): boolean;
  /**
   * The kept history, newest first, without asking the archive: `limit`
   * entries (200 by default) below the height `before`, and the rest of the
   * last one's block when `limit` cuts through it; only the entries down to
   * `coveredTo`, as below it newer ones may be missing. `complete` says
   * every height from the target down is covered.
   */
  read(options?: { limit?: number | undefined; before?: number | undefined; pools?: Iterable<string> | undefined }): Promise<{
    entries: ReadEntry[];
    state: HistoryState | null;
    coveredTo: number | null;
    complete: boolean;
  }>;
}>;

type Chain = { genesis: string; initialGenesis: string; kept: boolean };

const isEntry = (entry: KeptEntry | ReadEntry): boolean => typeof entry === "object" && entry !== null;

/** One account's history, synced from `archive` into the app's `store`. */
export function createHistory({ account, archive, callFacts, network = null, now = Date.now, protocols, store }: HistoryOptions): History {
  if (!archive || typeof archive.query !== "function") throw new TypeError("An archive is required");
  if (!isAccount(account)) throw new TypeError("Not a Dusk public account");
  if (!store) throw new TypeError("A store is required");

  const net = resolveNetwork(network);

  /** Whether an entry's call goes to DuskEVM's bridge or Portal, by its contract, or before its details by the contract it paid a deposit. */
  const callsBridge = (entry: KeptEntry | ReadEntry): boolean =>
    Boolean(net && protocols && isEntry(entry) && [entry.contractId, entry.counterparty].some((id) => protocols.isBridgeContract(net, id)));

  /** A bridge call not read yet, or a proof or a claim read without its hash, which its claim date is read by, or whom it pays. */
  function needsBridge(entry: KeptEntry | ReadEntry): boolean {
    if (!callsBridge(entry)) return false;

    const { bridge } = entry;

    return bridge === undefined || ((bridge?.kind === "prove" || bridge?.kind === "claim") && (!bridge.hash || bridge.recipient === undefined));
  }

  function wanted(entry: KeptEntry | ReadEntry): boolean {
    try {
      return Boolean(callFacts?.wants(keptOf(entry)));
    } catch {
      return false;
    }
  }

  /** Whether the kept history is no longer the one a run writes: another run started it over on another chain since, or it was cleared under it. */
  const staleFor = (kept: HistoryState | null | undefined, chain: Chain): boolean => {
    if (kept === null || kept === undefined) return chain.kept;

    const expected = chain.genesis || chain.initialGenesis;

    return Boolean(expected && kept.genesis && kept.genesis !== expected);
  };

  /** Checks inside the store's transaction. Some stores swallow a callback's exception or replace it with an abort: the stale history surfaces either way. */
  async function guardedWrite<T>(chain: Chain, write: (check: StoreCheck) => T | Promise<T>): Promise<T> {
    let refused: StaleHistoryError | null = null;
    let result: T;

    try {
      result = await write((kept) => {
        if (staleFor(kept, chain)) throw (refused = new StaleHistoryError());
      });
    } catch (error) {
      throw refused ?? error;
    }
    if (refused) throw refused;

    return result;
  }

  const needsDetails = (entry: KeptEntry | ReadEntry): boolean => !entry?.detailsAt || needsBridge(entry) || wanted(entry);

  /**
   * Kept entries, newest first: `limit` of them below the height `before`,
   * and the rest of the last one's block when `limit` cuts through it, so
   * reading on below that block's height skips none.
   */
  async function listWhole(before: number | undefined, limit: number): Promise<KeptEntry[]> {
    const n = Math.floor(limit);

    if (!(n > 0)) return [];

    const rows = await store.list({ before, limit: n + 1 });
    const edge = rows[n - 1]?.blockHeight;

    if (rows.length <= n || edge === undefined) return rows;
    if (rows[n]?.blockHeight !== edge) return rows.slice(0, n);

    const above = rows.slice(0, n).filter((row) => row.blockHeight > edge);

    for (let want = 2 * n; ; want *= 2) {
      const block = await store.list({ before: edge + 1, limit: want });
      const lowest = block.at(-1);

      if (block.length < want || (lowest && lowest.blockHeight < edge)) return [...above, ...block.filter((row) => row.blockHeight === edge)];
    }
  }

  /** Up to `want` kept entries that need details, newest first, read a page at a time past those that have them, through at most PENDING_PAGES pages. */
  async function pendingRows(want: number): Promise<KeptEntry[]> {
    const due: KeptEntry[] = [];
    let before: number | undefined;

    for (let page = 0; page < PENDING_PAGES; page += 1) {
      const rows = await listWhole(before, want);

      due.push(...rows.filter(needsDetails));

      const last = rows.at(-1);

      if (due.length >= want || rows.length < want || !last) break;
      before = last.blockHeight;
    }

    return due.slice(0, want);
  }

  /**
   * Details for the newest kept entries that need them, or for `entries`,
   * a batch per request, each kept only while the history is still the one
   * `chain` reads. A request that fails rejects, or with `lenient`, as in a
   * sync run, ends the details there and gives its error.
   */
  async function fillDetails({
    chain,
    entries,
    lenient = false,
    maxRequests,
    onStep,
  }: {
    chain: Chain;
    entries?: ReadonlyArray<KeptEntry | ReadEntry>;
    maxRequests: number;
    onStep?: (() => void) | undefined;
    lenient?: boolean;
  }): Promise<Error | null> {
    let requests = Math.max(0, Math.floor(maxRequests));

    if (!requests) return null;

    const due = entries ? entries.filter(needsDetails) : await pendingRows(DETAILS_BATCH * requests);
    // Arguments are asked only of the calls they're read for.
    const forBridge = new Set(due.filter(callsBridge).map((e) => e.hash));
    const args = new Set([...forBridge, ...due.filter(wanted).map((e) => e.hash)]);

    for (let i = 0; i < due.length && requests > 0; i += DETAILS_BATCH, requests -= 1) {
      const batch = due.slice(i, i + DETAILS_BATCH).map((e) => e.hash);
      let details: Map<string, ReadDetails>;

      try {
        details = await fetchTxDetails(archive, batch, { account, args, callFacts, network: net, now, protocols });
      } catch (error) {
        if (!lenient) throw error;

        return error instanceof Error ? error : new Error(messageOf(error));
      }

      // Asked for the bridge, and its call isn't the bridge's: read, and kept so.
      for (const [hash, found] of details) if (forBridge.has(hash) && found.bridge === undefined) found.bridge = null;

      // A transaction the archive doesn't have yet is looked up again next time.
      if (details.size) {
        if (staleFor(await store.getState(), chain)) throw new StaleHistoryError();

        await guardedWrite(chain, (check) => store.patch(details, check));
      }

      onStep?.();
    }

    return null;
  }

  /**
   * One run, or, once its head named another chain than the history kept,
   * the same run started over on that chain (`restart`): on what is left of
   * its budget, from the head it read.
   */
  async function run(
    maxRequests: number,
    maxDetailRequests: number,
    onStep: ((state: HistoryState) => void) | undefined,
    restart: { budget: { left: number }; head: Head } | null = null
  ): Promise<SyncResult> {
    let state: HistoryState | null = (await store.getState()) ?? null;
    const budget = restart?.budget ?? { left: maxRequests };
    let detailsLeft = maxDetailRequests;
    let added = 0;
    // A details request that failed: the run reads no more details, and goes on.
    let detailsError: Error | null = null;
    const initialGenesis = state?.genesis || "";
    // The chain this run reads, once its head names it, and whether it has
    // seen the history kept: one cleared since isn't this run's to write.
    const chain: Chain = { genesis: "", initialGenesis, kept: state !== null };
    const report = (): void => {
      if (state) onStep?.(state);
    };

    /**
     * Keeps a step: its entries, each once, and the state made from the one
     * kept now. The first entries a run finds are the newest: their details
     * come at once, before the run reads further down.
     */
    const commit = async (found: HistoryEntry[], patch: { cover?: number[][]; set?: Record<string, unknown> }): Promise<void> => {
      const entries = uniqueByHash(found);
      let made: HistoryState | undefined;
      const kept = await guardedWrite(chain, (check) =>
        store.commit(entries.map(toKept), (before) => {
          check(before);

          // Two pages syncing at once: what the other one covered stays covered.
          let covered = Array.isArray(before?.covered) ? before.covered : [];

          for (const [lo = 0, hi = -1] of patch.cover ?? []) covered = addCoverage(covered, lo, hi);

          made = stateFrom({ ...before, ...patch.set, account, covered, updatedAt: now() });

          return made;
        })
      );

      chain.kept = true;
      state = kept ?? made ?? state;
      added += entries.length;
      report();

      if (entries.length && added === entries.length && detailsLeft > 0) {
        detailsLeft -= 1;
        detailsError = await fillDetails({ chain, lenient: true, maxRequests: 1, onStep: report });
        if (detailsError) detailsLeft = 0;
      }
    };

    // The head: the last finalized block, and with it, when a range is kept, everything above that range.
    const keptTop = state?.covered?.[0]?.[1];
    let first: { completeTo: number | undefined; entries: HistoryEntry[]; head: Head | null };

    if (restart) {
      // The head this run read, which named the chain it starts over on.
      first = { completeTo: undefined, entries: [], head: restart.head };
    } else {
      budget.left -= 1;
      first =
        keptTop === undefined
          ? { completeTo: undefined, entries: [], head: readHead(await archive.query(HEAD_QUERY)) }
          : await readRange(archive, account, { from: keptTop + 1, head: true });
    }

    const head = first.head ?? readHead(null);
    const { finalized, genesis } = head;
    const target = finalized - FINALITY_MARGIN;

    // Another chain under the same node (a reset devnet or local node): what
    // is kept of the old one goes, and the history starts over, on what is
    // left of this run's budget.
    if (state?.genesis && genesis && state.genesis !== genesis) {
      if (restart) throw new Error("The store still keeps another chain's history");

      let started = false;
      let superseded = false;

      try {
        // Only while it is still another chain's, checked in the clear's own
        // transaction by a store that can: another run may have started it
        // over on this chain since this one read it, and kept what it read,
        // or moved it to a third chain C that must not be erased.
        await store.clear((kept) => {
          if (kept === null || kept === undefined || kept.genesis === genesis) {
            started = true;
            throw new StaleHistoryError();
          }
          if (kept.genesis && initialGenesis && kept.genesis !== initialGenesis) {
            superseded = true;
            throw new StaleHistoryError();
          }
        });
      } catch (error) {
        if (superseded) throw new StaleHistoryError();
        if (!started) throw error;
      }
      if (superseded) throw new StaleHistoryError();

      return run(maxRequests, maxDetailRequests, onStep, { budget, head });
    }

    chain.genesis = genesis;

    const set = { finalized, genesis: genesis || state?.genesis || "", headAt: now(), target };

    if (keptTop === undefined) {
      await commit([], { set: { ...set, window: FIRST_WINDOW } });
    } else {
      const top = Math.min(first.completeTo ?? target, target);

      // A head read before a restart read nothing above what another run
      // kept of the new chain meanwhile: nothing is covered by it.
      await commit(first.entries, { cover: !restart && top > keptTop ? [[keptTop + 1, top]] : [], set });
    }

    // What is missing, from the top down.
    let window = Number(state?.window) || FIRST_WINDOW;

    while (budget.left > 0) {
      const gap = topGap(state?.covered ?? [], target);

      if (!gap) break;

      const [a, b] = gap;
      const crowded = state?.crowded;

      // A block with more than a page at the top of what is missing: one
      // page a step, from where an earlier one left it, each kept with
      // where the next starts, so a page that fails loses none before it.
      if (crowded?.height === b) {
        const { page } = crowded;

        budget.left -= 1;

        const block = await readBlockPage(archive, account, b, page);

        await commit(block.entries, block.more ? { set: { crowded: { height: b, page: page + 1 } } } : { cover: [[b, b]], set: { crowded: null } });
        continue;
      }

      const lo = Math.max(a, b - window + 1);

      budget.left -= 1;

      const range = await readRange(archive, account, { from: lo, to: b });

      if (!range.fullPages) {
        window = nextWindow(window, range.count);
        await commit(range.entries, { cover: [[lo, b]], set: { window } });
        continue;
      }

      // A page filled: what is under its last entry is complete; the rest
      // of the window gets a narrower one, sized to fit in a page.
      const completeTo = range.completeTo ?? b;

      if (completeTo >= lo) {
        window = Math.max(1, Math.floor((completeTo - lo + 2) / 2));
        await commit(range.entries, { cover: [[lo, completeTo]], set: { window } });
        continue;
      }

      // A page filled within the window's lowest block, which holds more
      // than a page: the heights above it come first, then its pages, from
      // the second, each kept as it lands.
      window = Math.max(1, b - lo);
      await commit(range.entries, { set: { crowded: { height: lo, page: 2 }, window } });
    }

    detailsError ??= await fillDetails({ chain, lenient: true, maxRequests: detailsLeft, onStep: report });

    if (!state) throw new Error("The store kept no state");

    return { added, requests: maxRequests - budget.left, state, ...(detailsError ? { detailsError } : {}) };
  }

  return Object.freeze({
    account,

    async fillDetails(entries: ReadonlyArray<KeptEntry | ReadEntry>, { onStep }: { onStep?: (() => void) | undefined } = {}) {
      const due = entries.filter(needsDetails);

      if (!due.length) return;

      // The history as it is now: its details are kept while it stays so.
      const kept = (await store.getState()) ?? null;
      const genesis = String(kept?.genesis ?? "");
      const chain = { genesis, initialGenesis: genesis, kept: kept !== null };

      await fillDetails({ chain, entries: due, maxRequests: Math.ceil(due.length / DETAILS_BATCH), onStep });
    },

    needsDetails,

    async read({ before, limit = 200, pools }: { limit?: number | undefined; before?: number | undefined; pools?: Iterable<string> | undefined } = {}) {
      const [state, rows] = await Promise.all([store.getState(), listWhole(before, limit)]);
      // Read once: a one-shot iterable would be used up by the first row.
      const poolList = pools === undefined ? undefined : Array.from(pools);
      const kept = state ?? null;
      const downTo = kept ? shownDownTo(kept.covered ?? [], kept.target) : null;
      // Only entries above the first gap: below it, newer ones may be missing.
      const entries = downTo === null ? [] : rows.filter((row) => row.blockHeight >= downTo).map((row) => historyEntry(row, { network: net, pools: poolList, protocols }));
      // Complete once every height from the target down is covered: a gap at
      // the top, as a run that stopped under a crowded block leaves, is one.
      const complete = kept !== null && Number.isFinite(kept.target) && topGap(kept.covered ?? [], kept.target) === null;

      return { complete, coveredTo: downTo, entries, state: kept };
    },

    async sync({ maxDetailRequests = RUN_DETAIL_REQUESTS, maxRequests = RUN_REQUESTS, onStep }: SyncOptions = {}) {
      const total = Math.floor(maxRequests);

      // The head takes one: a run with no other could never read under it.
      if (!(total >= 2)) throw new RangeError("A sync run needs 2 history requests or more: the head, and a window under it");

      await archive.assertArchive();

      return run(total, Math.max(0, Math.floor(maxDetailRequests) || 0), onStep);
    },
  });
}

/** A state made from the one kept and a step's fields. Every run's first step sets the head's, so one without them is a store's fault. */
function stateFrom(fields: { [field: string]: unknown; account: string; covered: number[][]; updatedAt: number }): HistoryState {
  const { finalized, genesis, headAt, target } = fields;

  if (typeof finalized !== "number" || typeof genesis !== "string" || typeof headAt !== "number" || typeof target !== "number") {
    throw new Error("The history's state has no head");
  }

  const window = typeof fields["window"] === "number" && Number.isFinite(fields["window"]) && fields["window"] > 0 ? fields["window"] : FIRST_WINDOW;

  return { ...fields, finalized, genesis, headAt, target, window };
}
