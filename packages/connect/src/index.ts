// Core wallet & discovery
export { DuskWallet, createDuskWallet, type DuskWalletOptions } from "./wallet.js";
export {
  DUSK_REQUEST_PROVIDER_EVENT,
  DUSK_ANNOUNCE_PROVIDER_EVENT,
  DUSK_SELECTED_PROVIDER_STORAGE_KEY,
  isDuskProvider,
  announceDuskProvider,
  requestDuskProviders,
  subscribeDuskProviders,
  type RequestDuskProvidersOptions,
  type DuskProviderDiscoveryListener,
} from "./discovery.js";

// Popup transport (convenience re-exports; full wire protocol lives on `@dusk-network/connect/popup`)
export {
  DEFAULT_WEB_WALLET_RDNS,
  DEFAULT_WEB_WALLET_NAME,
  isWebPopupProvider,
  createWebPopupProvider,
  createWebPopupProviderDetail,
  type PopupBlockedContext,
  type PrepareFromGestureOptions,
  type WebPopupProviderOptions,
  type DuskWebPopupProvider,
  type DuskWebPopupProviderDetail,
} from "./popup/provider.js";

// Errors
export {
  ERROR_CODES,
  DuskError,
  isDuskError,
  toDuskError,
  rpcError,
  type DuskErrorReason,
  type DuskSubmissionState,
  type DuskErrorOptions,
} from "./errors.js";

// Node, WASM data-driver & Contract/App
export * from "./client.js";
export {
  createDriverCache,
  encodeDriverJson,
  fetchWasmDataDriver,
  loadWasmDataDriver,
  type DuskDataDriver,
  type DuskDriverCache,
  type DuskDriverOptions,
} from "@dusk-network/contracts";
export * from "./contract.js";

// Canonical values & codecs
export {
  LUX_DECIMALS,
  LUX_SCALE,
  isHexString,
  hexToBytes,
  bytesToHex,
  toBytes,
  normalizeContractId,
  normalizeTxHash,
  normalizeChainId,
  normalizeNodeUrl,
  normalizeDuskName,
  accountToHex,
  hexToAccount,
  parseDuskToLux,
  formatLuxToDusk,
  formatLuxShort,
} from "./rpc.js";

export type * from "./types.js";

// Short entry points for workspace consumers.
export { createDuskWallet as createWalletClient, connect } from "./wallet.js";
export { requestDuskProviders as discoverWallets } from "./discovery.js";
export { createDuskContract as createContract } from "./contract.js";
export { fetchWasmDataDriver as loadDriver } from "@dusk-network/contracts";
