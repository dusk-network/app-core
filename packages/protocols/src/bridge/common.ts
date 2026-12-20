/**
 * What `/bridge` and `/bridge-explorer` share: values read from the chains
 * and the app, requests with the app's fetch, the network a read takes, and
 * the matching of credits to transfers. Not an entry point.
 *
 * @module
 */

import { networkFor, type Network, type Route, type RouteChain } from "@dusk-network/networks";
import { isAccount, isEvmAddress, luxOf, msOf } from "@dusk-network/primitives";

import { isObject, prop } from "../internal/util.ts";
import type { Arrival, BridgeNetwork, Deposit, FetchLike, Scan } from "./types.ts";

export { luxOf, msOf };
export { WEI_PER_LUX, messageOf } from "@dusk-network/primitives";

/**
 * A transfer as the matching sees it: when it was sent, the block on the
 * other chain its credit can't be before, and whether it is one of the
 * app's own (`given`) or one read from the chain.
 */
export type Queued = { hash: string; at: number; notBefore: bigint | null; given: boolean; scan: Scan | null };

/**
 * A credit on the other chain: its transaction, its block and time, its
 * amount in wei, whether it went through, and the address it came from as
 * its log names it (lower case; null where it isn't named). Found by an RPC
 * search, the passes over its blocks again done before it was (`pass`).
 */
export type Credit = { hash: string; block: bigint | null; at: number; wei: bigint; success: boolean; from: string | null; pass?: number };

/** What a group's matching gave each transfer. */
export type Verdict = "arrived" | "waiting" | "unsure" | "late";

/** An address as an indexed log topic: 32 bytes, lower case. */
export const topicOf = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;

export const hex = (n: bigint | number): string => `0x${n.toString(16)}`;

/** Tolerance window (in ms) before a bridge credit is matched to a prior send. */
export const CREDIT_WINDOW_MS = 120_000;
/** Default upper-bound wait window (7 days in ms) before an unmatched bridge transfer is marked expired. */
export const WAIT_MS: number = 7 * 24 * 60 * 60_000;
/** Maximum number of explorer result pages scanned per bridge arrival lookup. */
export const EXPLORER_PAGES = 5;

/** ERC-20 `Transfer(address,address,uint256)` event topic0 hash. */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** OP Stack `ETHBridgeFinalized(address,address,uint256,bytes)` event topic0 hash. */
export const ETH_BRIDGE_FINALIZED_TOPIC = "0x31b2166ff604fc5672ea5df08a78081d2bc6d746cadce880747f3643d819e83d";
// What an RPC says when it won't search that many blocks at once.
export const RANGE_REFUSED: RegExp = /limit|range|too many|exceed/i;
/** The RPC no longer serves logs this far back. */
export const LOGS_GONE: RegExp = /pruned|archive requests/i;

export const TIMEOUT_MS = 8_000;
export const EVM_HASH: RegExp = /^0x[0-9a-f]{64}$/;
export const EVM_ADDRESS: RegExp = /^0x[0-9a-fA-F]{40}$/;
/** Whether a value is 0x and 40 hex digits, in any case: an address as a recorded value or a memo writes it. */
export const isEvmText = (value: unknown): value is `0x${string}` => typeof value === "string" && EVM_ADDRESS.test(value);
export const HEX_32: RegExp = /^[0-9a-f]{64}$/;
// As a network file's schema has them: http(s), without a trailing slash,
// and a contract ID's 64 lower-case hex digits.
const URL_TEXT = /^https?:\/\/[^\s]*[^/\s]$/;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** A block number or a time as JSON-RPC writes it (hex), or as decimal: null for anything else. */
export function quantityOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;

  const text = String(value ?? "").trim();

  return /^0x[0-9a-fA-F]+$/.test(text) || /^\d+$/.test(text) ? BigInt(text) : null;
}

/** A Dusk transaction's hash, lower case, without 0x; "" for anything else. */
export const duskHashOf = (value: unknown): string => {
  const hash = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^0x/, "");

  return HEX_32.test(hash) ? hash : "";
};

/** An EVM transaction's hash, lower case; "" for anything else. */
export const evmHashOf = (value: unknown): string => {
  const hash = String(value ?? "")
    .trim()
    .toLowerCase();

  return EVM_HASH.test(hash) ? hash : "";
};

