/**
 * A migration's side on its own chain, for `/bridge`: its transaction on BNB
 * Smart Chain or Ethereum, the approval it spent, whenever and wherever that
 * was signed, and what each paid in that chain's coin. Not an entry point.
 *
 * @module
 */

import type { Archive } from "@dusk-network/archive";
import { networks } from "@dusk-network/networks";
import { formatEvmAddress, memoText } from "@dusk-network/primitives";

import type { ActivityRow } from "../activity.js";
import { memoTextOf } from "../internal/moved.js";
import { isObject, listOf, oneOf, prop } from "../internal/util.js";
import {
  EVM_HASH,
  RANGE_REFUSED,
  TIMEOUT_MS,
  TRANSFER_TOPIC,
  WEI_PER_LUX,
  addressOf,
  hex,
  isMigration,
  messageOf,
  networkOf,
  reader,
  routesOf,
  topicOf,
  urlOf,
  type MigrationRoute,
  type Reader,
} from "./common.js";
import type { ApprovalsRead, BridgeNetwork, FactCache, FetchLike, MigrationApproval, MigrationEvm } from "./types.js";

/** An ERC-20 token's `Approval(owner, spender, value)`. */
export const APPROVAL_TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

/** The first window an approval is looked for in, back from its migration's block. */
const APPROVAL_WINDOW = 5_000;
/** Windows read at most, each twice the last the RPC answers whole. */
const APPROVAL_WINDOWS = 4;
/** The widest window: the public RPCs refuse wider. */
const MAX_WINDOW = 50_000;
/** The narrowest window a refusal halves one to. */
const MIN_WINDOW = 100;
/** Blocks under the head after which what a migration did is kept in a cache: it won't change. */
const FINAL_BLOCKS = 1_000;
/** An RPC's refusal of logs it no longer keeps: Ethereum's and Sepolia's publicnode a day on. */
const LOGS_GONE = /pruned|archive requests/i;
/** Windows an owner's approvals are read in, back from the head, each twice the last the RPC answers whole. */
const OWNER_WINDOWS = 8;

const bigOf = (value: unknown): bigint | null => {
  try {
    return typeof value === "string" && /^0x[0-9a-f]+$/i.test(value) ? BigInt(value) : null;
  } catch {
    return null;
  }
};

/** What a transaction paid in gas, from its receipt: null where it doesn't say. */
function paidOf(receipt: unknown): bigint | null {
  const used = bigOf(prop(receipt, "gasUsed"));
  const price = bigOf(prop(receipt, "effectiveGasPrice"));

  return used === null || price === null ? null : used * price;
}

type Place = [block: number, index: number];

/** A log's place in its chain, to order logs by. */
const placeOf = (log: unknown): Place => [Number(bigOf(prop(log, "blockNumber")) ?? -1n), Number(bigOf(prop(log, "logIndex")) ?? -1n)];

const before = (a: Place, b: Place): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** A log's topic at `i`, as it's given. */
const topicAt = (log: unknown, i: number): unknown => prop(prop(log, "topics"), i);

/** A log's transaction, in lower case. */
const txOf = (log: unknown): string => String(prop(log, "transactionHash") ?? "").toLowerCase();

/** A list an answer gives, or none. */

/** The migrations `/activity`'s rows were paid for: each payout on Dusk a migration's route paid, with the migration's hash, which is its memo, its route and the payout's hash. */
export function migrationsOf(rows: Iterable<ActivityRow>): { hash: string; route: string; payout: string }[] {
  const found: { hash: string; route: string; payout: string }[] = [];

  for (const row of rows ?? []) {
    // The migration's hash, as text: a memo of bytes that aren't text names none.
    const memo = (memoTextOf(row) ?? "").toLowerCase();

    if (row?.route?.kind === "migration" && row.direction === "in" && row.status !== "failed" && EVM_HASH.test(memo)) found.push({ hash: memo, payout: row.hash, route: row.route.id });
  }

  return found;
}

