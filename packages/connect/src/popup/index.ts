/**
 * Cross-origin web-wallet popup transport and strict `dusk.connect.popup` v1 wire codec.
 *
 * @module
 */

export * from "@dusk-network/provider-wire";
export * from "./provider.ts";
export {
  encodePopupEnvelope,
  parsePopupEnvelope,
  type ParsePopupEnvelopeResult,
  type PopupEnvelope,
  type PopupReqMessage,
  type PopupResMessage,
} from "./envelope.ts";
