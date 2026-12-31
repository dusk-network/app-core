import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";

import { createDuskNode } from "@dusk-network/dusk-node";
import { compileDeployment } from "@dusk-network/networks";
import { accountToRawKey, fromHex, toHex } from "@dusk-network/primitives";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, pad, toEventSelector } from "viem";

import {
  DELIVERY_HEIGHTS,
  EVM_TRANSFER_GAS_FALLBACK,
  HYPERLANE_EVM_ABI,
  HYPERLANE_GAS,
  HyperlaneError,
  MAILBOX_NEW_PAYER_MEMORY,
  createHyperlane,
  duskRecipientHash,
  readClaimPendingFor,
  readTransferRemote,
} from "@dusk-network/protocols/hyperlane";

const HYPERLANE = compileDeployment("testnet").hyperlane;
assert.ok(HYPERLANE);

const [DUSK, EURD, USDD] = HYPERLANE.tokens;
const MAILBOX = HYPERLANE.dusk.mailbox;
const SEPOLIA = HYPERLANE.evm.domain;
const U64_MAX = (1n << 64n) - 1n;
const PRICE = 1n;
const FEE = 16_876_000_000n;

// The traffic accounts of the 18 Nov 2026 run, on Dusk and Sepolia, and another account.
const TRAFFIC = "xGX8tZ9zvamEVKM9vb8GeUQ3xihLd7fQP4w3RSZMD1R61YasXZsgRYRmjStAePvqd4ykZ3mGQhk76e4rvRQ35U2fdS1NGJEvxzKYjB8fD9zShiYphcMmgL6LowdnTzQjkw9";
const TRAFFIC_EVM = "0x8A51d0619286d937699D85c1a2c88D67A5a1B75d";
const OTHER = "26brdzqNXEG1jTzCubJAPhks18bSSDY4n21ZW6VLYkCv6bBUdBAZZAbn1Coz1LPBYc4uEekBbzFnZvhL9untGCqRamhZS2cBV51fdZog3qkP3NbMEaqgNMcKEahAFV8t2Cke";
const TRAFFIC_HASH = "0x2acf0348cca26cf2d0a4ecbddde6e7abd3d54b2e581a73a7741301e1b411b69b";

/** @param {bigint | number} value */
const u64 = (value) => {
  const out = new Uint8Array(8);

  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);

  return out;
};
/** @param {string} address */
const padded = (address) => fromHex(address.slice(2).toLowerCase().padStart(64, "0"));

/**
 * Testnet's routes as the chain has them: each enrolled to its Sepolia
 * token, of its kind, quoting `FEE`; the Mailbox with room; EURd and USDd
 * held, approved and not paused; nothing in escrow.
 */
function booked() {
  /** @type {Record<string, Uint8Array>} */
  const answers = {};

  for (const token of HYPERLANE.tokens) {
    answers[`${token.route}/enrolled_router`] = padded(token.evmToken);
    answers[`${token.route}/quote_transfer_remote`] = u64(FEE);
    answers[`${token.route}/state_version`] = Uint8Array.of(token.token ? 7 : 5, 0, 0, 0);
    answers[`${token.route}/is_registered`] = Uint8Array.of(0);
    answers[`${token.route}/pending_balance`] = u64(0);
    if (token.token) {
      answers[`${token.route}/wrapped_token`] = fromHex(token.token);
      answers[`${token.token}/balance_of`] = u64(50_000_000);
      answers[`${token.token}/allowance`] = u64(50_000_000);
      answers[`${token.token}/paused`] = Uint8Array.of(0);
    }
  }
  answers[`${MAILBOX}/fee_credit`] = u64(0);
  answers[`${MAILBOX}/memory_bytes`] = u64(393_216);

  return answers;
}

/**
 * The node, stood in for: each contract read answered from `answers`, each
 * query from `events`, every account holding `balance`.
 *
 * @param {Record<string, Uint8Array>} answers
 * @param {{ events?: (text: string) => unknown, balance?: bigint }} [more]
 */
function nodeOf(answers, { balance = 10n ** 12n, events = () => ({}) } = {}) {
  /** @type {{ id?: string, fn?: string, args?: string, query?: string, account?: string }[]} */
  const asked = [];
  const node = {
    /** @param {string} account */
    account: async (account) => (asked.push({ account }), { balance }),
    /** @param {string} query */
    query: async (query) => (asked.push({ query }), events(query)),
    /** @param {string} id @param {string} fn @param {Uint8Array} args */
    readContract: async (id, fn, args) => {
      asked.push({ args: toHex(args), fn, id });

      const answer = answers[`${id}/${fn}`];

      if (!answer) throw new Error(`no ${fn} on ${id.slice(0, 8)}`);

      return answer;
    },
  };

  return { asked, node };
}