/**
 * The EVM addresses a profile bridged DUSK to, as `/activity`'s rows say
 * them: the address a transfer out to BNB Smart Chain or Ethereum paid (its
 * memo, as text) and the one a deposit to DuskEVM paid, of any that didn't
 * fail, in lower case, each once. The person's own, as both wallets take
 * them: a migration from one of them is theirs, and `accountingCsv` of
 * `/export` books its gas, its approvals' and its revokes'.
 */
export function bridgedTo(rows: Iterable<ActivityRow>): string[] {
  const found = new Set<string>();

  for (const row of rows ?? []) {
    if (!row || row.dropped || row.status === "failed") continue;

    const to = row.route?.kind === "service" && row.direction === "out" ? (memoTextOf(row) ?? "") : row.bridge?.step === "deposit" ? String(row.bridge.to ?? "") : "";
    const address = addressOf(to);

    if (address) found.add(address);
  }

  return [...found];
}

/** The transfer contract, whose moonlight event a public transfer writes. */
const TRANSFER_CONTRACT: string = networks.mainnet.contracts.transfer;

/**
 * Who bridged DUSK out to each of `addresses` (EVM addresses, in any case):
 * the transfers to one of the network's routes out (its `account`) that
 * name it as their memo, as the Dusk archive's memo index lists them, each
 * by its sender, block and hash, oldest first, by the address in lower case.
 * The index matches a memo exactly: it's asked for each address as its
 * checksum (EIP-55) writes it, as the wallets write a transfer out's memo,
 * and in lower case, one request for all. `accountingCsv` of `/export` takes
 * the first of the person's profiles among them as the file of an owner's
 * approvals and revokes that no migration went with.
 */
