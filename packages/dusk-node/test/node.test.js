import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import vm from "node:vm";

import { createDuskNode } from "@dusk-network/dusk-node";
import { Fault, U64_MAX } from "@dusk-network/primitives";

import { ACCOUNT, CONTRACT, HASH, NODE, answering, never } from "./helpers.js";

const nodeOf = (...answers) => {
  const { calls, fetch } = answering(...answers);

  return { calls, node: createDuskNode({ fetch, url: `${NODE}/` }) };
};

/** A thrown Fault's fields, checked against what's expected of it. */
const fault = (expected) => (error) => {
  assert.ok(error instanceof Fault, `a Fault: ${error}`);
  assert.equal(error.submission, "not_sent");
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(error[key], value, key);

  return true;
};

const refusal = (message, status = 400) => new Response(JSON.stringify({ error: message }), { headers: { "Content-Type": "application/json" }, status });

describe("createDuskNode", () => {
  it("takes https, and http on this machine alone", () => {
    assert.equal(nodeOf("").node.url, NODE);
    assert.equal(createDuskNode({ url: "http://localhost:8080/rusk/" }).url, "http://localhost:8080/rusk");
    for (const url of ["http://evil.com", "https://user:secret@node.example", "https://node.example/?x", "ftp://node.example", "node.example", "", undefined]) {
      assert.throws(() => createDuskNode({ url }), fault({ code: "invalid_input", phase: "input" }), String(url));
    }
  });

  it("refuses a time limit that isn't one", () => {
    for (const timeoutMs of [0, -1, NaN, "5"]) assert.throws(() => createDuskNode({ timeoutMs, url: NODE }), fault({ code: "invalid_input" }));
  });

  it("uses the page's fetch as it is when it's asked", async (t) => {
    const node = createDuskNode({ url: NODE });

    t.mock.method(globalThis, "fetch", async () => new Response('{"public":7}'));
    assert.deepEqual(await node.json("/on/stats/tx_count"), { public: 7 });
  });
});

describe("account", () => {
  it("reads a balance and a nonce exactly, as bigints", async () => {
    const { calls, node } = nodeOf('{"balance":18446744073709551615,"nonce":9007199254740993,"next_nonce":9007199254740995}');

    assert.deepEqual(await node.account(` ${ACCOUNT} `), { balance: U64_MAX, nextNonce: 9007199254740995n, nonce: 9007199254740993n });
    assert.deepEqual(calls, [{ body: undefined, headers: {}, method: "POST", url: `${NODE}/on/account:${ACCOUNT}/status` }]);
  });

  it("has no next nonce from a node that doesn't say one", async () => {
    assert.deepEqual(await nodeOf('{"balance":0,"nonce":0}').node.account(ACCOUNT), { balance: 0n, nextNonce: null, nonce: 0n });
  });

  it("takes no balance that isn't a u64, or that could be read two ways", async () => {
    for (const body of [
      '{"balance":1e9,"nonce":1}',
      '{"balance":12.5,"nonce":1}',
      '{"balance":1.0,"nonce":1}',
      '{"balance":-0,"nonce":1}',
      '{"balance":01,"nonce":1}',
      '{"balance":18446744073709551616,"nonce":1}',
      '{"balance":1,"balance":2,"nonce":1}',
      String.raw`{"balance":1,"balance":2,"nonce":1}`,
      '{"balance":1,"nonce":1,"nested":[{"__proto__":{}}]}',
      '{1:2,"balance":3,"nonce":1}',
      '{"balance":1}',
      '{"balance":1,"nonce":1,"next_nonce":-1}',
      '{"balance":null,"nonce":1}',
      "[1]",
      "null",
      "",
      "<html>",
    ]) {
      await assert.rejects(nodeOf(body).node.account(ACCOUNT), fault({ code: "bad_response", message: "The node gave an account's status that can't be read", phase: "read" }), body);
    }
  });

  it("asks nothing for what isn't a valid account", async () => {
    const { calls, node } = nodeOf("{}");

    for (const account of ["", "abc", `${ACCOUNT.slice(0, -1)}${ACCOUNT.endsWith("1") ? "2" : "1"}`, CONTRACT, undefined]) {
      await assert.rejects(node.account(account), fault({ code: "invalid_input", phase: "input" }), String(account));
    }
    assert.equal(calls.length, 0);
  });
});