/**
 * Sepolia as the deployment has it: each token's router for Dusk is its Dusk
 * route, unless `routers` names another, by symbol; other requests as `more` answers.
 *
 * @param {{ routers?: Record<string, string>, quotes?: { token: string, amount: bigint }[], more?: Record<string, (params: any[]) => unknown> }} [chain]
 */
function evmOf({ more = {}, quotes = [], routers = {} } = {}) {
  /** @type {{ method: string, params: any[] }[]} */
  const asked = [];
  /** @param {string} method @param {any[]} params */
  const evm = async (method, params) => {
    asked.push({ method, params });

    if (more[method]) return more[method](params);
    if (method !== "eth_call") throw new Error(`no ${method}`);

    const { functionName } = decodeFunctionData({ abi: HYPERLANE_EVM_ABI, data: params[0].data });
    const token = HYPERLANE.tokens.find((each) => each.evmToken.toLowerCase() === params[0].to.toLowerCase());

    if (functionName === "routers" && token) return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: routers[token.symbol] ?? `0x${token.route}` });
    if (functionName === "quoteTransferRemote") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: quotes });
    if (functionName === "transferRemote") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: pad("0x01") });

    throw new Error(`no ${functionName}`);
  };

  return { asked, evm };
}

/** @param {Record<string, Uint8Array>} [answers] @param {Parameters<typeof nodeOf>[1] & Parameters<typeof evmOf>[0]} [more] */
function routesOf(answers = booked(), more = {}) {
  const dusk = nodeOf(answers, more);
  const chain = evmOf(more);

  return { asked: dusk.asked, evmAsked: chain.asked, routes: createHyperlane({ evm: chain.evm, hyperlane: HYPERLANE, node: dusk.node }) };
}

/** @param {string} code @param {Record<string, unknown>} [fields] */
const refused = (code, fields = {}) => (/** @type {unknown} */ error) => {
  assert.ok(error instanceof HyperlaneError, String(error));
  assert.equal(error.code, code);
  for (const [key, value] of Object.entries(fields)) assert.equal(Reflect.get(error, key), value, key);

  return true;
};

describe("a route, before anything is signed", () => {
  it("is checked both ways against the deployment: where it sends, what it locks, and whom the EVM token sends back to", async () => {
    for (const token of HYPERLANE.tokens) await routesOf().routes.checkRoute(token);

    // The router is asked for Sepolia's domain, a little-endian u32.
    const { asked: read, routes } = routesOf();

    await routes.checkRoute(DUSK);
    assert.deepEqual(read.map(({ args, fn }) => [fn, args]), [
      ["enrolled_router", "a736aa00"],
      ["state_version", ""],
    ]);

    for (const [answers, token, more] of /** @type {const} */ ([
      // Enrolled to another token, locking another, or of another kind.
      [{ ...booked(), [`${EURD.route}/enrolled_router`]: padded(USDD.evmToken) }, EURD, {}],
      [{ ...booked(), [`${USDD.route}/wrapped_token`]: fromHex(EURD.token ?? "") }, USDD, {}],
      [{ ...booked(), [`${DUSK.route}/state_version`]: Uint8Array.of(7, 0, 0, 0) }, DUSK, {}],
      [{ ...booked(), [`${EURD.route}/state_version`]: Uint8Array.of(8, 0, 0, 0) }, EURD, {}],
      // The EVM token sending to another route.
      [booked(), EURD, { routers: { EURd: `0x${USDD.route}` } }],
      [booked(), DUSK, { routers: { DUSK: pad("0x00") } }],
    ])) {
      await assert.rejects(routesOf(answers, more).routes.checkRoute(token), refused("route-not-as-booked"));
    }
  });

  it("is quoted for the transfer itself: the recipient first, then Sepolia's domain and the amount", async () => {
    const { asked, routes } = routesOf();

    assert.equal(await routes.dispatchFee(EURD, { amount: 95_085_867n, recipient: TRAFFIC_EVM.toLowerCase() }), FEE);
    // Live transaction 86123720…: 95.085867 EURd to 0x8A51…B75d.
    assert.equal(asked[0]?.args, "0000000000000000000000008a51d0619286d937699d85c1a2c88d67a5a1b75d" + "a736aa00" + "00000000" + "2be5aa0500000000");
    // Before there's a transfer: 1 to the token itself.
    await routes.dispatchFee(DUSK);
    assert.equal(asked[1]?.args, `000000000000000000000000${DUSK.evmToken.slice(2).toLowerCase()}a736aa000000000001${"00".repeat(7)}`);
    assert.throws(() => routes.dispatchFee(DUSK, { recipient: `0x${"00".repeat(20)}` }), refused("not-evm-recipient"));
  });

  it("leaves room in the Mailbox: a new payer is refused within 13 pages of 3 GiB, a route with credit isn't one", async () => {
    const full = { ...booked(), [`${MAILBOX}/memory_bytes`]: u64(MAILBOX_NEW_PAYER_MEMORY + 1n) };

    assert.equal(MAILBOX_NEW_PAYER_MEMORY, 3n * 1024n ** 3n - 13n * 65_536n);
    await assert.rejects(routesOf(full).routes.checkMailbox(DUSK, 1n), refused("mailbox-full"));
    await routesOf({ ...booked(), [`${MAILBOX}/memory_bytes`]: u64(MAILBOX_NEW_PAYER_MEMORY) }).routes.checkMailbox(DUSK, 1n);

    // Credited: memory isn't read. No fee: nothing is.
    const credited = routesOf({ ...full, [`${MAILBOX}/fee_credit`]: u64(1) });

    await credited.routes.checkMailbox(DUSK, 1n);
    assert.deepEqual(credited.asked.map(({ args, fn }) => [fn, args]), [["fee_credit", DUSK.route]]);

    const free = routesOf(full);

    await free.routes.checkMailbox(DUSK, 0n);
    assert.deepEqual(free.asked, []);
  });
});

