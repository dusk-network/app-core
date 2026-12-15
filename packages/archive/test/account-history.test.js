// Explorer's accountHistory.spec.js, against a fake archive that pages as
// the archive and explorer's fake node do.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createAccountHistory } from "@dusk-network/archive";

const ACCOUNT = "account-a";
const TIP = 4_736_000;

const idOf = (n) => n.toString(16).padStart(64, "0");
const transfers = (length, first, stride, id) => Array.from({ length }, (_, i) => ({ height: first + i * stride, origin: idOf(id + i) }));
// 37 sent and 21 received over ten days, as user2's on testnet.
const SENT = transfers(37, 4_650_000, 2300, 1000);
const RECEIVED = transfers(21, 4_650_100, 4100, 2000);

/** The archive's paging of one direction's list, oldest first; null when empty. */
function pageOf(list, { fromBlock = 0, maxCount, pageCount = 1, toBlock }) {
  const kept = list.filter((entry) => entry.height >= fromBlock && (toBlock === undefined || entry.height <= toBlock)).sort((a, b) => a.height - b.height);
  const picked = maxCount === undefined ? kept : kept.slice((pageCount - 1) * maxCount, pageCount * maxCount);

  return picked.length ? { json: picked.map((entry) => ({ block_height: entry.height, events: [], origin: entry.origin })) } : null;
}

/** An archive with the account's transfers, which keeps what it's asked. */
function archiveOf({ received = [], sent = [] } = {}, tip = TIP) {
  const queries = [];
  const lookups = [];

  return {
    api: {
      getTransactionsById: async (ids) => {
        lookups.push(ids);

        return ids.map((txid) => ({ txid }));
      },
      query: async (text) => {
        queries.push(text);

        const data = {};

        if (text.includes("tip: block(height: -1) { header { height } }")) data.tip = { header: { height: tip } };
        for (const [, alias, way, account, args] of text.matchAll(/(sent|received): moonlightHistory\((sender|receiver): "([^"]+)", ([^)]*)\) \{ json \}/g)) {
          const range = Object.fromEntries([...args.matchAll(/(\w+): (\d+)/g)].map(([, key, value]) => [key, Number(value)]));

          data[alias] = account === ACCOUNT ? pageOf(way === "sender" ? sent : received, range) : null;
        }

        return data;
      },
    },
    lookups,
    queries,
  };
}

/** The transfers, newest block first, then by ID, each once. */
const newestFirst = (entries) =>
  [...new Map(entries.map((entry) => [entry.origin, entry])).values()].sort((a, b) => (a.height === b.height ? a.origin.localeCompare(b.origin) : b.height - a.height)).map((entry) => entry.origin);

/** Every transaction the history gives, page after page. */
async function readAll(history, size) {
  const pages = [];

  for (let n = 0; n < 100; n += 1) {
    const page = await history.next(size);

    pages.push(page.transactions.map((tx) => tx.txid));
    if (page.done) return pages;
  }

  throw new Error("The history never ended");
}