describe("gasPrices", () => {
  it("reads the node's four prices, over as many transactions as asked", async () => {
    const { calls, node } = nodeOf('{"average":1,"max":18446744073709551615,"median":9007199254740993,"min":1}');

    assert.deepEqual(await node.gasPrices({ maxTransactions: 50 }), { average: 1n, max: U64_MAX, median: 9007199254740993n, min: 1n });
    await node.gasPrices();
    assert.deepEqual(calls.map(({ body, url }) => [body, url]), [["50", `${NODE}/on/blocks/gas-price`], [undefined, `${NODE}/on/blocks/gas-price`]]);
    for (const maxTransactions of [0, -1, 1.5, NaN, "5"]) await assert.rejects(node.gasPrices({ maxTransactions }), fault({ code: "invalid_input" }));
    await assert.rejects(nodeOf('{"average":1,"max":2,"median":3}').node.gasPrices(), fault({ code: "bad_response" }));
  });
});

describe("info", () => {
  it("gives the chain's ID, and null for one that isn't a u8", async () => {
    const info = { chain_id: 2, version: "1.7.5", vm_config: { block_gas_limit: "18446744073709551615" } };

    assert.deepEqual(await nodeOf('{"version":"1.7.5","chain_id":2,"vm_config":{"block_gas_limit":18446744073709551615}}').node.info(), { chainId: 2, json: info, version: "1.7.5" });
    assert.equal((await nodeOf('{"chain_id":"1"}').node.info()).chainId, 1);
    for (const id of ["256", "-1", "1.5", "null", '"x"', "{}", "18446744073709551615"]) assert.equal((await nodeOf(`{"chain_id":${id}}`).node.info()).chainId, null, id);
    assert.equal((await nodeOf("{}").node.info()).chainId, null);
    await assert.rejects(nodeOf("[]").node.info(), fault({ code: "bad_response" }));
  });
});

describe("json", () => {
  it("asks any of Rusk's JSON endpoints, in JSON where there's something to say", async () => {
    const { calls, node } = nodeOf('[{"amount":9007199254740993,"faults":0}]');

    assert.deepEqual(await node.json("/on/node/provisioners"), [{ amount: "9007199254740993", faults: 0 }]);
    await node.json(`/on/contracts:${CONTRACT}/get_stake`, { body: JSON.stringify(ACCOUNT) });
    assert.deepEqual(calls[0], { body: undefined, headers: {}, method: "POST", url: `${NODE}/on/node/provisioners` });
    assert.deepEqual(calls[1].headers, { accept: "application/json", "content-type": "application/json" });
    assert.equal(calls[1].body, `"${ACCOUNT}"`);
  });

  it("keeps all number tokens verbatim and rejects ambiguous objects for integer fields", async () => {
    const path = `/on/account:${ACCOUNT}/status`;
    const options = { body: "{}", integerFields: true };
    const { node } = nodeOf('{"balance":9007199254740993,"nonce":7,"extra":[-0,1.0,1e9]}');

    assert.deepEqual(await node.json(path, options), { balance: "9007199254740993", nonce: "7", extra: ["-0", "1.0", "1e9"] });
    await assert.rejects(nodeOf('{"nested":{"n":1,"n":2}}').node.json(path, options), fault({ code: "bad_response" }));
    await assert.rejects(node.json("/on/transactions/propagate", options), fault({ code: "invalid_input" }));
  });

  it("goes nowhere else, and never allows transaction submission endpoints", async () => {
    const { calls, node } = nodeOf("{}");

    for (const path of [
      "//evil.example/on",
      "on/node/info",
      "/on/../admin",
      "/on/node/.",
      "/on/network/..",
      "/on/node/info?x=1",
      "/on/node info",
      "/on",
      "/on/",
      "/on/node\\info",
      "https://evil.example/on/x",
      "/on/transactions/propagate",
      "/on/transactions/preverify",
      "/on/transactions/anything",
      undefined,
    ]) {
      await assert.rejects(node.json(path), fault({ code: "invalid_input" }), String(path));
    }
    assert.equal(calls.length, 0);
  });

  it("handles a null-prototype fetch rejection as a Fault without throwing", async () => {
    const nullProto = Object.create(null);
    const node = createDuskNode({
      fetch: async () => {
        throw nullProto;
      },
      url: NODE,
    });

    await assert.rejects(node.json("/on/node/info"), fault({ code: "unreachable" }));
  });
});

