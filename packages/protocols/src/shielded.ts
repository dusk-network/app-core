/**
 * A profile's shielded history, from the notes its shielded sync keeps and
 * the blocks at their heights, each asked for among other heights that hold
 * notes. The app passes its notes, their values from its keys, the node's
 * note tree, the archive and its stores; nothing here reads keys, chooses a
 * storage key or keeps state outside the calls.
 *
 * @module
 */

import { ENTRY_KIND, STAKE_CONTRACT, TRANSFER_CONTRACT, type Direction, type EntryKind } from "@dusk-network/archive";
import { errorText, isTxHash, isUint8Array, positiveBigInt as countOf, toHex as hex, u64 } from "@dusk-network/primitives";

import { batches, readInOrder } from "./internal/parallel.ts";
import { isObject, oneOf, prop } from "./internal/util.ts";

/** A leaf of the note tree, as its stream gives it: the note, then the block height it entered the tree at. */
export const LEAF_BYTES = 736;
/** A note, as a `phoenix` event lists the notes its transaction made. */
export const NOTE_BYTES = 728;
/** Where a leaf holds the note's position in the tree, a u64, little-endian. */
export const LEAF_POS_OFFSET = 648;
/** Where a leaf holds the block height the note entered the tree at, a u64, little-endian. */
export const LEAF_HEIGHT_OFFSET = 728;
/** Other heights each of the profile's heights is asked for among. */
export const DECOYS_PER_HEIGHT = 4;
/** Heights one blocks request asks for. */
export const HEIGHTS_PER_REQUEST = 15;

/** What the shielded history asks of the archive: its GraphQL, and whether the node has it. */
export type ShieldedArchive = {
  query(text: string, options?: { timeoutMs?: number | undefined }): Promise<unknown>;
  assertArchive(): Promise<void>;
};

/** One of the profile's notes, as its shielded sync keeps it. */
export type OwnedNote = {
  /** The note tree's leaf: the note, then the height it entered the tree at (`LEAF_BYTES`). */
  leaf: Uint8Array;
  /** The note's nullifier, as bytes or hex. */
  nullifier: Uint8Array | string;
  /** Whether the profile spent it. */
  spent: boolean;
};

/** A note with its value, in lux, as `shieldedEntries` reads it. */
export type ValuedNote = OwnedNote & { value: bigint };

/** One of a block's contract events, as the archive's `contractEvents` gives it. */
export type ContractEvent = {
  /** The contract that emitted it, as hex. */
  source?: string | null | undefined;
  /** The contract that emitted it, where `source` isn't given. */
  target?: string | null | undefined;
  topic: string;
  /** The hash of the transaction it came from. */
  origin: string;
  /** What it carries, as hex. */
  data: unknown;
  /** Truthy when its call was reverted: the event doesn't count. */
  reverted?: unknown;
};

/** One of a block's transactions: its hash, error and gas. */
export type BlockTransaction = {
  id: string;
  err?: unknown;
  gasSpent?: number | string | null | undefined;
  tx?: { gasPrice?: number | string | null | undefined } | null | undefined;
};

/** A block as the shielded history reads it (`fetchShieldedBlocks`). */
export type ShieldedBlock = {
  events: ContractEvent[];
  /** The block's time, in milliseconds; null when the archive gave none. */
  timestamp: number | null;
  /** Its transactions, by hash in lower case. */
  txs: ReadonlyMap<string, BlockTransaction>;
};

/**
 * One transaction of the shielded history, as the profile's notes saw it.
 * Amounts are lux, as decimal strings, so an entry stores as JSON as it is.
 */
export type ShieldedEntry = {
  /** The transaction's hash: 64 lower-case hex digits. */
  hash: string;
  blockHeight: number;
  /**
   * What it did: a transfer, a shield or an unshield, a contract call, or a
   * stake operation. A conversion is a shield or an unshield by where its
   * value went, as its event says, also for a profile that only got its
   * change.
   */
  kind: EntryKind;
  /**
   * Which way the value went for the profile's notes: "in" for what they
   * received, "out" for what left them, "self" when what they spent came
   * back to them, the fee aside.
   */
  direction: Direction;
  /**
   * What reached or left the profile's notes, the fee aside: what a
   * transaction that spent them sent, what one that didn't made. "0" for
   * "self".
   */
  value: string;
  /** The fee it paid from the profile's notes; null when it spent none of them, or its block didn't list it. */
  fee: string | null;
  success: boolean;
  /** Its error, as text; undefined when it went through. */
  error?: string | undefined;
  /** Its block's time, in milliseconds; null when the archive gave none. */
  timestamp: number | null;
};

