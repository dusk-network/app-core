import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { it } from "node:test";
import vm from "node:vm";
import { fromHex, toHex } from "@dusk-network/primitives";
import * as c from "@dusk-network/contracts";

const file = (path) => new URL(path, import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(file(name)));
const g = fixture("./golden.json");
const { reads, vectors } = fixture("../../../test/fixtures/duskevm-withdrawal-vectors.json");
const payload = fromHex(g["portal.proveWithdrawalTransaction"]);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// A controllable ABI boundary for lengths and statuses that a working Rust driver won't produce.
function install(t) {
  const memory = new WebAssembly.Memory({ initial: 40 });
  const active = new Set();
  const sizes = [];
  let next = 8;
  const alloc = (length) => {
    const ptr = next;
    next += Math.max(length, 1);
    active.add(ptr);
    return ptr;
  };
  const write = (ptr, data) => {
    new DataView(memory.buffer).setUint32(ptr, data.length, true);
    new Uint8Array(memory.buffer, ptr + 4, data.length).set(data);
    return 0;
  };
  const state = { text: "", error: "", code: 0, init: 0, active, sizes };
  const output = (out, size) => {
    sizes.push(size);
    if (state.code) return state.code;
    if (state.overflow) {
      new DataView(memory.buffer).setUint32(out, size - 3, true);
      return 0;
    }
    memory.grow(1);
    return write(out, new TextEncoder().encode(state.text));
  };
  const call = (name, length, ptr, len, out, size) => {
    const method = new TextDecoder().decode(new Uint8Array(memory.buffer, name, length));
    if (method === "proveWithdrawalTransaction") return write(out, state.proof);
    assert.equal(method, "méthod");
    assert.deepEqual([...new Uint8Array(memory.buffer, ptr, len)], [49]);
    return output(out, size);
  };
  const exports = {
    memory, alloc, dealloc(ptr) { assert.ok(active.delete(ptr)); next = ptr; },
    init() { state.init++; }, encode_input_fn: call, encode_output_fn: call,
    decode_input_fn: call, decode_output_fn: call, decode_event: call, get_schema: output, get_version: output,
    get_last_error: (out) => write(out, new TextEncoder().encode(state.error)),
  };
  state.instantiate = t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
  return state;
}

it("compiles bytes from any realm or an ArrayBuffer, and refuses other views", async (t) => {
  const { instantiate } = install(t);
  for (const given of [Uint8Array.of(1, 2), Uint8Array.of(1, 2).buffer, vm.runInNewContext("Uint8Array.of(1, 2)"), vm.runInNewContext("Uint8Array.of(1, 2).buffer")]) {
    await c.loadWasmDataDriver(given);
    assert.deepEqual(instantiate.mock.calls.at(-1).arguments[0], Uint8Array.of(1, 2));
  }
  const forged = Object.defineProperty(Uint16Array.of(1, 258), Symbol.toStringTag, { value: "Uint8Array" });
  for (const given of [Uint16Array.of(1, 258), forged, new DataView(new ArrayBuffer(2))]) {
    await assert.rejects(c.loadWasmDataDriver(given), { name: "TypeError", message: "Expected bytes" });
  }
  assert.equal(instantiate.mock.callCount(), 4);
});