describe("query", () => {
  it("sends the document as plain text, which needs no preflight, and reads its integers exactly", async () => {
    const { calls, node } = nodeOf('{"data":{"tx":{"value":9007199254740993,"max":18446744073709551615}}}');

    assert.deepEqual(await node.query("query { tx }"), { tx: { max: "18446744073709551615", value: "9007199254740993" } });
    assert.deepEqual(calls, [{ body: "query { tx }", headers: { "content-type": "text/plain" }, method: "POST", url: `${NODE}/on/graphql/query` }]);
  });

  it("takes Rusk's answer, which has no `data` around it", async () => {
    assert.deepEqual(await nodeOf('{"block":{"header":{"height":1}}}').node.query("q"), { block: { header: { height: 1 } } });
    assert.deepEqual(await nodeOf("null").node.query("q"), {});
    for (const body of ["[]", '"text"', "7"]) await assert.rejects(nodeOf(body).node.query("q"), fault({ code: "bad_response", message: "The node's answer has no data" }), body);
  });

  it("throws GraphQL's errors in their words, whatever the status and form", async () => {
    const errors = [{ message: 'Unknown field "nope"' }, { message: "and another" }];

    for (const answer of [JSON.stringify({ data: null, errors }), JSON.stringify(errors), new Response(JSON.stringify({ errors }), { status: 500 })]) {
      await assert.rejects(nodeOf(answer).node.query("q"), fault({ code: "refused", message: 'Unknown field "nope"; and another' }));
    }
  });

  it("says the status of an answer without them, and that one isn't JSON", async () => {
    await assert.rejects(nodeOf(new Response("<html>oops</html>", { status: 500 })).node.query("q"), fault({ code: "http", detail: { status: 500 }, message: "The node answers with HTTP 500" }));
    await assert.rejects(nodeOf(refusal("Payload too large: 1 MiB", 413)).node.query("q"), fault({ code: "refused", detail: { status: 413 }, message: "Payload too large: 1 MiB" }));
    await assert.rejects(nodeOf("<html>").node.query("q"), fault({ code: "bad_response", message: "The node's answer isn't JSON" }));
  });
});

describe("latestBlock and mempool", () => {
  it("reads the last block", async () => {
    const block = { hash: HASH, height: 4_915_003, timestamp: 1_796_000_000 };

    assert.deepEqual(await nodeOf(JSON.stringify({ block: { header: block } })).node.latestBlock(), block);
    for (const header of [null, {}, { ...block, height: undefined }, { ...block, timestamp: "soon" }]) {
      await assert.rejects(nodeOf(JSON.stringify({ block: { header } })).node.latestBlock(), fault({ code: "bad_response" }));
    }
  });

  it("reads what waits, with its gas exactly", async () => {
    const { node } = nodeOf(`{"mempoolTxs":[{"id":"${HASH}","gasLimit":18446744073709551615,"gasPrice":"9007199254740993"}]}`);

    assert.deepEqual(await node.mempool(), [{ gasLimit: U64_MAX, gasPrice: 9007199254740993n, hash: HASH }]);
    assert.deepEqual(await nodeOf('{"mempoolTxs":[]}').node.mempool(), []);
    for (const body of ["{}", '{"mempoolTxs":[null]}', `{"mempoolTxs":[{"id":"${HASH}","gasPrice":1}]}`]) await assert.rejects(nodeOf(body).node.mempool(), fault({ code: "bad_response" }), body);
  });
});