/** A profile's shielded history, as the app keeps it. */
export type ShieldedRecord = {
  /** The notes it was worked out from: their positions, and which were spent. */
  fingerprint: string;
  /** Newest first. */
  entries: ShieldedEntry[];
  /** The other heights its blocks were asked for among, asked among again by the next read. */
  decoys: number[];
};

/**
 * Where one profile's shielded history is kept on one network: the app's
 * own storage, which the app scopes and keys. Each method may return a
 * value or a promise.
 */
export type ShieldedStore = {
  /** The kept history, or null. Reject when it can't be read: the read then asks nothing, rather than draw new decoys. */
  get(): Promise<ShieldedRecord | null> | ShieldedRecord | null;
  /**
   * Keep `record` in place of the one kept. A put that rejects, as one
   * bound to a wallet that has been reset since, rejects the read. A store
   * that can't keep a history for want of room may pass over it: the read
   * gives the history anyway, and the next one works it out again, among
   * the same decoys.
   */
  put(record: ShieldedRecord): Promise<void> | void;
  /**
   * Optional: keep `change(kept)` in place of the record kept now, in one
   * transaction, and give what was kept. With it, the decoys are drawn from
   * those kept and kept at once, so two reads of the profile at once (two
   * pages, a popup and a page) ask among the same decoys; without it, they
   * are put, then read back, and two such reads can still draw their own.
   * It rejects and passes over a history as `put` does.
   */
  update?(change: (kept: ShieldedRecord | null) => ShieldedRecord): Promise<ShieldedRecord | void> | ShieldedRecord | void;
};

/** The note tree's distinct heights, from its first `notes` leaves. */
export type TreeHeights = {
  heights: number[];
  notes: number;
};

/** Where the note tree's heights are kept for one network, shared by its profiles. */
export type TreeHeightsStore = {
  /** The kept heights, or null. A store that can't be read counts as none. */
  get(): Promise<TreeHeights | null> | TreeHeights | null;
  /** Keep them. A put that fails is passed over: the tree is read again next time. */
  put(kept: TreeHeights): Promise<void> | void;
};

/** The note tree's leaves from a position: a stream of their bytes, or an answer whose body is one. */
export type LeafStream = ReadableStream<Uint8Array> | { body: ReadableStream<Uint8Array> | null } | null | undefined;

/**
 * The node's note tree, through the app's own client, as the transfer
 * contract gives it.
 */
export type NoteTree = {
  /** How many leaves it has (`num_notes`). */
  size(): Promise<bigint | number> | bigint | number;
  /** Its leaves from position `from` on, in order (`leaves_from_pos`). */
  leaves(from: bigint): Promise<LeafStream> | LeafStream;
};

/**
 * A pass-through for a stream of the note tree's leaves that notes each
 * leaf's height on the way.
 */
export type LeafHeightTap = {
  /** The transform to pipe the stream through. It passes every chunk on as it came, whatever it reads. */
  stream(): TransformStream<Uint8Array, Uint8Array>;
  /**
   * The distinct heights of the leaves from the tap's first position up to
   * `total` (the tree's size), once all of them passed in order; null
   * before, or when they didn't come in order.
   */
  heights(total: bigint | number): number[] | null;
};

/** What `shieldedHistory` takes. */
export type ShieldedHistoryOptions = {
  /** The archive the blocks are read from: a node that answered without one is asked nothing for an hour, its tree included. */
  archive: ShieldedArchive;
  /** The profile's notes, unspent and spent, as its shielded sync keeps them. */
  notes: () => Promise<Iterable<OwnedNote>> | Iterable<OwnedNote>;
  /** A note's value, in lux, from the profile's keys. Up to four reads can overlap. */
  valueOf: (note: OwnedNote) => Promise<bigint> | bigint;
  tree: NoteTree;
  /** Where this profile's history is kept. */
  store: ShieldedStore;
  /** Where the note tree's heights are kept. */
  treeHeights: TreeHeightsStore;
  /** Whether the shielded sync has found every note: until then, nothing is worked out. */
  synced: boolean;
  /**
   * Whether the wallet, the profile and the node are still the ones the
   * read began with. It's asked between every two steps, before each
   * request and write, while the tree's leaves come, and once more after
   * the history is kept; once it says no, the read asks and keeps nothing
   * more and rejects.
   */
  isCurrent?: (() => boolean) | undefined;
  /** 32 random bits for drawing the decoys: `crypto.getRandomValues` by default. */
  random?: (() => number) | undefined;
};

