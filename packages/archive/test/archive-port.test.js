// What the package does that app-core's history.js didn't, or does its own way.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as archive from "@dusk-network/archive";
import { Fault } from "@dusk-network/primitives";

import { fakeArchive, fixture, memoryDatabase } from "./fixtures/helpers.js";
import { protocols } from "./fixtures/port.js";
import { duskEvmContracts } from "@dusk-network/protocols/duskevm";

const [A] = Object.keys(fixture.accounts);

describe("errors", () => {
  it("are Faults, with the code a caller acts on", () => {
    const none = new archive.NoArchiveError("https://node.example");
    const stale = new archive.StaleHistoryError();

    assert.ok(none instanceof Fault && none instanceof archive.NoArchiveError);
    assert.deepEqual([none.name, none.code, none.url, none.message, none.submission], ["NoArchiveError", "unsupported", "https://node.example", "https://node.example has no archive", "not_sent"]);
    assert.ok(stale instanceof Fault);
    assert.deepEqual([stale.name, stale.code], ["StaleHistoryError", "context_changed"]);
  });

  it("keep the node's refusal as the cause of a NoArchiveError", async () => {
    const node = fakeArchive();

    node.archive = false;
    await assert.rejects(node.archiveClient().query('query { o: moonlightHistory(sender: "x", fromBlock: 0) { json } }'), (error) => {
      assert.ok(error instanceof archive.NoArchiveError);
      assert.equal(error.cause?.code, "refused");
      assert.match(error.message, /^Unknown field "moonlightHistory"/);

      return true;
    });
  });

  it("refuse an answer of the app's caller that isn't GraphQL's data", async () => {
    for (const answer of [null, undefined]) assert.deepEqual(await archive.createArchive({ query: async () => answer, url: "mine" }).query("q"), {});
    for (const answer of [[], "text", 7]) {
      await assert.rejects(archive.createArchive({ query: async () => answer, url: "mine" }).query("q"), { code: "bad_response" });
    }
  });

  it("refuse a time limit that isn't one", () => {
    for (const timeoutMs of [0, -5, NaN]) assert.throws(() => archive.createArchive({ timeoutMs, url: fixture.nodeUrl }), { code: "invalid_input" });
  });
});

describe("without the protocols' readers", () => {
  const SOZU = "72883945ac1aa032a88543aacc9e358d1dfef07717094c05296ce675f23078f2";
  const { bridge: BRIDGE } = duskEvmContracts(2);
  const row = (fields) => ({ blockHeight: 1, counterparty: null, direction: "out", hash: "ab".repeat(32), kind: "contract_call", memo: "", payer: true, value: "0", ...fields });

  it("reads no call as Sozu's, and reads it once they're given", () => {
    const stake = row({ contractId: SOZU, fnName: "sozu_stake" });

    assert.equal(archive.historyEntry(stake, { network: 2 }).sozu, false);
    assert.equal(archive.historyEntry(stake, { network: 2, protocols }).sozu, true);
  });

  it("reads no call as the bridge's, so none waits for its arguments", async () => {
    const call = row({ contractId: BRIDGE, detailsAt: 1 });
    const store = memoryDatabase().storeFor("b");
    const without = archive.createHistory({ account: A, archive: fakeArchive().archiveClient(), network: 2, store });
    const withReaders = archive.createHistory({ account: A, archive: fakeArchive().archiveClient(), network: 2, protocols, store });

    assert.deepEqual([without.needsDetails(call), withReaders.needsDetails(call)], [false, true]);

    const node = fakeArchive();
    const hashes = Object.keys(fixture.details).slice(0, 5);

    for (const found of (await archive.fetchTxDetails(node.archiveClient(), hashes, { args: new Set(hashes), network: 2 })).values()) assert.equal(found.bridge, undefined);
    assert.ok(node.detailQueries()[0].query.includes(" data"), "the arguments are still asked where `args` says");
  });

  it("syncs a whole history all the same", async () => {
    const history = archive.createHistory({ account: A, archive: fakeArchive().archiveClient(), network: 2, store: memoryDatabase().storeFor("a") });

    await history.sync({ maxDetailRequests: 20, maxRequests: 40 });

    const { complete, entries } = await history.read({ limit: 1_000 });

    assert.ok(complete && entries.length > 0);
    assert.ok(entries.every((entry) => !history.needsDetails(entry) && entry.bridge === undefined && entry.sozu === false));
  });
});

describe("parseHistoryEntry", () => {
  it("names a counterparty by text alone, and takes the same kind as app-core did", () => {
    const transfer = (receiver) => ({
      block_height: 1,
      events: [{ data: { memo: "", receiver, sender: A, value: "0" }, target: archive.TRANSFER_CONTRACT, topic: "moonlight" }],
      origin: "ab".repeat(32),
    });

    for (const receiver of [1, true, { Phoenix: "ph" }, ["x"]]) {
      const entry = archive.parseHistoryEntry(A, transfer(receiver));

      assert.deepEqual([entry.counterparty, entry.kind, entry.direction], [null, "transfer", "out"], JSON.stringify(receiver));
    }
    assert.equal(archive.parseHistoryEntry(A, transfer("someone")).counterparty, "someone");
  });
});

describe("a store that loses the head under a run", () => {
  it("fails the step rather than keep a state without one", async () => {
    const kept = memoryDatabase().storeFor("c");
    const headless = ({ finalized: _f, genesis: _g, headAt: _h, target: _t, ...rest }) => rest;
    const store = { ...kept, commit: (entries, update) => kept.commit(entries, (before) => update(before && headless(before))) };
    const history = archive.createHistory({ account: A, archive: fakeArchive().archiveClient(), network: 2, store });

    await assert.rejects(history.sync({ maxDetailRequests: 0, maxRequests: 4 }), { message: "The history's state has no head" });
  });
});
