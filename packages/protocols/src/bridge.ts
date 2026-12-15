/**
 * The other side of the bridge's routes, as facts: whether a deposit to
 * DuskEVM arrived there, whether a migration into Dusk was paid out, and
 * whether a transfer out to another chain arrived there; each transfer's
 * ledger; a migration's side on its own chain; and how a route is doing.
 * Each credit pays one transfer, in the order they were sent. The app passes
 * its fetch, the URLs and the archive it reads, and its own caches; nothing
 * here keeps state outside the calls.
 *
 * @module
 */

export {
  CLOCK_SLACK_MS,
  DEPOSIT_HORIZON_MS,
  HISTORY_PAGES,
  LOG_WINDOW,
  LOG_WINDOWS,
  SERVICE_HORIZON_MS,
  arrivalsOf,
  depositArrivals,
  depositOf,
  migrationPayoutOf,
  migrationPayouts,
  serviceArrivals,
  serviceTransferOf,
} from "./bridge/arrivals.ts";
export { CREDIT_WINDOW_MS, ETH_BRIDGE_FINALIZED_TOPIC, EXPLORER_PAGES, TRANSFER_TOPIC, WAIT_MS } from "./bridge/common.ts";
export { APPROVAL_TOPIC, bridgeSenders, bridgedTo, migrationApprovals, migrationFacts, migrationsOf } from "./bridge/evm.ts";
export { depositArrivalsFromExplorer } from "./bridge/explorer.ts";
export { transferLedger } from "./bridge/ledger.ts";
export { STATUS_MAX_AGE_MS, bridgeStatus } from "./bridge/status.ts";
export type * from "./bridge/types.ts";
