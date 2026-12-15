/**
 * The provider's methods, as a dApp calls them and a wallet answers them.
 *
 * @module
 */

export type RpcMethod =
  | "dusk_getCapabilities"
  | "dusk_chainId"
  | "dusk_profiles"
  | "dusk_getPublicBalance"
  | "dusk_estimateGas"
  | "dusk_requestProfiles"
  | "dusk_switchNetwork"
  | "dusk_sendTransaction"
  | "dusk_signMessage"
  | "dusk_signTypedData"
  | "dusk_signAuth"
  | "dusk_requestShieldedAddress"
  | "dusk_watchAsset"
  | "dusk_openPaymentLink"
  | "dusk_disconnect";

/** The methods the web wallet's window answers. */
export type PopupMethod = Exclude<
  RpcMethod,
  "dusk_getCapabilities" | "dusk_chainId" | "dusk_profiles" | "dusk_getPublicBalance" | "dusk_estimateGas"
>;

/** Metadata describing connection, pinning, popup routing, and completion semantics for an RPC method. */
export type RpcMethodDescriptor = Readonly<{
  /** Whether only a site the wallet is connected to gets an answer. */
  needsConnection: boolean;
  /** Whether a request's `expected` account and chain are checked before the person is asked, and again before it's done. */
  pinnable: boolean;
  /**
   * Who answers it over the popup transport: "window", the wallet's window;
   * "page", the dApp's own side, from what the window last said; "none",
   * refused as unsupported (4200), for the dApp to ask a node instead.
   */
  popup: "window" | "page" | "none";
  /** Whether the wallet's window is done once it has answered it. */
  terminal: boolean;
}>;

const page: RpcMethodDescriptor = Object.freeze({ needsConnection: false, pinnable: false, popup: "page", terminal: false });
const read: RpcMethodDescriptor = Object.freeze({ needsConnection: true, pinnable: false, popup: "none", terminal: false });
const asked: RpcMethodDescriptor = Object.freeze({ needsConnection: false, pinnable: false, popup: "window", terminal: false });
const connected: RpcMethodDescriptor = Object.freeze({ ...asked, needsConnection: true });
/** A transaction or a signature: what the person approved is for one account on one chain. */
const signed: RpcMethodDescriptor = Object.freeze({ needsConnection: true, pinnable: true, popup: "window", terminal: true });

/** Every method a wallet supports. One that isn't here is unknown (-32601). */
export const RPC_METHODS: Readonly<Record<RpcMethod, RpcMethodDescriptor>> = Object.freeze({
  dusk_getCapabilities: page,
  dusk_chainId: page,
  dusk_profiles: page,
  dusk_getPublicBalance: read,
  dusk_estimateGas: read,
  dusk_requestProfiles: asked,
  dusk_switchNetwork: connected,
  dusk_sendTransaction: signed,
  dusk_signMessage: signed,
  dusk_signTypedData: signed,
  dusk_signAuth: signed,
  dusk_requestShieldedAddress: asked,
  dusk_watchAsset: connected,
  dusk_openPaymentLink: asked,
  dusk_disconnect: Object.freeze({ ...asked, terminal: true }),
});

/** Whether a wallet supports a method of this name. */
export const isRpcMethod = (method: unknown): method is RpcMethod => typeof method === "string" && Object.hasOwn(RPC_METHODS, method);

/** Whether the web wallet's window answers a method of this name. */
export const isPopupMethod = (method: unknown): method is PopupMethod => isRpcMethod(method) && RPC_METHODS[method].popup === "window";

/** What a dApp can ask `dusk_sendTransaction` for. */
export const RPC_TX_KINDS: readonly ["transfer", "contract_call"] = Object.freeze(["transfer", "contract_call"] as const);

/** The most a request may carry: the node's bounds on a call's arguments and a memo, and the wallet's on a function's name. */
export const RPC_LIMITS: Readonly<{ maxFnArgsBytes: number; maxFnNameChars: number; maxMemoBytes: number }> = Object.freeze({
  maxFnArgsBytes: 64 * 1024,
  maxFnNameChars: 64,
  maxMemoBytes: 512,
});

const codes = {
  USER_REJECTED: 4001,
  UNAUTHORIZED: 4100,
  UNSUPPORTED: 4200,
  DISCONNECTED: 4900,
  CHAIN_DISCONNECTED: 4901,
  REQUEST_PENDING: -32002,
  INVALID_PARAMS: -32602,
  METHOD_NOT_FOUND: -32601,
  INTERNAL: -32603,
} as const;

/** The codes of a wallet's errors: EIP-1193's, and JSON-RPC's. */
export const RPC_ERROR_CODES: Readonly<typeof codes> = Object.freeze(codes);

/** Page event name dispatched by dApps to request Dusk wallet provider announcements. */
export const REQUEST_PROVIDER_EVENT = "dusk:requestProvider";
/** Page event name dispatched by wallets to announce a Dusk provider. */
export const ANNOUNCE_PROVIDER_EVENT = "dusk:announceProvider";