/** A read of the shielded history. */
export type ShieldedHistory = {
  /** Newest first. */
  entries: ShieldedEntry[];
  /**
   * Whether it may not be all of it yet: the notes are still being found,
   * the tree can't be read, there's no other height to ask among, or the
   * archive doesn't have all the notes' blocks yet. Read again later.
   */
  pending: boolean;
};

// The part of a note that an event paying a shielded receiver carries
// (`convert`, `mint`, `withdraw`), where a `phoenix` event lists whole notes.
const RECEIVER_START = 328;
const RECEIVER_END = 392;
// Such an event makes one transparent note, and carries the note's whole
// shielded address with its value right after it; the note holds that
// value in the 8 bytes after its position.
const ADDRESS_END = 648;
const VALUE_START = 656;
const VALUE_END = 664;
const MAKES_NOTE: readonly string[] = ["convert", "mint", "withdraw"];
// A `convert` event: its sender, then where its value went, a shielded
// address (0) or a public account (1).
const CONVERT_BYTES = 544;
const CONVERT_RECEIVER = 208;
// A request for 15 blocks and their events may take a while.
const BLOCKS_TIMEOUT_MS = 30_000;
const HEX = /^(?:[0-9a-f]{2})+$/;
const CHANGED = "The wallet changed while its shielded history was read";

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** A nullifier as lower-case hex, from its bytes or its hex. */
const hexOf = (value: Uint8Array | string): string => (typeof value === "string" ? value.toLowerCase() : hex(value));

const isHeight = (height: unknown): height is number => typeof height === "number" && Number.isSafeInteger(height) && height >= 0;

const always = (): boolean => true;

/** A check that the wallet is still the one a read began with, for between its steps: it throws once `isCurrent` says no. */
function guardOf(isCurrent: () => boolean): () => void {
  let changed = false;

  return () => {
    changed ||= !isCurrent();
    if (changed) throw new Error(CHANGED);
  };
}

/** Whether `a` and `b` hold the same heights. */
function sameHeights(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  const other = new Set(b);

  return new Set(a).size === other.size && a.every((h) => other.has(h));
}

const isId = (value: unknown): boolean => value === undefined || value === null || typeof value === "string";

const isAmount = (value: unknown): boolean => value === undefined || value === null || typeof value === "number" || typeof value === "string";

/** An archive's contract event, as far as it reads as one: one without a topic or an origin names no transaction. */
function isContractEvent(event: unknown): event is ContractEvent {
  return isObject(event) && typeof prop(event, "topic") === "string" && typeof prop(event, "origin") === "string" && isId(prop(event, "source")) && isId(prop(event, "target"));
}

/** An archive's block transaction, as far as it reads as one. */
function isBlockTransaction(tx: unknown): tx is BlockTransaction {
  const call = prop(tx, "tx");

  return (
    isObject(tx) &&
    typeof prop(tx, "id") === "string" &&
    isAmount(prop(tx, "gasSpent")) &&
    (call === undefined || call === null || (isObject(call) && isAmount(prop(call, "gasPrice"))))
  );
}

// ---------------------------------------------------------------------------
// The note tree
// ---------------------------------------------------------------------------

/** A leaf's position in the note tree and the block height its note entered it at. */
export function leafInfo(leaf: Uint8Array): { height: number; pos: bigint } {
  const view = new DataView(leaf.buffer, leaf.byteOffset, leaf.byteLength);

  return {
    height: Number(view.getBigUint64(LEAF_HEIGHT_OFFSET, true)),
    pos: view.getBigUint64(LEAF_POS_OFFSET, true),
  };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);

  out.set(a, 0);
  out.set(b, a.length);

  return out;
}

/**
 * A pass-through for a stream of the note tree's leaves from position
 * `from` (0 by default), as the shielded sync downloads it from its first
 * note, that notes the tree's heights on the way: kept, they spare the
 * history its own read of the tree.
 */
export function createLeafHeightTap({ from = 0n }: { from?: bigint | number | undefined } = {}): LeafHeightTap {
  const start = BigInt(from);
  let rest: Uint8Array = new Uint8Array(0);
  let next = start;
  let broken = false;
  const heights: number[] = [];

  const take = (chunk: Uint8Array): void => {
    const bytes = rest.length ? concat(rest, chunk) : chunk;
    let at = 0;

    for (; at + LEAF_BYTES <= bytes.length; at += LEAF_BYTES) {
      const { height, pos } = leafInfo(bytes.subarray(at, at + LEAF_BYTES));

      if (pos !== next) throw new Error("Leaves out of order");

      next += 1n;
      heights.push(height);
    }

    rest = bytes.slice(at);
  };

  return Object.freeze({
    heights(total: bigint | number): number[] | null {
      const n = Number(total) - Number(start);

      if (broken || !Number.isSafeInteger(n) || n <= 0 || heights.length < n) return null;

      return [...new Set(heights.slice(0, n))];
    },

    stream: (): TransformStream<Uint8Array, Uint8Array> =>
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          // Whatever it reads, the stream goes on as it came.
          controller.enqueue(chunk);

          if (broken) return;

          try {
            const raw: unknown = chunk;

            take(isUint8Array(raw) ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(0));
          } catch {
            broken = true;
          }
        },
      }),
  });
}

