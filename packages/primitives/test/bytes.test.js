import assert from "node:assert/strict";
import { it } from "node:test";
import vm from "node:vm";

import { isUint8Array } from "@dusk-network/primitives";

/** @param {object} value */
const forged = (value) => Object.defineProperty(value, Symbol.toStringTag, { value: "Uint8Array" });

it("takes a Uint8Array from any realm, whatever its tag says", () => {
  class TaggedBytes extends Uint8Array {
    get [Symbol.toStringTag]() {
      return "TaggedBytes";
    }
  }

  for (const [what, value] of /** @type {[string, unknown][]} */ ([
    ["bytes", Uint8Array.of(1, 2)],
    ["no bytes", new Uint8Array()],
    ["a Buffer", Buffer.of(1, 2)],
    ["a subclass with another tag", new TaggedBytes(2)],
    ["another realm's bytes", vm.runInNewContext("Uint8Array.of(1, 2)")],
    ["a part of another realm's bytes", vm.runInNewContext("Uint8Array.of(1, 2)").subarray(1)],
  ])) {
    assert.equal(isUint8Array(value), true, what);
  }
});

it("refuses every other type, a forged tag included", () => {
  const throwing = Object.defineProperty(Uint16Array.of(1), Symbol.toStringTag, {
    get() {
      throw new Error("should not read Symbol.toStringTag");
    },
  });

  for (const [what, value] of /** @type {[string, unknown][]} */ ([
    ["wider elements", Uint16Array.of(1, 258)],
    ["another realm's wider elements", vm.runInNewContext("Uint16Array.of(1, 258)")],
    ["wider elements with a forged tag", forged(Uint16Array.of(1, 258))],
    ["wider elements with a throwing tag getter", throwing],
    ["clamped bytes", Uint8ClampedArray.of(1)],
    ["clamped bytes with a forged tag", forged(Uint8ClampedArray.of(1))],
    ["signed bytes", Int8Array.of(1)],
    ["a DataView with a forged tag", forged(new DataView(new ArrayBuffer(1)))],
    ["an ArrayBuffer", new ArrayBuffer(1)],
    ["an array", [1, 2]],
    ["an object with a forged tag", forged({ 0: 1, length: 1 })],
    ["an object with only the prototype", Object.create(Uint8Array.prototype)],
    ["hex", "0x01"],
    ["a number", 1],
    ["null", null],
    ["undefined", undefined],
  ])) {
    assert.equal(isUint8Array(value), false, what);
  }
});
