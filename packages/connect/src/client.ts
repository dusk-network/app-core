import { createDuskNode, isJsonObject } from "@dusk-network/dusk-node";
import { networkFor } from "@dusk-network/networks";
import { Fault } from "@dusk-network/primitives";
import type { AccountId, ByteLike, GasPriceStats, PublicBalanceResult, TxReceipt, WaitForTxOptions } from "./types.js";
import {
  accountToHex,
  normalizeBalance,
  normalizeContractId,
  normalizeGasPrice,
  normalizeNodeUrl,
  normalizeTxHash,
  toBytes,
} from "./rpc.js";

/** Options for low-level read-only contract calls through Rusk HTTP. */
export type ContractCallOptions = {
  /** Force (`true`) or disable (`false`) feeder mode; omit to auto-fallback on `"missing feed"`. */
  feeder?: boolean;
  signal?: AbortSignal;
};

/** Options for querying account status or gas prices from Rusk HTTP. */
export type NodeQueryOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** Immutable Rusk HTTP & RUES node client. */
export type DuskNodeClient = Readonly<{
  readonly baseUrl: string;
  contractCall(contractId: ByteLike, fnName: string, body: ByteLike, opts?: ContractCallOptions): Promise<Uint8Array>;
  getPublicBalance(account: AccountId, opts?: NodeQueryOptions): Promise<PublicBalanceResult>;
  getGasPrice(opts?: NodeQueryOptions & { maxTransactions?: number }): Promise<GasPriceStats>;
  waitForTx(hash: string, opts?: WaitForTxOptions): Promise<TxReceipt>;
}>;

/** The SDK uses decimal strings and permits an omitted nonce. The shared node owns every request. */
export function createDuskNodeClient(opts: { baseUrl: string; fetch?: typeof fetch }): DuskNodeClient {
  const baseUrl = normalizeNodeUrl(opts?.baseUrl);
  if (!baseUrl)
    throw new TypeError(
      "DuskNodeClient: invalid baseUrl (expected HTTPS or loopback HTTP without credentials, query, or fragment)"
    );
  const node = createDuskNode({ url: baseUrl, fetch: opts.fetch });
  const contractCall: DuskNodeClient["contractCall"] = async (id, name, args, options) =>
    node.readContract(normalizeContractId(id), name, toBytes(args), options);
  const getPublicBalance: DuskNodeClient["getPublicBalance"] = async (account, options) => {
    const key = String(account ?? "").trim();
    accountToHex(key);
    try {
      const result = await node.json(`/on/account:${key}/status`, {
        timeoutMs: 10000,
        ...options,
        body: "{}",
        integerFields: true,
      });
      if (!isJsonObject(result)) throw new Error("Invalid account status JSON");
      return normalizeBalance(result.balance, result.nonce);
    } catch (error) {
      if (error instanceof Fault && error.code === "bad_response")
        throw new Error("Invalid account status JSON", { cause: error });
      throw error;
    }
  };
  const getGasPrice: DuskNodeClient["getGasPrice"] = async ({ maxTransactions, ...options } = {}) => {
    const count =
      maxTransactions && Number.isFinite(maxTransactions) && maxTransactions >= 1 ? Math.floor(maxTransactions) : undefined;
    return normalizeGasPrice(await node.gasPrices({ timeoutMs: 10000, ...options, maxTransactions: count }));
  };
  const waitForTx: DuskNodeClient["waitForTx"] = async (hash, options) =>
    node.waitForTx(normalizeTxHash(hash), { ...options, timeoutMs: Math.max(1, options?.timeoutMs ?? 60000) });
  return Object.freeze({ baseUrl, contractCall, getPublicBalance, getGasPrice, waitForTx });
}

/** Resolve a configured network once. Wallet network events never redirect this client. */
export function createNodeClient(
  options: { baseUrl: string; fetch?: typeof fetch } | { chainId: string | number | bigint; fetch?: typeof fetch }
): DuskNodeClient {
  if ("baseUrl" in options) return createDuskNodeClient(options);
  const network = networkFor(options.chainId);
  if (!network) throw new TypeError("Unknown Dusk network");
  return createDuskNodeClient({ baseUrl: network.urls.node, ...(options.fetch && { fetch: options.fetch }) });
}