/** Recorded RPC values and service memos are paid regardless of checksum. */
export const addressOf = (value: unknown): string => (typeof value === "string" && EVM_ADDRESS.test(value) ? value.toLowerCase() : "");

/** A height, or null. */
export const heightOf = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

export function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();

  for (const item of items) {
    const key = keyOf(item);

    const group = out.get(key);
    if (group) group.push(item);
    else out.set(key, [item]);
  }

  return out;
}

type Timed = { at: number; hash: string; block?: bigint | null };

/** Oldest first, then by hash, so the order is the same everywhere. */
export const byTime = (a: Timed, b: Timed): number =>
  a.at - b.at ||
  (a.block !== undefined && b.block !== undefined && a.block !== null && b.block !== null && a.block !== b.block ? (a.block < b.block ? -1 : 1) : 0) ||
  (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);

/** The first of a list known not to be empty. */
export function firstOf<T>(list: readonly T[]): T {
  const [first] = list;

  if (first === undefined) throw new RangeError("An empty list has no first");

  return first;
}

/** The last of a list known not to be empty. */
export function lastOf<T>(list: readonly T[]): T {
  const last = list.at(-1);

  if (last === undefined) throw new RangeError("An empty list has no last");

  return last;
}

// ---------------------------------------------------------------------------
// The network
// ---------------------------------------------------------------------------

/** DuskEVM as a read takes it: a network file's, or one an app built from its settings. */
export type BridgeEvm = Readonly<{
  chainId?: number | undefined;
  name?: string | undefined;
  currency?: RouteChain["currency"] | undefined;
  explorerUrl?: string | undefined;
  rpcUrl?: string | undefined;
  blockscoutApiUrl?: string | undefined;
  predeploys: Readonly<{ l2StandardBridge: string }>;
  contracts?: Readonly<Record<string, Readonly<{ contractId: string; evmAddress?: string | undefined }>>> | undefined;
}>;

/**
 * A network as a read takes it: a network file, or one an app built from its
 * settings, with what it doesn't say as none.
 */
export type BridgeNet = Readonly<{
  chainId: number;
  name?: string | undefined;
  duskEvm: BridgeEvm | null;
  routes: Network["routes"];
  contracts?: Readonly<{ transfer?: string | undefined }> | undefined;
  urls?: Readonly<{ node?: string | undefined }> | undefined;
}>;

/** What a network an app built from its settings doesn't say, it has none of. */
const NO_ROUTES: Network["routes"] = Object.freeze({
  chains: Object.freeze({}),
  duskEvm: Object.freeze([]),
  migrations: Object.freeze([]),
  retired: Object.freeze([]),
  services: Object.freeze([]),
});

function check(ok: boolean, message: string): void {
  if (!ok) throw new TypeError(message);
}

const textField = (value: unknown, key: string): string | undefined => {
  const field = prop(value, key);

  return typeof field === "string" ? field : undefined;
};

const urlField = (evm: object, key: string): string | undefined => {
  const url = prop(evm, key);

  check(url === undefined || (typeof url === "string" && URL_TEXT.test(url)), `A network's duskEvm.${key} is an http(s) URL, without a trailing slash`);

  return textField(evm, key);
};

/** DuskEVM's contracts on Dusk, as given, checked. */
function contractsIn(given: unknown): BridgeEvm["contracts"] {
  if (given === undefined) return undefined;

  const contracts: Record<string, { contractId: string; evmAddress?: string }> = {};
  const ok =
    isObject(given) &&
    Object.entries(given).every(([name, each]) => {
      const contractId = prop(each, "contractId");
      const evmAddress = prop(each, "evmAddress");

      if (typeof contractId !== "string" || !HEX_32.test(contractId)) return false;

      contracts[name] = typeof evmAddress === "string" ? { contractId, evmAddress } : { contractId };

      return true;
    });

  check(ok, "A network's DuskEVM contracts (duskEvm.contracts) each have a contractId: 64 lower-case hex digits");

  return contracts;
}

function currencyOf(value: unknown): RouteChain["currency"] | undefined {
  const name = prop(value, "name");
  const symbol = prop(value, "symbol");
  const decimals = prop(value, "decimals");

  return typeof name === "string" && typeof symbol === "string" && typeof decimals === "number" ? { decimals, name, symbol } : undefined;
}

