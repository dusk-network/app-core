/**
 * The one client of a Dusk node: what Rusk answers over HTTP, GraphQL and
 * RUES, read exactly. It only reads: nothing here sends a transaction.
 *
 * @module
 */

import {
  Fault,
  errorText,
  luxOf,
  parseContractId,
  parseMoonlightKey,
  parseServiceUrl,
  parseTxHash,
  type TxHash,
  U64_MAX,
} from "@dusk-network/primitives";

import { createQuery, isJsonObject, type JsonObject, type Query } from "./graphql.ts";
import { LONGEST_MS, ask, faultOf, limitOf, within, type Fetch, type ReadOptions } from "./http.ts";
import { countOf, fieldOf, parseJsonExact } from "./json.ts";
import { acceptedBlockOf, listen, receiptOf, type AcceptedBlock, type Listener, type Subscription, type TxReceipt } from "./rues.ts";

/** Configuration for creating a {@link DuskNode} client. */
export type DuskNodeOptions = {
  /** The node's base URL: https, or http on this machine. */
  url: string;
  /** A `fetch` of the app's own, the page's where it's left out. One from `createMulticallFetch` with the same URL sends contract reads made together as one. */
  fetch?: Fetch | undefined;
  WebSocket?: (new (url: string) => WebSocket) | undefined;
  /** How long one attempt of a read may take, in milliseconds: 20,000 where it's left out. */
  timeoutMs?: number | undefined;
};

/** Options for binary contract read calls, including feeder mode selection. */
export type ContractReadOptions = ReadOptions & {
  /**
   * Whether the function feeds its results one by one, as an iteration over
   * a contract's state does: its answer is every feed's bytes, end to end.
   * Left out, the read is sent as a plain one, and again as a feeder's where
   * the node says it is one.
   */
  feeder?: boolean | undefined;
};

/** An account's public side, in lux. */
export type AccountStatus = Readonly<{
  balance: bigint;
  /** The last nonce the chain used. */
  nonce: bigint;
  /** The nonce for its next transaction, those waiting in the mempool counted; null from a node that doesn't say. */
  nextNonce: bigint | null;
}>;

/** Basic network identity and version metadata returned by `/on/node/info`. */
export type NodeInfo = Readonly<{
  /** The chain's ID, 0 to 255, or null where the node doesn't give one: then it's on no known network. */
  chainId: number | null;
  version: string;
  /** All the node said, unchecked. */
  json: JsonObject;
}>;

/** What the transactions waiting in the mempool pay for gas, in lux. */
export type GasPrices = Readonly<{ average: bigint; max: bigint; median: bigint; min: bigint }>;

// Keep the declaration usable with primitives 0.1.0, which predates FeeSummary.
// The consumer type test checks this snapshot against the pricing API.
type FeeSummary = Readonly<{
  version: 1;
  tipHeight: bigint;
  admissionHeight: bigint;
  eligibleCount: number;
  queuedCount: number;
  eligibleGas: bigint;
  eligibleBytes: number;
  limits: Readonly<{ blockGas: bigint; blockTransactions: number; blockBytes: number; minGasPrice: bigint }>;
  gasPrice: (GasPrices & Readonly<{ p50: bigint; p75: bigint; p90: bigint }>) | null;
}>;

/** Summary of a single transaction currently waiting in the node mempool. */
export type PendingTransaction = Readonly<{ hash: TxHash; gasLimit: bigint; gasPrice: bigint }>;

/** Latest accepted block header coordinates (hash, height, and Unix timestamp in seconds). */
export type BlockTip = Readonly<{
  hash: string;
  height: number;
  /** In seconds. */
  timestamp: number;
}>;

