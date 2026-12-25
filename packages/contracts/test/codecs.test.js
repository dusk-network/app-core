import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { checksumAddress, decodeBase58, fromHex, toHex, U64_MAX } from "@dusk-network/primitives";
import * as c from "@dusk-network/contracts";

const fixture = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const g = fixture("./golden.json");
const { account, account2, B } = g;
const A = checksumAddress("0x" + g.A);
const Q = 16909060;
const V = 9007199254740993n;
const sequence = (start, length) => Uint8Array.from({ length }, (_, i) => start + i);
const bytes = (key) => fromHex("ff" + g[key] + "ff").subarray(1, -1);
const same = (actual, key) => assert.equal(toHex(actual), g[key], key);
const extra = fromHex("deadbe");
const withdrawal = { nonce: 1n, value: 2n, gasLimit: 3n, data: extra, sender: A, target: checksumAddress("0x" + toHex(sequence(192, 20))) };

it("keeps all 33 hex vectors independent of the codec implementation", () => {
  assert.equal(Object.keys(g).length - 2, 33);
  same(decodeBase58(account), "compressed");
  same(c.encodeStakeKey(account).subarray(0, 193), "raw");
  same(c.encodeStakeKey(account2).subarray(0, 193), "raw2");
  same(c.encodeContractBalanceArgs(B), "B");
  same(c.encodeIsGameRespected(A), "A");
  same(c.encodeU256(66051n), "I");
  same(c.encodeU32(Q), "Q");
  same(c.encodeU64(V), "V");
});

it("checks integer ranges before writing and exact widths before reading", () => {
  for (const n of [0n, 1n, 2n ** 53n - 1n, V, U64_MAX]) {
    assert.equal(c.decodeU64(c.encodeU64(n)), n);
    assert.equal(c.decodeU256(c.encodeU256(String(n))), n);
    if (n) assert.equal(c.decodeU64(c.encodeSozuAmount(n)), n);
  }
  for (const width of [32, 64, 256]) {
    const encode = c["encodeU" + width];
    const decode = c["decodeU" + width];
    const max = (1n << BigInt(width)) - 1n;
    assert.equal(BigInt(decode(encode(max))), max);
    for (const bad of [max + 1n, -1n, 2 ** 53, 1.5, NaN, "1e9", "0x1", null, []]) assert.throws(() => encode(bad));
  }
  for (const [decode, size] of [
    [c.decodeU32, 4], [c.decodeU64, 8], [c.decodeU256, 32], [c.decodeBool, 1], [c.decodeExchangeRate, 16],
    [c.decodeStatusForGame, 1], [c.decodeProvenWithdrawals, 32], [c.decodeHubContractId, 33], [c.decodeStakeInfo, 56],
    [c.decodeStakeKeys, 416], [c.decodeSozuAccount, 194], [c.decodeSozuDepositEvent, 232], [c.decodeStDuskTransferEvent, 400],
    [c.decodeEnrolledRouter, 32], [c.decodeWrappedToken, 32], [c.decodeMailboxEventId, 32],
  ]) {
    for (const delta of [-1, 1]) assert.throws(() => decode(new Uint8Array(size + delta)), RangeError);
  }
  for (const n of [0, 1]) {
    assert.equal(c.decodeBool(Uint8Array.of(n)), Boolean(n));
    assert.equal(c.decodeStatusForGame(Uint8Array.of(n)), n);
  }
  assert.equal(c.decodeStatusForGame(Uint8Array.of(2)), 2);
  assert.throws(() => c.decodeStatusForGame(Uint8Array.of(3)));
  assert.throws(() => c.decodeBool(Uint8Array.of(2)));
  assert.throws(() => c.encodeSozuAmount(0n));
});