describe("an account on a route", () => {
  it("is read as the canonical DRC20 names it: its raw key, and the route as a contract spender", async () => {
    const { asked, routes } = routesOf();
    const raw = toHex(accountToRawKey(TRAFFIC) ?? []);

    assert.equal(await routes.tokenBalance(EURD, TRAFFIC), 50_000_000n);
    assert.equal(await routes.allowance(EURD, TRAFFIC), 50_000_000n);
    assert.equal(await routes.paused(EURD), false);
    assert.equal(asked[0]?.args, `00${raw}`);
    assert.equal(asked[1]?.args, `00${raw}02${EURD.route}${"00".repeat(161)}`);
    assert.equal(asked[2]?.args, "");
    assert.throws(() => routes.tokenBalance(EURD, TRAFFIC_EVM), refused("not-an-account"));
    assert.throws(() => routes.paused(DUSK), TypeError);
  });

  it("is paid by the keccak256 of its 96-byte key, and its escrow read by it on every route", async () => {
    assert.equal(duskRecipientHash(TRAFFIC), TRAFFIC_HASH);

    const answers = { ...booked(), [`${EURD.route}/pending_balance`]: u64(10_000_000), [`${DUSK.route}/is_registered`]: Uint8Array.of(1) };
    const { asked, routes } = routesOf(answers);

    assert.deepEqual((await routes.escrow(TRAFFIC_HASH)).map(({ pending, registered, token }) => [token.symbol, registered, pending]), [
      ["DUSK", true, 0n],
      ["EURd", false, 10_000_000n],
      ["USDd", false, 0n],
    ]);
    assert.ok(asked.every(({ args }) => args === TRAFFIC_HASH.slice(2)));
  });
});