describe("transaction", () => {
  const other = "cd".repeat(32);
  const given = (id, more = {}) => ({
    blockHeight: 100,
    blockTimestamp: 1_796_000_000,
    err: null,
    gasSpent: 1_850_000,
    id,
    tx: { callData: null, json: `{"type":"moonlight","value":9007199254740993,"deposit":18446744073709551615}`, memo: null, txType: "moonlight" },
    ...more,
  });
  const pair = (height) => ({ json: { last_block: [height + 2, other], last_finalized_block: [height, other] } });

  it("reads one with its own JSON exact, final once its block is", async () => {
    const read = (finalized) => nodeOf(JSON.stringify({ [`t${HASH}`]: given(HASH), pair: finalized && pair(finalized) })).node.transaction(`0x${HASH.toUpperCase()}`);

    assert.deepEqual(await read(100), {
      blockHeight: 100,
      blockTimestamp: 1_796_000_000,
      callData: null,
      error: null,
      gasSpent: 1_850_000n,
      hash: HASH,
      isFinal: true,
      json: { deposit: "18446744073709551615", type: "moonlight", value: "9007199254740993" },
      memo: null,
      type: "moonlight",
    });
    assert.equal((await read(99)).isFinal, false);
    assert.equal((await read(null)).isFinal, false, "a node that doesn't say");
  });

  it("asks for those of one task in one query, and gives each caller its own", async () => {
    const call = { contractId: CONTRACT, data: "00ff", fnName: "withdraw" };
    const { calls, node } = nodeOf(
      JSON.stringify({ pair: pair(1), [`t${HASH}`]: given(HASH, { err: "Panic: no" }), [`t${other}`]: { ...given(other), tx: { callData: call, json: "{broken", memo: "6869", txType: "phoenix" } } })
    );
    const [first, again, second, none] = await Promise.all([HASH, HASH, other, "ef".repeat(32)].map((hash) => node.transaction(hash)));

    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.match(/tx\(hash:/g).length, 3);
    assert.equal(first.error, "Panic: no");
    assert.deepEqual(again, first);
    assert.deepEqual([second.callData, second.json, second.memo, second.type], [call, null, "6869", "phoenix"]);
    assert.equal(none, null);

    await node.transaction(HASH);
    assert.equal(calls.length, 2, "a later one asks again");
  });

  it("asks for at most 50 in a query", async () => {
    const { calls, node } = nodeOf("{}");
    const hashes = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(64, "0"));

    assert.deepEqual(await Promise.all(hashes.map((hash) => node.transaction(hash))), hashes.map(() => null));
    assert.deepEqual(calls.map(({ body }) => body.match(/tx\(hash:/g).length), [50, 50, 1]);
  });

  it("refuses one that can't be read without failing the others, and another's under its hash", async () => {
    const { node } = nodeOf(JSON.stringify({ [`t${HASH}`]: given(HASH, { gasSpent: "1e6" }), [`t${other}`]: given(other), [`t${CONTRACT}`]: given(other) }));
    const [bad, good, mixed] = await Promise.allSettled([HASH, other, CONTRACT].map((hash) => node.transaction(hash)));

    assert.equal(bad.reason.code, "bad_response");
    assert.equal(good.value.hash, other);
    assert.equal(mixed.reason.code, "bad_response");
    await assert.rejects(node.transaction("nope"), fault({ code: "invalid_input" }));
  });

  it("stops waiting for one when its caller does, and still gives the other", async () => {
    const controller = new AbortController();
    const { calls, node } = nodeOf(async () => {
      controller.abort(new Error("left the page"));

      return new Response(JSON.stringify({ [`t${other}`]: given(other) }));
    });
    const [left, stayed] = await Promise.allSettled([node.transaction(HASH, { signal: controller.signal }), node.transaction(other)]);

    assert.equal(left.reason.code, "aborted");
    assert.equal(left.reason.message, "left the page");
    assert.equal(stayed.value.hash, other);
    assert.equal(calls.length, 1);
  });

  it("gives every caller the query's failure", async () => {
    const { node } = nodeOf(refusal("Forbidden: no", 403));

    for (const { reason } of await Promise.allSettled([node.transaction(HASH), node.transaction(other)])) assert.equal(reason.message, "Forbidden: no");
  });
});

describe("preverify", () => {
  it("is content with an empty answer, and throws a refusal in the node's words", async () => {
    const accepted = nodeOf(new Response(null, { status: 202 }));
    const bytes = Uint8Array.of(1, 2, 3);

    assert.equal(await accepted.node.preverify(bytes), undefined);
    assert.deepEqual([...accepted.calls[0].body], [1, 2, 3]);
    assert.equal(accepted.calls[0].url, `${NODE}/on/transactions/preverify`);
    assert.equal(accepted.calls[0].headers["content-type"], "application/octet-stream");

    const message = `Invalid input: Tx ${HASH} not accepted: gas price lower than minimum 1`;

    await assert.rejects(nodeOf(refusal(message)).node.preverify(bytes), fault({ code: "refused", detail: { status: 400 }, message }));
  });
});