it("retains bare u64 and signed integers in every JSON decoder across memory growth", async (t) => {
  const state = install(t);
  const driver = await c.loadWasmDataDriver(new Uint8Array());
  assert.equal(state.init, 0);
  driver.init();
  assert.equal(state.init, 1);
  state.text = String.raw`[9007199254740993,18446744073709551615,-9007199254740992,9007199254740991,1.5,1e-9,-0,"\"42\""]`;
  const expected = ["9007199254740993", "18446744073709551615", "-9007199254740992", 9007199254740991, 1.5, 1e-9, -0, '"42"'];
  for (const fn of ["decodeInputFn", "decodeOutputFn", "decodeEvent", "getSchema"]) {
    assert.deepEqual(driver[fn]("méthod", Uint8Array.of(49)), expected);
  }
  for (const fn of ["decodeInputFn", "decodeOutputFn", "decodeEvent"]) {
    assert.deepEqual(driver[fn]("méthod", vm.runInNewContext("Uint8Array.of(49)")), expected);
    assert.throws(() => driver[fn]("méthod", Uint16Array.of(49 + 256)), { name: "TypeError", message: "Expected bytes" });
  }
  for (const fn of ["encodeInputFn", "encodeOutputFn"]) assert.deepEqual(driver[fn]("méthod", "1"), new TextEncoder().encode(state.text));
  for (state.text of ['{"a":{"constructor":0}}', '{"a":1,"a":2}', '{9007199254740993:1}', "09007199254740993"]) {
    assert.throws(() => driver.getSchema(), SyntaxError);
  }
  assert.equal(state.active.size, 0);
  assert.throws(() => c.encodeProveWithdrawalTransactionWithDriver(driver, c.decodeProveWithdrawalTransaction(payload)), /pinned/);
  assert.equal(c.encodeDriverJson([1n, 18446744073709551615n]), "[1,18446744073709551615]");
  assert.equal(c.driverJson([1n]), '["1"]');
  assert.throws(() => c.encodeDriverJson(2 ** 53));
});

it("refuses a pinned encoder that changes a proof node, index, root word or party", async (t) => {
  const state = install(t);
  const bytes = new Uint8Array(8);
  const driver = await c.loadWasmDataDriver(bytes, { sha256: sha256(bytes) });
  const expected = c.decodeProveWithdrawalTransaction(payload);
  state.proof = payload;
  assert.deepEqual(c.encodeProveWithdrawalTransactionWithDriver(driver, expected), payload);
  for (const at of [0, 3, 5, 27, 28, 60, 92, 124, 156, 188, 220, 252, 292, 312]) {
    state.proof = payload.slice();
    state.proof[at] ^= 1;
    assert.throws(() => c.encodeProveWithdrawalTransactionWithDriver(driver, expected), /readback mismatch/);
  }
  assert.equal(state.active.size, 0);
});

it("caps buffer retries, checks the length prefix, propagates refusal text and frees on every exit", async (t) => {
  const state = install(t);
  const driver = await c.loadWasmDataDriver(new Uint8Array());
  const call = () => driver.encodeInputFn("méthod", "1");
  Object.assign(state, { code: 2, error: "output buffer too small" });
  assert.throws(call, /output buffer too small/);
  assert.deepEqual(state.sizes, [64, 128, 256, 512, 1024, 2048].map((n) => n * 1024));
  state.error = "refused";
  assert.throws(call, /refused/);
  assert.equal(state.sizes.length, 7);
  Object.assign(state, { code: 0, overflow: true });
  assert.throws(call, /Invalid output size/);
  assert.equal(state.active.size, 0);
});

it("verifies private subviews before instantiation and evicts failed URL and digest loads", async (t) => {
  const state = install(t);
  const data = Uint8Array.of(0, 1, 2, 0).subarray(1, 3);
  const fetch = t.mock.fn(async () => new Response(data));
  const loader = c.createDriverLoader({ fetch });
  const pin = sha256(data);
  for (const bad of [undefined, "", "0", "0".repeat(63), null]) await assert.rejects(loader("d", bad));
  assert.equal(fetch.mock.callCount(), 0);
  for (let i = 0; i < 2; i++) await assert.rejects(loader("d", "0".repeat(64)), /mismatch/);
  assert.equal(state.instantiate.mock.callCount(), 0);
  const pending = loader("d", pin);
  assert.equal(loader("d", pin.toUpperCase()), pending);
  await pending;
  assert.equal(fetch.mock.callCount(), 3);
  const isolated = c.loadWasmDataDriver(data, { sha256: pin });
  data.fill(0);
  await isolated;
  assert.deepEqual(state.instantiate.mock.calls[1].arguments[0], Uint8Array.of(1, 2));
});

function driverPath(name, repo = "bridge-frontend") {
  const local = file("../../../test/fixtures/drivers/" + name + ".wasm");
  return existsSync(local) ? local : file("../../../../" + repo + "/public/drivers/" + name + ".wasm");
}

