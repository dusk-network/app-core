import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDuskNode, parseRuesFrame } from "@dusk-network/dusk-node";
import { Fault } from "@dusk-network/primitives";

import { CONTRACT, HASH, NODE, answering, frameOf, never, socketsOf } from "./helpers.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const EXECUTED = `/on/transactions:${HASH}/executed`;

/** A node whose sockets the test speaks for. Its answers are to the subscriptions. */
function live(...answers) {
  const { calls, fetch } = answering(...(answers.length ? answers : [new Response()]));
  const { sockets, WebSocket } = socketsOf();

  return { calls, node: createDuskNode({ fetch, url: NODE, WebSocket }), sockets };
}

/** The receipt of a transaction whose event is `body`. */
async function receiptFor(body, headers = { "Content-Location": EXECUTED }) {
  const { node, sockets } = live();
  const receipt = node.waitForTx(HASH, { timeoutMs: 1_000 });

  sockets[0].hears("session");
  sockets[0].hears(frameOf(headers, body));

  return receipt;
}

describe("parseRuesFrame", () => {
  it("reads a frame as Rusk writes it, its integers exactly", () => {
    const event = parseRuesFrame(frameOf({ "Content-Location": EXECUTED.replace("executed", "Executed"), "Rusk-Origin": "ab" }, '{"gas_spent":18446744073709551615,"inner":{"fee":{"gas_price":9007199254740993}},"block_height":7}'));

    assert.equal(event.location, EXECUTED);
    assert.equal(event.headers.get("rusk-origin"), "ab");
    assert.deepEqual(event.payload, { block_height: 7, gas_spent: "18446744073709551615", inner: { fee: { gas_price: "9007199254740993" } } });
  });

  it("takes headers as a list, in any case, and leaves out one that can't be a header", () => {
    const { headers, location } = parseRuesFrame(frameOf(`[["content-LOCATION","${EXECUTED}"],["x-big",9007199254740993],["bad name","x"],"odd",[1,2]]`, "{}"));

    assert.equal(location, EXECUTED);
    assert.deepEqual([...headers], [["content-location", EXECUTED], ["x-big", "9007199254740993"]]);
    for (const none of ["{}", "null", "[]", "7", '{"Content-Location":"https://["}']) assert.equal(parseRuesFrame(frameOf(none, "{}")).location, "", none);
  });

  it("gives a contract's event as its bytes, and JSON that could be read two ways too", () => {
    const bytes = (text) => new Uint8Array(new TextEncoder().encode(text));

    assert.deepEqual(parseRuesFrame(frameOf({}, Uint8Array.of(0, 255, 7))).payload, Uint8Array.of(0, 255, 7));
    assert.deepEqual(parseRuesFrame(frameOf({}, Uint8Array.of(0x7b, 255, 7))).payload, Uint8Array.of(0x7b, 255, 7), "that starts like JSON");
    assert.deepEqual(
      parseRuesFrame(frameOf({ "Content-Location": `/on/contracts:${"ab".repeat(32)}/deposit` }, Uint8Array.of(0x7b, 0x7d))).payload,
      Uint8Array.of(0x7b, 0x7d),
      "contract event bytes stay raw Uint8Array even when they resemble JSON"
    );
    assert.deepEqual(parseRuesFrame(frameOf({}, "")).payload, new Uint8Array());
    assert.equal(parseRuesFrame(frameOf({ "Content-Type": "application/json" }, "9007199254740993")).payload, "9007199254740993");
    for (const text of ['{"success":true,"nested":[{"__proto__":{}}]}', '{"err":null,"err":"Out of gas"}']) assert.deepEqual(parseRuesFrame(frameOf({}, text)).payload, bytes(text), text);
  });

  it("refuses a frame that's cut short", () => {
    const whole = frameOf({ a: "b" }, "");

    for (const frame of [new ArrayBuffer(0), new ArrayBuffer(3), whole.slice(0, whole.byteLength - 1), Uint8Array.of(255, 255, 255, 255, 1).buffer, frameOf("{broken", "{}")]) {
      assert.throws(() => parseRuesFrame(frame), (error) => error instanceof Fault && error.code === "bad_response");
    }
  });
});