/** A transaction in a block. */
export type NodeTransaction = Readonly<{
  hash: TxHash;
  blockHeight: number;
  /** In seconds; null where the node doesn't give it. */
  blockTimestamp: number | null;
  /** Why it failed, or null for one that went through. */
  error: string | null;
  /** Whether its block is final, so that it can't be undone: false too where the node doesn't say. */
  isFinal: boolean;
  gasSpent: bigint;
  /** "Moonlight" or "Phoenix", as the node writes it (or "" where omitted). */
  type: string;
  /** Its memo's bytes in hex, or null. */
  memo: string | null;
  callData: Readonly<{ contractId: string; fnName: string; data: string }> | null;
  /** The transaction's own JSON, an integer past 2^53 as text; null where it can't be read. */
  json: unknown;
}>;

/** Read-only client for a Dusk Rusk node's HTTP, GraphQL, contract, and RUES endpoints. */
export type DuskNode = Readonly<{
  /** The base URL, without a slash at its end. */
  url: string;
  /** Sends a GraphQL document and gives its data, unchecked. */
  query: Query;
  /** Sends a request to one of Rusk's read-only JSON endpoints (e.g. "/on/node/provisioners", "/on/stats/tx_count", "/on/network/peers_location", or a JSON contract query) and gives its answer, unchecked. Never accepts transaction submission endpoints. `body` is JSON text. `integerFields` keeps every number as text and rejects duplicate and prototype keys. */
  json: (path: string, options?: ReadOptions & { body?: string | undefined; integerFields?: boolean | undefined }) => Promise<unknown>;
  /** A contract's read-only function: rkyv bytes in and out. A refusal throws in the contract's words where the node passes them on. */
  readContract: (contractId: string, fnName: string, args?: Uint8Array, options?: ContractReadOptions) => Promise<Uint8Array<ArrayBuffer>>;
  account: (account: string, options?: ReadOptions) => Promise<AccountStatus>;
  info: (options?: ReadOptions) => Promise<NodeInfo>;
  /** Eligible demand and block limits, or null on nodes without the fee summary endpoint. */
  feeSummary: (options?: ReadOptions) => Promise<FeeSummary | null>;
  /** The gas prices of the mempool's transactions, the first `maxTransactions` of them where it's given. */
  gasPrices: (options?: ReadOptions & { maxTransactions?: number | undefined }) => Promise<GasPrices>;
  /** What waits in the mempool: what `defaultGasPrice` works a gas price out from. */
  mempool: (options?: ReadOptions) => Promise<readonly PendingTransaction[]>;
  /** Asks the node whether it would take a signed transaction, without sending it: throws a Fault "refused" in its words where it wouldn't. */
  preverify: (transaction: Uint8Array, options?: ReadOptions) => Promise<void>;
  latestBlock: (options?: ReadOptions) => Promise<BlockTip>;
  /** A transaction by its hash, or null for one that's in no block. Those asked for together go in one query, so a signal or a time limit ends the wait, not the query. */
  transaction: (hash: string, options?: ReadOptions) => Promise<NodeTransaction | null>;
  /** Hears the node's events of a topic, "/on/blocks/accepted", until it's closed. */
  subscribe: (topic: string, listener: Listener) => Subscription;
  /** Hears each block the node accepts. */
  watchBlocks: (listener: Omit<Listener, "onEvent"> & { onBlock: (block: AcceptedBlock) => void }) => Subscription;
  /**
   * Waits for a transaction to execute, a minute where no time is given. One
   * that executed before the node took the subscription isn't heard, so ask
   * for `transaction(hash)` too.
   */
  waitForTx: (hash: string, options?: ReadOptions) => Promise<TxReceipt>;
}>;

const TIMEOUT_MS = 20_000;
const WAIT_MS = 60_000;

/** The most transactions one query asks for. */
const TRANSACTIONS_A_QUERY = 50;
const TRANSACTION = "blockHeight blockTimestamp err gasSpent id tx { txType memo callData { contractId fnName data } json }";

const WHO = "The node";

const OCTETS = { Accept: "application/octet-stream", "Content-Type": "application/octet-stream" };

/**
 * A node's refusal of a feeder's function read as a plain one: "rusk-feeder
 * header is missing" from Rusk 1.7.1 on, "Missing feed" before it.
 */
const NEEDS_FEEDER = /rusk-feeder header is missing|missing\s+feed/i;