describe("the bytes sent to the node", () => {
  const sends = [
    ["preverify", (node, bytes) => node.preverify(bytes)],
    ["readContract", (node, bytes) => node.readContract(CONTRACT, "balance_of", bytes)],
  ];

  it("are taken from another realm, or from a subclass with its own tag", async () => {
    class TaggedBytes extends Uint8Array {
      get [Symbol.toStringTag]() {
        return "TaggedBytes";
      }
    }

    for (const [name, send] of sends) {
      for (const bytes of [vm.runInNewContext("Uint8Array.of(9, 1, 255).subarray(1)"), TaggedBytes.of(1, 255)]) {
        const { calls, node } = nodeOf(new Response(null));

        await send(node, bytes);
        assert.deepEqual(calls[0].body, Uint8Array.of(1, 255), name);
      }
    }
  });

  it("are refused as any other type, a forged tag included", async () => {
    const forged = (value) => Object.defineProperty(value, Symbol.toStringTag, { value: "Uint8Array" });

    for (const [name, send] of sends) {
      for (const [what, value] of [
        ["wider elements", Uint16Array.of(1, 258)],
        ["wider elements with a forged tag", forged(Uint16Array.of(1, 258))],
        ["clamped bytes with a forged tag", forged(Uint8ClampedArray.of(1, 2))],
        ["a DataView with a forged tag", forged(new DataView(new ArrayBuffer(2)))],
        ["an array", [1, 2]],
        ["an ArrayBuffer", new ArrayBuffer(2)],
      ]) {
        const { calls, node } = nodeOf(new Response(null));

        await assert.rejects(send(node, value), fault({ code: "invalid_input", message: "What's sent to the node is a Uint8Array" }), `${name}: ${what}`);
        assert.equal(calls.length, 0, `${name}: ${what}`);
      }
    }
  });
});

describe("readContract", () => {
  it("posts a copy of the argument's bytes and gives the answer's", async () => {
    const args = Uint8Array.of(9, 0, 255, 1).subarray(1);
    const { calls, node } = nodeOf(new Response(Uint8Array.of(255, 0, 128)));
    const read = node.readContract(`0x${"AB".repeat(32)}`, "balance_of", args);

    args.fill(7);
    assert.deepEqual(await read, Uint8Array.of(255, 0, 128));
    assert.deepEqual([...calls[0].body], [0, 255, 1]);
    assert.deepEqual(calls[0].headers, { accept: "application/octet-stream", "content-type": "application/octet-stream" });
    assert.equal(calls[0].url, `${NODE}/on/contracts:${"ab".repeat(32)}/balance_of`);
    assert.equal(calls[0].method, "POST");
    await node.readContract(CONTRACT, "total_supply");
    assert.equal(calls[1].body.length, 0);
  });

  it("asks nothing for what isn't a contract, a function or bytes", async () => {
    const { calls, node } = nodeOf("");

    for (const input of [
      ["ab", "root"],
      [` ${CONTRACT}`, "root"],
      [CONTRACT, "../another"],
      [CONTRACT, ""],
      [CONTRACT, null],
      [CONTRACT, "root", 5],
      [CONTRACT, "root", [1, 2]],
      [CONTRACT, "root", new Uint16Array(2)],
    ]) {
      await assert.rejects(node.readContract(...input), fault({ code: "invalid_input" }), String(input));
    }
    assert.equal(calls.length, 0);
  });

  it("sends a feeder's read again as one, in the words of Rusk 1.7.1 on and of those before", async () => {
    for (const needs of [refusal("Invalid input: rusk-feeder header is missing"), new Response("Missing feed", { status: 500 }), new Response("VM Error: missing\n feed", { status: 500 })]) {
      const { calls, node } = nodeOf(needs, new Response(Uint8Array.of(9, 8, 7)));

      assert.deepEqual(await node.readContract(CONTRACT, "sync"), Uint8Array.of(9, 8, 7));
      assert.deepEqual(calls.map(({ headers }) => headers["rusk-feeder"]), [undefined, "true"]);
    }
  });

  it("does as it's told with `feeder`", async () => {
    const forced = nodeOf(new Response(Uint8Array.of(1)));

    await forced.node.readContract(CONTRACT, "sync", new Uint8Array(), { feeder: true });
    assert.deepEqual(forced.calls.map(({ headers }) => headers["rusk-feeder"]), ["true"]);

    const plain = nodeOf(refusal("Invalid input: rusk-feeder header is missing"));

    await assert.rejects(plain.node.readContract(CONTRACT, "sync", new Uint8Array(), { feeder: false }), fault({ code: "refused" }));
    assert.equal(plain.calls.length, 1);
  });

  it("keeps a contract's words, and calls Rusk's catch-all no refusal", async () => {
    await assert.rejects(nodeOf(new Response("Pool paused", { status: 400 })).node.readContract(CONTRACT, "stake"), fault({ code: "refused", detail: { status: 400 }, message: "Pool paused" }));
    await assert.rejects(nodeOf(refusal("Internal server error", 500)).node.readContract(CONTRACT, "stake"), fault({ code: "http", detail: { status: 500 }, message: "Internal server error" }));
    for (const body of ["", "<html>Not found</html>"]) {
      await assert.rejects(nodeOf(new Response(body, { status: 404 })).node.readContract(CONTRACT, "stake"), fault({ code: "http", message: "The stake read failed with HTTP 404" }));
    }
  });

  it("goes through a fetch that batches reads, in the form it takes one in", async () => {
    // What `createMulticallFetch` asks of a read before it batches it.
    const batched = [];
    const { node } = nodeOf("");
    const batching = createDuskNode({
      fetch: async (url, init) => {
        const read = /^https:\/\/testnet\.nodes\.dusk\.network\/on\/contracts:([0-9a-f]{64})\/([A-Za-z0-9_]+)$/.exec(url);
        const headers = new Headers(init.headers);

        assert.ok(read && init.method === "POST" && ArrayBuffer.isView(init.body));
        assert.equal(headers.get("Content-Type"), "application/octet-stream");
        assert.equal(headers.has("Rusk-Feeder"), false);
        batched.push(read[2]);
        await null;

        return new Response(Uint8Array.of(batched.length));
      },
      url: node.url,
    });

    assert.deepEqual(await Promise.all(["a", "b", "c"].map((fn) => batching.readContract(CONTRACT, fn))), [Uint8Array.of(3), Uint8Array.of(3), Uint8Array.of(3)]);
    assert.deepEqual(batched, ["a", "b", "c"], "all in one task");
  });
});