describe("waitForTx", () => {
  it("subscribes the socket's session to the transaction, and lets go of both once it executed", async () => {
    const { calls, node, sockets } = live();
    const receipt = node.waitForTx(`0x${HASH.toUpperCase()}`);

    assert.equal(sockets[0].url, "wss://testnet.nodes.dusk.network/on");
    assert.equal(sockets[0].binaryType, "arraybuffer");
    assert.equal(calls.length, 0, "before the node names the session");
    sockets[0].hears("session-123");
    await tick();
    assert.deepEqual(calls, [{ body: undefined, headers: { "rusk-session-id": "session-123" }, method: "GET", url: `${NODE}${EXECUTED}` }]);
    sockets[0].hears(frameOf({ "Content-Location": `/on/transactions:${"cd".repeat(32)}/executed` }, '{"err":"another\'s"}'));
    sockets[0].hears(frameOf({ "Content-Location": `/on/transactions:${HASH}/removed` }, ""));
    sockets[0].hears(frameOf({ "Content-Location": EXECUTED }, '{"err":null,"gas_spent":9007199254740993}'));

    const { event, ...rest } = await receipt;

    assert.deepEqual(rest, { hash: HASH, status: "executed" });
    assert.deepEqual(event.payload, { err: null, gas_spent: "9007199254740993" });
    assert.ok(sockets[0].closed);
  });

  it("keeps a failure's integers exact in its words", async () => {
    const { error, status } = await receiptFor('{"err":{"amount":9007199254740993,"limit":18446744073709551615}}');

    assert.deepEqual([status, error], ["failed", '{"amount":"9007199254740993","limit":"18446744073709551615"}']);
  });

  it("tells what went through from what failed, and from what doesn't say", async () => {
    for (const [body, status, error] of [
      ['{"err":null}', "executed"],
      ['{"success":true}', "executed"],
      ['{"result":{"success":true}}', "executed"],
      ['{"err":"Out of gas"}', "failed", "Out of gas"],
      ['{"err":""}', "failed", "The transaction failed"],
      ['{"error":{"message":"Panic"}}', "failed", "Panic"],
      ['{"result":{"err":"Panic"},"success":true}', "failed", "Panic"],
      ['{"success":false,"err":null}', "failed", "The transaction failed"],
      ['{"err":null,"result":{"success":false}}', "failed", "The transaction failed"],
      ['{"err":false}', "failed", "The transaction failed"],
      ["{}", "unrecognized"],
      ["[]", "unrecognized"],
      ['{"err":null,"err":"Out of gas"}', "unrecognized"],
      ['{"success":true,"nested":[{"constructor":{}}]}', "unrecognized"],
      ["binary", "unrecognized"],
    ]) {
      const receipt = await receiptFor(body);

      assert.deepEqual([receipt.status, receipt.error], [status, error], body);
    }
  });

  it("says nothing came in time, and lets go", async () => {
    const { node, sockets } = live();

    assert.deepEqual(await node.waitForTx(HASH, { timeoutMs: 20 }), { hash: HASH, status: "timeout" });
    assert.ok(sockets[0].closed);
  });

  it("says the node couldn't be listened to, and why", async () => {
    const wait = async (act, ...answers) => {
      const { node, sockets } = live(...answers);
      const receipt = node.waitForTx(HASH, { timeoutMs: 2_000 });

      act(sockets[0]);

      const { hash, status, reason } = await receipt;

      assert.deepEqual([hash, status], [HASH, "unavailable"]);
      assert.ok(sockets[0].closed);

      return reason;
    };

    assert.equal(await wait((socket) => socket.dispatchEvent(new Event("close"))), "The node closed the connection");
    assert.equal(await wait((socket) => socket.dispatchEvent(new Event("error"))), "The connection to the node failed");
    assert.equal(await wait((socket) => socket.hears("session"), new Response('{"error":"Too many subscriptions"}', { status: 400 })), "Too many subscriptions");
    assert.equal(await wait((socket) => socket.hears("session"), new Response("", { status: 404 })), "The node refused the subscription with HTTP 404");
    assert.equal(await wait((socket) => socket.hears("session"), new TypeError("fetch failed")), "fetch failed");
    assert.equal(await wait((socket) => socket.hears(new ArrayBuffer(2))), "The node's event is cut short");

    class Refusing {
      constructor() {
        throw new Error("Insecure");
      }
    }

    assert.equal((await createDuskNode({ url: NODE, WebSocket: Refusing }).waitForTx(HASH)).reason, "Insecure");
  });

  it("says so where there's no WebSocket", async (t) => {
    const was = globalThis.WebSocket;

    t.after(() => (globalThis.WebSocket = was));
    globalThis.WebSocket = undefined;
    assert.deepEqual(await createDuskNode({ url: NODE }).waitForTx(HASH), { hash: HASH, reason: "WebSocket is unavailable in this environment", status: "unavailable" });
  });

  it("stops with its signal, and says that the transaction may be out", async () => {
    const { node, sockets } = live(never);
    const controller = new AbortController();
    const receipt = node.waitForTx(HASH, { signal: controller.signal });

    sockets[0].hears("session");
    await tick();
    controller.abort(new Error("user-cancel"));
    await assert.rejects(receipt, (error) => {
      assert.ok(error instanceof Fault);
      assert.deepEqual([error.code, error.message, error.phase, error.submission], ["aborted", "user-cancel", "confirm", "unknown"]);

      return true;
    });
    assert.ok(sockets[0].closed);
    await assert.rejects(node.waitForTx("nope"), (error) => error.code === "invalid_input");
  });
});

