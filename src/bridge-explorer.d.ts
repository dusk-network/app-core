/**
 * Track DuskEVM deposits through the explorer without loading the RPC or history readers.
 * @module
 */

import type { Arrival, DepositArrivalOptions } from "./bridge.js";

/** What `depositArrivalsFromExplorer` takes: `depositArrivals`' options for the explorer. */
export type ExplorerDepositOptions = Omit<DepositArrivalOptions, "via" | "rpcUrl" | "archive" | "blockTimes" | "cache" | "maxWindows">;

/**
 * Match credits in send order, keyed by lowercase Dusk transaction hash. Read up to
 * `maxPages` per recipient after the first credit window closes. Invalid deposits,
 * networks or missing explorer configuration throw `TypeError`.
 */
export declare function depositArrivalsFromExplorer(options: ExplorerDepositOptions): Promise<{ arrivals: Map<string, Arrival>; requests: number }>;
