// The byte reader the withdrawals' drivers and codecs share. No entry point exports it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";

import { bytesOf } from "../dist/withdrawals/core.js";

describe("a withdrawal's bytes", () => {
  it("are read from hex, an ArrayBuffer, numbers, and a Uint8Array of any realm", () => {
    for (const [what, value] of /** @type {[string, unknown][]} */ ([
      ["hex", "0x01ff"],
      ["bytes", Uint8Array.of(1, 255)],
      ["a Buffer", Buffer.of(1, 255)],
      ["another realm's bytes", vm.runInNewContext("Uint8Array.of(1, 255)")],
      ["a part of another realm's bytes", vm.runInNewContext("Uint8Array.of(9, 1, 255)").subarray(1)],
      ["an ArrayBuffer", Uint8Array.of(1, 255).buffer],
      ["numbers", [1, 255]],
      ["numbers as JSON may give them", ["1", 255n]],
    ])) {
      assert.deepEqual(bytesOf(value), [1, 255], what);
    }
  });

  it("are refused as any other type, a forged tag included", () => {
    const forged = Object.defineProperty(Uint16Array.of(1, 258), Symbol.toStringTag, { value: "Uint8Array" });

    for (const value of [Uint16Array.of(1, 258), forged, Uint8ClampedArray.of(1), new DataView(new ArrayBuffer(1)), { 0: 1, length: 1 }, null]) {
      assert.throws(() => bytesOf(value), { message: "Expected bytes or byte hex", name: "TypeError" });
    }
  });
});