describe("a message, followed", () => {
  const MESSAGE = "ed2cb1330bb4746d16af2e23b0d68272a74c890459bd4702352de0b294d1213b";
  const TX = "86123720ef95abd0bc11583123b1c8f633195188fca0f1df985d1084a99b383f";
  /** @param {Record<string, unknown>} patch */
  const event = (patch) => ({ data: MESSAGE, origin: TX, reverted: false, source: MAILBOX, topic: "dispatch_id", ...patch });

  it("leaves Dusk as its own transaction's dispatch_id, from the Mailbox, in its block", async () => {
    /** @param {unknown[]} json */
    const read = async (json) => {
      const { asked, routes } = routesOf(booked(), { events: () => ({ contractEvents: { json } }) });
      const id = await routes.dispatchedId(`0x${TX.toUpperCase()}`, 4_888_567n);

      assert.deepEqual(asked, [{ query: "query { contractEvents(height: 4888567) { json } }" }]);

      return id;
    };

    // Another transaction's, another contract's, another topic's, or one reverted is not this transfer's.
    assert.equal(await read([event({ origin: "11".repeat(32) }), event({ source: "22".repeat(32) }), event({ topic: "process_id" }), event({ reverted: true })]), null);
    assert.equal(await read([event({ data: "33".repeat(32), origin: "11".repeat(32) }), event({})]), `0x${MESSAGE}`);
    assert.equal(await read([event({ data: "33" })]), null);
    assert.equal(await read([]), null);
  });

  it("arrives on Dusk in the transaction whose process_id names it, among at most 41 blocks, in one query", async () => {
    const delivery = "bbf13d74c6451e0d5042b550ad543f359db88b8ec40916f0fb5f298bfe457a25";
    /** @param {Record<string, unknown>} patch */
    const processed = (patch) => event({ origin: delivery, topic: "process_id", ...patch });
    const events = () => ({
      h4888145: { json: [processed({ data: "11".repeat(32), origin: "22".repeat(32) })] },
      h4888146: { json: [processed({ source: "33".repeat(32) }), processed({ reverted: true }), processed({})] },
    });
    const { asked, routes } = routesOf(booked(), { events });

    assert.deepEqual(await routes.processedOnDusk(`0x${MESSAGE}`, { from: 4_888_144n, to: 4_888_147n }), { hash: delivery, height: 4_888_146n });
    assert.deepEqual(asked, [{ query: `query { ${[4_888_144, 4_888_145, 4_888_146, 4_888_147].map((h) => `h${h}: contractEvents(height: ${h}) { json }`).join(" ")} }` }]);
    assert.equal(await routes.processedOnDusk("44".repeat(32), { from: 4_888_144n, to: 4_888_147n }), null);

    // No more than 41 blocks a search; none for an empty range.
    asked.length = 0;
    await routes.processedOnDusk(MESSAGE, { from: 0, to: 100 });
    assert.equal(asked[0]?.query?.split(": contractEvents").length, DELIVERY_HEIGHTS + 1);
    assert.equal(await routes.processedOnDusk(MESSAGE, { from: 5, to: 4 }), null);
    assert.equal(asked.length, 1);
  });

  it("sends complete GraphQL query documents through createDuskNode for both tracking directions", async () => {
    /** @type {string[]} */
    const bodies = [];
    const delivery = "bbf13d74c6451e0d5042b550ad543f359db88b8ec40916f0fb5f298bfe457a25";
    const node = createDuskNode({
      url: "https://node.example.test",
      fetch: async (url, init) => {
        assert.equal(url, "https://node.example.test/on/graphql/query");
        const body = String(init?.body ?? "");
        bodies.push(body);
        assert.match(body, /^query\s*\{[\s\S]*\}$/);
        if (body.includes("h123:")) {
          return new Response(JSON.stringify({ data: { h123: { json: [] }, h124: { json: [event({ origin: delivery, topic: "process_id" })] } } }));
        }
        return new Response(JSON.stringify({ data: { contractEvents: { json: [event({})] } } }));
      },
    });
    const routes = createHyperlane({ evm: async () => null, hyperlane: HYPERLANE, node });

    assert.equal(await routes.dispatchedId(TX, 123n), `0x${MESSAGE}`);
    assert.deepEqual(await routes.processedOnDusk(`0x${MESSAGE}`, { from: 123, to: 124 }), { hash: delivery, height: 124n });
    assert.deepEqual(bodies, [
      "query { contractEvents(height: 123) { json } }",
      "query { h123: contractEvents(height: 123) { json } h124: contractEvents(height: 124) { json } }",
    ]);
  });

  it("leaves the EVM chain as the Mailbox's DispatchId, with the token's SentTransferRemote, from the receipt", async () => {
    const id = "0x8bfceee4fc2bb2d10246a3b7c7ac8f75538cded9501f44382df39123c0f86db6";
    const receipt = {
      blockNumber: "0xb98c1c",
      effectiveGasPrice: "0x3b9aca00",
      from: TRAFFIC_EVM.toLowerCase(),
      gasUsed: "0x3e8",
      logs: [
        // Another contract's DispatchId-like log isn't the Mailbox's.
        { address: EURD.evmToken, data: "0x", topics: [toEventSelector("DispatchId(bytes32)"), pad("0x01")] },
        { address: EURD.evmToken, data: encodeAbiParameters([{ type: "uint256" }], [10_000_000n]), topics: [toEventSelector("SentTransferRemote(uint32,bytes32,uint256)"), pad("0x4455534c"), TRAFFIC_HASH] },
        { address: HYPERLANE.evm.mailbox.toLowerCase(), data: "0x", topics: [toEventSelector("DispatchId(bytes32)"), id] },
      ],
      status: "0x1",
      to: EURD.evmToken.toLowerCase(),
    };
    const more = { eth_getBlockByNumber: () => ({ timestamp: "0x6a2b5c90" }), eth_getTransactionReceipt: () => receipt };

    assert.deepEqual(await routesOf(booked(), { more }).routes.evmTransfer("0xaa", EURD), {
      at: 0x6a2b5c90 * 1_000,
      blockNumber: 0xb98c1cn,
      failed: false,
      feeWei: 1_000_000_000_000n,
      from: TRAFFIC_EVM,
      messageId: id,
      sent: { amount: 10_000_000n, destination: 1146442572, recipient: TRAFFIC_HASH },
      to: EURD.evmToken.toLowerCase(),
    });
    assert.equal(await routesOf(booked(), { more: { eth_getTransactionReceipt: () => null } }).routes.evmTransfer("0xaa", EURD), null);
  });

  it("arrives on the EVM chain in the Mailbox's first ProcessId log for it that wasn't removed", async () => {
    const id = `0x${"8b".repeat(32)}`;
    const more = {
      eth_getBlockByNumber: () => ({ timestamp: "0x10" }),
      eth_getLogs: () => [
        { blockNumber: "0x1", removed: true, transactionHash: `0x${"aa".repeat(32)}` },
        { blockNumber: "0x2", transactionHash: `0x${"BB".repeat(32)}` },
      ],
    };
    const { evmAsked, routes } = routesOf(booked(), { more });

    assert.deepEqual(await routes.processedOnEvm(id, 100n), { at: 16_000, hash: `0x${"bb".repeat(32)}` });
    assert.deepEqual(evmAsked[0]?.params, [{ address: HYPERLANE.evm.mailbox, fromBlock: "0x64", toBlock: "latest", topics: [toEventSelector("ProcessId(bytes32)"), id] }]);
    assert.equal(await routesOf(booked(), { more: { eth_getLogs: () => [] } }).routes.processedOnEvm(id, 1n), null);
  });
});