describe("subscribe and watchBlocks", () => {
  it("hears a contract's events until it's closed, and nothing after", async () => {
    const { calls, node, sockets } = live();
    const heard = [];
    const subscription = node.subscribe(`/on/contracts:${CONTRACT}/moonlight`, { onClose: () => heard.push("closed"), onEvent: ({ payload }) => heard.push(payload) });

    sockets[0].hears("session");
    await tick();
    assert.equal(calls[0].url, `${NODE}/on/contracts:${CONTRACT}/moonlight`);
    sockets[0].hears(frameOf({}, Uint8Array.of(1)));
    sockets[0].hears("a later text");
    assert.equal(calls.length, 1);
    subscription.close();
    subscription.close();
    sockets[0].hears(frameOf({}, Uint8Array.of(2)));
    sockets[0].dispatchEvent(new Event("close"));
    assert.deepEqual(heard, [Uint8Array.of(1)]);
    assert.ok(sockets[0].closed);
    assert.throws(() => node.subscribe("/on/../x", { onEvent: () => {} }), (error) => error.code === "invalid_input");
  });

  it("keeps the connection up every half a minute while it's open", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });

    const { node, sockets } = live();
    const subscription = node.subscribe("/on/blocks/accepted", { onEvent: () => {} });

    sockets[0].hears("session");
    t.mock.timers.tick(90_000);
    assert.deepEqual(sockets[0].sent, ["", "", ""]);
    sockets[0].readyState = 2;
    t.mock.timers.tick(30_000);
    assert.equal(sockets[0].sent.length, 3);
    subscription.close();
    sockets[0].readyState = 1;
    t.mock.timers.tick(60_000);
    assert.equal(sockets[0].sent.length, 3);
  });

  it("gives each accepted block, and leaves out what isn't one", async () => {
    const { calls, node, sockets } = live();
    const blocks = [];
    const closed = [];
    const at = { "Content-Location": `/on/blocks:${HASH}/accepted` };
    const header = { hash: HASH, height: 4_915_003, timestamp: 1_796_000_000 };

    node.watchBlocks({ onBlock: (block) => blocks.push(block), onClose: ({ code }) => closed.push(code) });
    sockets[0].hears("session");
    await tick();
    assert.equal(calls[0].url, `${NODE}/on/blocks/accepted`);
    sockets[0].hears(frameOf(at, JSON.stringify({ header, transactions: ["a", "b"] })));
    sockets[0].hears(frameOf(at, JSON.stringify({ header })));
    for (const [headers, body] of [
      [at, "{}"],
      [at, JSON.stringify({ header: { ...header, height: "1" } })],
      [at, '{"header":{"hash":"ab","height":9007199254740993,"timestamp":1}}'],
      [{ "Content-Location": `/on/blocks:${HASH}/statechange` }, JSON.stringify({ header })],
      [{}, JSON.stringify({ header })],
    ]) {
      sockets[0].hears(frameOf(headers, body));
    }
    assert.deepEqual(blocks, [{ ...header, transactions: 2 }, { ...header, transactions: 0 }]);
    sockets[0].dispatchEvent(new Event("error"));
    sockets[0].dispatchEvent(new Event("close"));
    assert.deepEqual(closed, ["unreachable"], "once");
  });

  it("never tells of its end before the caller has the subscription", async () => {
    const order = [];

    createDuskNode({ url: NODE, WebSocket: class { constructor() { throw new Error("no"); } } }).subscribe("/on/blocks/accepted", { onClose: () => order.push("closed"), onEvent: () => {} });
    order.push("returned");
    await tick();
    assert.deepEqual(order, ["returned", "closed"]);

    const { node, sockets } = live();
    const stopped = node.subscribe("/on/blocks/accepted", { onClose: () => order.push("closed"), onEvent: () => {}, signal: AbortSignal.abort() });

    stopped.close();
    await tick();
    assert.deepEqual([order.length, sockets.length], [2, 0]);
  });
});