/** A path of Rusk's RUES event subscription API: names and IDs, so nothing else can be reached through one put together from input. */
const PATH = /^\/on(?:\/[\w:-][\w:.-]*)+$/;

/** Read-only Rusk JSON endpoints accepted by `json()`. Never permits `/on/transactions/propagate` or any transaction mutation path. */
const JSON_PATH = /^\/on\/(?:(?:node|network|stats|blocks)\/[\w-][\w.-]*|account:[1-9A-HJ-NP-Za-km-z]{1,132}\/[\w-][\w.-]*|contracts:[0-9a-f]{64}\/[a-zA-Z_]\w*)$/;

const invalid = (message: string): Fault => new Fault(message, { code: "invalid_input", phase: "input" });
const unreadable = (what: string, cause?: unknown): Fault => new Fault(`${WHO} gave ${what} that can't be read`, { cause, code: "bad_response", phase: "read" });

/** A u64 of an answer. Throws a Fault for anything else. */
function u64At(body: unknown, name: string, what: string): bigint {
  const amount = luxOf(fieldOf(body, name));

  if (amount === null) throw unreadable(what);

  return amount;
}

/** The aggregate gas can exceed u64. All other decimal strings are u64. */
function feeSummaryOf(text: string): FeeSummary {
  const what = "a fee summary";
  let body: unknown;
  let exact: unknown;
  try {
    // Check wire types and original number tokens independently, only for v1 fields.
    body = JSON.parse(text);
    exact = parseJsonExact(text, { numbersAsText: true, strictKeys: true });
  } catch (cause) {
    throw unreadable(what, cause);
  }
  if (!isJsonObject(body) || !isJsonObject(body.limits) || body.version !== 1 || fieldOf(exact, "version") !== "1") throw unreadable(what);

  const count = (...path: string[]): number => {
    const n = countOf(fieldOf(body, ...path));
    if (n === null || String(n) !== fieldOf(exact, ...path)) throw unreadable(what);
    return n;
  };
  const decimal = (value: unknown, max = U64_MAX): bigint => {
    if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,38})$/.test(value)) throw unreadable(what);
    const n = BigInt(value);
    if (n > max) throw unreadable(what);
    return n;
  };
  const { limits, gas_price: prices } = body;
  if (prices !== null && !isJsonObject(prices)) throw unreadable(what);
  const blockGas = decimal(limits.block_gas);
  const blockTransactions = count("limits", "block_transactions");
  const blockBytes = count("limits", "block_bytes");
  if (blockGas === 0n || blockTransactions === 0 || blockBytes === 0) throw unreadable(what);

  return Object.freeze({
    version: 1,
    tipHeight: decimal(body.tip_height),
    admissionHeight: decimal(body.admission_height),
    eligibleCount: count("eligible_count"),
    queuedCount: count("queued_count"),
    eligibleGas: decimal(body.eligible_gas, (1n << 128n) - 1n),
    eligibleBytes: count("eligible_bytes"),
    limits: Object.freeze({
      blockGas,
      blockTransactions,
      blockBytes,
      minGasPrice: decimal(limits.min_gas_price),
    }),
    gasPrice: prices === null ? null : Object.freeze({
      min: decimal(prices.min),
      median: decimal(prices.median),
      p50: decimal(prices.p50),
      p75: decimal(prices.p75),
      p90: decimal(prices.p90),
      max: decimal(prices.max),
      average: decimal(prices.average),
    }),
  });
}

function pathOf(path: string): string {
  if (typeof path !== "string" || !PATH.test(path)) throw invalid(`Not a path of Rusk's API: ${String(path)}`);

  return path;
}

function jsonPathOf(path: string): string {
  if (typeof path !== "string" || !JSON_PATH.test(path)) throw invalid(`Not a read-only Rusk JSON endpoint: ${String(path)}`);

  return path;
}

function hashOf(hash: string): TxHash {
  const id = parseTxHash(hash);

  if (!id) throw invalid("That's not a transaction's hash");

  return id;
}