it("distinguishes Sozu principals and handles the hub and substrate enums", () => {
  same(c.encodeSozuAccount(account), "sozu.balance_of");
  assert.equal(c.decodeSozuAccount(bytes("sozu.balance_of")), account);
  for (const [name, hex] of Object.entries({
    pool: "706f6f6c00000004", "staked-dusk": "7374616b65642d6475736b000b000000f4ffffff",
    substrate: "73756273747261746500000009000000f4ffffff", relayer: "72656c6179657207", vault: "7661756c74000005",
  })) assert.equal(toHex(c.encodeHubContract(name)), hex);
  assert.equal(c.decodeHubContractId(new Uint8Array(33)), null);
  assert.equal(c.decodeHubContractId(fromHex("01" + B)), B);
  assert.throws(() => c.decodeHubContractId(fromHex("02" + B)));
  assert.throws(() => c.decodeSozuAccount(bytes("hyperlane.balance_of")));
  assert.throws(() => c.decodeSozuAccount(c.encodeHyperlaneContract(B)));
  assert.throws(() => c.decodeSozuAccount(fromHex("01" + "00".repeat(193))));
  assert.throws(() => c.encodeFeeKind("maintenance"));
  assert.throws(() => c.encodeFeature("deposit"));
  assert.deepEqual(["deposit", "reward"].map((k) => [...c.encodeFeeKind(k)]), [[0], [1]]);
  assert.deepEqual(["maintenance", "synchronization"].map((k) => [...c.encodeFeature(k)]), [[0], [1]]);
  assert.deepEqual(c.decodeFeeRate(fromHex("01000000000000009001000000000000")), { numerator: 1n, denominator: 400n });
  assert.deepEqual(c.decodeExchangeRate(bytes("sozu.exchange_rate.out")), { stake: 42969128319245900n, supply: 33347850501719821n });
  for (const encode of [c.encodeSozuAccount, c.encodeStakeKey, c.encodeHyperlaneAccount, c.duskRecipientHash]) {
    assert.throws(() => encode("1".repeat(96)));
  }
});

it("decodes pool changes, the reward tail and a burn to the zero contract", () => {
  const change = { account, amount: V, stake: 2n, supply: 3n };
  assert.deepEqual(c.decodeSozuDepositEvent(bytes("sozu.deposit.event")), { ...change, fee: 1n });
  assert.deepEqual(c.decodeSozuUnstakeEvent(bytes("sozu.unstake.event")), { ...change, provisioners: [account] });
  assert.deepEqual(c.decodeSozuRewardEvent(bytes("sozu.reward.event")), { stake: 5n, supply: 6n });
  assert.deepEqual(c.decodeStDuskTransferEvent(bytes("stDusk.transfer.event")), {
    value: V, from: { Account: account }, to: { Contract: "00".repeat(32) },
  });
  // Two provisioners, packed 193 bytes apart and padded to 8 only after the last.
  const two = fromHex(g.raw2 + g.raw + "00".repeat(6) + g["sozu.unstake.event"].slice(400));
  new DataView(two.buffer).setInt32(392, -392, true);
  new DataView(two.buffer).setUint32(396, 2, true);
  assert.deepEqual(c.decodeSozuUnstakeEvent(two), { ...change, provisioners: [account2, account] });
  const bad = bytes("sozu.unstake.event");
  bad[204] = 2;
  assert.throws(() => c.decodeSozuUnstakeEvent(bad));
  assert.throws(() => c.decodeSozuRewardEvent(new Uint8Array(23)));
});

it("uses compressed Hyperlane hashes and separate token, route and mailbox shapes", () => {
  assert.equal(c.duskRecipientHash(account2), "0x2acf0348cca26cf2d0a4ecbddde6e7abd3d54b2e581a73a7741301e1b411b69b");
  same(c.encodeHyperlaneAccount(account), "hyperlane.balance_of");
  same(c.encodeAllowanceArgs(account, B), "hyperlane.allowance");
  same(c.encodeApproveArgs(B, V), "hyperlane.approve");
  same(c.encodeClaimPendingFor(account), "hyperlane.claim_pending_for");
  assert.equal(c.decodeClaimPendingFor(bytes("hyperlane.claim_pending_for")), account);
  const dirtyClaim = bytes("hyperlane.claim_pending_for");
  dirtyClaim[199] = 1;
  assert.throws(() => c.decodeClaimPendingFor(dirtyClaim), RangeError);
  same(c.encodeQuoteTransferRemote(A, Q, V), "hyperlane.quote_transfer_remote");
  same(c.encodeTransferRemote("0x8a51d0619286d937699d85c1a2c88d67a5a1b75d", 11155111, 95085867n), "hyperlane.recorded_transfer_remote");
  same(c.encodeEnrolledRouter(Q), "Q");
  assert.equal(c.decodeStateVersion(bytes("Q")), Q);
  assert.equal(c.decodeEnrolledRouter(bytes("B")), "0x" + B);
  assert.equal(c.decodeWrappedToken(bytes("B")), B);
  for (const encode of [c.encodeRecipientHash, c.encodeMailboxRouteId, c.encodeMessageId]) {
    same(encode("0x" + B), "B");
    assert.throws(() => encode(B.slice(2)));
  }
  assert.deepEqual(c.decodeMailboxEventId(bytes("B")), { message_id: [...bytes("B")] });
  for (const args of [[A, Q, 0n], [A, -1, V], [A, Q, 2 ** 53], ["0x" + "00".repeat(20), Q, V]]) {
    assert.throws(() => c.encodeTransferRemote(...args));
  }
});

