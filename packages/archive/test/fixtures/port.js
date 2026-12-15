// The package with app-core's own readers of the bridge's and Sozu's calls,
// which stay in app-core until Stage 1B: every ported test runs against the
// package as app-core's history.js ran them.

import * as archive from "@dusk-network/archive";

import { decodeBridgeCall, isBridgeContract } from "@dusk-network/protocols/duskevm";
import { isSozuCall } from "@dusk-network/protocols/sozu";

export * from "@dusk-network/archive";

export const protocols = Object.freeze({ decodeBridgeCall, isBridgeContract, isSozuCall });

/** @type {typeof archive.createHistory} */
export const createHistory = (options) => archive.createHistory({ protocols, ...options });

/** @type {typeof archive.fetchTxDetails} */
export const fetchTxDetails = (store, hashes, options = {}) => archive.fetchTxDetails(store, hashes, { protocols, ...options });

/** @type {typeof archive.historyEntry} */
export const historyEntry = (row, options = {}) => archive.historyEntry(row, { protocols, ...options });