it("sets distinct Cerberus limits and typical costs for Dusk route calls", () => {
  assert.deepEqual(HYPERLANE_GAS, {
    approve: { limit: 20_000_000n, typical: 6_200_000n },
    claim: { limit: 35_000_000n, typical: 12_000_000n },
    claimFor: { limit: 120_000_000n, typical: 70_000_000n },
    transfer: { limit: 60_000_000n, typical: 25_000_000n },
  });
  assert.ok(Object.isFrozen(HYPERLANE_GAS));
  for (const gas of Object.values(HYPERLANE_GAS)) {
    assert.ok(Object.isFrozen(gas));
    assert.ok(gas.typical < gas.limit);
  }
});

describe("a transfer to the EVM chain", () => {
  it("deposits DUSK's amount and the route's fee, read now, and is the route's transfer_remote", async () => {
    const { asked, routes } = routesOf();
    const request = await routes.transferRequest({ amount: 1_000_000_000n, gasPrice: PRICE, recipient: TRAFFIC_EVM.toLowerCase(), sender: TRAFFIC, token: DUSK });

    assert.deepEqual(request, {
      contractId: DUSK.route,
      deposit: 1_000_000_000n + FEE,
      fee: FEE,
      fnArgs: request.fnArgs,
      fnName: "transfer_remote",
      gasLimit: HYPERLANE_GAS.transfer.limit,
      gasPrice: PRICE,
    });
    assert.deepEqual(readTransferRemote(request.fnArgs), { amount: 1_000_000_000n, destination: SEPOLIA, recipient: TRAFFIC_EVM, recipient32: `0x${"00".repeat(12)}${TRAFFIC_EVM.slice(2).toLowerCase()}` });
    assert.deepEqual(readTransferRemote(vm.runInNewContext(`Uint8Array.of(${request.fnArgs})`)), readTransferRemote(request.fnArgs));
    for (const wrong of [Uint16Array.from(request.fnArgs), Object.defineProperty(Uint16Array.from(request.fnArgs), Symbol.toStringTag, { value: "Uint8Array" }), Array.from(request.fnArgs)]) {
      assert.equal(readTransferRemote(wrong), null);
    }
    // The route, its quote for this transfer, the Mailbox's room, then the account.
    assert.deepEqual(asked.map((each) => each.fn ?? "account"), ["enrolled_router", "state_version", "quote_transfer_remote", "fee_credit", "memory_bytes", "account"]);
  });

  it("deposits a token's fee alone, once it's held, approved and not paused", async () => {
    const request = await routesOf().routes.transferRequest({ amount: 50_000_000n, gasPrice: PRICE, recipient: TRAFFIC_EVM, sender: TRAFFIC, token: EURD });

    assert.equal(request.deposit, FEE);

    for (const [answers, code, fields] of /** @type {const} */ ([
      [{ ...booked(), [`${EURD.token}/balance_of`]: u64(49_999_999) }, "not-held", { held: 49_999_999n }],
      [{ ...booked(), [`${EURD.token}/allowance`]: u64(1) }, "not-approved", { held: 1n }],
      [{ ...booked(), [`${EURD.token}/paused`]: Uint8Array.of(1) }, "paused", {}],
    ])) {
      await assert.rejects(routesOf(answers).routes.transferRequest({ amount: 50_000_000n, gasPrice: PRICE, recipient: TRAFFIC_EVM, sender: TRAFFIC, token: EURD }), refused(code, fields));
    }
  });

  it("is refused before any read for an amount no route carries or a recipient that isn't a nonzero EVM address", async () => {
    for (const amount of [0n, -1n, U64_MAX + 1n, /** @type {any} */ (1)]) {
      const { asked, routes } = routesOf();

      await assert.rejects(routes.transferRequest({ amount, gasPrice: PRICE, recipient: TRAFFIC_EVM, sender: TRAFFIC, token: DUSK }), refused("not-carried"), String(amount));
      assert.deepEqual(asked, []);
    }

    for (const recipient of [`0x${"11".repeat(32)}`, `0x${"00".repeat(20)}`, TRAFFIC, "0x8a51d0619286d937699d85c1a2c88d67a5a1b7", ""]) {
      const { asked, routes } = routesOf();

      await assert.rejects(routes.transferRequest({ amount: 1n, gasPrice: PRICE, recipient, sender: TRAFFIC, token: DUSK }), refused("not-evm-recipient"), recipient);
      assert.deepEqual(asked, []);
    }
  });

  it("is refused where the fee changed since the review, its deposit past a u64, its gas past the bound, or the DUSK short", async () => {
    const base = { gasPrice: PRICE, recipient: TRAFFIC_EVM, sender: TRAFFIC, token: DUSK };

    await assert.rejects(routesOf().routes.transferRequest({ ...base, amount: 1n, reviewedFee: FEE - 1n }), refused("fee-changed", { fee: FEE }));
    await routesOf().routes.transferRequest({ ...base, amount: 1n, reviewedFee: FEE });
    await assert.rejects(routesOf().routes.transferRequest({ ...base, amount: U64_MAX }), refused("not-carried"));
    await assert.rejects(routesOf().routes.transferRequest({ ...base, amount: 1n, gasLimitUpper: HYPERLANE_GAS.transfer.limit - 1n }), refused("over-gas-ceiling"));

    const needed = 1n + FEE + HYPERLANE_GAS.transfer.limit * PRICE;

    await routesOf(booked(), { balance: needed }).routes.transferRequest({ ...base, amount: 1n });
    await assert.rejects(routesOf(booked(), { balance: needed - 1n }).routes.transferRequest({ ...base, amount: 1n }), refused("not-enough", { held: needed - 1n, needed }));
    await assert.rejects(routesOf({ ...booked(), [`${MAILBOX}/memory_bytes`]: u64(3n * 1024n ** 3n) }).routes.transferRequest({ ...base, amount: 1n }), refused("mailbox-full"));
  });
});