export async function bridgeSenders({
  addresses,
  archive,
  network,
}: {
  archive: Pick<Archive, "query">;
  network: BridgeNetwork;
  addresses: Iterable<string>;
}): Promise<Map<string, { sender: string; block: number; hash: string }[]>> {
  const net = networkOf(network);
  // The accounts a transfer out to another chain pays.
  const accounts = new Set<string>(routesOf(net).flatMap((route) => (route.kind === "service" ? [route.account] : [])));
  const wanted = [...new Set([...(addresses ?? [])].map(addressOf).filter(Boolean))];
  const found = new Map<string, { sender: string; block: number; hash: string }[]>(wanted.map((address) => [address, []]));

  if (!wanted.length || !accounts.size) return found;

  // The index matches a memo exactly: each address as the wallets write it, its checksum, and in lower case.
  const memos = wanted.flatMap((address) => [...new Set([formatEvmAddress(address), address])]);
  const data = await archive.query(`query { ${memos.map((memo, i) => `m${i}: transactionsByMemo(memo: ${JSON.stringify(memo)}) { json }`).join(" ")} }`);
  const seen = new Set<string>();

  memos.forEach((_, i) => {
    for (const raw of listOf(prop(data[`m${i}`], "json"))) {
      const hash = String(prop(raw, "origin") ?? "").toLowerCase();
      const block = Number(prop(raw, "block_height"));

      if (!hash || !Number.isSafeInteger(block)) continue;

      for (const event of listOf(prop(raw, "events"))) {
        const paid = prop(event, "data");
        const to = addressOf(memoText(prop(paid, "memo")).trim());
        const receiver = prop(paid, "receiver");
        const sender = prop(paid, "sender");
        const list = found.get(to);

        if (!paid || prop(event, "reverted") === true || prop(event, "topic") !== "moonlight" || String(prop(event, "target") ?? "").toLowerCase() !== TRANSFER_CONTRACT) continue;
        if (typeof receiver !== "string" || !accounts.has(receiver) || typeof sender !== "string" || !list || seen.has(`${to}:${hash}`)) continue;

        seen.add(`${to}:${hash}`);
        list.push({ block, hash, sender: sender.trim() });
      }
    }
  });

  for (const list of found.values()) list.sort((a, b) => a.block - b.block || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  return found;
}

/** What the cache keeps: JSON, its bigints written as "123n". */
const keptOf = (fact: object): string => JSON.stringify(fact, (_, value: unknown) => (typeof value === "bigint" ? `${value}n` : value));

/** What the cache kept, its bigints read back; undefined where it can't be read. */
function readKept(text: string | null | undefined): unknown {
  try {
    const kept: unknown = JSON.parse(String(text), (_, value: unknown) => (typeof value === "string" && /^\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value));

    return kept;
  } catch {
    return undefined;
  }
}

const nullableNumber = (value: unknown): value is number | null => value === null || typeof value === "number";
const nullableBigInt = (value: unknown): value is bigint | null => value === null || typeof value === "bigint";
const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string";

const MIGRATION_STATES = ["mined", "failed", "pending", "not-migration", "error"] as const;
const APPROVAL_STATES = ["found", "earlier", "uncertain", "beyond", "unread", "none"] as const;

/** An approval a migration spent, as the cache kept it; undefined for anything else. */
function keptApproval(value: unknown): MigrationEvm["approval"] | undefined {
  if (value === null) return null;

  const hash = prop(value, "hash");
  const block = prop(value, "block");
  const at = prop(value, "at");
  const gasWei = prop(value, "gasWei");

  return typeof hash === "string" && typeof block === "number" && nullableNumber(at) && nullableBigInt(gasWei) ? { at, block, gasWei, hash } : undefined;
}

/** A migration's side on its chain, as the cache kept it; null for anything else. */
function keptMigration(value: unknown): MigrationEvm | null {
  if (!isObject(value)) return null;

  const [hash, route, state, from, block, at, lux, gasWei, approvalState, totalWei, coin, error] = ["hash", "route", "state", "from", "block", "at", "lux", "gasWei", "approvalState", "totalWei", "coin", "error"].map((key) => prop(value, key));
  const approval = keptApproval(prop(value, "approval"));

  if (typeof hash !== "string" || typeof route !== "string" || !oneOf(MIGRATION_STATES, state) || !nullableText(from) || !nullableNumber(block) || !nullableNumber(at)) return null;
  if (!nullableBigInt(lux) || !nullableBigInt(gasWei) || approval === undefined || !oneOf(APPROVAL_STATES, approvalState) || !nullableBigInt(totalWei) || typeof coin !== "string") return null;
  if (error !== undefined && typeof error !== "string") return null;

  return { approval, approvalState, at, block, coin, from, gasWei, hash, lux, route, state, totalWei, ...(error === undefined ? {} : { error }) };
}

/** What an approval's transaction paid, as the cache kept it; null for anything else. */
function keptPaid(value: unknown): Paid | null {
  const at = prop(value, "at");
  const block = prop(value, "block");
  const from = prop(value, "from");
  const gasWei = prop(value, "gasWei");

  return isObject(value) && nullableNumber(at) && typeof block === "number" && typeof from === "string" && nullableBigInt(gasWei) ? { at, block, from, gasWei } : null;
}

type Paid = { at: number | null; block: number; gasWei: bigint | null; from: string };

type Page = { from: number; logs: readonly unknown[] };

/**
 * Search backwards, shrinking a refused range without spending a window.
 * A pruned range stops the search and preserves the partial result.
 */
async function* approvalPages(
  read: Reader,
  url: string,
  { token, owner, contract, head, windows: allowed }: { token: string; owner: string; contract: string; head: number; windows: number }
): AsyncGenerator<Page | null> {
  const topics = [[APPROVAL_TOPIC, TRANSFER_TOPIC], topicOf(owner), topicOf(contract)];
  let width = APPROVAL_WINDOW;
  let windows = allowed;

  for (let to = head; to >= 0 && windows > 0; ) {
    const from = Math.max(0, to - width + 1);
    let answer: unknown;

    try {
      answer = await read.rpc(url, "eth_getLogs", [{ address: token, fromBlock: hex(from), toBlock: hex(to), topics }]);
    } catch (error) {
      if (LOGS_GONE.test(messageOf(error))) {
        yield null;
        return;
      }
      if (!RANGE_REFUSED.test(messageOf(error)) || width <= MIN_WINDOW) throw error;
      width = Math.max(MIN_WINDOW, Math.floor(width / 2));
      continue;
    }
    yield { from, logs: listOf(answer) };
    to = from - 1;
    width = Math.min(MAX_WINDOW, width * 2);
    windows--;
  }
}

type Spent = { state: MigrationEvm["approvalState"]; hash?: string };

/**
 * The approval a migration spent, among its owner's approvals of its route's
 * contract on its token, read back from the migration's block a window at a
 * time: the latest before it, that isn't itself a migration's (the token
 * writes an `Approval` as a migration spends from one). Where another of the
 * owner's migrations came between, that one spent it first, and its fee is
 * that one's: a transfer to the contract between them spent from it only where
 * the token wrote an `Approval` in its transaction too, as it does as the
 * contract draws on one; the owner's own transfer to the contract writes none
 * and draws on none. Where the token writes none as it's spent (`announces`,
 * as the migration's own receipt says), a transfer between can't be told
 * apart: "uncertain".
 */
async function approvalSpent(
  read: Reader,
  rpcUrl: string,
  { announces, block, contract, hash, migrationLogs, owner, token }: { token: string; contract: string; owner: string; hash: string; block: number; migrationLogs: unknown[]; announces: boolean }
): Promise<Spent> {
  const own = migrationLogs.filter((log) => txOf(log) === hash);
  const at = own.map(placeOf).reduce<Place>((first, place) => (before(place, first) ? place : first), [block, Number.MAX_SAFE_INTEGER]);
  const logs: unknown[] = [];

  for await (const page of approvalPages(read, rpcUrl, { contract, head: block, owner, token, windows: APPROVAL_WINDOWS })) {
    // An RPC silently missing the migration's own logs cannot prove an approval.
    if (!page || (!logs.length && own.length && !page.logs.some((log) => txOf(log) === hash))) return { state: "unread" };
    logs.push(...page.logs);

    const spends = new Set(logs.filter((log) => topicAt(log, 0) === TRANSFER_TOPIC).map(txOf));
    const approvals = logs.filter((log) => topicAt(log, 0) === APPROVAL_TOPIC && !spends.has(txOf(log)) && before(placeOf(log), at));
    const approval = approvals.reduce<unknown>((last, log) => (!last || before(placeOf(last), placeOf(log)) ? log : last), null);

    if (approval) {
      const since = placeOf(approval);
      const between = logs.filter((log) => topicAt(log, 0) === TRANSFER_TOPIC && txOf(log) !== hash && before(since, placeOf(log)) && before(placeOf(log), at));
      const approving = new Set(logs.filter((log) => topicAt(log, 0) === APPROVAL_TOPIC).map(txOf));
      const state = between.some((log) => approving.has(txOf(log))) ? "earlier" : between.length && !announces ? "uncertain" : "found";

      return { hash: txOf(approval), state };
    }
  }

  return { state: "beyond" };
}

/**
 * When a block was made, in milliseconds: from a log of it, else from the
 * block. Null where neither says.
 */
async function timeOf(read: Reader, rpcUrl: string, receipt: unknown): Promise<number | null> {
  const stamped = listOf(prop(receipt, "logs"))
    .map((log) => bigOf(prop(log, "blockTimestamp")))
    .find((stamp) => stamp !== null);
  const stamp = stamped ?? bigOf(prop(await read.rpc(rpcUrl, "eth_getBlockByNumber", [prop(receipt, "blockNumber"), false]), "timestamp"));

  return stamp === null || stamp === undefined ? null : Number(stamp) * 1000;
}

/** Whether a log is the token's, of `topic`, from `owner` to `contract`. */
const tokenLog = (log: unknown, { contract, owner, token, topic }: { token: string; topic: string; owner: string; contract: string }): boolean =>
  addressOf(prop(log, "address")) === token && topicAt(log, 0) === topic && topicAt(log, 1) === topicOf(owner) && topicAt(log, 2) === topicOf(contract);

/** A route's chain's coin, as its currency names it. */
const coinOf = (route: MigrationRoute): string => String(route.chain.currency?.symbol ?? "ETH");

/**
 * One migration's side on its chain, and whether it's final: in a block
 * under the head by `FINAL_BLOCKS`, with all of it read.
 */
async function readMigration(
  read: Reader,
  { approval: given, hash, head, route, rpcUrl }: { hash: string; route: MigrationRoute; approval: string; rpcUrl: string; head: () => Promise<number> }
): Promise<{ fact: MigrationEvm; final: boolean }> {
  const token = addressOf(route.chain.token);
  const contract = addressOf(route.contract);
  const base = { approval: null, approvalState: "none", at: null, block: null, coin: coinOf(route), from: null, gasWei: null, hash, lux: null, route: route.id, totalWei: null } as const;
  const receipt = await read.rpc(rpcUrl, "eth_getTransactionReceipt", [hash]);

  if (!receipt) return { fact: { ...base, state: "pending" }, final: false };
  if (addressOf(prop(receipt, "to")) !== contract || !token) return { fact: { ...base, state: "not-migration" }, final: false };

  const owner = addressOf(prop(receipt, "from"));
  const block = Number(bigOf(prop(receipt, "blockNumber")) ?? -1n);
  const gasWei = paidOf(receipt);
  const went = prop(receipt, "status") === "0x1";
  const all = listOf(prop(receipt, "logs"));
  const logs = all.filter((log) => tokenLog(log, { contract, owner, token, topic: TRANSFER_TOPIC }));
  const moved = logs.reduce<bigint>((sum, log) => sum + (bigOf(prop(log, "data")) ?? 0n), 0n);
  // The token says what a migration draws on an approval: an Approval in its receipt, of what's left.
  const announces = all.some((log) => tokenLog(log, { contract, owner, token, topic: APPROVAL_TOPIC }));
  const at = await timeOf(read, rpcUrl, receipt);
  const fact: MigrationEvm = { ...base, at, block, from: owner, gasWei, lux: went ? moved / WEI_PER_LUX : null, state: went ? "mined" : "failed", totalWei: gasWei };

  // A migration that failed spent no approval: the one that spends it counts it.
  if (!went || !owner) return { fact, final: at !== null && gasWei !== null && (await head()) - block >= FINAL_BLOCKS };

  let spent = await approvalSpent(read, rpcUrl, { announces, block, contract, hash, migrationLogs: logs, owner, token });

  // An approval the app names, where the logs can't say which this migration
  // spent: it's this one's only where the owner sent nothing between them, by
  // its nonce right before the migration's, so no other approval or spend came between.
  if (given && (spent.state === "unread" || spent.state === "beyond")) {
    const [kept, approvalTx, migrationTx] = await Promise.all([
      read.rpc(rpcUrl, "eth_getTransactionReceipt", [given]),
      read.rpc(rpcUrl, "eth_getTransactionByHash", [given]),
      read.rpc(rpcUrl, "eth_getTransactionByHash", [hash]),
    ]);
    const approves = listOf(prop(kept, "logs")).some((log) => tokenLog(log, { contract, owner, token, topic: APPROVAL_TOPIC }));
    const [sentBefore, after] = [bigOf(prop(approvalTx, "nonce")), bigOf(prop(migrationTx, "nonce"))];
    const next = sentBefore !== null && after !== null && sentBefore + 1n === after;

    if (approves && next && addressOf(prop(kept, "from")) === owner && addressOf(prop(approvalTx, "from")) === owner && Number(bigOf(prop(kept, "blockNumber")) ?? Infinity) <= block) {
      spent = { hash: given, state: "found" };
    }
  }

  if (spent.hash && (spent.state === "found" || spent.state === "earlier" || spent.state === "uncertain")) {
    const approvalReceipt = await read.rpc(rpcUrl, "eth_getTransactionReceipt", [spent.hash]);
    const approvalWei = paidOf(approvalReceipt);

    fact.approval = { at: approvalReceipt ? await timeOf(read, rpcUrl, approvalReceipt) : null, block: Number(bigOf(prop(approvalReceipt, "blockNumber")) ?? -1n), gasWei: approvalWei, hash: spent.hash };
    if (spent.state === "found" && approvalWei !== null && gasWei !== null) fact.totalWei = gasWei + approvalWei;
  }

  fact.approvalState = spent.state;

  // Kept for good once it's final and all of it was read: its own time and gas, and the approval's receipt.
  const whole = at !== null && gasWei !== null && spent.state !== "unread" && (!fact.approval || (fact.approval.gasWei !== null && fact.approval.at !== null));

  return { fact, final: whole && (await head()) - block >= FINAL_BLOCKS };
}

/**
 * Each migration's side on its own chain, by its hash: its receipt, the
 * approval it spent and that approval's receipt, from its route's RPC (the
 * network's, or `rpcUrl`). The approval is the owner's latest of the route's
 * contract on its token before the migration, wherever and whenever it was
 * signed, read back from the migration's block a window of blocks at a time.
 * `approval` is one the app has the hash of: where the logs can't say (too far
 * back, or no longer given), it counts as this migration's only when the
 * owner sent it right before the migration, by their nonce, so no other
 * approval or migration came between.
 * `route` is the migration's route ID, which a network of one migration route
 * needn't give. A few requests each: what's final is kept in `cache` (a `Map`
 * of text does) and not read again.
 */
export async function migrationFacts({
  cache,
  fetch: fetchFn,
  migrations,
  network,
  rpcUrl,
  timeoutMs = TIMEOUT_MS,
}: {
  network: BridgeNetwork;
  migrations: Iterable<{ hash: string; route?: string | null | undefined; approval?: string | null | undefined }>;
  fetch?: FetchLike | undefined;
  rpcUrl?: string | undefined;
  cache?: FactCache | undefined;
  timeoutMs?: number | undefined;
}): Promise<Map<string, MigrationEvm>> {
  const net = networkOf(network);
  const own = routesOf(net).filter(isMigration);
  const read = reader(fetchFn, timeoutMs);
  const heads = new Map<string, Promise<number>>();
  const out = new Map<string, MigrationEvm>();

  await Promise.all(
    [...(migrations ?? [])].map(async ({ approval, hash: given, route: routeId }) => {
      const hash = String(given ?? "").trim().toLowerCase();
      const route = routeId ? own.find((each) => each.id === routeId) : own.length === 1 ? own[0] : undefined;
      const approvalHash = EVM_HASH.test(String(approval ?? "").trim().toLowerCase()) ? String(approval).trim().toLowerCase() : "";

      if (!EVM_HASH.test(hash) || !route || out.has(hash)) return;

      const key = `migration-evm:${net.chainId}:${route.id}:${hash}:${approvalHash}`;
      const kept = keptMigration(readKept(cache?.get(key)));

      if (kept) {
        out.set(hash, kept);
        return;
      }

      const url = urlOf(rpcUrl, route.chain.rpcUrl, `${route.id}'s RPC`);
      const head = (): Promise<number> => {
        let known = heads.get(url);

        if (!known) {
          known = read.rpc(url, "eth_blockNumber", []).then((value) => Number(bigOf(value) ?? 0n));
          heads.set(url, known);
        }

        return known;
      };

      try {
        const { fact, final } = await readMigration(read, { approval: approvalHash, hash, head, route, rpcUrl: url });

        out.set(hash, fact);
        if (final) cache?.set(key, keptOf(fact));
      } catch (error) {
        out.set(hash, { approval: null, approvalState: "none", at: null, block: null, coin: coinOf(route), error: messageOf(error), from: null, gasWei: null, hash, lux: null, route: route.id, state: "error", totalWei: null });
      }
    })
  );

  return out;
}

/**
 * An owner's Approval and Transfer logs between it and a migration contract
 * on its token, read back from the head a window at a time: what was read,
 * from which block, and why not further.
 */
async function ownerLogs(
  read: Reader,
  rpcUrl: string,
  { contract, head, owner, token }: { token: string; contract: string; owner: string; head: number }
): Promise<{ logs: unknown[]; from: number; state: ApprovalsRead["state"] }> {
  const logs: unknown[] = [];
  let from = head + 1;

  for await (const page of approvalPages(read, rpcUrl, { contract, head, owner, token, windows: OWNER_WINDOWS })) {
    if (!page) return { from, logs, state: "unread" };
    logs.push(...page.logs);
    from = page.from;
  }

  return from <= 0 ? { from: 0, logs, state: "read" } : { from, logs, state: "beyond" };
}

/**
 * The approvals and revokes the `owners` (the EVM addresses the app knows as
 * the person's own) sent for each migration route's contract on its token,
 * oldest first by time, across the routes' chains (one whose time can't be
 * read after the rest), with what each paid in gas there: found among the token's
 * Approval logs between them, read back from the head, 5,000 blocks first and
 * twice as many each window after, 8 windows at most, an Approval in a
 * migration's transaction aside. One another address sent for an owner, as a
 * permit, paid nothing of theirs and isn't there. A few requests each: what's
 * final is kept in `cache` (a `Map` of text does) and not read again.
 * `accountingCsv` of `/export` books each that no migration's lines have
 * (`approvals`), so an unused approval and a revoke cost what they did too.
 */
export async function migrationApprovals({
  cache,
  fetch: fetchFn,
  network,
  owners,
  rpcUrl,
  timeoutMs = TIMEOUT_MS,
}: {
  network: BridgeNetwork;
  owners: Iterable<string>;
  fetch?: FetchLike | undefined;
  rpcUrl?: string | undefined;
  cache?: FactCache | undefined;
  timeoutMs?: number | undefined;
}): Promise<{ approvals: MigrationApproval[]; reads: ApprovalsRead[] }> {
  const net = networkOf(network);
  const read = reader(fetchFn, timeoutMs);
  const addresses = [...new Set([...(owners ?? [])].map(addressOf).filter(Boolean))];
  const approvals: MigrationApproval[] = [];
  const reads: ApprovalsRead[] = [];

  for (const route of routesOf(net).filter(isMigration)) {
    const { chain } = route;
    const token = addressOf(chain.token);
    const contract = addressOf(route.contract);

    if (!token || !contract || !addresses.length) continue;

    const url = urlOf(rpcUrl, chain.rpcUrl, `${route.id}'s RPC`);
    const coin = coinOf(route);

    await Promise.all(
      addresses.map(async (owner) => {
        try {
          const head = Number(bigOf(await read.rpc(url, "eth_blockNumber", [])) ?? -1n);
          const { from, logs, state } = await ownerLogs(read, url, { contract, head, owner, token });
          const ordered = logs.sort((a, b) => (before(placeOf(a), placeOf(b)) ? -1 : 1));
          const sent = ordered.filter((log) => topicAt(log, 0) === TRANSFER_TOPIC);
          const transfers = new Set(sent.map(txOf));
          // An Approval in a transaction of its own is the owner's approve; one beside a Transfer to the contract is the token's, as a migration draws on it.
          const own = ordered.filter((log) => topicAt(log, 0) === APPROVAL_TOPIC && !transfers.has(txOf(log)));
          const announced = new Set(ordered.filter((log) => topicAt(log, 0) === APPROVAL_TOPIC && transfers.has(txOf(log))).map(txOf));
          // Whether each Transfer to the contract was a migration drawing on an approval: as the token's Approval beside it says, or,
          // where the token writes none, as its transaction does, sent to the contract or with an event of the contract's own.
          // The owner's own transfer to the contract is neither. Null where the transaction can't be read.
          const drawn = new Map<string, boolean | null>();

          for (const tx of transfers) {
            const key = `approval-draw:${net.chainId}:${route.id}:${tx}`;
            const kept = cache?.get(key);

            if (announced.has(tx) || kept === "1" || kept === "0") {
              drawn.set(tx, announced.has(tx) || kept === "1");
              continue;
            }

            // A lookup the RPC refuses, or doesn't answer in time, says nothing of it: only what it came after is unsure.
            const receipt = await read.rpc(url, "eth_getTransactionReceipt", [tx]).catch(() => null);
            const made = receipt ? addressOf(prop(receipt, "to")) === contract || listOf(prop(receipt, "logs")).some((each) => addressOf(prop(each, "address")) === contract) : null;

            drawn.set(tx, made);
            if (made !== null && head - Number(bigOf(prop(receipt, "blockNumber")) ?? BigInt(head)) >= FINAL_BLOCKS) cache?.set(key, made ? "1" : "0");
          }

          reads.push({ from, owner, route: route.id, state, to: head });

          // The owner's migrations, as their draws on the contract say: what each approval and revoke goes with.
          const draws = sent.filter((each) => drawn.get(txOf(each)) === true);
          const drawAfter = (log: unknown): unknown => draws.find((each) => before(placeOf(log), placeOf(each)));
          const drawBefore = (log: unknown): unknown => draws.filter((each) => before(placeOf(each), placeOf(log))).at(-1);
          const hashOf = (draw: unknown): string | null => (draw ? txOf(draw) : null);
          /** The migration the owner's last approval or revoke went with. */
          let previous: string | null | undefined;

          for (const [i, log] of own.entries()) {
            const hash = txOf(log);
            const key = `approval-evm:${net.chainId}:${route.id}:${hash}`;
            let paid = keptPaid(readKept(cache?.get(key)));

            if (!paid) {
              const receipt = await read.rpc(url, "eth_getTransactionReceipt", [hash]);

              paid = receipt ? { at: await timeOf(read, url, receipt), block: Number(bigOf(prop(receipt, "blockNumber")) ?? -1n), from: addressOf(prop(receipt, "from")), gasWei: paidOf(receipt) } : null;
              // Kept once final, and all of it read.
              if (paid && paid.at !== null && paid.gasWei !== null && head - paid.block >= FINAL_BLOCKS) cache?.set(key, keptOf(paid));
            }

            // Another's transaction that set it, as a permit sent for the owner: its gas is that one's.
            if (!paid || paid.from !== owner) continue;

            const allowance = bigOf(prop(log, "data")) ?? 0n;
            const next = own[i + 1];
            // What was drawn between it and the owner's next approval or revoke.
            const drawnOn = sent.filter((each) => before(placeOf(log), placeOf(each)) && (!next || before(placeOf(each), placeOf(next))));
            const between = drawnOn.map((each) => drawn.get(txOf(each)));
            const spent = between.includes(true);
            // The one that drew on it; a revoke, what the approval it took away went with; another, the next, else the last.
            const migration =
              allowance === 0n
                ? previous !== undefined
                  ? previous
                  : hashOf(drawBefore(log) ?? drawAfter(log))
                : spent
                  ? hashOf(drawnOn.find((each) => drawn.get(txOf(each)) === true))
                  : hashOf(drawAfter(log) ?? drawBefore(log));

            previous = migration;

            approvals.push({
              allowance,
              at: paid.at,
              block: paid.block,
              chain: String(chain.name ?? route.id),
              coin,
              contract,
              decimals: Number(chain.currency?.decimals ?? 18),
              gasWei: paid.gasWei,
              hash,
              migration,
              owner,
              route: route.id,
              state: allowance === 0n ? "revoke" : spent ? "spent" : between.includes(null) ? "uncertain" : next ? "unused" : "open",
            });
          }
        } catch (error) {
          reads.push({ error: messageOf(error), from: null, owner, route: route.id, state: "error", to: null });
        }
      })
    );
  }

  // Oldest first by time, as the routes' chains count blocks apart; one whose time isn't known after them, by its own chain's blocks.
  const byTime = (a: MigrationApproval, b: MigrationApproval): number =>
    (a.at === null || b.at === null ? Number(a.at === null) - Number(b.at === null) : a.at - b.at) || (a.route < b.route ? -1 : a.route > b.route ? 1 : 0) || a.block - b.block || (a.hash < b.hash ? -1 : 1);

  return { approvals: approvals.sort(byTime), reads: reads.sort((a, b) => (a.route + a.owner < b.route + b.owner ? -1 : 1)) };
}
