import assert from "node:assert/strict";
import { it } from "node:test";
import vm from "node:vm";

import { keccak256, toHex } from "@dusk-network/primitives";

// Ethereum's hash of "abc".
const ABC = "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45";

it("hashes bytes from any realm, or an array of numbers", () => {
  for (const abc of [Uint8Array.of(97, 98, 99), Buffer.from("abc"), vm.runInNewContext("Uint8Array.of(97, 98, 99)"), /** @type {any} */ ([97, 98, 99])]) {
    assert.equal(toHex(keccak256(abc)), ABC);
  }
});

it("refuses other views, whose elements it would cut to one byte", () => {
  const wide = Uint16Array.of(97 + 256, 98, 99);

  for (const other of [wide, Object.defineProperty(wide.slice(), Symbol.toStringTag, { value: "Uint8Array" }), new DataView(new ArrayBuffer(3))]) {
    assert.throws(() => keccak256(/** @type {any} */ (other)), { message: "Expected bytes", name: "TypeError" });
  }
});