/** DuskEVM as given, checked; null for none. */
function evmIn(evm: unknown): BridgeEvm | null {
  if (evm === undefined || evm === null) return null;
  if (!isObject(evm)) throw new TypeError("A network's duskEvm is an object, or null");

  const bridge = prop(prop(evm, "predeploys"), "l2StandardBridge");

  if (!isEvmAddress(bridge)) throw new TypeError("A network's DuskEVM bridge (duskEvm.predeploys.l2StandardBridge) is 0x and 40 hex digits");

  const rpcUrl = urlField(evm, "rpcUrl");
  const blockscoutApiUrl = urlField(evm, "blockscoutApiUrl");
  const chainId = prop(evm, "chainId");

  return {
    blockscoutApiUrl,
    chainId: typeof chainId === "number" ? chainId : undefined,
    contracts: contractsIn(prop(evm, "contracts")),
    currency: currencyOf(prop(evm, "currency")),
    explorerUrl: textField(evm, "explorerUrl"),
    name: textField(evm, "name"),
    predeploys: { l2StandardBridge: bridge },
    rpcUrl,
  };
}

/**
 * The network a read takes: a network file, by its chain ID or as it is, or
 * one an app built from its own settings, for a chain there's no file for.
 * An object's fields that the reads take are checked as a network file's
 * are: its chain ID, and DuskEVM's bridge address, RPC and explorer API
 * (http(s), without a trailing slash) and its contracts' IDs on Dusk; what
 * it doesn't say, as routes to other chains, it has none of. A TypeError
 * for anything else.
 */
export function networkOf(network: BridgeNetwork | null | undefined): BridgeNet {
  if (!network || typeof network !== "object") {
    const net = networkFor(network ?? Number.NaN);

    if (!net) throw new TypeError("Not one of the networks");

    return net;
  }

  const { chainId, routes } = network;

  check(Number.isSafeInteger(chainId) && chainId >= 0, "A network's chainId is a whole number");
  check(routes === undefined || (routes !== null && typeof routes === "object"), "A network's routes are as a network file has them");

  const duskEvm = evmIn(network.duskEvm);
  const transfer = textField(prop(network, "contracts"), "transfer");
  const node = textField(prop(network, "urls"), "node");

  return {
    chainId,
    contracts: transfer === undefined ? undefined : { transfer },
    duskEvm,
    name: textField(network, "name"),
    routes: routes ?? NO_ROUTES,
    urls: node === undefined ? undefined : { node },
  };
}

const routeCache = new WeakMap<object, ReadonlyArray<Route>>();

/** DuskEVM as the chain a route reaches, where the network says all of it. */
function evmChainOf(evm: BridgeEvm | null): RouteChain | null {
  if (!evm) return null;

  const { chainId, currency, explorerUrl, name, rpcUrl } = evm;

  return chainId !== undefined && currency && explorerUrl !== undefined && name !== undefined && rpcUrl !== undefined
    ? { chainId, currency, explorerUrl, id: "dusk-evm", name, rpcUrl }
    : null;
}

/**
 * The network's routes, running or not, as `@dusk-network/networks`'
 * `routes` gives a network file's: one that isn't `running` stays listed, so
 * transfers already sent on it can be followed.
 */
