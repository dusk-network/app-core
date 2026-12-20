import assert from "node:assert/strict";
import { it } from "node:test";

import { networks } from "@dusk-network/networks";
import { depositArrivals, migrationPayouts, serviceArrivals } from "@dusk-network/app-core/bridge";
import { evmAddressOf } from "@dusk-network/app-core/duskevm";
import { fetchShieldedBlocks, shieldedHistory } from "@dusk-network/app-core/shielded";
import { sozuFacts } from "@dusk-network/app-core/sozu";
import { DUSK, OTHER, PAID_SEPOLIA, RECIPIENT, SENDER, TENTH, bridgeFinalized, depositEntry, details, fakeChain, moonlight, second, sent, transferTx } from "./fixtures/bridge.js";
import { fakeArchive, readFixture } from "./fixtures/helpers.js";
import { blocksNode, memoryStores, noteTree, sentNotes, treeLeaves, valueOf } from "./fixtures/shielded.js";

// Complete each group in reverse order, without sleeps or a barrier that would hang a serial implementation.
function reads() {
  const waiting = [];
  const started = [];
  let peak = 0;
  let active = 0;

  return {
    started,
    async pause(item) {
      started.push(item);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => {
        if (!waiting.length) queueMicrotask(() => waiting.splice(0).reverse().forEach((finish) => finish()));
        waiting.push(resolve);
      });
      active -= 1;
    },
    check(count) {
      assert.equal(active, 0);
      assert.equal(started.length, count);
      assert.equal(peak, 4);
    },
  };
}

const hash = (i) => i.toString(16).padStart(64, "0");
const hashes = Array.from({ length: 201 }, (_, i) => hash(i + 1));
const changed = { message: "The wallet changed while its shielded history was read" };

it("looks up each missing log block once and keeps credits in log order within the window budget", async () => {
  const blocks = [101, 101, 102, 103, 104, 105, 106];
  const logs = blocks.map((block, i) => bridgeFinalized({ block, from: evmAddressOf(SENDER), hash: "0x" + hashes[i], to: RECIPIENT, wei: TENTH * DUSK }));
  const chain = fakeChain({ head: 500, logs: [...logs, { ...logs[0], block: 107n }] });
  const calls = reads();
  const blockTimes = new Map([[103, second(103)]]);
  const fetch = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "eth_getBlockByNumber") await calls.pause(Number(params[0]));
    return chain.fetch(url, init);
  };
  const deposit = sent("aa", second(100), { notBefore: 100 });
  const options = { blockTimes, deposits: [deposit], fetch, maxWindows: 1, network: 2, now: second(500), via: "rpc" };
  const result = await depositArrivals(options);

  calls.check(5);
  assert.deepEqual(calls.started, [101, 102, 104, 105, 106]);
  assert.equal(chain.ranges().length, 1);
  assert.equal(result.requests, 7);
  assert.deepEqual([...blockTimes.keys()], [103, 101, 102, 104, 105, 106]);
  assert.deepEqual(result.arrivals.get(deposit.hash).scan.seen.map(({ hash, at }) => [hash, at]), logs.map((log) => [log.hash, second(log.block)]));
  assert.equal((await depositArrivals(options)).requests, 2);

  // A later stamp must not replace an earlier lookup for the same block, and a
  // timestamped log after a failed lookup must not leak past the failure prefix.
  blockTimes.clear();
  const mixed = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "eth_getBlockByNumber" && Number(params[0]) === 104) throw new Error("no time");
    const answer = await fetch(url, init);
    if (method !== "eth_getLogs") return answer;
    const body = await answer.json();
    body.result[1].blockTimestamp = second(110) / 1000;
    body.result[2].blockTimestamp = second(111) / 1000;
    body.result[5].blockTimestamp = second(115) / 1000;
    return Response.json(body);
  };
  const failed = await depositArrivals({ ...options, fetch: mixed });
  assert.equal(failed.arrivals.get(deposit.hash).error, "no time");
  assert.deepEqual([...blockTimes], [[101, second(110)], [102, second(111)], [103, second(103)]]);

  // An earlier timestamped log satisfies a later untimestamped log in the same block without an RPC lookup.
  blockTimes.clear();
  const looked = [];
  const stampedFirst = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "eth_getBlockByNumber") looked.push(Number(params[0]));
    const answer = await chain.fetch(url, init);
    if (method !== "eth_getLogs") return answer;
    const body = await answer.json();
    body.result[0].blockTimestamp = second(110) / 1000;
    return Response.json(body);
  };
  await depositArrivals({ ...options, fetch: stampedFirst });
  assert.deepEqual(looked, [102, 103, 104, 105, 106]);
  assert.equal(blockTimes.get(101), second(110));
});

