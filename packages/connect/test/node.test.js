import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SAMPLE_ACCOUNT_HEX, SAMPLE_TX_HASH } from "./fixture.js";
import { assertFields, stubGlobal } from "./helpers.js";
import { createDuskNodeClient, hexToAccount } from "@dusk-network/connect";

const baseUrl = "https://testnet.nodes.dusk.network";
function receiptFor(body) {
  const enc = new TextEncoder();
  const headers = enc.encode(
    JSON.stringify([
      ["content-location", `/on/transactions:${SAMPLE_TX_HASH}/Executed`],
      ["content-type", "application/json"],
    ])
  );
  const payload = enc.encode(body);
  const frame = new Uint8Array(4 + headers.length + payload.length);
  new DataView(frame.buffer).setUint32(0, headers.length, true);
  frame.set(headers, 4);
  frame.set(payload, 4 + headers.length);
  const socket = Object.assign(new EventTarget(), { close() {} });
  stubGlobal("WebSocket", function () {
    return socket;
  });
  const node = createDuskNodeClient({ baseUrl, fetch: async () => new Response() });
  const result = node.waitForTx(SAMPLE_TX_HASH);
  socket.dispatchEvent(new MessageEvent("message", { data: "session" }));
  socket.dispatchEvent(new MessageEvent("message", { data: frame.buffer }));
  return result;
}

describe("node JSON", () => {
  it("preserves exact RUES payloads and serializes structured execution errors", async () => {
    const receipt = await receiptFor(String.raw`{
      "err":{"amount":9007199254740993,"limit":18446744073709551615},
      "other":[-9007199254740993,-7,1.5,1e-9,"9007199254740993","\"9007199254740993\""]
    }`);
    assertFields(receipt, {
      status: "failed",
      error: '{"amount":"9007199254740993","limit":"18446744073709551615"}',
      event: {
        payload: {
          err: { amount: "9007199254740993", limit: "18446744073709551615" },
          other: ["-9007199254740993", -7, 1.5, 1e-9, "9007199254740993", '"9007199254740993"'],
        },
      },
    });
  });
  for (const key of ["__proto__", "constructor", String.raw`proto\u0074ype`]) {
    it("rejects nested %s in HTTP and falls back to raw bytes in RUES".replace(/%[is]/, String(key)), async () => {
      const json = `{"balance":1,"success":true,"nested":[{"${key}":{}}]}`;
      const node = createDuskNodeClient({ baseUrl, fetch: async () => new Response(json) });
      await assert.rejects(node.getPublicBalance(hexToAccount(SAMPLE_ACCOUNT_HEX)), /Invalid account status JSON/);
      assertFields(await receiptFor(json), {
        status: "unrecognized",
        event: { payload: new TextEncoder().encode(json) },
      });
    });
  }
  for (const json of [
    '{"balance":1.0}',
    '{"balance":-0}',
    '{"balance":01}',
    '{1:2,"balance":3}',
    String.raw`{"balance":1,"b\u0061lance":2}`,
  ]) {
    it("rejects malformed or ambiguous HTTP balances in %s".replace(/%[is]/, String(json)), async () => {
      const node = createDuskNodeClient({ baseUrl, fetch: async () => new Response(json) });
      await assert.rejects(node.getPublicBalance(hexToAccount(SAMPLE_ACCOUNT_HEX)));
    });
  }
});