async function driver(path, sha256) {
  const loaded = await c.loadWasmDataDriver(readFileSync(path), { sha256 });
  loaded.init();
  return loaded;
}

const portal = driverPath("optimism_portal_dd_opt");
const factory = driverPath("dispute_game_factory_dd_opt");

it("replays recorded claims and proves byte-for-byte with the pinned Portal", { skip: !process.env.CI && !existsSync(portal) }, async () => {
  const portalPin = "9220bf0e96f8d1d20ae8c56459c75d402045bb0fa63851b9413c7db57749b360";
  const d = await driver(portal, portalPin);
  assert.equal(d.encodeOutputFn, undefined);
  assert.throws(
    () => c.encodeProveWithdrawalTransactionWithDriver(d, c.decodeProveWithdrawalTransaction(payload), { sha256: "0".repeat(64) }),
    /expected pin/
  );
  // Reject non-zero alignment padding in emitted proof signing bytes.
  const dirty = {
    ...d,
    encodeInputFn: (...args) => {
      const encoded = d.encodeInputFn(...args).slice();
      encoded[5] = 0x01; // padding byte between proof node bytes (0..5) and node headers (8..)
      return encoded;
    },
  };
  assert.throws(() => c.encodeProveWithdrawalTransactionWithDriver(dirty, c.decodeProveWithdrawalTransaction(payload)), /pinned/);
  for (const n of [0, 1, 2, 3, 4, 5, 7, 8, 31, 32, 33, 644]) {
    const { withdrawal } = c.decodeProveWithdrawalTransaction(payload);
    const bytes = c.encodeFinalizeWithdrawalTransaction({ ...withdrawal, data: new Uint8Array(n).fill(0xab) });
    const input = d.decodeInputFn("finalizeWithdrawalTransaction", bytes);
    assert.deepEqual(d.encodeInputFn("finalizeWithdrawalTransaction", c.encodeDriverJson(input)), bytes);
  }
  assert.equal(d.decodeOutputFn("provenWithdrawals", fromHex(g["op.provenWithdrawals.out"]))[1], "9007199254740993");
  assert.throws(() => d.encodeInputFn("no_fn", "null"), /unknown fn/);
  const prove = (bytes) => c.encodeProveWithdrawalTransactionWithDriver(d, c.decodeProveWithdrawalTransaction(bytes), { sha256: portalPin });
  assert.deepEqual(prove(payload), payload);
  for (const { prove: proof, claim } of vectors) {
    if (proof) assert.equal("0x" + toHex(prove(fromHex(proof.bridgeSite.slice(2)))), proof.bridgeSite);
    if (claim) assert.equal("0x" + toHex(c.encodeFinalizeWithdrawalTransaction(c.decodeFinalizeWithdrawalTransaction(fromHex(claim.bridgeSite.slice(2))))), claim.bridgeSite);
  }
  for (const { fnName, args } of fixture("../../../test/fixtures/duskevm-bridge-calls.json").calls) {
    if (fnName === "proveWithdrawalTransaction") assert.equal(toHex(prove(fromHex(args))), args);
  }
});

it("checks all 175 successful OP reads and keeps a refused checkWithdrawal separate from unit success", () => {
  let successful = 0;
  for (const [key, { body, status }] of Object.entries(reads.node)) {
    const [, name, input] = key.split("/");
    const method = name[0].toUpperCase() + name.slice(1);
    const bytes = fromHex(body);
    if (status !== 200) {
      assert.equal(name, "checkWithdrawal");
      assert.throws(() => c.decodeCheckWithdrawal(bytes));
      continue;
    }
    const arg = fromHex(input);
    const args = {
      0: () => [], 4: () => [c.decodeU32(arg)], 20: () => ["0x" + input],
      32: () => name.startsWith("game") ? [c.decodeU256(arg)] : [input],
      52: () => [input.slice(0, 64), "0x" + input.slice(64)],
      64: () => [input.slice(0, 64), c.decodeU256(arg.subarray(32))],
      68: () => [c.decodeU32(arg.subarray(32, 36)), c.decodeU256(arg.subarray(0, 32)), c.decodeU256(arg.subarray(36))],
    }[arg.length]();
    assert.equal(toHex(c["encode" + method](...args)), input, name);
    const result = c["decode" + method](bytes, args[2]);
    assert.throws(() => c["decode" + method](fromHex(body + "00"), args[2]));
    if (name === "findLatestGames") assert.equal(result.length, 32);
    if (name === "gameCount") assert.equal(result, 4088n);
    if (name === "proofMaturityDelaySeconds") assert.equal(result, 604800n);
    if (name === "disputeGameFinalityDelaySeconds") assert.equal(result, 302400n);
    successful++;
  }
  assert.equal(successful, 175);
});

