/**
 * Where a deposit to DuskEVM arrived, followed on DuskEVM's explorer alone:
 * what `/bridge`'s `depositArrivals` does with `via: "explorer"`, for an app
 * that reads only the explorer, without the RPC path, the archive and their
 * readers.
 *
 * @module
 */

export { depositArrivalsFromExplorer } from "./bridge/explorer.ts";
export type { Arrival, BridgeNetwork, Deposit, ExplorerDepositOptions, FetchLike, NetworkSettings, Scan, UnknownReason } from "./bridge/types.ts";