/** A copy of some bytes: what's sent stays what it was, whatever the caller writes into its own. Throws a Fault for what isn't bytes. */
function bytesOf(value: Uint8Array): Uint8Array<ArrayBuffer> {
  // By its name, as a frame's or a test's bytes aren't an instance of this realm's Uint8Array.
  if (!ArrayBuffer.isView(value) || value[Symbol.toStringTag] !== "Uint8Array") throw invalid("What's sent to the node is a Uint8Array");

  return new Uint8Array(value);
}

const textOr = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** A transaction as GraphQL gives it. `finalized` is the last final block's height. */
function transactionOf(given: unknown, finalized: number | null): NodeTransaction {
  const hash = parseTxHash(fieldOf(given, "id"));
  const blockHeight = countOf(fieldOf(given, "blockHeight"));
  const gasSpent = luxOf(fieldOf(given, "gasSpent"));

  if (!hash || blockHeight === null || gasSpent === null) throw unreadable("a transaction");

  const call = fieldOf(given, "tx", "callData");
  const [contractId, fnName, data] = [fieldOf(call, "contractId"), fieldOf(call, "fnName"), fieldOf(call, "data")];
  let json: unknown = null;

  try {
    json = parseJsonExact(String(fieldOf(given, "tx", "json") ?? "null"));
  } catch {
    // The rest of it stands.
  }

  return Object.freeze({
    blockHeight,
    blockTimestamp: countOf(fieldOf(given, "blockTimestamp")),
    callData:
      typeof contractId === "string" && typeof fnName === "string" ? Object.freeze({ contractId, data: textOr(data) ?? "", fnName }) : null,
    error: errorText(fieldOf(given, "err")) || null,
    gasSpent,
    hash,
    isFinal: finalized !== null && blockHeight <= finalized,
    json,
    memo: textOr(fieldOf(given, "tx", "memo")),
    type: textOr(fieldOf(given, "tx", "txType")) ?? "",
  });
}

