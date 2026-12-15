/**
 * `dusk.connect.popup` v1: the messages a dApp's page and the web wallet's
 * window post to each other. Each is one JSON string of at most 256 KiB,
 * with no `MessagePort`. Reading one bounds its size, depth, keys and
 * arrays, refuses keys that reach an object's prototype, and refuses any
 * field its type doesn't have. Both sides import this, and each reads what
 * it's sent with it: that one side wrote a message proves nothing to the
 * other.
 *
 * @module
 */

import { RPC_LIMITS, RPC_METHODS, isPopupMethod } from "./methods.ts";
import type { PopupMethod } from "./methods.ts";

/** Protocol identifier carried on every `dusk.connect.popup` wire envelope. */
export const POPUP_PROTOCOL_ID = "dusk.connect.popup";
/** Major protocol version number carried on every popup wire envelope. */
export const POPUP_PROTOCOL_VERSION = 1;
/** Maximum encoded popup envelope size in UTF-8 bytes (256 KiB). */
export const POPUP_MAX_ENVELOPE_BYTES: number = 256 * 1024;
/** Maximum allowed nesting depth for parsed popup JSON payloads. */
export const POPUP_MAX_JSON_DEPTH = 16;
/** Maximum allowed key count for any single JSON object in a popup envelope. */
export const POPUP_MAX_OBJECT_KEYS = 256;
/** Maximum allowed element count for any single JSON array in a popup envelope. */
export const POPUP_MAX_ARRAY_LENGTH = 1024;

/** The limits a wallet advertises over this transport: the provider's. */
export const POPUP_LIMITS: typeof RPC_LIMITS = RPC_LIMITS;

/** The chains the web wallet knows, and whose nodes its page's policy lets it reach. */
export const POPUP_KNOWN_CHAIN_IDS: ReadonlySet<string> = new Set(["dusk:0", "dusk:1", "dusk:2", "dusk:3"]);

/** The methods a REQ may name, to list them. What's read is checked with `isPopupMethod`. */
export const POPUP_INTERACTIVE_METHODS: ReadonlySet<string> = new Set(Object.keys(RPC_METHODS).filter(isPopupMethod));

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TOKEN = /^[0-9a-f]{32}$/;
const CLOSE_REASON = /^[a-z_]{1,32}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const encoder = new TextEncoder();

/** The account and the chain a dApp means a request for. */
export type PopupExpectedContext = Readonly<{ account?: string; chainId?: string }>;

/** What a wallet's window says of itself with an answer. The reader checks each field it uses: only that it's an object is checked here. */
export type PopupWalletStateHint = Readonly<{
  authorized?: boolean;
  walletVersion?: string;
  chainId?: string | null;
  nodeUrl?: string;
  networkName?: string;
  profiles?: ReadonlyArray<Readonly<{ profileId: string; account: string; shieldedAddress?: string; name?: string }>>;
}>;

/** Structured JSON-RPC / EIP-1193 error object carried on a failed `RES` envelope. */
export type PopupWireError = Readonly<{ code: number; message: string; data?: unknown }>;

/** `boot` is new each time the wallet's window loads, so a reloaded one is noticed. */
type Base = Readonly<{ protocol: typeof POPUP_PROTOCOL_ID; v: typeof POPUP_PROTOCOL_VERSION; boot: string }>;
type Session = Base & Readonly<{ sessionId: string }>;
type Request = Session & Readonly<{ requestId: string }>;

/** Handshake envelope sent by the wallet window once it is ready for requests. */
export type PopupReadyMessage = Base & Readonly<{ type: "READY" }>;
/** Request envelope sent by a dApp to invoke an interactive wallet RPC method. */
export type PopupReqMessage = Request & Readonly<{ type: "REQ"; method: PopupMethod; params?: unknown; expected?: PopupExpectedContext }>;
/** Response envelope sent by the wallet window carrying a result or error and optional state hints. */
export type PopupResMessage = Request &
  Readonly<{ type: "RES"; state?: Readonly<Record<string, unknown>> }> &
  (Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; error: PopupWireError }>);
/** Liveness check envelope sent over an active popup session. */
export type PopupPingMessage = Request & Readonly<{ type: "PING"; nonce: string }>;
/** Liveness reply envelope echoing a `PING` nonce. */
export type PopupPongMessage = Request & Readonly<{ type: "PONG"; nonce: string }>;
/** Session termination envelope announcing why a popup channel is closing. */
export type PopupCloseMessage = Session & Readonly<{ type: "CLOSE"; reason?: string }>;

