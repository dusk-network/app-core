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

export * from "@dusk-network/provider-wire";
export * from "./provider.js";

// The SDK accepts dynamic request names and exposes typed state hints.
// provider-wire owns the protocol and leaves the contents of state unchecked.
export type PopupReqMessage = Omit<WireRequest, "method"> & { method: string };
export type PopupResMessage = WireResponse & { state?: PopupWalletStateHint };
export type PopupEnvelope = Exclude<WireEnvelope, WireRequest | WireResponse> | PopupReqMessage | PopupResMessage;
export type ParsePopupEnvelopeResult = Extract<WireResult, { ok: false }> | { ok: true; msg: PopupEnvelope };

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

export function parsePopupEnvelope(raw: unknown): ParsePopupEnvelopeResult {
  const parsed = parse(raw);
  if (!parsed.ok) return parsed;
  const { msg } = parsed;
  if (msg.type === "RES" && !hasTypedState(msg)) {
    return { ok: false, reason: "Invalid RES.state", reasonCode: "invalid_envelope" };
  }
  return { ok: true, msg };
}