it("counts only started transfer batches and reports the first error in input order", async () => {
  const route = PAID_SEPOLIA.routes.services[0];
  const transfers = hashes.map((hash) => ({ hash, route: route.id }));
  const transactions = Object.fromEntries(hashes.slice(0, 200).map((hash) => [hash, transferTx({ height: 1, receiver: route.account, seconds: 1, sender: OTHER, value: 1 })]));
  const node = fakeArchive({ transactions });
  const calls = reads();
  node.before = calls.pause;
  const options = { archive: node.archiveClient(), network: PAID_SEPOLIA, transfers: [...transfers, transfers[0]] };
  const result = await serviceArrivals(options);

  calls.check(5);
  assert.equal(result.requests, 5);
  assert.deepEqual([...result.arrivals.keys()], hashes);
  assert.equal(result.arrivals.get(hashes[199]).problem, "under-fee");
  assert.deepEqual(result.arrivals.get(hashes[200]), { state: "waiting" });

  const failure = reads();
  node.before = async (query) => {
    await failure.pause(query);
    throw new Error(query.includes(hashes[0]) ? "first" : "later");
  };
  const failed = await serviceArrivals(options);

  failure.check(4);
  assert.equal(failed.requests, 4);
  assert.deepEqual(failed.arrivals.get(hashes[0]), { state: "unknown", reason: "error", error: "first" });
});

it("batches unique payout details after the memo query and pairs each result with its migration", async () => {
  const { id, payoutAccount } = networks.mainnet.routes.migrations[0];
  const migrations = hashes.map((hash) => ({ hash: "0x" + hash, amount: DUSK, route: id }));
  const node = fakeArchive({
    memos: Object.fromEntries(migrations.map(({ hash }, i) => {
      const row = moonlight({ hash: hashes[i], height: i, memo: hash, receiver: OTHER, sender: payoutAccount, value: DUSK });
      return [hash, [row, row]];
    })),
    details: Object.fromEntries(hashes.map((hash, i) => [hash, details(100 + i)])),
  });
  const calls = reads();
  node.before = async (query) => {
    if (query.includes("tx(hash:")) await calls.pause(query);
  };
  const options = { account: OTHER, archive: node.archiveClient(), migrations, network: 1 };
  const result = await migrationPayouts(options);

  calls.check(5);
  assert.equal(result.requests, 6);
  assert.deepEqual([...result.payouts].map(([key, payout]) => [key, payout.hash, payout.at]), hashes.map((hash, i) => ["0x" + hash, hash, (100 + i) * 1000]));

  node.before = async (query) => {
    if (query.includes("tx(hash:")) throw new Error("details failed");
  };
  const failed = await migrationPayouts(options);
  assert.equal(failed.requests, 5);
  assert.deepEqual(failed.payouts.get(migrations[0].hash), { state: "unknown", reason: "error", error: "details failed" });
});

it("resumes after the page budget and caches only finalized deposit calls in history order", async () => {
  const peers = hashes;
  const own = sent("aa", second(200), { notBefore: 100 });
  const sender = [...peers, own.hash].map((hash, i) => depositEntry({ hash, height: 4799 + i, sender: SENDER, value: TENTH }));
  const node = fakeArchive({
    accounts: { [SENDER]: { sender, receiver: [] } },
    details: Object.fromEntries(peers.map((hash, i) => [hash, { ...details(100, { err: "failed" }), blockHeight: 4799 + i }])),
  });
  const calls = reads();
  node.before = async (query) => {
    if (query.includes("tx(hash:")) await calls.pause(query);
  };
  const cache = new Map();
  const options = { archive: node.archiveClient(), cache, deposits: [own], fetch: fakeChain({ head: 500 }).fetch, network: 2, now: second(500), via: "rpc" };
  const first = await depositArrivals(options);

  assert.equal(first.requests, 4);
  assert.equal(node.historyQueries().length, 4);
  assert.equal(calls.started.length, 0);
  const resumed = { ...options, deposits: [{ ...own, scan: first.arrivals.get(own.hash).scan }] };
  const next = await depositArrivals(resumed);

  calls.check(5);
  assert.equal(next.requests, 8);
  const cached = () => [...cache.values()].map((text) => JSON.parse(text).hash);
  assert.deepEqual(cached(), peers);
  assert.equal((await depositArrivals(resumed)).requests, 3);

  cache.clear();
  node.before = async (query) => {
    if (query.includes(peers[50])) throw new Error("deposit calls failed");
  };
  // The archive failure falls back to the RPC. No later batch writes through the failure.
  const fallback = await depositArrivals(resumed);
  assert.equal(fallback.requests, 7);
  assert.deepEqual(cached(), peers.slice(0, 50));
});

