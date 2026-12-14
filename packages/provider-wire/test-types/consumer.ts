// Types only: `npm run typecheck` checks what each side may and may not write. It isn't run.
import { POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION, RPC_METHODS, encodePopupEnvelope, isPopupMethod, parsePopupEnvelope, type PopupMethod, type PopupReqMessage, type PopupWalletStateHint, type RpcMethod } from "@dusk-network/provider-wire";

const base = { boot: "", protocol: POPUP_PROTOCOL_ID, requestId: "", sessionId: "", v: POPUP_PROTOCOL_VERSION } as const;
declare const typed: string;
const state: PopupWalletStateHint = { authorized: true, chainId: null };

encodePopupEnvelope({ ...base, ok: true, result: null, state, type: "RES" });
if (isPopupMethod(typed)) encodePopupEnvelope({ ...base, method: typed, type: "REQ" });
// @ts-expect-error a method is one of the popup's
encodePopupEnvelope({ ...base, method: typed, type: "REQ" });
// @ts-expect-error the popup doesn't carry chain reads
const balance: PopupMethod = "dusk_getPublicBalance";
// @ts-expect-error a failed answer has no result
encodePopupEnvelope({ ...base, error: { code: 1, message: "" }, ok: false, result: 1, type: "RES" });

const parsed = parsePopupEnvelope(typed);
// @ts-expect-error there's no message until it's read
void parsed.msg;
if (parsed.ok && parsed.msg.type === "REQ") {
  const req: PopupReqMessage = parsed.msg;
  // @ts-expect-error what a message carries is unknown until it's checked
  const params: object = req.params;
  // @ts-expect-error a message isn't changed
  req.method = "dusk_signAuth";
  void params;
}
if (parsed.ok && parsed.msg.type === "RES" && parsed.msg.state) {
  // @ts-expect-error nor is what a wallet says of itself checked
  const chainId: string = parsed.msg.state.chainId;
  void chainId;
}
const method: RpcMethod = "dusk_getPublicBalance";
const pinnable: boolean = RPC_METHODS[method].pinnable;
void [balance, pinnable];
