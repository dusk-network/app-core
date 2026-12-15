import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { duskChainId, formatChainId, parseChainId } from "@dusk-network/primitives";

describe("chain IDs", () => {
  it("read and write CAIP-2, each chain one way only", () => {
    for (const [id, chain] of /** @type {const} */ ([
      ["dusk:0", { family: "dusk", id: 0 }],
      ["dusk:2", { family: "dusk", id: 2 }],
      ["dusk:255", { family: "dusk", id: 255 }],
      ["eip155:1", { family: "evm", id: 1n }],
      // Past 2^53, where a number would name the chain beside it.
      ["eip155:9007199254740993", { family: "evm", id: 9_007_199_254_740_993n }],
      ["eip155:18446744073709551615", { family: "evm", id: 18_446_744_073_709_551_615n }],
    ])) {
      assert.deepEqual(parseChainId(id), chain, id);
      assert.equal(formatChainId(chain), id);
    }
  });

  it("refuse any other writing of a chain: a leading zero, a sign, a space, another case or radix", () => {
    for (const id of [
      "dusk:02", "dusk:00", "dusk:002", "eip155:01", "dusk:+2", "dusk:-2", "dusk:2.0", "dusk:2e0", "dusk:0x2", "dusk:", "dusk", ":2", "", "2",
      " dusk:2", "dusk:2 ", "dusk: 2", "dusk:2\n", "DUSK:2", "Dusk:2", "dusk::2", "dusk:2:2", "eip155:0", "eip155:", "evm:1", "dusk:٢",
      // A Dusk chain ID is a u8.
      "dusk:256", "dusk:18446744073709551618",
      // CAIP-2 bounds a reference to 32 characters.
      `eip155:1${"0".repeat(32)}`,
      null, undefined, 2, 2n, {}, ["dusk:2"],
    ]) {
      assert.equal(parseChainId(id), null, JSON.stringify(String(id)));
    }
  });

  it("aren't written for a chain that can't be", () => {
    for (const chain of [{ family: "dusk", id: -1 }, { family: "dusk", id: 1.5 }, { family: "dusk", id: 256 }, { family: "dusk", id: Number.NaN }, { family: "evm", id: 0n }, { family: "evm", id: -1n }]) {
      assert.throws(() => formatChainId(/** @type {any} */ (chain)), RangeError, `${chain.family} ${chain.id}`);
    }
  });

  it("name a Dusk network as a node, an app's setting or a wallet gives it, all read alike", () => {
    for (const given of [2, 2n, "2", "dusk:2"]) assert.equal(duskChainId(given), 2, String(given));
    for (const given of [0, 0n, "0", "dusk:0"]) assert.equal(duskChainId(given), 0, String(given));

    for (const other of ["02", "dusk:02", " 2", "2 ", "", " ", "x", "dusk:", "eip155:2", -1, 1.5, Number.NaN, Infinity, 256, 256n, -1n, 2n ** 70n, 2 ** 53, null, undefined, true, {}]) {
      assert.equal(duskChainId(other), null, String(other));
    }
  });
});