it("checks game array fields and rejects overlapping inner slices", { skip: !process.env.CI && !existsSync(factory) }, async () => {
  const d = await driver(factory, "dd07f5a584779940bf116fb2ea32f455f8afbe3399c8e1f125f99f98d499afca");
  for (const [key, { body }] of Object.entries(reads.node)) {
    if (!key.includes("/findLatestGames/")) continue;
    const bytes = fromHex(body);
    const expected = d.decodeOutputFn("findLatestGames", bytes).map((game) => ({
      index: c.decodeU256(Uint8Array.from(game.index)), metadata: Uint8Array.from(game.metadata),
      root_claim: Uint8Array.from(game.root_claim), timestamp: BigInt(game.timestamp), extra_data: Uint8Array.from(game.extra_data),
    }));
    assert.deepEqual(c.decodeLatestGames(bytes, 32), expected);
    const at = bytes.length - 8 - 32 * 112 + 112 + 104;
    new DataView(bytes.buffer).setInt32(at, -at, true);
    assert.throws(() => c.decodeLatestGames(bytes, 32), /Overlapping/);
  }
});

for (const [name, pin] of [
  ["sozu_pool_data_driver", "6905038307fd92ac18af611d191983336cdead7b2ca7e90e8c649b951491a3c9"],
  ["sozu_staked_dusk_data_driver", "13099977ded1382f8dee006c0a8062a32568833b56504b6282b6365f5473d390"],
  ["hyperlane_dusk_data_driver", "bd4f3025efaf38135b1d72297d73f23e83c3ca7ebfdf29ea454d9f83c4c37eef"],
]) {
  const sozu = name.startsWith("sozu");
  const path = driverPath(name, sozu ? "wallet" : "bridge-frontend");
  it("matches the checked-in " + name, { skip: !existsSync(path) }, async () => {
    const d = await driver(path, pin);
    const arg = sozu ? g.account : { account: { kind: "Moonlight", bytes: [...fromHex(g.raw)] } };
    assert.deepEqual(d.encodeInputFn("balance_of", JSON.stringify(arg)), sozu ? c.encodeSozuAccount(g.account) : c.encodeHyperlaneAccount(g.account));
  });
}

const stake = driverPath("stake_data_driver", "wallet");
it("matches native stake options, distinct owners and exact rewards against the Rust driver", { skip: !existsSync(stake) }, async () => {
  const d = await driver(stake, "cd3c7c89c1c4a828538c35ce50c9f5ab41d6ff2f2be5cdf9bd18c4da62d57a03");
  for (const owner of ["account", "contract"]) {
    const bytes = fromHex(g["stake.get_stake_keys." + owner]);
    assert.deepEqual(c.decodeStakeKeys(bytes), d.decodeOutputFn("get_stake_keys", bytes));
  }
  const bytes = fromHex(g["stake.get_stake.out"]);
  assert.deepEqual(JSON.parse(c.driverJson(c.decodeStakeInfo(bytes))), d.decodeOutputFn("get_stake", bytes));
  const reward = fromHex(g["stake.reward.event"]);
  const reasons = ["GeneratorFixed", "GeneratorExtra", "Voter", "Other"];
  for (const [index, reason] of reasons.entries()) {
    reward[208] = index;
    const [item] = c.decodeNativeRewardEvent(reward);
    assert.deepEqual(d.decodeEvent("reward", reward), [{ account: item.account, reason, value: String(item.value) }]);
  }
});
