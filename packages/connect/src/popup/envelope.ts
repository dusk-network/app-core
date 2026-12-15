import { isJsonObject } from "@dusk-network/dusk-node";
import {
  encodePopupEnvelope as encode,
  isPopupMethod,
  parsePopupEnvelope as parse,
  type PopupEnvelope as WireEnvelope,
  type PopupReqMessage as WireRequest,
  type PopupResMessage as WireResponse,
  type PopupWalletStateHint,
  type ParsePopupEnvelopeResult as WireResult,
} from "@dusk-network/provider-wire";

// The SDK accepts dynamic request names and enforces typed state hints consistently across
// both `@dusk-network/connect/popup` and `createWebPopupProvider`.
/** SDK request envelope accepting dynamic method strings validated before encoding. */
export type PopupReqMessage = Omit<WireRequest, "method"> & { method: string };
/** SDK response envelope with strongly typed {@link PopupWalletStateHint} validation. */
export type PopupResMessage = WireResponse & { state?: PopupWalletStateHint };
/** Union of all valid SDK popup envelopes. */
export type PopupEnvelope = Exclude<WireEnvelope, WireRequest | WireResponse> | PopupReqMessage | PopupResMessage;
/** Result returned by {@link parsePopupEnvelope}, carrying either a validated envelope or a structured refusal. */
export type ParsePopupEnvelopeResult = Extract<WireResult, { ok: false }> | { ok: true; msg: PopupEnvelope };

/** Validate and serialize a popup protocol envelope to JSON text. */
export function encodePopupEnvelope(message: PopupEnvelope): string {
  if (message.type !== "REQ") return encode(message);
  const { method } = message;
  if (!isPopupMethod(method)) throw new Error("Invalid popup envelope: unsupported method");
  return encode({ ...message, method });
}

function hasTypedState(message: WireResponse): message is PopupResMessage {
  const hint = message.state;
  if (!hint) return true;
  const text = (value: unknown): boolean => value === undefined || typeof value === "string";
  return (
    (hint.authorized === undefined || typeof hint.authorized === "boolean") &&
    (hint.chainId === null || text(hint.chainId)) &&
    text(hint.nodeUrl) &&
    text(hint.networkName) &&
    text(hint.walletVersion) &&
    (hint.profiles === undefined ||
      (Array.isArray(hint.profiles) &&
        hint.profiles.every(
          (profile: unknown) =>
            isJsonObject(profile) &&
            typeof profile.account === "string" &&
            typeof profile.profileId === "string" &&
            text(profile.name) &&
            text(profile.shieldedAddress)
        )))
  );
}

/** Parse and strictly validate a raw popup envelope string, including typed `RES.state` hints. */
export function parsePopupEnvelope(raw: unknown): ParsePopupEnvelopeResult {
  const parsed = parse(raw);
  if (!parsed.ok) return parsed;
  const { msg } = parsed;
  if (msg.type === "RES" && !hasTypedState(msg)) {
    return { ok: false, reason: "Invalid RES.state", reasonCode: "invalid_envelope" };
  }
  return { ok: true, msg };
}