/** Union of all valid `dusk.connect.popup` v1 wire envelopes. */
export type PopupEnvelope = PopupReadyMessage | PopupReqMessage | PopupResMessage | PopupPingMessage | PopupPongMessage | PopupCloseMessage;
/** Discriminant naming the type of a {@link PopupEnvelope}. */
export type PopupMessageType = PopupEnvelope["type"];

/**
 * Why a message isn't read. The two about a method come only after the rest
 * of the message is found right, so a wallet can answer such a request by
 * its ID.
 */
export type PopupParseFailure = "invalid_envelope" | "invalid_method_type" | "unsupported_method";

/** Result returned by {@link parsePopupEnvelope}, either a validated envelope or a structured refusal. */
export type ParsePopupEnvelopeResult =
  | Readonly<{ ok: true; msg: PopupEnvelope }>
  | Readonly<{ ok: false; reasonCode: PopupParseFailure; reason: string }>;

type Plain = Record<string, unknown>;

const REQUEST_KEYS = ["sessionId", "requestId"];

/** The fields each type can have. */
const FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    READY: [],
    REQ: [...REQUEST_KEYS, "method", "params", "expected"],
    RES: [...REQUEST_KEYS, "ok", "result", "error", "state"],
    PING: [...REQUEST_KEYS, "nonce"],
    PONG: [...REQUEST_KEYS, "nonce"],
    CLOSE: ["sessionId", "reason"],
  } satisfies Record<PopupMessageType, string[]>).map(([type, fields]) => [type, new Set(["protocol", "v", "type", "boot", ...fields])])
);

/** A new random token, 128 bits in hex, for a `boot`, a session or a nonce. */
export function randomHex16(): string {
  const { crypto } = globalThis;

  if (typeof crypto?.getRandomValues !== "function") throw new Error("Web Crypto getRandomValues is required for popup session tokens");

  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** How many bytes a text is in UTF-8. */
export const utf8ByteLength = (text: string): number => encoder.encode(text).byteLength;

const isPlain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value);

/** An object with these fields and no prototype, so no key of a message, or missing from it, finds anything of `Object`'s. */
function bare<T extends object>(fields: T): T {
  const empty: object = Object.create(null);

  return Object.assign(empty, fields);
}

/** A JSON object again, within the bounds, and without a prototype, as every object in it. Throws an Error that says what's out of bounds. */
function sanitize(object: Plain, depth = 0): Plain {
  const keys = Object.keys(object);

  if (keys.length > POPUP_MAX_OBJECT_KEYS) throw new Error("Envelope object exceeds maximum key count");

  const clean: Plain = bare({});

  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`Forbidden key in envelope: ${key}`);
    clean[key] = sanitizeValue(object[key], depth + 1);
  }

  return clean;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > POPUP_MAX_JSON_DEPTH) throw new Error("Envelope exceeds maximum nesting depth");
  // JSON has no such number, but 1e999 reads as one.
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite number in envelope");
  if (isPlain(value)) return sanitize(value, depth);
  if (!Array.isArray(value)) return value;
  if (value.length > POPUP_MAX_ARRAY_LENGTH) throw new Error("Envelope array exceeds maximum length");

  return value.map((item) => sanitizeValue(item, depth + 1));
}

/** A value from a message as plain objects and arrays, for callers who expect a prototype. */
export function toPlainJson(value: unknown, depth = 0): unknown {
  if (depth > POPUP_MAX_JSON_DEPTH) throw new Error("Value exceeds maximum nesting depth");
  if (Array.isArray(value)) return value.map((item) => toPlainJson(item, depth + 1));
  if (!isPlain(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !FORBIDDEN_KEYS.has(key))
      .map(([key, item]) => [key, toPlainJson(item, depth + 1)])
  );
}

const read = (msg: PopupEnvelope): ParsePopupEnvelopeResult => ({ msg: bare(msg), ok: true });
const fail = (reason: string, reasonCode: PopupParseFailure = "invalid_envelope"): ParsePopupEnvelopeResult => ({ ok: false, reason, reasonCode });

/** A message as the JSON string to post. Throws an Error for one `parsePopupEnvelope` wouldn't read. */
export function encodePopupEnvelope(msg: PopupEnvelope): string {
  const json = JSON.stringify(msg);

  if (typeof json !== "string") throw new Error("Envelope could not be serialized to JSON");

  const checked = parsePopupEnvelope(json);

  if (!checked.ok) throw new Error(`Invalid popup envelope: ${checked.reason}`);

  return json;
}