export function routesOf(net: BridgeNet): ReadonlyArray<Route> {
  const known = routeCache.get(net);

  if (known) return known;

  const { chains, duskEvm, migrations, services } = net.routes;
  const chainOf = (id: string): RouteChain => {
    const chain = Object.hasOwn(chains, id) ? chains[id] : undefined;

    if (!chain) throw new Error(`${String(net.name)}: no chain ${id}`);

    return Object.freeze({ id, ...chain });
  };
  const duskEvmChain = evmChainOf(net.duskEvm);
  const list: Route[] = [
    ...(migrations ?? []).map(
      (route): Route => ({
        chain: chainOf(route.chain),
        contract: route.contract,
        from: route.chain,
        id: route.id,
        kind: "migration",
        payoutAccount: route.payoutAccount,
        running: route.running,
        to: "dusk",
        typicalSeconds: route.typicalSeconds,
      })
    ),
    ...(services ?? []).map(
      (route): Route => ({
        account: route.account,
        chain: chainOf(route.chain),
        feeLux: BigInt(route.feeLux),
        from: "dusk",
        id: route.id,
        kind: "service",
        payoutAddress: route.payoutAddress ?? null,
        running: route.running,
        to: route.chain,
        typicalSeconds: route.typicalSeconds,
      })
    ),
    ...(duskEvmChain
      ? (duskEvm ?? []).map(
          (route): Route => ({
            chain: duskEvmChain,
            from: route.direction === "deposit" ? "dusk" : "dusk-evm",
            id: route.id,
            kind: route.direction === "deposit" ? "duskevm-deposit" : "duskevm-withdrawal",
            running: route.running,
            to: route.direction === "deposit" ? "dusk-evm" : "dusk",
            typicalSeconds: route.typicalSeconds,
          })
        )
      : []),
  ];
  const frozen = Object.freeze(list.map((route) => Object.freeze(route)));

  routeCache.set(net, frozen);

  return frozen;
}

/** A route of a network's service routes. */
export type ServiceRoute = Extract<Route, { kind: "service" }>;

/** A route of a network's migration routes. */
export type MigrationRoute = Extract<Route, { kind: "migration" }>;

export const isService = (route: Route | undefined): route is ServiceRoute => route?.kind === "service";

export const isMigration = (route: Route | undefined): route is MigrationRoute => route?.kind === "migration";

