import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { U32_MAX, U64_MAX, archivedVec, decodeUtf8, errorText, fromHex, luxOf, memoText, messageOf, msOf, ownerOf, positiveBigInt, toHex, u64, wholeOf } from "@dusk-network/primitives";

describe("whole numbers as they're given", () => {
  it("are u64s exactly, or nothing", () => {
    assert.deepEqual([U64_MAX, U32_MAX], [18_446_744_073_709_551_615n, 4_294_967_295n]);

    for (const given of [18_446_744_073_709_551_615n, "18446744073709551615", " 18446744073709551615 "]) assert.equal(luxOf(given), U64_MAX);
    for (const given of [9_007_199_254_740_993n, "9007199254740993"]) assert.equal(luxOf(given), 9_007_199_254_740_993n);
    assert.equal(luxOf(Number.MAX_SAFE_INTEGER), 9_007_199_254_740_991n);

    for (const other of ["18446744073709551616", U64_MAX + 1n, -1n, -1, "-1", 1.5, "1.5", "1e9", "0x10", "", " ", Number.NaN, null, undefined, true, {}]) {
      assert.equal(luxOf(other), null, String(other));
      assert.equal(u64(other), 0n, String(other));
    }

    // A number past 2^53 may be rounded already: never exact, and shown as near as it is rather than as 0.
    assert.equal(luxOf(2 ** 53), null);
    assert.equal(u64(2 ** 53), 9_007_199_254_740_992n);
  });

  it("are named where they're refused", () => {
    assert.equal(wholeOf("9007199254740993", "A nonce"), 9_007_199_254_740_993n);
    for (const other of [1.5, 2 ** 53, "x", "", null]) assert.throws(() => wholeOf(other, "A nonce"), { message: "A nonce is a whole number", name: "TypeError" });
  });

  it("are a count from any field, 0 where there's none", () => {
    assert.deepEqual(
      ["18446744073709551615", 3, 4n, -1, "x", 1.5, 9_007_199_254_740_993, "0x10", "0b10", null, undefined, {}].map(positiveBigInt),
      [U64_MAX, 3n, 4n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
    );
    assert.deepEqual([1, 0, -1, Number.NaN, Infinity, "1", null].map(msOf), [1, null, null, null, null, null, null]);
  });

  it("and errors are words, whatever was thrown", () => {
    const nullProto = Object.create(null);
    assert.equal(messageOf(Object.defineProperty({}, "message", { get() { throw new Error("unreadable"); } })), "{}");
    const hostile = {
      toString() {
        throw new Error("no");
      },
    };

    assert.deepEqual([new Error("x"), { message: "y" }, "z", null, undefined, 4, nullProto, hostile].map(messageOf), ["x", "y", "z", "", "", "4", "{}", "{}"]);
    assert.deepEqual([null, undefined, "OutOfGas", { Panic: "x" }].map(errorText), ["", "", "OutOfGas", '{"Panic":"x"}']);
  });
});

describe("bytes in hex", () => {
  it("read back as they're written, a deployment's megabytes too", () => {
    const bytes = Uint8Array.from({ length: 3_000_000 }, (_, i) => i & 255);

    assert.deepEqual(fromHex(toHex(bytes)), bytes);
    assert.deepEqual([...fromHex("00FFab")], [0, 255, 171]);
    assert.equal(fromHex("").length, 0);
  });

  it("aren't made up from what isn't hex: no digit is read as zero, and no half byte dropped", () => {
    for (const text of ["0", "abc", "zz", "0x00", "00 ", null, 12]) assert.throws(() => fromHex(/** @type {any} */ (text)), TypeError, String(text));
  });

  it("are a memo only where they're UTF-8", () => {
    assert.equal(decodeUtf8("636166c3a9"), "café");
    assert.equal(memoText("0x636166c3a9"), "café");
    for (const none of ["ff", "c3", "xyz", "0", "", null, undefined]) assert.equal(memoText(none), "", String(none));
  });

  it("hold an rkyv list only within the archive", () => {
    // Two bytes, then their list: 8 back, 2 long.
    const bytes = Uint8Array.from([7, 9, 0, 0, 0, 0, 0, 0, 248, 255, 255, 255, 2, 0, 0, 0]);

    assert.deepEqual(archivedVec(bytes, 8, 8), { length: 2, start: 0 });
    assert.deepEqual(archivedVec(bytes.subarray(0), 8, 8, 4), { length: 2, start: 0 });
    assert.equal(archivedVec(bytes, 8, 8, 5), null);
    assert.equal(archivedVec(bytes, 8, 1), null);
    assert.equal(archivedVec(bytes, 9, 8), null);
    assert.equal(archivedVec(bytes, -1, 8), null);
    assert.equal(archivedVec(bytes, 8, bytes.length + 1), null);
    for (const invalid of [-1, 0.5, NaN]) {
      assert.equal(archivedVec(bytes, invalid, 8), null);
      assert.equal(archivedVec(bytes, 8, invalid), null);
      assert.equal(archivedVec(bytes, 8, 8, invalid), null);
    }
    assert.equal(archivedVec(bytes, 8, 8, 0), null);
    // A length that overflows 32 bits times its item still ends past the archive.
    assert.equal(archivedVec(Uint8Array.from([0, 0, 0, 0, 255, 255, 255, 255]), 0, 8, 8), null);
  });
});

describe("what a lookup says of a .dusk name", () => {
  it("is who it's registered to, that it isn't, or nothing", () => {
    for (const owners of [new Map([["a.dusk", { account: " x ", address: "y" }], ["b.dusk", null], ["c.dusk", "z"], ["d.dusk", {}]]), { "a.dusk": { account: " x ", address: "y" }, "b.dusk": null, "c.dusk": "z", "d.dusk": {} }]) {
      assert.deepEqual(ownerOf(owners, "a.dusk"), new Set(["x", "y"]));
      assert.equal(ownerOf(owners, "b.dusk"), null);
      assert.deepEqual(ownerOf(owners, "c.dusk"), new Set(["z"]));
      for (const unsaid of ["d.dusk", "e.dusk", "", "toString", "constructor"]) assert.equal(ownerOf(owners, unsaid), undefined, unsaid);
    }

    for (const none of [null, undefined, /** @type {any} */ ("a.dusk")]) assert.equal(ownerOf(none, "a.dusk"), undefined);
  });
});