/**
 * A message from its JSON string, or why it isn't one; it never throws. Its
 * `params`, `result` and `state` are within the bounds and no more: their
 * reader checks what's in them.
 */
export function parsePopupEnvelope(raw: unknown): ParsePopupEnvelopeResult {
  if (typeof raw !== "string") return fail("Envelope payload must be a JSON string");
  // The first is quick, so a huge string isn't encoded to be measured.
  if (raw.length > POPUP_MAX_ENVELOPE_BYTES || utf8ByteLength(raw) > POPUP_MAX_ENVELOPE_BYTES) return fail("Envelope exceeds UTF-8 byte length limit");

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("Envelope is not valid JSON");
  }

  if (!isPlain(parsed)) return fail("Envelope must be a JSON object");

  let clean: Plain;

  try {
    clean = sanitize(parsed);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Envelope sanitization failed");
  }

  return readEnvelope(clean);
}

function readEnvelope(clean: Plain): ParsePopupEnvelopeResult {
  const { boot, nonce, reason, requestId, sessionId, type } = clean;

  if (clean.protocol !== POPUP_PROTOCOL_ID || clean.v !== POPUP_PROTOCOL_VERSION) return fail("Protocol or version mismatch");
  if (typeof type !== "string") return fail("Missing envelope type");

  const fields = FIELDS.get(type);

  if (!fields) return fail(`Unknown envelope type: ${type}`);

  for (const key of Object.keys(clean)) {
    if (!fields.has(key)) return fail(`Unexpected field "${key}" for ${type}`);
  }

  if (typeof boot !== "string" || !TOKEN.test(boot)) return fail("Invalid boot token");

  const base = { boot, protocol: POPUP_PROTOCOL_ID, v: POPUP_PROTOCOL_VERSION } as const;

  if (type === "READY") return read({ ...base, type });
  if (typeof sessionId !== "string" || !TOKEN.test(sessionId)) return fail("Invalid sessionId");

  if (type === "CLOSE") {
    if (reason === undefined) return read({ ...base, sessionId, type });
    if (typeof reason !== "string" || !CLOSE_REASON.test(reason)) return fail("Invalid CLOSE.reason token");

    return read({ ...base, reason, sessionId, type });
  }

  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return fail("Invalid requestId");

  const request = { ...base, requestId, sessionId };

  if (type === "PING" || type === "PONG") {
    if (typeof nonce !== "string" || !TOKEN.test(nonce)) return fail(`Invalid ${type}.nonce`);

    return read({ ...request, nonce, type });
  }

  return type === "REQ" ? readReq(clean, request) : readRes(clean, request);
}

function readReq({ expected, method, params }: Plain, request: Request): ParsePopupEnvelopeResult {
  // An object here has no prototype to be written as text by.
  if (typeof method !== "string") return fail(`Disallowed or unknown REQ.method: ${typeof method}`, "invalid_method_type");
  if (!isPopupMethod(method)) return fail(`Disallowed or unknown REQ.method: ${method}`, "unsupported_method");

  const context: { account?: string; chainId?: string } = bare({});

  if (expected !== undefined) {
    if (!isPlain(expected)) return fail("Invalid REQ.expected");

    for (const [key, value] of Object.entries(expected)) {
      if (key !== "chainId" && key !== "account") return fail(`Unexpected REQ.expected field "${key}"`);
      if (typeof value !== "string") return fail(`Invalid REQ.expected.${key}`);
      context[key] = value;
    }
  }

  return read({ ...request, method, type: "REQ", ...(expected === undefined ? {} : { expected: context }), ...(params === undefined ? {} : { params }) });
}

function readRes(clean: Plain, request: Request): ParsePopupEnvelopeResult {
  const { error, ok, result, state } = clean;

  if (typeof ok !== "boolean") return fail("Missing RES.ok boolean");
  if (state !== undefined && !isPlain(state)) return fail("Invalid RES.state");

  const answer = { ...request, type: "RES" as const, ...(state === undefined ? {} : { state }) };

  if (ok) {
    if (!Object.hasOwn(clean, "result")) return fail("Successful RES must include result");
    if (error !== undefined) return fail("Successful RES must not include error");

    return read({ ...answer, ok, result });
  }

  if (result !== undefined) return fail("Failed RES must not include result");
  if (!isPlain(error)) return fail("Invalid RES.error object");

  const { code, message } = error;

  if (typeof code !== "number" || !Number.isInteger(code) || typeof message !== "string") return fail("Invalid RES.error object");

  return read({ ...answer, error: bare({ ...error, code, message }), ok });
}