describe("createAccountHistory", () => {
  it("pages small accounts from one history read", async () => {
    const node = archiveOf({ received: RECEIVED, sent: SENT });
    const history = createAccountHistory(node.api, ACCOUNT);
    const first = await history.next(25);

    assert.equal(first.done, false);
    assert.deepEqual(first.transactions.map((tx) => tx.txid), newestFirst([...SENT, ...RECEIVED]).slice(0, 25));
    assert.equal(node.queries.length, 1);
    assert.equal(node.queries[0], `query { tip: block(height: -1) { header { height } }, sent: moonlightHistory(sender: "${ACCOUNT}", fromBlock: 0, maxCount: 50) { json }, received: moonlightHistory(receiver: "${ACCOUNT}", fromBlock: 0, maxCount: 50) { json } }`);
    // Only that page's transactions.
    assert.deepEqual(node.lookups.map((ids) => ids.length), [25]);

    const second = await history.next(25);
    const third = await history.next(25);

    assert.deepEqual([second.done, second.transactions.length, third.done], [false, 25, true]);
    assert.deepEqual([...first.transactions, ...second.transactions, ...third.transactions].map((tx) => tx.txid), newestFirst([...SENT, ...RECEIVED]));
    assert.equal(node.queries.length, 1);
  });

  it("pages dense histories without omissions or repeats", async () => {
    // 600 sent over the last 300,000 blocks, a crowded block of 120 sent
    // and 60 received among them, and 200 received in its last day.
    const sent = [...transfers(600, 4_436_000, 500, 10000), ...transfers(120, 4_600_250, 0, 20000)];
    const received = [
      ...transfers(60, 4_600_250, 0, 30000),
      ...transfers(200, 4_727_400, 40, 40000),
      // A transfer to itself, listed both ways.
      { height: 4_735_500, origin: idOf(10_599) },
    ];
    const node = archiveOf({ received, sent });
    const pages = await readAll(createAccountHistory(node.api, ACCOUNT), 25);

    assert.deepEqual(pages.flat(), newestFirst([...sent, ...received]));
    assert.ok(pages.slice(0, -1).every((page) => page.length === 25));
    // A page each, and the reads of history it took, spread over them.
    assert.equal(node.lookups.length, pages.length);
    assert.ok(node.queries.length < pages.length, `${node.queries.length} reads for ${pages.length} pages`);
    assert.ok(node.queries.some((text) => /toBlock: 4600250, maxCount: 50, pageCount: 2\)/.test(text)), "the crowded block, a page at a time");
  });

  it("bounds reads for a busy account's newest page", async () => {
    const sent = transfers(5000, 4_000_000, 140, 50000);
    const node = archiveOf({ sent });
    const first = await createAccountHistory(node.api, ACCOUNT).next(25);

    assert.deepEqual(first.transactions.map((tx) => tx.txid), newestFirst(sent).slice(0, 25));
    assert.ok(node.queries.length <= 6, `${node.queries.length} reads`);
    // At most a page each way per read.
    assert.ok(node.queries.every((text) => [...text.matchAll(/maxCount: (\d+)/g)].every(([, n]) => n === "50")));
  });

  it("ends immediately for empty histories", async () => {
    const node = archiveOf();

    assert.deepEqual(await createAccountHistory(node.api, ACCOUNT).next(25), { done: true, transactions: [] });
    assert.equal(node.queries.length, 1);
    assert.equal(node.lookups.length, 0);
  });

  it("leaves out what's newer than the last block it read, for the next pager", async () => {
    const node = archiveOf({ sent: [...SENT, { height: TIP + 3, origin: idOf(9) }] });

    assert.deepEqual((await readAll(createAccountHistory(node.api, ACCOUNT), 100)).flat(), newestFirst(SENT));
  });

  it("serves one call at a time, and carries on after one that failed", async () => {
    const node = archiveOf({ received: RECEIVED, sent: SENT });
    let fail = true;
    const history = createAccountHistory(
      {
        ...node.api,
        query: async (text) => {
          if (fail) {
            fail = false;
            throw new Error("busy");
          }

          return node.api.query(text);
        },
      },
      ACCOUNT
    );
    const [failed, first, second] = await Promise.allSettled([history.next(10), history.next(10), history.next(10)]);

    assert.equal(failed.reason.message, "busy");
    assert.deepEqual([...first.value.transactions, ...second.value.transactions].map((tx) => tx.txid), newestFirst([...SENT, ...RECEIVED]).slice(0, 20));
  });

  it("never reads for two calls at once, so pages don't overlap", async () => {
    const sent = transfers(400, 4_000_000, 1000, 70000);
    const node = archiveOf({ sent });
    let reading = 0;
    let most = 0;
    const history = createAccountHistory(
      {
        ...node.api,
        query: async (text) => {
          most = Math.max(most, ++reading);
          await new Promise((resolve) => setTimeout(resolve, 2));
          reading -= 1;

          return node.api.query(text);
        },
      },
      ACCOUNT
    );
    const pages = await Promise.all([history.next(60), history.next(60), history.next(60)]);

    assert.equal(most, 1);
    assert.deepEqual(pages.flatMap((page) => page.transactions.map((tx) => tx.txid)), newestFirst(sent).slice(0, 180));
  });

  it("refuses an archive that gives no last block", async () => {
    await assert.rejects(createAccountHistory({ getTransactionsById: async () => [], query: async () => ({}) }, ACCOUNT).next(25), {
      code: "bad_response",
      message: "The last block couldn't be read",
    });
  });

  it("keeps pending entries when getTransactionsById rejects so a retry returns them without skipping", async () => {
    const two = [
      { height: 100, origin: idOf(1) },
      { height: 200, origin: idOf(2) },
    ];
    const node = archiveOf({ sent: two });
    let failOnce = true;
    const history = createAccountHistory(
      {
        ...node.api,
        getTransactionsById: async (ids) => {
          if (failOnce) {
            failOnce = false;
            throw new Error("tx lookup failed");
          }

          return node.api.getTransactionsById(ids);
        },
      },
      ACCOUNT
    );

    await assert.rejects(history.next(1), { message: "tx lookup failed" });

    const first = await history.next(1);
    const second = await history.next(1);

    assert.deepEqual(first.transactions.map((tx) => tx.txid), [idOf(2)]);
    assert.equal(first.done, false);
    assert.deepEqual(second.transactions.map((tx) => tx.txid), [idOf(1)]);
    assert.equal(second.done, true);
  });
});