describe("retries, time limits and signals", () => {
  it("sends a read again while the node is busy, twice, waiting longer each time", async () => {
    for (const status of [429, 502, 503, 504]) {
      const at = [];
      const { calls, node } = nodeOf(
        () => (at.push(performance.now()), new Response("busy", { status })),
        () => (at.push(performance.now()), new Response("busy", { status })),
        () => (at.push(performance.now()), new Response('{"ok":1}'))
      );

      assert.deepEqual(await node.query("q"), { ok: 1 });
      assert.equal(calls.length, 3);
      assert.ok(at[1] - at[0] >= 240 && at[2] - at[1] >= 490, `${status}: ${at}`);
    }
  });

  it("gives up after the third, and says it's busy", async () => {
    const { calls, node } = nodeOf(new Response("Busy", { status: 503 }));

    await assert.rejects(node.readContract(CONTRACT, "root"), fault({ code: "busy", detail: { status: 503 }, message: "Busy" }));
    assert.equal(calls.length, 3);
    await assert.rejects(nodeOf(new Response("<html>", { status: 502 })).node.account(ACCOUNT), fault({ code: "busy", message: "The node answers with HTTP 502" }));
  });

  it("sends nothing again after another error, or after one that never answered", async () => {
    for (const status of [400, 404, 500, 501]) {
      const { calls, node } = nodeOf(new Response("no", { status }));

      await assert.rejects(node.json("/on/node/info"), Fault);
      assert.equal(calls.length, 1, String(status));
    }

    const cause = new TypeError("fetch failed");
    const { calls, node } = nodeOf(cause);

    await assert.rejects(node.query("q"), fault({ cause, code: "unreachable", message: "fetch failed" }));
    assert.equal(calls.length, 1);
  });

  it("stops at its time limit, its body included, whether or not fetch heeds the signal", async () => {
    const slowBody = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("{")) }));
    const node = (answer) => createDuskNode({ fetch: async (_, init) => answer(init), timeoutMs: 100, url: NODE });
    const late = fault({ code: "timeout", message: "The node didn't answer within 0.1 s", phase: "read" });

    await assert.rejects(node(never).query("q"), late);
    await assert.rejects(node(() => new Promise(() => {})).query("q"), late);
    await assert.rejects(node(slowBody).query("q"), late);
    await assert.rejects(node(never).account(ACCOUNT, { timeoutMs: 300 }), fault({ message: "The node didn't answer within 0.3 s" }));
  });

  it("asks nothing with a signal that stopped already, and throws its reason's words", async () => {
    const { calls, node } = nodeOf("{}");
    const reason = new Error("cancelled");

    for (const read of [
      () => node.query("q", { signal: AbortSignal.abort(reason) }),
      () => node.account(ACCOUNT, { signal: AbortSignal.abort(reason) }),
      () => node.readContract(CONTRACT, "root", new Uint8Array(), { signal: AbortSignal.abort(reason) }),
      () => node.transaction(HASH, { signal: AbortSignal.abort(reason) }),
      () => node.waitForTx(HASH, { signal: AbortSignal.abort(reason) }),
    ]) {
      await assert.rejects(read(), (error) => error instanceof Fault && error.code === "aborted" && error.message === "cancelled" && error.cause === reason);
    }
    assert.equal(calls.length, 0);
  });

  it("stops a read under way, and one that waits to be sent again", async () => {
    const under = new AbortController();
    let stopped = false;
    const hanging = createDuskNode({
      fetch: (_, init) => {
        init.signal.addEventListener("abort", () => (stopped = true));
        queueMicrotask(() => under.abort());

        return never(init);
      },
      url: NODE,
    });

    await assert.rejects(hanging.query("q", { signal: under.signal }), fault({ code: "aborted" }));
    assert.ok(stopped, "the request itself is stopped");

    const between = new AbortController();
    const { calls, node } = nodeOf(() => {
      setTimeout(() => between.abort(), 20);

      return new Response("busy", { status: 503 });
    });
    const before = performance.now();

    await assert.rejects(node.query("q", { signal: between.signal }), fault({ code: "aborted" }));
    assert.equal(calls.length, 1);
    assert.ok(performance.now() - before < 200, "without waiting for the retry");
  });

  it("reads over a real connection, under a path, after a busy answer", async (t) => {
    const asked = [];
    const server = createServer(async (request, response) => {
      const chunks = [];

      for await (const chunk of request) chunks.push(chunk);

      asked.push([request.method, request.url, request.headers["content-type"], Buffer.concat(chunks).toString("hex")]);
      if (asked.length === 1) response.writeHead(503).end("Busy");
      else response.end(Uint8Array.of(255, 0, 128));
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());

    const node = createDuskNode({ url: `http://127.0.0.1:${server.address().port}/rusk/` });
    const post = ["POST", `/rusk/on/contracts:${CONTRACT}/balance_of`, "application/octet-stream", "00ff01"];

    assert.deepEqual(await node.readContract(CONTRACT, "balance_of", Uint8Array.of(0, 255, 1)), Uint8Array.of(255, 0, 128));
    assert.deepEqual(asked, [post, post]);
  });
});

