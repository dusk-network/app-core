// Sozu's calls and reads, DuskEVM withdrawals' statuses, claims and timing,
// and Hyperlane's requests run on the shared codecs alone: no WebAssembly is compiled and no
// data driver fetched. WebAssembly and the global fetch fail the test before
// the modules load.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compileDeployment, networks } from "@dusk-network/networks";

/** @type {string[]} */
const touched = [];

for (const name of ["compile", "compileStreaming", "instantiate", "instantiateStreaming", "Module", "Instance"]) {
  Object.defineProperty(WebAssembly, name, {
    configurable: true,
    value: () => {
      touched.push(`WebAssembly.${name}`);
      throw new Error(`WebAssembly.${name} was called`);
    },
  });
}

globalThis.fetch = async (input) => {
  touched.push(`fetch ${String(input)}`);
  throw new Error(`The global fetch was called for ${String(input)}`);
};

const { SOZU_FN, readSozuStatus, sozuCall } = await import("@dusk-network/protocols/sozu");
const { createWithdrawals } = await import("@dusk-network/protocols/duskevm-withdrawals");
const { createHyperlane } = await import("@dusk-network/protocols/hyperlane");

const TESTNET = networks.testnet;
const NODE = "https://node.example.test";
const PORTAL = TESTNET.duskEvm?.contracts.optimism_portal.contractId ?? "";
const FACTORY = TESTNET.duskEvm?.contracts.dispute_game_factory.contractId ?? "";
const REGISTRY = TESTNET.duskEvm?.contracts.anchor_state_registry.contractId ?? "";
const HUB = "d5".repeat(32);
const SUBMITTER = `0x${"2c".repeat(20)}`;
const PROXY = Array(20).fill(0x9a);
const HASH = `0x${"ec".repeat(32)}`;
const TIP = { height: 1n, timestamp: 1_500_000n };

/** @param {bigint | number} value */
const u64 = (value) => {
  const out = new Uint8Array(8);

  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);

  return out;
};

/** @param {bigint | number} value */
const u256 = (value) => Uint8Array.from({ length: 32 }, (_, i) => Number((BigInt(value) >> BigInt(8 * (31 - i))) & 0xffn));

/**
 * A node whose contracts answer in their binary layouts: a proof of
 * `SUBMITTER`'s against game 0x9a…, which resolved for the defender, on
 * hub 0xd5…; `hub` overrides the hub's answers.
 *
 * @param {Record<string, () => Uint8Array>} [hub]
 */
function nodeOf(hub = {}) {
  /** @type {string[]} */
  const reads = [];
  /** @type {Record<string, Record<string, () => Uint8Array>>} */
  const contracts = {
    [FACTORY]: { gameContractId: () => Uint8Array.from(Buffer.from(HUB, "hex")), gameCount: () => u256(1) },
    [HUB]: {
      createdAtForGame: () => u64(900_000),
      maxClockDuration: () => u64(100),
      resolvedAtForGame: () => u64(1_100_000),
      statusForGame: () => Uint8Array.of(2),
      ...hub,
    },
    [PORTAL]: {
      checkWithdrawal: () => new Uint8Array(),
      disputeGameBlacklist: () => Uint8Array.of(0),
      disputeGameFinalityDelaySeconds: () => u256(300),
      finalizedWithdrawals: () => Uint8Array.of(0),
      proofMaturityDelaySeconds: () => u256(600),
      provenWithdrawals: () => Uint8Array.of(...PROXY, 0, 0, 0, 0, ...u64(1_000_000)),
      respectedGameType: () => Uint8Array.of(8, 0, 0, 0),
    },
    [REGISTRY]: { isGameProper: () => Uint8Array.of(1), isGameRespected: () => Uint8Array.of(1) },
  };
  /** @param {RequestInfo | URL} url */
  const fetch = async (url) => {
    const [, id = "", fn = ""] = /\/on\/contracts:([0-9a-f]{64})\/(\w+)$/.exec(String(url)) ?? [];
    const answer = contracts[id]?.[fn];

    reads.push(fn);

    return answer ? new Response(answer()) : new Response(`${fn} isn't answered here`, { status: 500 });
  };

  return { fetch, reads };
}