describe("an approval for a route", () => {
  it("is exactly the amount, for the route as a contract spender, once the transfer after it could go and both are paid for", async () => {
    const base = { amount: 1_000_000_000_000n, gasPrice: PRICE, recipient: TRAFFIC_EVM, sender: TRAFFIC, token: EURD };
    const answers = { ...booked(), [`${EURD.token}/balance_of`]: u64(base.amount) };
    const request = await routesOf(answers).routes.approveRequest(base);

    assert.equal(request.contractId, EURD.token);
    assert.equal(request.fnName, "approve");
    assert.equal(request.gasLimit, HYPERLANE_GAS.approve.limit);
    // Live transaction fdec0ef0…: 1e12 units of EURd for its route.
    assert.equal(toHex(request.fnArgs), `0010a5d4e8000000` + `02` + EURD.route + "00".repeat(208 - 41));

    const needed = (HYPERLANE_GAS.approve.limit + HYPERLANE_GAS.transfer.limit) * PRICE + FEE;

    await assert.rejects(routesOf(answers, { balance: needed - 1n }).routes.approveRequest(base), refused("not-enough", { needed }));
    // The transfer after it within the bound too.
    await assert.rejects(routesOf(answers).routes.approveRequest({ ...base, gasLimitUpper: HYPERLANE_GAS.approve.limit }), refused("over-gas-ceiling"));
    await assert.rejects(routesOf(answers).routes.approveRequest({ ...base, token: DUSK }), refused("native"));
    await assert.rejects(routesOf({ ...answers, [`${EURD.token}/paused`]: Uint8Array.of(1) }).routes.approveRequest(base), refused("paused"));
  });
});

