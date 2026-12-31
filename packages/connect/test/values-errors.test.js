import assert from "node:assert/strict";
import vm from "node:vm";
import { describe, it } from "node:test";
import { normalizeExpectedContext, normalizeNetwork, normalizeProfiles, normalizeTransactionParams } from "../dist/rpc.js";
import { SAMPLE_ACCOUNT_HEX } from "./fixture.js";
import {
  DuskError,
  ERROR_CODES,
  LUX_DECIMALS,
  LUX_SCALE,
  accountToHex,
  bytesToHex,
  formatLuxShort,
  formatLuxToDusk,
  hexToAccount,
  hexToBytes,
  isDuskError,
  isHexString,
  normalizeChainId,
  normalizeContractId,
  normalizeDuskName,
  normalizeNodeUrl,
  normalizeTxHash,
  parseDuskToLux,
  rpcError,
  toBytes,
  toDuskError,
} from "@dusk-network/connect";

describe("errors", () => {
  it("classifies wire error codes and data.reason into a single semantic DuskError", () => {
    for (const [code, reason] of [
      [ERROR_CODES.USER_REJECTED, "user_rejected"],
      [ERROR_CODES.UNAUTHORIZED, "unauthorized"],
      [ERROR_CODES.UNSUPPORTED, "unsupported"],
      [ERROR_CODES.METHOD_NOT_FOUND, "unsupported"],
      [ERROR_CODES.REQUEST_PENDING, "request_pending"],
      [ERROR_CODES.INVALID_PARAMS, "invalid_params"],
      [ERROR_CODES.DISCONNECTED, "disconnected"],
      [ERROR_CODES.CHAIN_DISCONNECTED, "disconnected"],
    ]) {
      assert.equal(rpcError(code, "failed").reason, reason);
    }
    for (const reason of [
      "outcome_unknown",
      "context_changed",
      "popup_blocked",
      "popup_blocked_cancelled",
      "request_timeout",
    ]) {
      const code = reason === "popup_blocked_cancelled" ? 4001 : 4900;
      assert.equal(rpcError(code, "failed", { reason }).reason, reason === "request_timeout" ? "timeout" : reason);
    }
    assert.equal(rpcError(-32603, "lost", { sent: "unknown", hash: "aa".repeat(32) }).reason, "outcome_unknown");
  });
  it("isDuskError is a strict guard while toDuskError unwraps cause chains up to 4 hops and guards cycles", () => {
    const root = new DuskError("outcome_unknown", "Uncertain", { code: 4900 });
    const w1 = new Error("wrap1", { cause: root });
    const w2 = new Error("wrap2", { cause: w1 });
    const w3 = new Error("wrap3", { cause: w2 });
    const w4 = new Error("wrap4", { cause: w3 });
    const w5 = new Error("wrap5", { cause: w4 });
    assert.equal(isDuskError(root, "outcome_unknown"), true);
    assert.equal(isDuskError(root, "timeout"), false);
    // Strict guard never lies about non-DuskError wrappers:
    assert.equal(isDuskError(w1), false);
    assert.equal(isDuskError(w4, "outcome_unknown"), false);
    // toDuskError unwraps nested DuskError up to 4 hops and stops beyond 4 hops:
    assert.equal(toDuskError(w4), root);
    assert.notEqual(toDuskError(w5), root);
    assert.equal(toDuskError(w5).reason, "internal");
    // toDuskError inherits inner wire code/data when outer wrapper has none:
    const wireWrapped = new Error("transport", {
      cause: { code: -32603, data: { sent: "unknown", hash: "bb".repeat(32) } },
    });
    const norm = toDuskError(wireWrapped);
    assert.equal(norm.reason, "outcome_unknown");
    assert.equal(norm.data?.hash, "bb".repeat(32));
    const cyclic = {};
    cyclic.cause = cyclic;
    assert.equal(isDuskError(cyclic), false);
    assert.equal(toDuskError(cyclic).reason, "internal");
  });
  it("prioritizes uncertain hops over misleading wrapper messages and unrelated hashes", () => {
    const hash = "cc".repeat(32);
    const data = { sent: "unknown", hash };
    const cause = { code: -32603, message: "Lost after handoff", data };
    const denied = { code: 4100, message: "Unauthorized" };
    const rejected = new DuskError("user_rejected", "User rejected", { code: 4001 });
    const check = (raw, expectedHash) => {
      const error = toDuskError(raw);
      assert.equal(error.reason, "outcome_unknown");
      assert.equal(error.submission, "unknown");
      assert.equal(error.code, 4900);
      assert.doesNotMatch(error.message, /rejected|not authorized|unauthorized/i);
      assert.equal(error.data?.hash, expectedHash);
    };
    for (const raw of [
      { code: 4900, message: "Broadcast status unknown", data: { ...data, reason: "outcome_unknown" }, cause: rejected },
      { ...denied, data: { detail: "unrelated" }, cause },
      { code: 4001, message: "User rejected", data },
      rpcError(4001, "User rejected", data),
      rpcError(4100, "Not authorized", data),
      { code: 4001, message: "User rejected", data: { ...data, reason: "outcome_unknown" } },
      { message: "User rejected", data },
    ])
      check(raw, hash);
    check(new DuskError("unauthorized", "Site not authorized", { code: 4100, submission: "unknown" }));
    check(
      Object.assign(new Error("Site not authorized"), {
        name: "DuskError",
        reason: "unauthorized",
        code: 4100,
        submission: "unknown",
      })
    );
    for (const outerHash of ["not-a-tx-hash", "ee".repeat(32)]) {
      const outer = { ...denied, data: { hash: outerHash } };
      check({ ...outer, cause }, hash);
      check({ ...outer, cause: { ...cause, data: { sent: "unknown" } } });
    }
  });
  it("toDuskError normalizes plain objects and preserves cause", () => {
    const raw = { code: 4900, message: "Context shifted", data: { reason: "context_changed" } };
    const normalized = toDuskError(raw);
    assert.ok(normalized instanceof DuskError);
    assert.equal(normalized.reason, "context_changed");
    assert.equal(normalized.code, 4900);
    assert.equal(normalized.cause, raw);
    assert.equal(toDuskError(normalized), normalized);
  });
  it("toDuskError handles null-prototype objects and ignores inherited Object.prototype reason keys", () => {
    const bare = Object.create(null);
    const normBare = toDuskError(bare);
    assert.ok(normBare instanceof DuskError);
    assert.equal(normBare.reason, "internal");
    assert.equal(normBare.message, "Unknown Dusk wallet error");
    const protoPoison = { code: 4900, message: "Odd reason", data: { reason: "constructor" } };
    const normProto = toDuskError(protoPoison);
    assert.equal(normProto.reason, "disconnected");
    assert.equal(typeof normProto.reason, "string");
    // Lazy string coercion: custom toString() is NOT invoked when a valid message already exists.
    let toStringCalls = 0;
    const withMsg = {
      message: "Keep this message",
      toString() {
        toStringCalls += 1;
        return "mutated";
      },
    };
    const normWithMsg = toDuskError(withMsg);
    assert.equal(normWithMsg.message, "Keep this message");
    assert.equal(toStringCalls, 0);
  });
});