describe("structured node replies", () => {
  it("keeps the transport code while exposing header and body metadata", async () => {
    const { node } = nodeOf(Response.json({ error: "Wait", code: "service_unavailable", retryable: true }, {
      status: 503, headers: { "Rusk-Error-Code": "queue_full", "Retry-After": "7" },
    }));
    await assert.rejects(node.preverify(new Uint8Array()), fault({
      code: "busy", message: "Wait", detail: { status: 503, nodeCode: "queue_full", retryable: true, retryAfter: 7 },
    }));
    const refused = nodeOf(Response.json({ error: "No", code: "nonce_too_low", retryable: false }, { status: 400 }));
    await assert.rejects(refused.node.query("query {}"), fault({
      code: "refused", message: "No", detail: { status: 400, nodeCode: "nonce_too_low", retryable: false },
    }));
    const server = nodeOf(Response.json({ error: "Internal server error", code: "vm" }, { status: 500, headers: { "Retry-After": "7s" } }));
    await assert.rejects(server.node.info(), fault({ code: "http", detail: { status: 500, nodeCode: "vm" } }));
  });

  it("uses the feeder code before considering legacy wording", async () => {
    for (const response of [
      new Response("Try again", { status: 400, headers: { "Rusk-Error-Code": "missing_feeder_header" } }),
      Response.json({ code: "missing_feeder_header", error: "Try again" }, { status: 400 }),
    ]) {
      const { calls, node } = nodeOf(response, "ok");
      await node.readContract(CONTRACT, "list");
      assert.deepEqual(calls.map(({ headers }) => headers["rusk-feeder"]), [undefined, "true"]);
    }
    const { calls, node } = nodeOf(Response.json({ code: "invalid_input", error: "Missing feed" }, { status: 400 }));
    await assert.rejects(node.readContract(CONTRACT, "list"), fault({ code: "refused" }));
    assert.equal(calls.length, 1);
  });
});