it("reads shielded blocks in bounded groups, once per height, in caller order", async () => {
  const heights = Array.from({ length: 61 }, (_, i) => 100 - i);
  const node = blocksNode();
  const calls = reads();
  node.before = calls.pause;
  const blocks = await fetchShieldedBlocks(node.client, [...heights, ...heights, -1]);

  calls.check(5);
  assert.deepEqual(node.heights().flat(), heights);
  assert.deepEqual([...blocks.keys()], heights);

  // Once stale, even a subsequent true must not allow a sibling request.
  let checks = 0;
  await assert.rejects(fetchShieldedBlocks(node.client, heights, { isCurrent: () => ++checks !== 2 }), changed);
  assert.equal(node.queries.length, 6);

  const stopped = reads();
  const controller = new AbortController();
  node.before = async (query) => {
    await stopped.pause(query);
    controller.abort();
  };
  await assert.rejects(fetchShieldedBlocks(node.client, heights, { isCurrent: () => !controller.signal.aborted }), changed);
  stopped.check(4);
});

it("values notes in order and verifies persisted decoys before either block request", async () => {
  const notes = sentNotes();
  const tree = noteTree(treeLeaves({ distinct: true })).tree;
  const run = async (valueOf, isCurrent) => {
    const node = blocksNode();
    const { store, treeHeights } = memoryStores();
    const get = store.get;
    let verified = false;
    store.get = async () => {
      const record = await get();
      verified = record?.decoys.length === 16;
      return record;
    };
    node.before = () => assert.ok(verified);
    const history = await shieldedHistory({ archive: node.client, isCurrent, notes: () => notes, random: () => 1, store, synced: true, tree, treeHeights, valueOf });
    return { history, heights: node.heights() };
  };
  const calls = reads();
  const result = await run(async (note) => {
    await calls.pause(note);
    return valueOf(note);
  });

  calls.check(5);
  assert.deepEqual(calls.started, notes);
  assert.equal(result.heights.length, 2);
  assert.equal(result.history.pending, false);
  assert.deepEqual(result, await run(valueOf));

  const stopped = reads();
  let current = true;
  await assert.rejects(run(async (note) => {
    await stopped.pause(note);
    current = false;
    return valueOf(note);
  }, () => current), changed);
  stopped.check(4);

  const failed = reads();
  await assert.rejects(run(async (note) => {
    await failed.pause(note);
    throw new Error(note === notes[0] ? "first" : "later");
  }), { message: "first" });
  failed.check(4);
});

it("keeps Sozu facts and cache writes in order and stops at the first failed batch", async () => {
  const { account, stakes } = readFixture("sozu-testnet.json");
  const raw = stakes[0];
  const event = raw.events.find((event) => event.topic === "deposit" && typeof event.data === "string");
  const rows = hashes.slice(0, 101).map((hash, blockHeight) => ({
    hash, blockHeight, contractId: event.target, sozu: "stake", source: "public", status: "executed", value: Buffer.from(event.data, "hex").readBigUInt64LE(),
  }));
  const cache = new Map();
  const calls = reads();
  const archive = {
    async query(text) {
      await calls.pause(text);
      return Object.fromEntries([...text.matchAll(/(h\d+): .*?fromBlock: (\d+)/g)].map(([, alias, index]) => [alias, { json: [{ ...raw, origin: hashes[index] }] }]));
    },
  };
  const facts = await sozuFacts({ account, archive, cache, rows });

  calls.check(5);
  assert.deepEqual([...facts.keys()], hashes.slice(0, 101));
  assert.deepEqual([...cache.keys()], [...facts.keys()].map((hash) => "sozu2:" + hash));

  cache.clear();
  const query = archive.query;
  archive.query = async (text) => {
    const data = await query(text);
    if (text.includes("fromBlock: 25,")) throw new Error("failed");
    return data;
  };
  await assert.rejects(sozuFacts({ account, archive, cache, rows }), { message: "failed" });
  calls.check(9);
  assert.deepEqual([...cache.keys()], hashes.slice(0, 25).map((hash) => "sozu2:" + hash));
});