function isStream(value: unknown): value is ReadableStream<Uint8Array> {
  return typeof prop(value, "pipeThrough") === "function" && typeof prop(value, "getReader") === "function";
}

/**
 * The distinct heights of the note tree's leaves from position `from` (0 by
 * default) up to `total`, from one stream of them; null when the stream
 * didn't give them all, in order. Throws when the tree gives no stream, and
 * once `isCurrent` says no, asking nothing or reading the stream no further.
 */
export async function readNoteHeights(
  tree: Pick<NoteTree, "leaves">,
  total: bigint | number,
  { from = 0n, isCurrent = always }: { from?: bigint | number | undefined; isCurrent?: (() => boolean) | undefined } = {}
): Promise<number[] | null> {
  const current = guardOf(isCurrent);
  const tap = createLeafHeightTap({ from });

  current();

  const answer: unknown = await tree.leaves(BigInt(from));
  const body = isStream(answer) ? answer : prop(answer, "body");

  if (!isStream(body)) throw new Error("The node sent no note tree");

  const reader = body.pipeThrough(tap.stream()).getReader();

  for (;;) {
    // A wallet that changed reads the rest of the stream no further.
    if (!isCurrent()) {
      await reader.cancel().catch(() => {});
      current();
    }

    const { done } = await reader.read();

    if (done) break;
  }

  return tap.heights(total);
}

/**
 * The note tree's heights: those kept, extended with the leaves added since
 * (the tree keeps growing), or read once from the whole tree, and kept.
 * Null while the tree can't be read. Throws once `isCurrent` says no, asking
 * the tree nothing more and keeping nothing.
 */
export async function noteTreeHeights(tree: NoteTree, store: TreeHeightsStore, { isCurrent = always }: { isCurrent?: (() => boolean) | undefined } = {}): Promise<number[] | null> {
  const current = guardOf(isCurrent);
  let kept: unknown = null;

  try {
    kept = await store.get();
  } catch {
    kept = null;
  }

  current();

  const field = prop(kept, "heights");
  const keptHeights: number[] = Array.isArray(field) ? field.filter(isHeight) : [];
  const notes = prop(kept, "notes");
  const have = keptHeights.length && isHeight(notes) ? BigInt(notes) : 0n;
  const total = countOf(await tree.size());

  current();

  if (!total) return null;
  if (have && total <= have) return keptHeights;

  // The tree keeps growing: only the leaves added since are read.
  const added = await readNoteHeights(tree, total, { from: have, isCurrent });

  current();

  if (!added) return null;

  const heights = have ? [...new Set([...keptHeights, ...added])] : added;

  try {
    await store.put({ heights, notes: Number(total) });
  } catch {
    // Not kept: the tree is read again next time.
  }

  return heights;
}

// ---------------------------------------------------------------------------
// Decoys
// ---------------------------------------------------------------------------

/** An unbiased index below n, from 32 random bits. */
function randomIndex(n: number, random: () => number): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;

  for (;;) {
    const r = random();

    if (r < limit) return r % n;
  }
}

const cryptoRandom = (): number => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

/** The heights in a random order. */
function shuffled(list: ReadonlyArray<number>, random: () => number): number[] {
  const heights = [...list];

  for (let i = heights.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1, random);
    const a = heights[i];
    const b = heights[j];

    if (a === undefined || b === undefined) continue;

    heights[i] = b;
    heights[j] = a;
  }

  return heights;
}

/**
 * The heights to ask for: the profile's own (`real`), each among
 * `perHeight` others (4 by default) drawn from `pool`, the tree's heights,
 * shuffled; as many as there are when the pool has fewer. `keep` gives the
 * decoys an earlier read drew, asked among again so a second look shows
 * the node nothing new.
 */