/** The network's DuskEVM bridge and Portal on Dusk, from its DuskEVM's contracts; null where it doesn't name both. */
export function bridgeContractsOf(net: BridgeNet): { bridge: string; portal: string } | null {
  const contracts = net.duskEvm?.contracts ?? {};
  const id = (name: string): string | null => (Object.hasOwn(contracts, name) ? (contracts[name]?.contractId ?? null) : null);
  const bridge = id("l1_standard_bridge");
  const portal = id("optimism_portal");

  return bridge && portal ? { bridge, portal } : null;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

type Init = { method: "GET" | "POST"; headers: Record<string, string>; body?: string | ArrayBuffer };
type Answer = Awaited<ReturnType<FetchLike>>;

/** A chain's head, its time, and its pace, in blocks a second. */
export type Pace = { head: bigint; seconds: number; pace: number };

/** The app's fetch, each request within `timeoutMs`, counted. */
export type Reader = Readonly<{
  counter: { requests: number };
  /** What a call reads once for all its searches, by what and where: a chain's block times, head and pace. */
  once: Readonly<{ times: Map<string, Promise<number>>; heads: Map<string, Promise<bigint>>; paces: Map<string, Promise<Pace>> }>;
  getJson(url: string): Promise<unknown>;
  /** A POST's answer as text, as it was written: amounts in it past 2^53 stay exact. */
  postText(url: string): Promise<string>;
  /** A POST of bytes, and its answer's bytes: a contract's reply. */
  postBytes(url: string, body: ArrayBuffer): Promise<Uint8Array>;
  /** One JSON-RPC call; its error's message, with its code, when it refuses. */
  rpc(url: string, method: string, params: unknown[]): Promise<unknown>;
}>;

export function reader(fetchFn: FetchLike | undefined, timeoutMs: number): Reader {
  const counter = { requests: 0 };

  /** One request, within `timeoutMs` for its answer too, counted. */
  async function asked<T>(url: string, init: Init, read: (response: Answer, host: string) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const host = hostOf(url);

    counter.requests += 1;

    try {
      const send: FetchLike = fetchFn ?? globalThis.fetch;

      return await read(await send(url, { ...init, signal: controller.signal }), host);
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`${host} didn't answer within ${Math.round(timeoutMs / 100) / 10} s`);

      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const exchange = (url: string, init: Init): Promise<{ ok: boolean; status: number; body: unknown; host: string }> =>
    asked(url, init, async (response, host) => {
      const text = await response.text();
      let body: unknown;

      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(response.ok ? `${host} didn't answer with JSON` : `${host} answers with HTTP ${response.status}`);
      }

      return { body, host, ok: response.ok, status: response.status };
    });

  return {
    counter,
    once: { heads: new Map(), paces: new Map(), times: new Map() },

    async getJson(url) {
      const answer = await exchange(url, { headers: { accept: "application/json" }, method: "GET" });

      if (!answer.ok) throw new Error(`${answer.host} answers with HTTP ${answer.status}`);

      return answer.body;
    },

    postText: (url) =>
      asked(url, { headers: {}, method: "POST" }, async (response, host) => {
        if (!response.ok) throw new Error(`${host} answers with HTTP ${response.status}`);

        return response.text();
      }),

    postBytes: (url, body) =>
      asked(url, { body, headers: { "content-type": "application/octet-stream" }, method: "POST" }, async (response, host) => {
        if (!response.ok) throw new Error(`${host} answers with HTTP ${response.status}`);

        const bytes = await response.arrayBuffer?.();

        if (bytes === undefined) throw new TypeError("response.arrayBuffer is not a function");

        return new Uint8Array(bytes);
      }),

    async rpc(url, method, params) {
      const answer = await exchange(url, {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const error = prop(answer.body, "error");

      if (error) throw Object.assign(new Error(String(prop(error, "message") ?? `${method} was refused`)), { code: prop(error, "code") });
      if (!answer.ok) throw new Error(`${answer.host} answers ${method} with HTTP ${answer.status}`);

      return prop(answer.body, "result");
    },
  };
}

/**
 * An answer of the app's fetch as a `Response`, for the archive's client: its
 * own status, and its text when it's read.
 */
class Relayed extends Response {
  readonly #answer: Answer;

  constructor(answer: Answer) {
    super(null);
    this.#answer = answer;
  }

  override get ok(): boolean {
    return this.#answer.ok;
  }

  override get status(): number {
    return this.#answer.status;
  }

  override text(): Promise<string> {
    return this.#answer.text();
  }

  override async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await this.#answer.arrayBuffer?.();

    if (bytes === undefined) throw new TypeError("response.arrayBuffer is not a function");

    return bytes;
  }
}

function headersOf(headers: HeadersInit | undefined): Record<string, string> {
  if (headers === undefined) return {};
  if (headers instanceof Headers || Array.isArray(headers)) return Object.fromEntries(headers);

  return { ...headers };
}

/** The app's fetch as the archive's client sends requests with it. */
export function asFetch(fetchFn: FetchLike | undefined): ((url: string, init: RequestInit) => Promise<Response>) | undefined {
  if (!fetchFn) return undefined;

  return async (url, init) => {
    const body = typeof init.body === "string" || init.body instanceof ArrayBuffer ? init.body : undefined;
    const answer = await fetchFn(url, {
      headers: headersOf(init.headers),
      method: init.method === "GET" ? "GET" : "POST",
      signal: init.signal ?? new AbortController().signal,
      ...(body === undefined ? {} : { body }),
    });

    return new Relayed(answer);
  };
}

// ---------------------------------------------------------------------------
// Matching: each credit pays one transfer, in the order they were sent
// ---------------------------------------------------------------------------

/**
 * Transfers whose windows touch, each window from `windowMs` before its
 * time to `windowMs` after: a credit in one could be another's.
 */
function clustersOf(queue: ReadonlyArray<Queued>, windowMs: number): Queued[][] {
  const out: Queued[][] = [];

  for (const item of queue) {
    const last = out.at(-1);
    const tail = last?.at(-1);

    if (last && tail && item.at - windowMs <= tail.at + windowMs) last.push(item);
    else out.push([item]);
  }

  return out;
}

/** Whether every window of the queue is still open: nothing in it can be told apart yet. */
export const allOpen = (queue: ReadonlyArray<Queued>, windowMs: number, now: number): boolean =>
  clustersOf(queue, windowMs).every((cluster) => now < lastOf(cluster).at + windowMs);

/** How a group's credits are matched: see `settle`. */
export type Rules = { guarded: boolean; now: number; slackMs: number; used: ReadonlySet<string>; windowMs: number; rivals?: ReadonlySet<string> | undefined };

/**
 * Whether a credit could pay a transfer, whether or not another one took it:
 * it went through, isn't one the app gave another of its transfers when
 * this one is the app's, comes from none of `rivals`, and is in the
 * transfer's time and at or after the block it can't be before.
 */
export function pays(item: Queued, credit: Credit, { guarded, rivals = new Set(), slackMs, used, windowMs }: Rules): boolean {
  const lo = item.at - (guarded ? windowMs : slackMs);
  const hi = guarded ? item.at + windowMs : Infinity;

  return (
    credit.success &&
    (!item.given || !used.has(credit.hash)) &&
    (credit.from === null || !rivals.has(credit.from)) &&
    credit.at >= lo &&
    credit.at <= hi &&
    (item.notBefore === null || credit.block === null || credit.block >= item.notBefore)
  );
}

/**
 * Each transfer of a queue of equal ones, oldest first, takes the first
 * credit that went through after it that no earlier one took: from
 * `slackMs` before it on, and at or after the block it can't be before.
 * None comes from an address of `rivals`: the senders of other transfers
 * the app gave, whose credits these could be. A credit the app gave another
 * of its transfers (`used`) is none of the app's own waiting ones; a
 * transfer read from the chain may have it, as the one it paid comes back
 * among them.
 *
 * Where the queue may not hold every transfer that could have made the
 * credits (`guarded`), a credit is a transfer's only within `windowMs`
 * either side of it, and once the windows that touch its own are over,
 * only when every payment of its amount in them (those that failed too) is
 * one of those transfers' credits, or one the app gave another. Otherwise
 * it could be another transfer's: unsure. A transfer whose windows closed
 * without a credit is late: one coming later can't be told apart.
 */
export function settle(queue: ReadonlyArray<Queued>, credits: ReadonlyArray<Credit>, rules: Rules): { assigned: Map<string, Credit>; verdicts: Map<string, Verdict> } {
  const { guarded, now, used, windowMs } = rules;
  const sorted = [...credits].sort(byTime);
  const assigned = new Map<string, Credit>();
  const taken = new Set<string>();
  const verdicts = new Map<string, Verdict>();

  for (const item of queue) {
    const credit = sorted.find((c) => !taken.has(c.hash) && pays(item, c, rules));

    if (credit) {
      assigned.set(item.hash, credit);
      taken.add(credit.hash);
    }
  }

  if (!guarded) {
    for (const item of queue) verdicts.set(item.hash, assigned.has(item.hash) ? "arrived" : "waiting");

    return { assigned, verdicts };
  }

  for (const cluster of clustersOf(queue, windowMs)) {
    const lo = firstOf(cluster).at - windowMs;
    const hi = lastOf(cluster).at + windowMs;
    const own = new Set(cluster.flatMap((item) => assigned.get(item.hash)?.hash ?? []));
    const stray = sorted.some((c) => c.at >= lo && c.at <= hi && !used.has(c.hash) && !own.has(c.hash));

    for (const item of cluster) {
      verdicts.set(item.hash, now < hi ? "waiting" : stray ? "unsure" : assigned.has(item.hash) ? "arrived" : "late");
    }
  }

  return { assigned, verdicts };
}

/**
 * A queue of equal transfers where the credits can't be told apart, with
 * the ones the app gave but no longer looks for (waited for too long) whose
 * windows touch theirs: those were sent first, and take their credits
 * first.
 */
export function withPast(given: ReadonlyArray<Queued>, past: ReadonlyArray<Queued>, windowMs: number): Queued[] {
  const polled = new Set(given.map((item) => item.hash));

  return clustersOf([...given, ...past].sort(byTime), windowMs)
    .filter((cluster) => cluster.some((item) => polled.has(item.hash)))
    .flat();
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** A deposit as given, checked. */
export type DepositItem = { amount: bigint; at: number | null; hash: string; height: number | null; notBefore: bigint | null; scan: Scan | null; sender: string | null; to: string };

function depositIn(deposit: Deposit, scanOf: (scan: unknown) => Scan | null): DepositItem {
  const hash = duskHashOf(prop(deposit, "hash"));
  const amount = luxOf(prop(deposit, "amount"));
  // These bytes were already paid. Older deposits can have arbitrary casing.
  const to = addressOf(prop(deposit, "to"));
  const sender: unknown = prop(deposit, "sender") ?? null;

  if (!hash) throw new TypeError("A deposit's hash is its Dusk transaction's: 64 hex digits");
  if (amount === null || amount === 0n) throw new TypeError("A deposit's amount is lux: more than 0, at most a u64");
  if (!to) throw new TypeError("A deposit pays a DuskEVM address: 0x and 40 hex digits");
  if (sender !== null && (typeof sender !== "string" || !isAccount(sender))) throw new TypeError("A deposit's sender is a Dusk account");

  return {
    amount,
    at: msOf(deposit.at),
    hash,
    height: heightOf(deposit.height),
    notBefore: quantityOf(deposit.notBefore),
    scan: scanOf(deposit.scan),
    sender,
    to,
  };
}

/** Whether a transfer's block time is known. */
export const timed = <T extends { at: number | null }>(item: T): item is T & { at: number } => item.at !== null;

/** A transfer looked for, as the matching queues it. */
export const queued = (item: { hash: string; at: number; notBefore: bigint | null; scan: Scan | null }): Queued => ({
  at: item.at,
  given: true,
  hash: item.hash,
  notBefore: item.notBefore,
  scan: item.scan,
});

/**
 * Sorts out the transfers that aren't looked for: without their block's
 * time yet, waiting; sent longer ago than they're waited for, unknown.
 */
export function triage<T extends { hash: string; at: number | null }>(list: ReadonlyArray<T>, results: Map<string, Arrival>, { now, waitMs }: { now: number; waitMs: number }): (T & { at: number })[] {
  const live: (T & { at: number })[] = [];

  for (const item of list) {
    if (!timed(item)) results.set(item.hash, { state: "waiting" });
    else if (now - item.at > waitMs) results.set(item.hash, { reason: "expired", state: "unknown" });
    else live.push(item);
  }

  return live;
}

/** Each item once, by hash: the first. */
export function uniqueByHash<T extends { hash: string }>(list: ReadonlyArray<T>): T[] {
  const seen = new Set<string>();

  return list.filter((item) => !seen.has(item.hash) && Boolean(seen.add(item.hash)));
}

/** The results in the order the transfers came. */
export const inOrder = (list: ReadonlyArray<{ hash: string }>, results: Map<string, Arrival>): Map<string, Arrival> =>
  new Map(list.flatMap((item) => {
    const result = results.get(item.hash);

    return result ? [[item.hash, result]] : [];
  }));

export const usedOf = (taken: Iterable<string> | undefined, hashOf: (value: unknown) => string): Set<string> => new Set([...(taken ?? [])].map(hashOf).filter(Boolean));

/** What a call that follows deposits starts from: see `depositsIn`. */
export type DepositsIn = {
  evm: BridgeEvm | null;
  list: DepositItem[];
  live: (DepositItem & { at: number })[];
  net: BridgeNet;
  past: (DepositItem & { at: number })[];
  results: Map<string, Arrival>;
  used: Set<string>;
};

/**
 * What a call that follows deposits starts from, on either path: the
 * network, its DuskEVM (null without: every deposit is `no-route`), the
 * deposits given, checked, each once (`list`), those looked for (`live`),
 * those waited for too long, which still take their credits first (`past`),
 * the results so far, and the credits the app's other deposits arrived
 * with. A TypeError for a network or a deposit that isn't one.
 */
export function depositsIn(
  { deposits, network, now, taken, waitMs }: { network: BridgeNetwork; deposits: Iterable<Deposit> | undefined; taken: Iterable<string> | undefined; now: number; waitMs: number },
  scanOf: (scan: unknown) => Scan | null = () => null
): DepositsIn {
  const net = networkOf(network);
  const list = uniqueByHash(Array.from(deposits ?? [], (deposit) => depositIn(deposit, scanOf)));
  const results = new Map<string, Arrival>();
  const evm = net.duskEvm;

  if (!evm) for (const item of list) results.set(item.hash, { reason: "no-route", state: "unknown" });

  return {
    evm,
    list,
    live: evm ? triage(list, results, { now, waitMs }) : [],
    net,
    // Waited for too long: not looked for, though still before the newer ones.
    past: list.filter(timed).filter((item) => now - item.at > waitMs),
    results,
    used: usedOf(taken, evmHashOf),
  };
}

/**
 * Where a read goes: the URL the app gave, else the network's; a TypeError
 * where there's neither.
 */
export function urlOf(given: unknown, network: unknown, what: string): string {
  const url = given ?? network;

  if (url === undefined || url === null || url === "") throw new TypeError(`No ${what} to read`);

  return String(url);
}