it("keeps stake ownership direction, absent options and native reward reasons", () => {
  const info = bytes("stake.get_stake.out");
  assert.deepEqual(c.decodeStakeInfo(info), { amount: { value: V, locked: 1n, eligibility: 2n }, reward: U64_MAX, faults: 4, hard_faults: 5 });
  info[8] = 0;
  assert.equal(c.decodeStakeInfo(info).amount, null);
  info[8] = 2;
  assert.throws(() => c.decodeStakeInfo(info));
  info[0] = 0;
  assert.equal(c.decodeStakeInfo(info), null);
  info[0] = 2;
  assert.throws(() => c.decodeStakeInfo(info));
  const keys = bytes("stake.get_stake_keys.account");
  assert.deepEqual(c.decodeStakeKeys(keys), { account: account2, owner: { Account: account } });
  assert.deepEqual(c.decodeStakeKeys(bytes("stake.get_stake_keys.contract")), { account: account2, owner: { Contract: B } });
  for (const at of [0, 8, 208, 408]) {
    const bad = keys.slice();
    bad[at] = 2;
    assert.throws(() => c.decodeStakeKeys(bad));
  }
  keys[0] = 0;
  assert.equal(c.decodeStakeKeys(keys), null);
  const event = bytes("stake.reward.event");
  for (const reason of [0, 1, 2, 3]) {
    event[208] = reason;
    assert.deepEqual(c.decodeNativeRewardEvent(event), [{ account, value: V, reason }]);
  }
  event[208] = 4;
  assert.throws(() => c.decodeNativeRewardEvent(event));
});

it("decodes factory tuple order, metadata fallback and packed pages", () => {
  assert.deepEqual(c.decodeProvenWithdrawals(bytes("op.provenWithdrawals.out")), [A, V]);
  assert.deepEqual(c.decodeGameAtIndex(bytes("factory.gameAtIndex.out")), [Q, V, A]);
  const index = BigInt("0x" + B);
  same(c.encodeFindLatestGames(Q, 66051n, index), "factory.findLatestGames.in");
  assert.deepEqual(c.decodeLatestGames(bytes("factory.findLatestGames.out"), 1), [{
    index, metadata: sequence(32, 32), root_claim: sequence(64, 32), timestamp: V, extra_data: extra,
  }]);
  assert.deepEqual(c.decodeLatestGames(new Uint8Array(8), 0), []);
  const metadata = bytes("factory.gameMetadataAtIndex.out");
  assert.deepEqual(c.decodeGameMetadataAtIndex(metadata), [bytes("B"), sequence(32, 32), BigInt("0x" + toHex(sequence(64, 32))), extra]);
  metadata.fill(0, 68, 100);
  assert.equal(c.decodeGameMetadataAtIndex(metadata)[2], 0n);
  assert.equal(c.decodeGameMetadataAtIndex(fromHex(B + "00".repeat(96) + "80ffffff20000000"))[2], index);
  for (const decode of [c.decodeVirtualGameHubId, c.decodeGameContractId]) assert.throws(() => decode(new Uint8Array(32)));
  for (const count of [0, -1, 2 ** 53]) assert.throws(() => c.decodeLatestGames(bytes("factory.findLatestGames.out"), count));
});