export function pickHeights(
  pool: ReadonlyArray<number>,
  real: ReadonlyArray<number>,
  { keep = [], perHeight = DECOYS_PER_HEIGHT, random = cryptoRandom }: { keep?: ReadonlyArray<number> | undefined; perHeight?: number | undefined; random?: (() => number) | undefined } = {}
): { decoys: number[]; heights: number[] } {
  const own = new Set(real);
  const decoys = keep.filter((h) => !own.has(h));
  const taken = new Set(decoys);
  const free = pool.filter((h) => !own.has(h) && !taken.has(h));

  for (let want = own.size * perHeight - decoys.length; want > 0 && free.length; want -= 1) {
    const i = randomIndex(free.length, random);
    const pick = free[i];
    const last = free.pop();

    if (pick === undefined || last === undefined) break;

    decoys.push(pick);
    if (i < free.length) free[i] = last;
  }

  return { decoys, heights: shuffled([...own, ...decoys], random) };
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/** One request's GraphQL: each height's contract events, block time and transactions' gas. */
const blocksQuery = (heights: ReadonlyArray<number>): string =>
  `query { ${heights
    .map((h) => `e${h}: contractEvents(height: ${h}) { json } b${h}: block(height: ${h}) { header { timestamp } transactions { id err gasSpent tx { gasPrice } } }`)
    .join(" ")} }`;

/** One block of an answer. */
function blockOf(data: unknown, h: number): ShieldedBlock {
  const block = prop(data, `b${h}`);
  const seconds = Number(prop(prop(block, "header"), "timestamp"));
  const events = prop(prop(data, `e${h}`), "json");
  const transactions = prop(block, "transactions");
  const txs = new Map<string, BlockTransaction>();

  if (Array.isArray(transactions)) {
    for (const tx of transactions) if (isBlockTransaction(tx)) txs.set(tx.id.toLowerCase(), tx);
  }

  return {
    events: Array.isArray(events) ? events.filter(isContractEvent) : [],
    timestamp: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
    txs,
  };
}

/**
 * The blocks at `heights`, 15 a request, in their order, with their contract
 * events, times and transactions' gas; heights that aren't whole numbers of
 * 0 or more are left out. A node that answered without the archive is asked
 * nothing for an hour (`Archive.assertArchive`). Throws once `isCurrent`
 * says no, sending no further request.
 */
export async function fetchShieldedBlocks(
  archive: ShieldedArchive,
  heights: ReadonlyArray<number>,
  { isCurrent = always }: { isCurrent?: (() => boolean) | undefined } = {}
): Promise<Map<number, ShieldedBlock>> {
  const current = guardOf(isCurrent);
  const list = [...new Set(heights.filter(isHeight))];

  await archive.assertArchive();

  const out = new Map<number, ShieldedBlock>();

  await readInOrder(
    batches(list, HEIGHTS_PER_REQUEST),
    async (batch) => {
      current();
      const data = await archive.query(blocksQuery(batch), { timeoutMs: BLOCKS_TIMEOUT_MS });
      current();

      return data;
    },
    (data, batch) => {
      for (const h of batch) out.set(h, blockOf(data, h));
    }
  );

  return out;
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

/** What one transaction did to the profile's notes, and what its `convert` event says it was. */
type Tally = { hash: string; height: number; made: bigint; spent: bigint; topics: Set<string>; conversion: EntryKind | null };

type MadeNote = { matched: boolean; part: string; tail: string; value: bigint; whole: string };

type Maker = { tally: Tally; data: string };

/** Whether `needle` (hex) is in `hay` (hex) at a whole byte. */
function hexHas(hay: string, needle: string): boolean {
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    if (at % 2 === 0) return true;
  }

  return false;
}

/** What a `convert` event did: a shield, into a note, or an unshield, to a public account; null for an event of another shape. */
function conversionOf(data: string): EntryKind | null {
  const tag = data.length === 2 * CONVERT_BYTES ? data.slice(2 * CONVERT_RECEIVER, 2 * CONVERT_RECEIVER + 2) : "";

  return tag === "00" ? ENTRY_KIND.SHIELD : tag === "01" ? ENTRY_KIND.UNSHIELD : null;
}

/**
 * Adds one transfer contract event to its transaction's tally. A `phoenix`
 * event names the nullifiers its transaction spent and the notes it made
 * (change and the fee's refund among them), whole; an event paying a
 * shielded receiver from a public account or a contract made one note, and
 * is kept in `makers` until every whole note of the block is matched.
 */
function addTransferEvent(tally: Tally, { data, topic }: { data: string; topic: string }, made: MadeNote[], spent: ReadonlyArray<{ nullifier: string; value: bigint }>, makers: Maker[]): void {
  tally.topics.add(topic);

  if (topic === "convert") tally.conversion ??= conversionOf(data);
  if (oneOf(MAKES_NOTE, topic)) makers.push({ data, tally });
  if (topic !== "phoenix") return;

  for (const n of spent) if (hexHas(data, n.nullifier)) tally.spent += n.value;

  for (const n of made) {
    if (!n.matched && hexHas(data, n.whole)) {
      tally.made += n.value;
      n.matched = true;
    }
  }
}

/**
 * Gives each event that made one note the note it made: first the one
 * whose shielded address and value it carries, then one whose address it
 * names, so two notes to the same address in one block go to an event
 * each.
 */
function matchMakers(makers: ReadonlyArray<Maker>, made: MadeNote[]): void {
  const done = new Set<Maker>();

  for (const key of ["tail", "part"] as const) {
    for (const maker of makers) {
      const note = done.has(maker) ? undefined : made.find((n) => !n.matched && hexHas(maker.data, n[key]));

      if (!note) continue;

      maker.tally.made += note.value;
      note.matched = true;
      done.add(maker);
    }
  }
}

function kindOf(t: Tally): EntryKind {
  if (t.topics.has("stake:stake")) return ENTRY_KIND.STAKE;
  if (t.topics.has("stake:unstake")) return ENTRY_KIND.UNSTAKE;
  if (t.topics.has("stake:withdraw")) return ENTRY_KIND.WITHDRAW_REWARD;
  if (t.topics.has("convert")) return t.conversion ?? (t.spent > 0n ? ENTRY_KIND.UNSHIELD : ENTRY_KIND.SHIELD);

  return t.topics.has("deposit") ? ENTRY_KIND.CONTRACT_CALL : ENTRY_KIND.TRANSFER;
}

/** One transaction's entry: what its notes moved for the profile, the fee when the profile's notes paid it, its outcome and its block's time. */
function entryOf(t: Tally, block: ShieldedBlock | undefined): ShieldedEntry {
  const info = block?.txs.get(t.hash);
  // A transaction that spent the profile's notes paid its fee from them.
  const fee = t.spent > 0n && info ? u64(info.gasSpent) * u64(info.tx?.gasPrice) : null;
  const net = t.made - t.spent + (fee ?? 0n);
  const err = errorText(info?.err);

  return {
    blockHeight: t.height,
    direction: net > 0n ? "in" : net < 0n ? "out" : "self",
    ...(err ? { error: err } : {}),
    fee: fee === null ? null : fee.toString(),
    hash: t.hash,
    kind: kindOf(t),
    success: !err,
    timestamp: block?.timestamp ?? null,
    value: (net < 0n ? -net : net).toString(),
  };
}

/**
 * What the blocks say of the profile's notes: each transaction's tally, and
 * how many of the notes no event of their block made. The genesis block's
 * notes count as made: no transaction made them.
 */
function tallyNotes(notes: ReadonlyArray<ValuedNote>, blocks: ReadonlyMap<number, ShieldedBlock>): { tallies: Tally[]; unnamed: number } {
  const txs = new Map<string, Tally>();
  let unnamed = 0;
  const spent = notes
    .filter((n) => n.spent)
    .map((n) => ({ nullifier: hexOf(n.nullifier), value: BigInt(n.value) }))
    .filter((n) => HEX.test(n.nullifier));
  const byHeight = new Map<number, ValuedNote[]>();

  for (const note of notes) {
    const { height } = leafInfo(note.leaf);
    const list = byHeight.get(height) ?? [];

    list.push(note);
    byHeight.set(height, list);
  }

  const tallyOf = (hash: string, height: number): Tally => {
    const known = txs.get(hash);

    if (known) return known;

    const tally: Tally = { conversion: null, hash, height, made: 0n, spent: 0n, topics: new Set() };

    txs.set(hash, tally);

    return tally;
  };

  for (const [height, own] of byHeight) {
    const block = blocks.get(height);
    const listed: unknown = block?.events;
    const made: MadeNote[] = own.map((n) => ({
      matched: false,
      part: hex(n.leaf.subarray(RECEIVER_START, RECEIVER_END)),
      tail: hex(n.leaf.subarray(RECEIVER_START, ADDRESS_END)) + hex(n.leaf.subarray(VALUE_START, VALUE_END)),
      value: BigInt(n.value),
      whole: hex(n.leaf.subarray(0, NOTE_BYTES)),
    }));
    const makers: Maker[] = [];

    // Events as callers pass them, read as loosely as they always were.
    for (const event of Array.isArray(listed) ? listed : []) {
      const data = prop(event, "data");
      const hash = String(prop(event, "origin") ?? "").toLowerCase();

      if (!isObject(event) || prop(event, "reverted") || typeof data !== "string" || !isTxHash(hash)) continue;

      const source = String(prop(event, "source") ?? prop(event, "target") ?? "").toLowerCase();
      const topic = String(prop(event, "topic"));

      if (source === STAKE_CONTRACT) tallyOf(hash, height).topics.add(`stake:${topic}`);
      else if (source === TRANSFER_CONTRACT) addTransferEvent(tallyOf(hash, height), { data: data.toLowerCase(), topic }, made, spent, makers);
    }

    matchMakers(makers, made);

    if (height > 0) unnamed += made.filter((n) => !n.matched).length;
  }

  return { tallies: [...txs.values()].filter((t) => t.spent || t.made), unnamed };
}

const entriesOf = (tallies: ReadonlyArray<Tally>, blocks: ReadonlyMap<number, ShieldedBlock>): ShieldedEntry[] =>
  tallies.map((t) => entryOf(t, blocks.get(t.height))).sort((a, b) => b.blockHeight - a.blockHeight || (a.hash < b.hash ? -1 : 1));

/**
 * The profile's shielded history from its notes and the blocks at their
 * heights: one entry per transaction that made or spent them, newest
 * first. A transaction that spent the profile's notes sent what they held,
 * less what came back to them (change, the fee's refund) and the fee; one
 * that only made notes is what they received. A note no event of its block
 * names is left out, and reverted events don't count; two notes a block
 * made for one address go to a transaction each, by their values.
 */
export function shieldedEntries({ notes, blocks }: { notes: ReadonlyArray<ValuedNote>; blocks: ReadonlyMap<number, ShieldedBlock> }): ShieldedEntry[] {
  return entriesOf(tallyNotes(notes, blocks).tallies, blocks);
}

// ---------------------------------------------------------------------------
// The history
// ---------------------------------------------------------------------------

/** The notes a history was worked out from: their positions, and which were spent. The same notes need no new lookups. */
const fingerprintOf = (notes: ReadonlyArray<OwnedNote>): string =>
  notes
    .map((n) => `${leafInfo(n.leaf).pos}${n.spent ? "s" : ""}`)
    .sort()
    .join(",");

/** Kept entries, as far as they read as entries. */
function isShieldedEntry(entry: unknown): entry is ShieldedEntry {
  return isObject(entry) && typeof prop(entry, "hash") === "string";
}

/** A kept history, as far as it reads as one; null for none. */
function recordOf(kept: unknown): ShieldedRecord | null {
  if (!isObject(kept)) return null;

  const decoys = prop(kept, "decoys");
  const entries = prop(kept, "entries");
  const fingerprint = prop(kept, "fingerprint");

  return {
    decoys: Array.isArray(decoys) ? decoys.filter(isHeight) : [],
    entries: Array.isArray(entries) ? entries.filter(isShieldedEntry) : [],
    fingerprint: typeof fingerprint === "string" ? fingerprint : "",
  };
}

/**
 * The kept history; null for none. A store that can't be read rejects:
 * taking it for none would draw new decoys for the same notes, and a node
 * could compare the two sets.
 */
const keptRecord = async (store: ShieldedStore): Promise<ShieldedRecord | null> => recordOf(await store.get());

/** `decoys`, with those of `more` it lacks after them: kept decoys only grow. */
const grown = (decoys: ReadonlyArray<number>, more: ReadonlyArray<number>): number[] => [...decoys, ...more.filter((h) => !decoys.includes(h))];

const DECOYS_NOT_KEPT = "The decoys weren't kept, so no block was asked for";

/**
 * A profile's shielded history: the kept one while its notes are the same,
 * else worked out once the shielded sync has found every note, asking for
 * the blocks at the notes' heights among decoys, and kept once it's whole.
 * A profile without notes reads nothing. Rejects when the wallet changed
 * meanwhile (`isCurrent`), when the decoys can't be kept, as the archive,
 * the tree or the store does, and with a TypeError for a missing option.
 * The app runs one read at a time per profile.
 */
export async function shieldedHistory(options: ShieldedHistoryOptions): Promise<ShieldedHistory> {
  const { archive, notes, valueOf, tree, store, treeHeights, synced = false, isCurrent = always, random } = options;

  if (typeof prop(archive, "query") !== "function" || typeof prop(archive, "assertArchive") !== "function") throw new TypeError("An archive is required");
  if (typeof notes !== "function" || typeof valueOf !== "function") throw new TypeError("The notes and their values are required");
  if (typeof prop(tree, "size") !== "function" || typeof prop(tree, "leaves") !== "function") throw new TypeError("The note tree is required");
  if (typeof prop(store, "get") !== "function" || typeof prop(store, "put") !== "function") throw new TypeError("A store is required");
  if (typeof prop(treeHeights, "get") !== "function" || typeof prop(treeHeights, "put") !== "function") throw new TypeError("A store for the note tree's heights is required");

  // Asked after each step: once the wallet, profile or node changed, the
  // read keeps nothing more and asks nothing more.
  const current = guardOf(isCurrent);
  const owned = Array.from(await notes());

  current();

  if (!owned.length) return { entries: [], pending: !synced };

  const fingerprint = fingerprintOf(owned);
  const kept = await keptRecord(store);

  current();

  if (kept && kept.fingerprint === fingerprint) return { entries: kept.entries, pending: !synced };

  // Notes still being found aren't the history yet: what is kept shows,
  // pending, and is worked out again once they are all found.
  const unfinished: ShieldedHistory = { entries: kept?.entries ?? [], pending: true };

  if (!synced) return unfinished;

  // A node without the archive reads no note tree either.
  await archive.assertArchive();

  const valued: ValuedNote[] = [];

  await readInOrder(
    owned,
    async (note) => {
      current();
      const result = { leaf: note.leaf, nullifier: hexOf(note.nullifier), spent: Boolean(note.spent), value: BigInt(await valueOf(note)) };
      current();

      return result;
    },
    (note) => valued.push(note)
  );

  const pool = await noteTreeHeights(tree, treeHeights, { isCurrent });

  current();

  const real = [...new Set(valued.map((n) => leafInfo(n.leaf).height))];
  const inTree = new Set(pool ?? []);

  // Not for a height the tree as read doesn't have: no decoy could be one.
  if (!pool || real.some((h) => !inTree.has(h))) return unfinished;

  let { decoys, heights } = pickHeights(pool, real, { keep: kept?.decoys ?? [], random });

  // Without another height to ask among, asking would name the profile's own.
  if (!decoys.length) return unfinished;

  // The decoys are kept before any block is asked for, beside what was kept
  // before: a read that fails partway asks among the same ones next time,
  // so no two requests differ in their decoys alone. They are read back:
  // nothing is asked unless they are kept. A store with `update` draws and
  // keeps them in one transaction, from the decoys kept then: two reads at
  // once ask among the same ones, the first kept.
  if (!sameHeights(decoys, kept?.decoys ?? [])) {
    if (store.update) {
      const drawn: { record: ShieldedRecord | null } = { record: null };
      const back =
        recordOf(
          await store.update((now) => {
            const record = recordOf(now);
            const more = pickHeights(pool, real, { keep: record?.decoys ?? [], random }).decoys;

            drawn.record = { decoys: more, entries: record?.entries ?? [], fingerprint: record?.fingerprint ?? "" };

            return drawn.record;
          })
        ) ?? (await keptRecord(store));

      if (!back || !drawn.record || !sameHeights(back.decoys, drawn.record.decoys)) throw new Error(DECOYS_NOT_KEPT);

      decoys = back.decoys;
      heights = shuffled([...real, ...decoys], random ?? cryptoRandom);
    } else {
      await store.put({ decoys, entries: kept?.entries ?? [], fingerprint: kept?.fingerprint ?? "" });

      const back = await keptRecord(store);

      if (!back || !sameHeights(back.decoys, decoys)) throw new Error(DECOYS_NOT_KEPT);
    }

    current();
  }

  const blocks = await fetchShieldedBlocks(archive, heights, { isCurrent });

  current();

  // Kept only whole: once each note's block has the event that made it, and
  // lists each transaction that spent the profile's notes, its fee. An
  // archive still indexing a block isn't there yet: what is kept shows,
  // pending, and the next read asks again, among the same decoys.
  const { tallies, unnamed } = tallyNotes(valued, blocks);

  if (unnamed || tallies.some((t) => t.spent > 0n && !blocks.get(t.height)?.txs.has(t.hash))) return unfinished;

  const entries = entriesOf(tallies, blocks);

  // Kept over the decoys kept now, which only grow.
  if (store.update) {
    const kept = decoys;

    await store.update((now) => ({ decoys: grown(recordOf(now)?.decoys ?? [], kept), entries, fingerprint }));
  } else {
    await store.put({ decoys, entries, fingerprint });
  }

  // A wallet that changed while its history was kept gets none of it.
  current();

  return { entries, pending: false };
}
