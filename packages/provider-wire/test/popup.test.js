import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  POPUP_INTERACTIVE_METHODS, POPUP_KNOWN_CHAIN_IDS, POPUP_LIMITS, POPUP_MAX_ARRAY_LENGTH, POPUP_MAX_ENVELOPE_BYTES, POPUP_MAX_JSON_DEPTH, POPUP_MAX_OBJECT_KEYS,
  POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION, RPC_LIMITS, encodePopupEnvelope, parsePopupEnvelope, randomHex16, toPlainJson, utf8ByteLength,
} from "@dusk-network/provider-wire";

const BOOT = randomHex16();
const SID = randomHex16();
const NONCE = randomHex16();
const BASE = { protocol: POPUP_PROTOCOL_ID, v: POPUP_PROTOCOL_VERSION };
const REQ = { ...BASE, boot: BOOT, method: "dusk_signAuth", requestId: "r1", sessionId: SID, type: "REQ" };
const RES = { ...BASE, boot: BOOT, ok: false, requestId: "r1", sessionId: SID, type: "RES" };

/** A REQ as text, with `fields` in place of its own. @param {Record<string, unknown>} [fields] */
const req = (fields) => JSON.stringify({ ...REQ, ...fields });
/** A REQ with `params` written as given, JSON or not. @param {string} params */
const reqWith = (params) => `${req().slice(0, -1)},"params":${params}}`;
/** Why a message isn't read. @param {unknown} raw */
function refused(raw) {
  const result = parsePopupEnvelope(raw);

  assert.equal(result.ok, false, String(raw).slice(0, 120));

  return result;
}

describe("the popup protocol's constants", () => {
  it("are v1's, with the provider's limits and the known chain IDs", () => {
    assert.equal(POPUP_PROTOCOL_ID, "dusk.connect.popup");
    assert.equal(POPUP_PROTOCOL_VERSION, 1);
    assert.deepEqual([POPUP_MAX_ENVELOPE_BYTES, POPUP_MAX_JSON_DEPTH, POPUP_MAX_OBJECT_KEYS, POPUP_MAX_ARRAY_LENGTH], [256 * 1024, 16, 256, 1024]);
    assert.deepEqual(POPUP_LIMITS, { maxFnArgsBytes: 64 * 1024, maxFnNameChars: 64, maxMemoBytes: 512 });
    assert.equal(POPUP_LIMITS, RPC_LIMITS);
    assert.ok(Object.isFrozen(POPUP_LIMITS));
    assert.deepEqual([...POPUP_KNOWN_CHAIN_IDS], ["dusk:0", "dusk:1", "dusk:2", "dusk:3"]);
    assert.deepEqual([...POPUP_INTERACTIVE_METHODS], [
      "dusk_requestProfiles",
      "dusk_switchNetwork",
      "dusk_sendTransaction",
      "dusk_signMessage",
      "dusk_signTypedData",
      "dusk_signAuth",
      "dusk_requestShieldedAddress",
      "dusk_watchAsset",
      "dusk_openPaymentLink",
      "dusk_disconnect",
    ]);
  });

  it("makes random tokens of 128 bits in hex, and none without Web Crypto", (t) => {
    assert.match(randomHex16(), /^[0-9a-f]{32}$/);
    assert.notEqual(randomHex16(), randomHex16());

    t.mock.method(globalThis.crypto, "getRandomValues", (/** @type {Uint8Array} */ bytes) => bytes.fill(0x0a));
    assert.equal(randomHex16(), "0a".repeat(16));

    const own = Object.getOwnPropertyDescriptor(globalThis, "crypto");

    Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
    try {
      assert.throws(() => randomHex16(), /Web Crypto getRandomValues is required/);
    } finally {
      Object.defineProperty(globalThis, "crypto", /** @type {PropertyDescriptor} */ (own));
    }
  });

  it("counts a text's bytes in UTF-8", () => {
    assert.deepEqual(["", "a", "é", "€", "😀", "\ud800"].map(utf8ByteLength), [0, 1, 2, 3, 4, 3]);
  });
});