/** A client of the node at `url`. Throws a Fault "invalid_input" for a URL that isn't https, or http on this machine. */
export function createDuskNode({
  fetch = (input, init) => globalThis.fetch(input, init),
  timeoutMs,
  url,
  WebSocket,
}: DuskNodeOptions): DuskNode {
  const base = parseServiceUrl(url);

  if (!base) throw invalid("A node's URL is https, or http on this machine, without a login, a query or a fragment");

  const limit = limitOf(timeoutMs, TIMEOUT_MS);
  const query = createQuery({ fetch, timeoutMs: limit, url: base, who: WHO });

  /** A request to one of Rusk's endpoints, its answer still to be judged. */
  const send = <T>(path: string, init: RequestInit, options: ReadOptions, read: (response: Response) => Promise<T>) =>
    ask({ fetch, init, read, signal: options.signal, timeoutMs: limitOf(options.timeoutMs, limit), url: `${base}${path}`, who: WHO });

  /** The text of a request's answer. Throws a Fault for an error's. */
  async function textAt(path: string, options: ReadOptions, init: RequestInit = {}): Promise<string> {
    const answer = await send(path, { method: "POST", ...init }, options, (response) => response.text());

    if (!answer.ok) throw faultOf(answer, `${WHO} answers with HTTP ${answer.status}`);

    return answer.body;
  }

  /** An answer with fields that are all whole numbers: each is kept as it's written, and a field given twice is refused. */
  async function fieldsAt(path: string, what: string, options: ReadOptions, init: RequestInit = {}): Promise<unknown> {
    const text = await textAt(path, options, init);

    try {
      return parseJsonExact(text, { numbersAsText: true, strictKeys: true });
    } catch (cause) {
      throw unreadable(what, cause);
    }
  }

  const json: DuskNode["json"] = async (path, { body, integerFields, ...options } = {}) => {
    const endpoint = jsonPathOf(path);
    const init = body === undefined ? {} : { body, headers: { Accept: "application/json", "Content-Type": "application/json" } };
    if (integerFields) return fieldsAt(endpoint, "an answer", options, init);
    const text = await textAt(endpoint, options, init);

    try {
      return parseJsonExact(text);
    } catch (cause) {
      throw unreadable("an answer", cause);
    }
  };

  const readContract: DuskNode["readContract"] = async (contractId, fnName, args = new Uint8Array(), options = {}) => {
    const id = parseContractId(contractId);

    if (!id) throw invalid("That's not a contract's ID");
    if (typeof fnName !== "string" || !/^[a-zA-Z_]\w*$/.test(fnName)) throw invalid("That's not a contract function's name");

    const body = bytesOf(args);
    const read = (feeder: boolean) =>
      send(`/on/contracts:${id}/${fnName}`, { body, headers: feeder ? { ...OCTETS, "Rusk-Feeder": "true" } : OCTETS, method: "POST" }, options, (response) =>
        response.arrayBuffer()
      );
    let answer = await read(options.feeder === true);

    if (!answer.ok && options.feeder === undefined) {
      const { nodeCode } = answer.detail;
      if (nodeCode ? nodeCode === "missing_feeder_header" : NEEDS_FEEDER.test(answer.words)) answer = await read(true);
    }
    if (!answer.ok) throw faultOf(answer, `The ${fnName} read failed with HTTP ${answer.status}`);

    return new Uint8Array(answer.body);
  };

  const account: DuskNode["account"] = async (address, options = {}) => {
    const key = parseMoonlightKey(typeof address === "string" ? address.trim() : null);

    if (!key) throw invalid("That's not a Dusk account");

    const what = "an account's status";
    const body = await fieldsAt(`/on/account:${key}/status`, what, options);
    const next = fieldOf(body, "next_nonce");

    return Object.freeze({
      balance: u64At(body, "balance", what),
      nextNonce: next === undefined || next === null ? null : u64At(body, "next_nonce", what),
      nonce: u64At(body, "nonce", what),
    });
  };

  const info: DuskNode["info"] = async (options = {}) => {
    const said = await json("/on/node/info", options);

    if (!isJsonObject(said)) throw unreadable("facts about itself");

    const chainId = luxOf(fieldOf(said, "chain_id"));

    return Object.freeze({ chainId: chainId === null || chainId > 255n ? null : Number(chainId), json: said, version: textOr(fieldOf(said, "version")) ?? "" });
  };

  const feeSummary: DuskNode["feeSummary"] = async (options = {}) => {
    const answer = await send("/on/node/fee-summary", { method: "POST" }, options, (response) => response.text());

    if (answer.ok) return feeSummaryOf(answer.body);
    if ([404, 405, 501].includes(answer.status) || answer.detail.nodeCode === "unsupported") return null;
    throw faultOf(answer, `${WHO} answers with HTTP ${answer.status}`);
  };

  const gasPrices: DuskNode["gasPrices"] = async ({ maxTransactions, ...options } = {}) => {
    if (maxTransactions !== undefined && !(Number.isSafeInteger(maxTransactions) && maxTransactions > 0)) throw invalid("The most transactions is a whole number from 1");

    const what = "gas prices";
    const body = await fieldsAt("/on/blocks/gas-price", what, options, maxTransactions === undefined ? {} : { body: String(maxTransactions) });

    return Object.freeze({ average: u64At(body, "average", what), max: u64At(body, "max", what), median: u64At(body, "median", what), min: u64At(body, "min", what) });
  };

  const mempool: DuskNode["mempool"] = async (options = {}) => {
    const { mempoolTxs } = await query("query { mempoolTxs { id gasLimit gasPrice } }", options);
    const what = "a mempool";

    if (!Array.isArray(mempoolTxs)) throw unreadable(what);

    return mempoolTxs.map((tx: unknown) => {
      const hash = parseTxHash(fieldOf(tx, "id"));

      if (!hash) throw unreadable(what);

      return Object.freeze({ gasLimit: u64At(tx, "gasLimit", what), gasPrice: u64At(tx, "gasPrice", what), hash });
    });
  };

  const preverify: DuskNode["preverify"] = async (transaction, options = {}) => {
    await textAt("/on/transactions/preverify", options, { body: bytesOf(transaction), headers: { "Content-Type": "application/octet-stream" } });
  };

  const latestBlock: DuskNode["latestBlock"] = async (options) => {
    const header = fieldOf(await query("query { block(height: -1) { header { hash height timestamp } } }", options), "block", "header");
    const hash = textOr(fieldOf(header, "hash"));
    const height = countOf(fieldOf(header, "height"));
    const timestamp = countOf(fieldOf(header, "timestamp"));

    if (hash === null || height === null || timestamp === null) throw unreadable("a last block");

    return Object.freeze({ hash, height, timestamp });
  };

  type Batch = { hashes: Set<TxHash>; data: Promise<JsonObject> };

  // The lookups made in one task, until their query goes out.
  let open: Batch | null = null;

  function newBatch(): Batch {
    const hashes = new Set<TxHash>();
    const batch: Batch = {
      data: Promise.resolve().then(() => {
        if (open === batch) open = null;

        // Each under its own hash: a name in GraphQL doesn't start with a digit.
        return query(`query { ${[...hashes].map((hash) => `t${hash}: tx(hash: "${hash}") { ${TRANSACTION} }`).join(" ")} pair: lastBlockPair { json } }`);
      }),
      hashes,
    };

    return batch;
  }

  const transaction: DuskNode["transaction"] = async (hash, options = {}) => {
    const id = hashOf(hash);

    return within(
      async () => {
        if (!open || open.hashes.size === TRANSACTIONS_A_QUERY) open = newBatch();

        open.hashes.add(id);

        const data = await open.data;
        const given = fieldOf(data, `t${id}`);

        if (given === null || given === undefined) return null;

        const found = transactionOf(given, countOf(fieldOf(data, "pair", "json", "last_finalized_block", 0)));

        if (found.hash !== id) throw unreadable("another transaction");

        return found;
      },
      { signal: options.signal, timeoutMs: limitOf(options.timeoutMs, LONGEST_MS), who: WHO }
    );
  };

  const subscribe: DuskNode["subscribe"] = (topic, listener) => {
    const path = pathOf(topic);

    return listen({
      ...listener,
      subscribe: async (session, signal) => {
        const answer = await send(path, { headers: { "Rusk-Session-Id": session }, method: "GET" }, { signal }, (response) => response.text());

        if (!answer.ok) throw faultOf(answer, `${WHO} refused the subscription with HTTP ${answer.status}`);
      },
      url: `${base.replace(/^http/, "ws")}/on`,
      WebSocket: WebSocket ?? globalThis.WebSocket,
    });
  };

  const watchBlocks: DuskNode["watchBlocks"] = ({ onBlock, ...listener }) =>
    subscribe("/on/blocks/accepted", {
      ...listener,
      onEvent: (event) => {
        const block = acceptedBlockOf(event);

        if (block) onBlock(block);
      },
    });

  const waitForTx: DuskNode["waitForTx"] = async (hash, options = {}) => {
    const id = hashOf(hash);
    const path = `/on/transactions:${id}/executed`;
    const wait = limitOf(options.timeoutMs, WAIT_MS);

    return new Promise((resolve, reject) => {
      const settle = (receipt: TxReceipt): void => {
        clearTimeout(timer);
        subscription.close();
        resolve(receipt);
      };
      const timer = setTimeout(() => settle(Object.freeze({ hash: id, status: "timeout" })), wait);
      const subscription = subscribe(path, {
        onClose: (fault) => {
          clearTimeout(timer);
          if (fault.code === "aborted") reject(new Fault(fault.message, { cause: fault.cause, code: "aborted", phase: "confirm" }));
          else resolve(Object.freeze({ hash: id, reason: fault.message, status: "unavailable" }));
        },
        onEvent: (event) => {
          if (event.location === path) settle(receiptOf(id, event));
        },
        signal: options.signal,
      });
    });
  };

  return Object.freeze({ account, feeSummary, gasPrices, info, json, latestBlock, mempool, preverify, query, readContract, subscribe, transaction, url: base, waitForTx, watchBlocks });
}