describe("a claim of a route's escrow", () => {
  const held = { ...booked(), [`${EURD.route}/pending_balance`]: u64(10_000_000) };

  it("is claim_pending by the account, or claim_pending_for its raw key by another, at a far larger limit", async () => {
    const own = await routesOf(held).routes.claimRequest({ account: TRAFFIC, gasPrice: PRICE, signer: TRAFFIC, token: EURD });

    assert.deepEqual(own, { contractId: EURD.route, deposit: 0n, fnArgs: new Uint8Array(), fnName: "claim_pending", gasLimit: HYPERLANE_GAS.claim.limit, gasPrice: PRICE, pending: 10_000_000n });

    const other = await routesOf(held).routes.claimRequest({ account: TRAFFIC, gasPrice: PRICE, signer: OTHER, token: EURD });

    assert.equal(other.fnName, "claim_pending_for");
    assert.equal(other.gasLimit, HYPERLANE_GAS.claimFor.limit);
    assert.equal(toHex(other.fnArgs), `${toHex(accountToRawKey(TRAFFIC) ?? [])}${"00".repeat(7)}`);
    assert.equal(readClaimPendingFor(other.fnArgs), TRAFFIC);
    assert.equal(readClaimPendingFor(`0x${toHex(other.fnArgs)}`), TRAFFIC);
    const dirty = other.fnArgs.slice();
    dirty[199] = 1;
    assert.equal(readClaimPendingFor(dirty), null);
  });

  it("is refused with nothing held, the token paused, its gas past the bound, the signer short, or no account", async () => {
    const base = { account: TRAFFIC, gasPrice: PRICE, signer: OTHER, token: EURD };

    await assert.rejects(routesOf().routes.claimRequest(base), refused("nothing-to-claim"));
    await assert.rejects(routesOf({ ...held, [`${EURD.token}/paused`]: Uint8Array.of(1) }).routes.claimRequest(base), refused("paused"));
    await assert.rejects(routesOf(held).routes.claimRequest({ ...base, gasLimitUpper: 50_000_000n }), refused("over-gas-ceiling"));
    await routesOf(held).routes.claimRequest({ ...base, gasLimitUpper: 50_000_000n, signer: TRAFFIC });
    const needed = HYPERLANE_GAS.claimFor.limit * PRICE;
    await assert.rejects(routesOf(held, { balance: needed - 1n }).routes.claimRequest(base), refused("not-enough", { needed }));
    await assert.rejects(routesOf(held).routes.claimRequest({ ...base, signer: TRAFFIC_EVM }), refused("not-an-account"));
  });
});