describe("without WebAssembly or a data driver", () => {
  it("writes Sozu's calls and reads its status", async () => {
    const [hub, pool, stDusk, substrate] = ["ba", "b1", "b2", "b3"].map((byte) => byte.repeat(32));
    /** @param {bigint} a @param {bigint} b */
    const ratio = (a, b) => Uint8Array.of(...u64(a), ...u64(b));
    /** @type {import("@dusk-network/protocols/sozu").SozuRead} */
    const read = async (id, fn) => {
      if (fn === "contract") return new Uint8Array(33);
      if (fn === "exchange_rate") return ratio(300n, 100n);
      if (fn === "stake_fee_rate") return ratio(1n, 400n);
      if (fn === "is_feature_enabled") return Uint8Array.of(0);

      throw new Error(`no ${fn} on ${id}`);
    };

    assert.equal(sozuCall(pool, SOZU_FN.STAKE, 5n).fnName, SOZU_FN.STAKE);
    assert.deepEqual((await readSozuStatus({ contracts: { hub, pool, stDusk, substrate }, named: new Map(), read })).pool, { stake: 300n, supply: 100n });
    assert.deepEqual(touched, []);
  });

  it("reads a withdrawal's claim and the Portal's timing, and loads no driver to", async () => {
    const node = nodeOf();
    const withdrawals = createWithdrawals({ driversUrl: "https://drivers.example.test", fetch: node.fetch, latestBlock: async () => TIP, network: TESTNET, nodeUrl: NODE });
    const claims = await withdrawals.claims([HASH], { submitter: SUBMITTER });

    // max(proof + maturity, resolution + finality), a second after.
    assert.deepEqual(claims.get(HASH), { at: 1_100_301_000, claimed: false, exact: true, overdue: false, ready: true, reprove: false });
    assert.deepEqual(await withdrawals.timing(), { finalitySeconds: 300, maturitySeconds: 600, outputSeconds: null });
    assert.ok(node.reads.includes("statusForGame"));
    assert.deepEqual(touched, []);
  });

  it("builds a Hyperlane claim for another account, its key written by the route's codec", async () => {
    const hyperlane = compileDeployment("testnet").hyperlane;
    const account = "xGX8tZ9zvamEVKM9vb8GeUQ3xihLd7fQP4w3RSZMD1R61YasXZsgRYRmjStAePvqd4ykZ3mGQhk76e4rvRQ35U2fdS1NGJEvxzKYjB8fD9zShiYphcMmgL6LowdnTzQjkw9";
    const signer = "26brdzqNXEG1jTzCubJAPhks18bSSDY4n21ZW6VLYkCv6bBUdBAZZAbn1Coz1LPBYc4uEekBbzFnZvhL9untGCqRamhZS2cBV51fdZog3qkP3NbMEaqgNMcKEahAFV8t2Cke";
    const [dusk] = hyperlane?.tokens ?? [];
    /** @type {Record<string, Uint8Array>} */
    const answers = { is_registered: Uint8Array.of(1), pending_balance: u64(5) };
    const node = {
      account: async () => ({ balance: 10n ** 9n }),
      query: async () => ({}),
      /** @param {string} _id @param {string} fn */
      readContract: async (_id, fn) => answers[fn] ?? new Uint8Array(),
    };

    assert.ok(hyperlane && dusk);
    assert.equal((await createHyperlane({ evm: async () => null, hyperlane, node }).claimRequest({ account, gasPrice: 1n, signer, token: dusk })).fnArgs.length, 200);
    assert.deepEqual(touched, []);
  });

  it("reads each hub answer at its exact width: a u64 is 8 bytes, a status 1 byte of 0 to 2", async () => {
    for (const hub of [{ createdAtForGame: () => Uint8Array.of(...u64(900_000), 0) }, { resolvedAtForGame: () => u64(1_100_000).subarray(1) }, { statusForGame: () => Uint8Array.of(3) }, { statusForGame: () => Uint8Array.of(2, 0) }]) {
      const node = nodeOf(hub);
      const claims = await createWithdrawals({ fetch: node.fetch, latestBlock: async () => TIP, network: TESTNET, nodeUrl: NODE }).claims([HASH], { submitter: SUBMITTER });

      // An answer of another width is no game read: no date, nothing to claim.
      assert.deepEqual(claims.get(HASH), { at: null, claimed: false, exact: false, overdue: false, ready: false, reprove: false }, Object.keys(hub)[0]);
    }

    assert.deepEqual(touched, []);
  });
});