describe("values & codecs", () => {
  it("normalizes uppercase, lowercase, 0x-prefixed, bare, and binary contract IDs", () => {
    const upper = "AB".repeat(32);
    const expected = `0x${"ab".repeat(32)}`;
    assert.equal(normalizeContractId(upper), expected);
    assert.equal(normalizeContractId(`0X${upper}`), expected);
    assert.equal(normalizeContractId(new Uint8Array(32).fill(0xab)), expected);
    assert.equal(normalizeContractId(new Array(32).fill(0xab)), expected);
    assert.throws(() => normalizeContractId("0x1234"), TypeError);
    assert.throws(() => normalizeContractId(new Uint8Array(31)), TypeError);
  });
  it("enforces strict 0..255 integer byte arrays and hex codecs", () => {
    assert.equal(isHexString("deadBEEF"), true);
    assert.equal(isHexString("abc"), false);
    assert.equal(bytesToHex(hexToBytes("0x01ff")), "01ff");
    assert.equal(bytesToHex(toBytes([0, 255])), "00ff");
    assert.equal(bytesToHex(vm.runInNewContext("new Uint8Array([1, 255]).buffer")), "01ff");
    assert.equal(bytesToHex(vm.runInNewContext("new Uint8Array([1, 255])")), "01ff");
    assert.deepEqual([...toBytes(vm.runInNewContext("new Uint8Array([1, 255]).buffer"))], [1, 255]);
    assert.deepEqual([...toBytes(vm.runInNewContext("new Uint8Array([1, 255])"))], [1, 255]);
    const own = Uint8Array.of(1, 255);
    assert.equal(toBytes(own), own);
    assert.ok(toBytes(vm.runInNewContext("new Uint8Array([1, 255])")) instanceof Uint8Array);
    const forged = Object.defineProperty(Uint16Array.of(1, 258), Symbol.toStringTag, { value: "Uint8Array" });
    for (const bad of [Uint16Array.of(1, 258), forged]) assert.throws(() => toBytes(bad), /Unsupported byte encoding/);
    for (const bad of [
      "0x01ff",
      "01ff",
      5,
      { length: 2, 0: 300 },
      new Set([256]),
      { [Symbol.toStringTag]: "ArrayBuffer", length: 32 },
    ]) {
      assert.throws(() => bytesToHex(bad));
    }
    assert.throws(() => toBytes({ [Symbol.toStringTag]: "ArrayBuffer", length: 32 }));
    assert.throws(() => bytesToHex([256]), RangeError);
    assert.throws(() => bytesToHex([-1]), RangeError);
    assert.throws(() => bytesToHex([1.5]), RangeError);
    assert.throws(() => toBytes("not-hex"));
  });
  it("round-trips 96-byte Moonlight Base58 accounts", () => {
    const acct = hexToAccount(SAMPLE_ACCOUNT_HEX);
    assert.equal(accountToHex(acct), SAMPLE_ACCOUNT_HEX);
    const zeroHex = `0x${"00".repeat(96)}`;
    assert.equal(accountToHex(hexToAccount(zeroHex)), zeroHex);
    assert.throws(() => accountToHex("0OIl-invalid"));
    assert.throws(() => hexToAccount("0x1234"));
  });
  it("parses and formats Lux/DUSK with exact u64 bounds", () => {
    assert.equal(LUX_DECIMALS, 9);
    assert.equal(LUX_SCALE, 1000000000n);
    assert.equal(parseDuskToLux("1.25"), "1250000000");
    assert.equal(parseDuskToLux("0.000000001"), "1");
    assert.throws(() => parseDuskToLux("0.0000000001"));
    assert.throws(() => parseDuskToLux("-1"));
    assert.throws(() => parseDuskToLux("99999999999999999999"), RangeError);
    assert.equal(formatLuxToDusk("1250000000"), "1.25");
    assert.equal(formatLuxShort("1", 4), "0.000000001");
    assert.equal(formatLuxShort("1234567890", 3), "1.234");
  });
  it("sanitizes nodeUrl, chainId, .dusk names, profiles, txHash, and expected context", () => {
    assert.equal(normalizeNodeUrl("https://testnet.nodes.dusk.network/"), "https://testnet.nodes.dusk.network");
    assert.equal(normalizeNodeUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");
    assert.equal(normalizeNodeUrl("http://example.com"), null);
    assert.equal(normalizeNodeUrl("https://user:pass@nodes.dusk.network"), null);
    assert.equal(normalizeNodeUrl("https://nodes.dusk.network?x=1"), null);
    assert.equal(normalizeChainId("DUSK:2"), "dusk:2");
    assert.equal(normalizeChainId("eip155:1"), null);
    assert.equal(normalizeTxHash(`0x${"AA".repeat(32)}`), "aa".repeat(32));
    assert.throws(() => normalizeTxHash("short"), TypeError);
    assert.equal(normalizeDuskName("alice.dusk"), "alice.dusk");
    assert.equal(normalizeDuskName("a.b.c.d.dusk"), "a.b.c.d.dusk");
    assert.equal(normalizeDuskName("Alice.dusk"), null);
    assert.equal(normalizeDuskName("-bad.dusk"), null);
    assert.equal(normalizeDuskName("a.b.c.d.e.dusk"), null);
    const profiles = normalizeProfiles([
      { profileId: "p0", account: "acct0", name: "Alice.dusk", shieldedAddress: "sh0" },
      { profileId: "p1", account: "acct1", name: "bob.dusk" },
    ]);
    assert.equal(profiles[0]?.name, undefined);
    assert.equal(profiles[1]?.name, "bob.dusk");
    assert.deepEqual(normalizeNetwork({ chainId: "dusk:2", nodeUrl: "http://evil.com" }), {
      chainId: "dusk:2",
    });
    assert.deepEqual(normalizeExpectedContext({ chainId: "DUSK:2", account: " acct0 " }), {
      chainId: "dusk:2",
      account: "acct0",
    });
    assert.throws(() => normalizeExpectedContext({ chainId: "bad" }), DuskError);
    for (const falsyBad of [null, false, 0, ""]) {
      assert.throws(() => normalizeExpectedContext(falsyBad), DuskError);
    }
    assert.equal(normalizeExpectedContext(undefined), undefined);
  });
  it("normalizes transaction params once and strips expected before wire dispatch", () => {
    const wire = normalizeTransactionParams({
      kind: "contract_call",
      privacy: "public",
      contractId: "AB".repeat(32),
      fnName: "transfer",
      fnArgs: new Uint8Array([1, 2, 3]),
      amount: 10n,
      expected: { chainId: "dusk:2", account: "acct0" },
    });
    assert.deepEqual(wire, {
      kind: "contract_call",
      privacy: "public",
      contractId: `0x${"ab".repeat(32)}`,
      fnName: "transfer",
      fnArgs: "0x010203",
      amount: "10",
    });
    assert.equal("expected" in wire, false);
    assert.throws(
      () =>
        normalizeTransactionParams({
          kind: "transfer",
          privacy: "unknown",
          to: "addr",
          amount: "1",
        }),
      DuskError
    );
    assert.throws(
      () =>
        normalizeTransactionParams({
          kind: "contract_call",
          privacy: "public",
          contractId: "AB".repeat(32),
          fnName: "transfer",
          memo: "not-allowed",
        }),
      DuskError
    );
  });
});
