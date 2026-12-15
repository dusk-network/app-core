/**
 * Hyperlane's routes between Dusk and an EVM chain, headless: typed reads,
 * quotes and refusals on both sides, the requests a transfer, an approval or
 * a claim sends, built only once everything they need was read and checked,
 * and a message followed by the Mailboxes' `dispatch_id` and `process_id`.
 * On Dusk by the routes' own codecs, no data driver; on the EVM chain by
 * their ABI.
 *
 * @module
 */

export {
  DELIVERY_HEIGHTS,
  HYPERLANE_EVM_ABI,
  HYPERLANE_GAS,
  HyperlaneError,
  MAILBOX_NEW_PAYER_MEMORY,
  WARP_COLLATERAL_STATE_VERSION,
  WARP_NATIVE_STATE_VERSION,
  carries,
  evmRecipient,
  isNative,
  readTransferRemote,
  type Hex,
  type HyperlaneErrorCode,
  type TransferRemoteArgs,
} from "./hyperlane/core.js";
export {
  createHyperlane,
  type DuskRequest,
  type Escrow,
  type EvmRpc,
  type EvmTransfer,
  type GasTerms,
  type HyperlaneNode,
  type HyperlaneOptions,
  type HyperlaneRoutes,
  type InboundRequest,
} from "./hyperlane/create.js";
export { duskRecipientHash } from "@dusk-network/contracts";