describe("a transfer back to Dusk", () => {
  const ZERO = `0x${"00".repeat(20)}`;
  const base = { amount: 1_000_000n, from: TRAFFIC_EVM, recipient: TRAFFIC, token: EURD };

  it("pays the token's whole charge for delivery as its value, simulated from its sender, to the recipient's hash", async () => {
    const quotes = [
      { amount: 132_000_000_001n, token: ZERO },
      { amount: 1_000_000n, token: EURD.evmToken },
      { amount: 0n, token: EURD.evmToken },
    ];
    const { evmAsked, routes } = routesOf(booked(), { quotes });
    const request = await routes.inboundRequest(base);

    assert.deepEqual({ ...request, data: undefined }, { data: undefined, from: TRAFFIC_EVM, to: EURD.evmToken, value: 132_000_000_001n });
    assert.deepEqual(decodeFunctionData({ abi: HYPERLANE_EVM_ABI, data: request.data }).args, [HYPERLANE.dusk.domain, TRAFFIC_HASH, 1_000_000n]);
    assert.deepEqual(evmAsked.at(-1)?.params, [{ data: request.data, from: TRAFFIC_EVM, to: EURD.evmToken, value: "0x1ebbd02801" }, "latest"]);
  });

  it("is refused where the token takes a fee in itself or another token, its fee changed, Dusk's token is paused, or the route doesn't name the token", async () => {
    const own = [
      { amount: 1n, token: ZERO },
      { amount: 1_005_000n, token: EURD.evmToken },
    ];

    await assert.rejects(routesOf(booked(), { quotes: own }).routes.inboundRequest(base), refused("token-fee", { fee: 5_000n }));
    await assert.rejects(routesOf(booked(), { quotes: [{ amount: 1n, token: USDD.evmToken }] }).routes.inboundRequest(base), refused("other-token-fee"));
    await assert.rejects(routesOf(booked(), { quotes: [{ amount: 2n, token: ZERO }] }).routes.inboundRequest({ ...base, reviewedFee: 1n }), refused("fee-changed", { fee: 2n }));
    await assert.rejects(routesOf({ ...booked(), [`${EURD.token}/paused`]: Uint8Array.of(1) }).routes.inboundRequest(base), refused("paused"));
    await assert.rejects(routesOf(booked(), { routers: { EURd: `0x${USDD.route}` } }).routes.inboundRequest(base), refused("route-not-as-booked"));
    await assert.rejects(routesOf().routes.inboundRequest({ ...base, recipient: TRAFFIC_EVM }), refused("not-an-account"));
    await assert.rejects(routesOf().routes.inboundRequest({ ...base, amount: 0n }), refused("not-carried"));

    // An eth_call returning empty "0x" cannot decode a bytes32 message ID and must be rejected.
    const emptySim = routesOf(booked(), {
      more: {
        eth_call: (params) => {
          const { functionName } = decodeFunctionData({ abi: HYPERLANE_EVM_ABI, data: params[0].data });
          if (functionName === "routers") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: `0x${EURD.route}` });
          if (functionName === "quoteTransferRemote") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: [{ amount: 1n, token: ZERO }] });
          return "0x";
        },
      },
    }).routes;
    await assert.rejects(emptySim.inboundRequest(base));
  });

  it("reads EVM account state, transfer gas with fallback, tx value, and guards missing log blockNumber", async () => {
    const { routes } = routesOf(booked(), {
      more: {
        eth_call: (params) => {
          const { functionName } = decodeFunctionData({ abi: HYPERLANE_EVM_ABI, data: params[0].data });
          if (functionName === "balanceOf") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: 25_000_000n });
          if (functionName === "quoteGasPayment") return encodeFunctionResult({ abi: HYPERLANE_EVM_ABI, functionName, result: 42_000n });
          throw new Error(`unexpected ${functionName}`);
        },
        eth_estimateGas: () => "0x3d090",
        eth_gasPrice: () => "0x3b9aca00",
        eth_getBalance: () => "0xde0b6b3a7640000",
        eth_getLogs: () => [{ removed: false, transactionHash: `0x${"ab".repeat(32)}` }],
        eth_getTransactionByHash: () => ({ value: "0x64" }),
      },
    });

    assert.deepEqual(await routes.evmState(EURD, TRAFFIC_EVM), {
      balance: 25_000_000n,
      deliveryFeeWei: 42_000n,
      gasCoinWei: 1_000_000_000_000_000_000n,
      gasPriceWei: 1_000_000_000n,
    });
    assert.equal(await routes.transferGas(EURD, { amount: 1n, owner: TRAFFIC_EVM, recipient: TRAFFIC_HASH, value: 42_000n }), 250_000n);
    assert.equal(await routes.evmValue(`0x${"11".repeat(32)}`), 100n);
    assert.deepEqual(await routes.processedOnEvm(`0x${"22".repeat(32)}`, 10), { at: null, hash: `0x${"ab".repeat(32)}` });

    const fallback = routesOf(booked(), { more: { eth_estimateGas: () => { throw new Error("revert"); } } }).routes;
    assert.equal(await fallback.transferGas(EURD, { amount: 1n, owner: TRAFFIC_EVM, recipient: TRAFFIC_HASH, value: 0n }), EVM_TRANSFER_GAS_FALLBACK);
  });
});