it("reads and reproduces all Portal and standard bridge layouts", () => {
  const deposit = { to: A, amountLux: V, minGasLimit: Q, extraData: extra };
  same(c.encodeDepositETHToWithValue(deposit), "bridge.depositETHToWithValue");
  assert.deepEqual(c.decodeDepositETHToWithValue(bytes("bridge.depositETHToWithValue")), deposit);
  same(c.encodeFinalizeWithdrawalTransaction(withdrawal), "portal.finalizeWithdrawalTransaction");
  assert.deepEqual(c.decodeFinalizeWithdrawalTransaction(bytes("portal.finalizeWithdrawalTransaction")), withdrawal);
  assert.deepEqual(c.decodeFinalizeWithdrawalTransactionExternalProof(bytes("portal.finalizeWithdrawalTransactionExternalProof")), {
    ...withdrawal, proofSubmitter: checksumAddress("0x" + toHex(sequence(224, 20))),
  });
  const proveBytes = bytes("portal.proveWithdrawalTransaction");
  assert.equal(c.hasZeroProofPadding(proveBytes), true);
  // Node bytes are 2 + 3 = 5 bytes, padded to offset 8: bytes 5..7 are alignment padding.
  for (const at of [5, 6, 7]) {
    const dirtyProve = proveBytes.slice();
    dirtyProve[at] = 0xa5;
    assert.equal(c.hasZeroProofPadding(dirtyProve), false, `padding byte ${at}`);
  }
  assert.deepEqual(c.decodeProveWithdrawalTransaction(proveBytes), {
    withdrawal, disputeGameIndex: 66051n, withdrawalProof: [fromHex("aabb"), fromHex("ccddee")],
    outputRootProof: { version: sequence(0, 32), stateRoot: sequence(32, 32), messagePasserStorageRoot: sequence(64, 32), latestBlockhash: sequence(96, 32) },
  });
  assert.throws(() => c.encodeDepositETHToWithValue({ to: A, amountLux: 0 }));
  assert.throws(() => c.encodeFinalizeWithdrawalTransaction({ ...withdrawal, nonce: 2 ** 53 }));
});

it("refuses misaligned, oversized, overlapping and out-of-bounds vector layouts", () => {
  for (const [key, decode, mutations] of [
    ["factory.findLatestGames.out", (b) => c.decodeLatestGames(b, 32), [[112, -104], [116, 9], [120, -113], [124, -1]]],
    ["factory.gameMetadataAtIndex.out", c.decodeGameMetadataAtIndex, [[100, -101], [104, 5]]],
    ["portal.proveWithdrawalTransaction", c.decodeProveWithdrawalTransaction, [[8, -9], [12, 9], [16, -16], [284, -284], [332, -323], [336, -1]]],
    ["portal.finalizeWithdrawalTransaction", c.decodeFinalizeWithdrawalTransaction, [[100, -101], [104, 5]]],
    ["bridge.depositETHToWithValue", c.decodeDepositETHToWithValue, [[40, -39], [44, 9]]],
  ]) {
    assert.throws(() => decode(bytes(key).subarray(1)));
    assert.throws(() => decode(fromHex(g[key] + "00")));
    for (const [at, n] of mutations) {
      const bad = bytes(key);
      new DataView(bad.buffer, bad.byteOffset).setInt32(at, n, true);
      assert.throws(() => decode(bad), key + " at " + at);
    }
  }

  // Canonical gap & alignment checks (M2): each mutation exercises a distinct boundary check.
  // 1. Zero deposit rejected on decode.
  const zeroDeposit = bytes("bridge.depositETHToWithValue");
  zeroDeposit.fill(0, zeroDeposit.length - 40, zeroDeposit.length - 32);
  assert.throws(() => c.decodeDepositETHToWithValue(zeroDeposit), /Zero deposit/);

  // 2. prefix(): extra padding beyond alignment (extraData=3B, root=16 instead of 8).
  const paddedDeposit = Uint8Array.of(...fromHex("deadbe00000000000000000000000000"), ...bytes("bridge.depositETHToWithValue").subarray(8));
  new DataView(paddedDeposit.buffer).setInt32(paddedDeposit.length - 8, -(paddedDeposit.length - 8), true);
  assert.throws(() => c.decodeDepositETHToWithValue(paddedDeposit), /Invalid vector prefix/);

  // 3. decodeSozuRewardEvent: rootOf alignment (non-8-byte multiple).
  assert.throws(() => c.decodeSozuRewardEvent(new Uint8Array(25)), /Invalid archive length/);

  // 4. decodeLatestGames: gap between last record and outer header (`start + length * 112 !== at`).
  const gameWithTailGap = Uint8Array.of(...bytes("factory.findLatestGames.out").subarray(0, 120), ...new Uint8Array(8), ...bytes("factory.findLatestGames.out").subarray(120));
  new DataView(gameWithTailGap.buffer).setInt32(gameWithTailGap.length - 8, -120, true);
  assert.throws(() => c.decodeLatestGames(gameWithTailGap, 32), /Invalid game count/);

  // 5. decodeLatestGames: gap between extra_data and records (`aligned(next, 8) !== start`).
  const gameBase = bytes("factory.findLatestGames.out");
  const gameWithHeadGap = Uint8Array.of(...gameBase.subarray(0, 8), ...new Uint8Array(8), ...gameBase.subarray(8));
  new DataView(gameWithHeadGap.buffer).setInt32(16 + 104, -(16 + 104), true);
  assert.throws(() => c.decodeLatestGames(gameWithHeadGap, 32), /Invalid game data prefix/);

  // 6. withdrawalAt: gap between withdrawal data and root (`aligned(start + data.length, 4) !== root`).
  const finBase = bytes("portal.finalizeWithdrawalTransaction");
  const finWithGap = Uint8Array.of(...finBase.subarray(0, 4), ...new Uint8Array(4), ...finBase.subarray(4));
  new DataView(finWithGap.buffer).setInt32(8 + 96, -(8 + 96), true);
  assert.throws(() => c.decodeFinalizeWithdrawalTransaction(finWithGap), /Invalid withdrawal payload/);

  // 7. decodeProveWithdrawalTransaction: gap between proof nodes and headers (`aligned(next, 4) !== start`).
  const proveBase = bytes("portal.proveWithdrawalTransaction");
  const proveWithNodeGap = Uint8Array.of(...proveBase.subarray(0, 8), ...new Uint8Array(4), ...proveBase.subarray(8));
  // Shift node headers by +4 (now at 12 and 20), withdrawal data by +4 (now at 28), root by +4 (now at 32).
  const pv = new DataView(proveWithNodeGap.buffer);
  pv.setInt32(12, -12, true);
  pv.setInt32(20, -18, true);
  pv.setInt32(32 + 160 + 96, -(32 + 160 + 96 - 28), true);
  pv.setInt32(32 + 304, -(32 + 304 - 12), true);
  assert.throws(() => c.decodeProveWithdrawalTransaction(proveWithNodeGap), /Invalid proof data prefix/);

  // 8. Cross-realm Uint8Array acceptance (vm context).
  const foreignU32 = vm.runInNewContext("new Uint8Array([4, 3, 2, 1])");
  assert.equal(c.decodeU32(foreignU32), Q);
});