describe("feeSummary", () => {
  const summary = {
    version: 1, tip_height: "9007199254740993", admission_height: "9007199254740994",
    eligible_count: 1001, queued_count: 5, eligible_gas: "18446744073709551616", eligible_bytes: 18432,
    limits: { block_gas: "3000000000", block_transactions: 1000, block_bytes: 1048320, min_gas_price: "1" },
    gas_price: { min: "1", median: "2", p50: "2", p75: "4", p90: "10", max: "25", average: "4" },
  };

  it("posts an empty request and preserves all prices, heights and aggregate gas", async () => {
    const { calls, node } = nodeOf(Response.json(summary), Response.json({ ...summary, gas_price: null }));
    assert.deepEqual(await node.feeSummary(), {
      version: 1, tipHeight: 9007199254740993n, admissionHeight: 9007199254740994n,
      eligibleCount: 1001, queuedCount: 5, eligibleGas: 1n << 64n, eligibleBytes: 18432,
      limits: { blockGas: 3000000000n, blockTransactions: 1000, blockBytes: 1048320, minGasPrice: 1n },
      gasPrice: { min: 1n, median: 2n, p50: 2n, p75: 4n, p90: 10n, max: 25n, average: 4n },
    });
    assert.deepEqual(calls, [{ body: undefined, headers: {}, method: "POST", url: `${NODE}/on/node/fee-summary` }]);
    assert.equal((await node.feeSummary()).gasPrice, null);
  });

  it("ignores additional fields with fractional or unsafe integer values", async () => {
    const text = JSON.stringify(summary).replace("{", '{"util":0.5,"extra":9007199254740993,');
    assert.deepEqual(await nodeOf(text).node.feeSummary(), await nodeOf(Response.json(summary)).node.feeSummary());
  });

  it("returns null only for unsupported endpoints", async () => {
    for (const status of [404, 405, 501]) assert.equal(await nodeOf(new Response("", { status })).node.feeSummary(), null);
    assert.equal(await nodeOf(Response.json({ code: "unsupported" }, { status: 400 })).node.feeSummary(), null);
    await assert.rejects(nodeOf(refusal("Internal server error", 500)).node.feeSummary(), fault({ code: "http" }));
    await assert.rejects(nodeOf(never).node.feeSummary({ timeoutMs: 5 }), fault({ code: "timeout" }));
  });

  it("rejects unknown versions, missing fields, wrong wire types and out-of-range values", async () => {
    const text = JSON.stringify(summary);
    const invalid = [
      { version: 2 }, { version: "1" }, { tip_height: 1 }, { admission_height: String(1n << 64n) },
      { eligible_gas: String(1n << 128n) }, { eligible_count: "1001" }, { queued_count: -1 },
      { eligible_bytes: 2 ** 53 }, { gas_price: undefined }, { gas_price: { ...summary.gas_price, p75: 4 } },
      { eligible_gas: "000010" }, { limits: { ...summary.limits, block_gas: "0" } },
      { limits: { ...summary.limits, block_bytes: 0 } }, { limits: { ...summary.limits, block_transactions: 0 } },
      { limits: { ...summary.limits, block_bytes: 1.5 } }, { limits: { ...summary.limits, min_gas_price: " 1" } },
    ];
    for (const body of [
      "", "null", text.replace('"9007199254740993"', "9007199254740993"), text.replace("1001", "1e3"),
      text.replace('"version":1', '"version":1.0'), text.replace('"block_transactions":1000', '"block_transactions":1e3'),
      text.replace('"version":1', '"version":2,"version":1'), ...invalid.map((fields) => JSON.stringify({ ...summary, ...fields })),
    ]) await assert.rejects(nodeOf(body).node.feeSummary(), fault({ code: "bad_response", phase: "read" }), body);
  });
});