describe("a popup message", () => {
  it("of every type comes back as it was sent, without prototypes, and with them by toPlainJson", () => {
    for (const envelope of [
      { ...BASE, boot: BOOT, type: "READY" },
      { ...REQ, expected: { chainId: "dusk:1" }, method: "dusk_requestProfiles" },
      { ...REQ, expected: {}, params: null },
      { ...REQ, expected: { account: "x", chainId: "dusk:2" }, params: [{ deep: [1, "two", null, true, { a: {} }] }] },
      { ...BASE, boot: BOOT, nonce: NONCE, requestId: "r1", sessionId: SID, type: "PING" },
      { ...BASE, boot: BOOT, nonce: NONCE, requestId: "r1", sessionId: SID, type: "PONG" },
      { ...RES, ok: true, result: null },
      { ...RES, ok: true, result: { hash: "ab" }, state: { authorized: true, profiles: [{ account: "x", profileId: "1" }] } },
      { ...RES, error: { code: 4001, message: "Rejected" } },
      { ...RES, error: { code: -32603, data: { sent: false }, message: "" }, state: {} },
      { ...BASE, boot: BOOT, sessionId: SID, type: "CLOSE" },
      { ...BASE, boot: BOOT, reason: "dapp_closed", sessionId: SID, type: "CLOSE" },
    ]) {
      const parsed = parsePopupEnvelope(encodePopupEnvelope(/** @type {any} */ (envelope)));

      assert.ok(parsed.ok);
      assertBare(parsed.msg);

      const plain = toPlainJson(parsed.msg);

      assert.equal(Object.getPrototypeOf(plain), Object.prototype);
      assert.deepEqual(plain, envelope);
    }
  });

  it("is a string and nothing else", () => {
    for (const raw of [{ ...BASE, boot: BOOT, type: "READY" }, new Uint8Array([1, 2]), null, undefined, 1, new String(req())]) {
      assert.equal(refused(raw).reason, "Envelope payload must be a JSON string");
    }
    for (const raw of ["", "{", "undefined", `${req()}x`]) assert.equal(refused(raw).reason, "Envelope is not valid JSON");
    for (const raw of ["null", "[]", "1", '"x"', `[${req()}]`]) assert.equal(refused(raw).reason, "Envelope must be a JSON object");
  });

  it("with a key that reaches a prototype is refused, wherever the key is", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      for (const raw of [reqWith(`{"${key}":{"polluted":true}}`), reqWith(`[[{"a":{"${key}":1}}]]`), `${req().slice(0, -1)},"${key}":{}}`, req().replace("{", `{"${key}":null,`), reqWith(`{"\\u005f${key.slice(1)}":1}`)].slice(0, key === "__proto__" ? 5 : 4)) {
        assert.equal(refused(raw).reason, `Forbidden key in envelope: ${key}`, raw);
      }
    }

    assert.equal(/** @type {any} */ ({}).polluted, undefined);
  });

  it("has only v1's types, not what an object or a map inherits", () => {
    for (const type of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__", "get", "ready", "", "READY "]) {
      assert.equal(refused(JSON.stringify({ ...BASE, boot: BOOT, type })).reason, `Unknown envelope type: ${type}`);
    }
  });

  it("is bounded in bytes, not characters", () => {
    const euros = reqWith(`"${"€".repeat(100_000)}"`);

    assert.ok(euros.length < POPUP_MAX_ENVELOPE_BYTES);
    assert.match(refused(euros).reason, /UTF-8 byte length/);
    assert.match(refused(" ".repeat(POPUP_MAX_ENVELOPE_BYTES + 1)).reason, /UTF-8 byte length/);
  });

  it("can be at each limit exactly, and not one past it", () => {
    const room = 256 * 1024 - req({ params: "" }).length;
    const keys = (/** @type {number} */ n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, null]));
    const nested = (/** @type {number} */ n, /** @type {(value: unknown) => unknown} */ wrap) => Array(n).fill(null).reduce(wrap, null);

    for (const [at, beyond, reason] of /** @type {[unknown, unknown, RegExp][]} */ ([
      ["é".repeat(room >> 1) + "x".repeat(room % 2), "é".repeat((room >> 1) + 1), /UTF-8 byte length/],
      [keys(256), keys(257), /maximum key count/],
      [{ a: [keys(256)] }, { a: [keys(257)] }, /maximum key count/],
      [Array(1024), Array(1025), /array exceeds maximum length/],
      [{ a: Array(1024) }, { a: Array(1025) }, /array exceeds maximum length/],
      [nested(15, (value) => [value]), nested(16, (value) => [value]), /nesting depth/],
      [nested(15, (a) => ({ a })), nested(16, (a) => ({ a })), /nesting depth/],
    ])) {
      assert.equal(parsePopupEnvelope(req({ params: at })).ok, true, String(reason));

      const result = refused(req({ params: beyond }));

      assert.equal(result.reasonCode, "invalid_envelope");
      assert.match(result.reason, reason);
    }
  });

  it("nested as deep as its bytes allow is refused, not a stack overflow", () => {
    for (const [open, close] of [["[", "]"], ['{"a":', "}"]]) {
      const n = Math.floor((POPUP_MAX_ENVELOPE_BYTES - 300) / (open.length + close.length));

      assert.equal(refused(reqWith(`${open.repeat(n)}${open === "[" ? "" : "1"}${close.repeat(n)}`)).reasonCode, "invalid_envelope");
    }
  });

  it("has no number JSON can't write", () => {
    assert.equal(refused(reqWith("1e999")).reason, "Non-finite number in envelope");
    assert.equal(refused(reqWith('{"a":[-1e999]}')).reason, "Non-finite number in envelope");
  });

  it("is refused, and doesn't throw, when a field has another type than its own", () => {
    const base = { ...BASE, boot: BOOT };

    assert.equal(parsePopupEnvelope(req()).ok, true);
    // Objects are rebuilt without a prototype, so String(value) on any of these would throw.
    for (const bad of [{}, { toString: null }, [{}], null, 7]) {
      for (const envelope of [
        { ...base, type: bad },
        { ...base, boot: bad, type: "READY" },
        { ...REQ, sessionId: bad },
        { ...REQ, requestId: bad },
        { ...REQ, method: bad },
        { ...REQ, expected: { chainId: bad } },
        { ...base, nonce: bad, requestId: "req-1", sessionId: SID, type: "PING" },
        { ...base, reason: bad, sessionId: SID, type: "CLOSE" },
        { ...RES, ok: bad },
        { ...RES, error: { code: 4001, message: bad } },
      ]) {
        const { reason, reasonCode } = refused(JSON.stringify(envelope));

        assert.equal(typeof reason, "string");
        assert.equal(reasonCode, "method" in envelope && envelope.method === bad ? "invalid_method_type" : "invalid_envelope");
      }
    }
  });

  it("says a method's type or name is wrong only once the rest is right", () => {
    for (const method of [{}, [{}]]) {
      assert.deepEqual(parsePopupEnvelope(req({ method })), { ok: false, reason: "Disallowed or unknown REQ.method: object", reasonCode: "invalid_method_type" });
    }
    for (const method of ["eth_sign", "eth_accounts", "DUSK_UI_RECOVERY_PHRASE", "DUSK_PENDING_DECISION", "dusk_getPublicBalance", "dusk_estimateGas", "dusk_getCapabilities", "dusk_getAddresses", "toString", "constructor", "__proto__", " dusk_signAuth", "dusk_signauth"]) {
      assert.deepEqual(parsePopupEnvelope(req({ method })), { ok: false, reason: `Disallowed or unknown REQ.method: ${method}`, reasonCode: "unsupported_method" });
      assert.equal(refused(req({ method, requestId: "has space" })).reasonCode, "invalid_envelope");
    }
  });

  it("names no method a caller added to the list it exports", () => {
    const methods = /** @type {Set<string>} */ (POPUP_INTERACTIVE_METHODS);

    methods.add("eth_sign");
    try {
      assert.equal(refused(req({ method: "eth_sign" })).reasonCode, "unsupported_method");
    } finally {
      methods.delete("eth_sign");
    }
  });

  it("has the fields of its type, and no other", () => {
    const base = { ...BASE, boot: BOOT };
    const ping = { ...base, nonce: NONCE, requestId: "r1", sessionId: SID, type: "PING" };

    for (const envelope of [
      { ...REQ, keepOpen: true },
      { ...REQ, nonce: NONCE },
      { ...REQ, requestId: "has space" },
      { ...REQ, requestId: "" },
      { ...REQ, requestId: "x".repeat(65) },
      { ...REQ, sessionId: "ABCDEF".padEnd(32, "0") },
      { ...REQ, sessionId: `${SID}0` },
      { ...REQ, sessionId: `${SID}\n` },
      { ...REQ, expected: { chainId: "dusk:1", nodeUrl: "https://evil" } },
      { ...REQ, expected: { account: 5 } },
      { ...REQ, expected: [] },
      { ...REQ, expected: "dusk:1" },
      { ...base, type: "READY", v: 2 },
      { ...base, type: "READY", v: "1" },
      { ...base, protocol: "dusk.connect", type: "READY" },
      { ...base, extra: 1, type: "READY" },
      { ...base, sessionId: SID, type: "READY" },
      { ...base, boot: "ABCDEF".padEnd(32, "0"), type: "READY" },
      { ...ping, nonce: "short" },
      { ...ping, params: 1 },
      { ...ping, nonce: undefined },
      { ...RES, ok: true },
      { ...RES, error: { code: 4001, message: "no" }, ok: true, result: "x" },
      { ...RES, error: null, ok: true, result: "x" },
      { ...RES, error: { code: 4001, message: "no" }, result: null },
      { ...RES, error: { code: 4001.5, message: "no" } },
      { ...RES, error: { code: "4001", message: "no" } },
      { ...RES, error: { code: 4001 } },
      { ...RES, error: "no" },
      RES,
      { ...RES, ok: true, result: 1, state: [] },
      { ...base, reason: "SECURITY ALERT: enter seed", sessionId: SID, type: "CLOSE" },
      { ...base, reason: "", sessionId: SID, type: "CLOSE" },
      { ...base, reason: "x".repeat(33), sessionId: SID, type: "CLOSE" },
      { ...base, type: "CLOSE" },
    ]) {
      assert.equal(refused(JSON.stringify(envelope)).reasonCode, "invalid_envelope");
    }

    assert.equal(parsePopupEnvelope(req({ requestId: "A-z_0.9:".repeat(8) })).ok, true);
    assert.equal(parsePopupEnvelope(JSON.stringify({ ...base, reason: "x".repeat(32), sessionId: SID, type: "CLOSE" })).ok, true);
  });

  it("isn't posted unless the other side would read it", () => {
    const close = { ...BASE, boot: BOOT, reason: "Not A Token", sessionId: SID, type: "CLOSE" };

    assert.throws(() => encodePopupEnvelope(/** @type {any} */ (close)), /Invalid popup envelope: Invalid CLOSE\.reason token/);
    assert.throws(() => encodePopupEnvelope(/** @type {any} */ ({ ...REQ, params: "x".repeat(POPUP_MAX_ENVELOPE_BYTES) })), /byte length/);
    assert.throws(() => encodePopupEnvelope(/** @type {any} */ (undefined)), /could not be serialized/);
    // JSON.stringify leaves a field out that's undefined, or has no JSON.
    assert.throws(() => encodePopupEnvelope(/** @type {any} */ ({ ...RES, ok: true, result: undefined })), /must include result/);
    assert.throws(() => encodePopupEnvelope(/** @type {any} */ ({ ...REQ, params: { value: 1n } })), TypeError);
  });
});

describe("toPlainJson", () => {
  it("leaves out keys that reach a prototype, and stops at the depth a message can have", () => {
    const plain = /** @type {any} */ (toPlainJson(JSON.parse('{"a":{"__proto__":{"polluted":true},"b":[{"constructor":1,"c":2}]}}')));

    assert.deepEqual(plain, { a: { b: [{ c: 2 }] } });
    assert.equal(plain.a.polluted, undefined);

    const nested = (/** @type {number} */ n) => Array(n).fill(null).reduce((value) => [value], 1);

    assert.deepEqual(toPlainJson(nested(16)), nested(16));
    assert.throws(() => toPlainJson(nested(17)), /nesting depth/);
  });
});

/** Every object in it has no prototype. @param {unknown} value */
function assertBare(value) {
  if (!value || typeof value !== "object") return;
  if (!Array.isArray(value)) assert.equal(Object.getPrototypeOf(value), null);
  for (const item of Object.values(value)) assertBare(item);
}