it("reads every account layout from another realm's bytes", () => {
  class TaggedBytes extends Uint8Array {
    get [Symbol.toStringTag]() {
      return "TaggedBytes";
    }
  }
  for (const [key, decode] of [
    ["hyperlane.claim_pending_for", c.decodeStakeKey], ["hyperlane.claim_pending_for", c.decodeClaimPendingFor],
    ["stake.get_stake_keys.account", c.decodeStakeKeys], ["stake.reward.event", c.decodeNativeRewardEvent],
    ["sozu.balance_of", c.decodeSozuAccount], ["sozu.deposit.event", c.decodeSozuDepositEvent], ["sozu.unstake.event", c.decodeSozuUnstakeEvent],
    ["stDusk.transfer.event", c.decodeStDuskTransferEvent],
  ]) {
    const foreign = vm.runInNewContext(`Uint8Array.of(${bytes(key)})`);
    assert.deepEqual(decode(foreign), decode(bytes(key)), key);
    assert.deepEqual(decode(new TaggedBytes(bytes(key))), decode(bytes(key)), `${key} subclass`);
  }
  const clamped = Object.defineProperty(Uint8ClampedArray.from(bytes("hyperlane.claim_pending_for")), Symbol.toStringTag, { value: "Uint8Array" });
  assert.throws(() => c.decodeStakeKey(clamped), { name: "TypeError", message: /Expected bytes/ });
});

it("round-trips the recorded bridge corpus including external submitters", () => {
  for (const { fnName, args, expected } of fixture("../../../test/fixtures/duskevm-bridge-calls.json").calls) {
    const decoded = c["decode" + fnName[0].toUpperCase() + fnName.slice(1)](fromHex(args));
    if (fnName === "depositETHToWithValue") {
      assert.equal(toHex(c.encodeDepositETHToWithValue(decoded)), args);
      continue;
    }
    const tx = decoded.withdrawal ?? decoded;
    if (fnName === "finalizeWithdrawalTransaction") assert.equal(toHex(c.encodeFinalizeWithdrawalTransaction(tx)), args);
    if (!expected) continue; // Route classification belongs to protocols.
    assert.equal(tx.nonce, BigInt(expected.nonce));
    assert.equal(tx.value, BigInt(expected.amountWei));
    assert.equal(tx.gasLimit, BigInt(expected.gasLimit));
    assert.equal(tx.target, expected.target);
    assert.equal(decoded.proofSubmitter, expected.proofSubmitter);
  }
});
