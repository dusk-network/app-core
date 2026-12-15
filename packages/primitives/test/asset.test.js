import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DUSK_ASSET, U64_MAX, WEI_PER_LUX, addAmounts, amountOf, compareAmounts, formatAmount, formatDusk, formatDuskPlain, parseAmount, parseDusk, readAmount, rescaleAmount, subtractAmounts,
} from "@dusk-network/primitives";

const ERC20 = Object.freeze({ decimals: 18, id: "eip155:56/dusk", symbol: "DUSK" });
const EURD = Object.freeze({ decimals: 6, id: "eurd", symbol: "EURd" });

describe("amounts of an asset", () => {
  it("add, subtract and compare exactly, past what a number holds", () => {
    const most = amountOf(DUSK_ASSET, U64_MAX);
    const odd = amountOf(DUSK_ASSET, 9_007_199_254_740_993n);

    assert.equal(subtractAmounts(most, odd).atoms, 18_437_736_874_454_810_622n);
    assert.equal(addAmounts(subtractAmounts(most, odd), odd).atoms, U64_MAX);
    assert.equal(compareAmounts(odd, amountOf(DUSK_ASSET, 9_007_199_254_740_992n)), 1);
    assert.equal(compareAmounts(odd, most), -1);
    assert.equal(compareAmounts(odd, { ...odd }), 0);
    assert.ok(Object.isFrozen(most) && Object.isFrozen(DUSK_ASSET));
  });

  it("are whole and never negative", () => {
    assert.throws(() => amountOf(DUSK_ASSET, -1n), RangeError);
    for (const units of [1, 1.5, "1", null, undefined]) assert.throws(() => amountOf(DUSK_ASSET, /** @type {any} */ (units)), TypeError);
    assert.throws(() => subtractAmounts(amountOf(DUSK_ASSET, 1n), amountOf(DUSK_ASSET, 2n)), RangeError);
  });

  it("of two assets never mix, DUSK's on Dusk and on an EVM chain among them", () => {
    const lux = amountOf(DUSK_ASSET, 1n);
    const wei = /** @type {any} */ (amountOf(ERC20, 1n));

    for (const mix of [addAmounts, subtractAmounts, compareAmounts]) assert.throws(() => mix(lux, wei), TypeError);
    // Nor does one asset with other decimals, as two copies of a list could have it.
    assert.throws(() => addAmounts(lux, /** @type {any} */ (amountOf({ ...DUSK_ASSET, decimals: 18 }, 1n))), TypeError);
  });

  it("rescale between decimals without losing a unit, or say so", () => {
    const wei = rescaleAmount(amountOf(DUSK_ASSET, U64_MAX), ERC20);

    assert.deepEqual(wei, { asset: ERC20, atoms: U64_MAX * WEI_PER_LUX });
    assert.equal(rescaleAmount(wei, DUSK_ASSET).atoms, U64_MAX);

    const dust = amountOf(ERC20, 9_007_199_254_740_993n);

    assert.throws(() => rescaleAmount(dust, DUSK_ASSET), RangeError);
    assert.equal(rescaleAmount(dust, DUSK_ASSET, { round: "down" }).atoms, 9_007_199n);
    assert.equal(rescaleAmount(dust, DUSK_ASSET, { round: "up" }).atoms, 9_007_200n);
    // What's whole is the same either way.
    assert.equal(rescaleAmount(amountOf(ERC20, 2n * WEI_PER_LUX), DUSK_ASSET, { round: "up" }).atoms, 2n);
    assert.equal(rescaleAmount(amountOf(EURD, 5n), { ...EURD, id: "eurd-2" }).atoms, 5n);
  });

  it("read plain decimals exactly, and nothing that would be guessed at", () => {
    assert.equal(parseAmount(DUSK_ASSET, "18446744073.709551615")?.atoms, U64_MAX);
    assert.equal(parseAmount(EURD, "0.000001")?.atoms, 1n);
    assert.equal(parseAmount(EURD, "007")?.atoms, 7_000_000n);
    assert.equal(parseAmount(ERC20, "0.000000000000000001")?.atoms, 1n);
    assert.equal(parseAmount({ decimals: 0, id: "nft", symbol: "NFT" }, "3")?.atoms, 3n);
    for (const text of ["", ".", "1.", ".5", "-1", "+1", "1e9", "1,5", "1 000", " 1", "0x10", "1.0000001", "NaN", "Infinity", "١"]) {
      assert.equal(parseAmount(EURD, text), null, JSON.stringify(text));
    }
    for (const nonString of [10000000.000000001, 1, ["1"], null, undefined, {}]) {
      assert.equal(parseAmount(DUSK_ASSET, /** @type {any} */ (nonString)), null, String(nonString));
    }
  });
});

describe("DUSK as a u64 of lux", () => {
  it("is written and read back to its last digit, at and past 2^53", () => {
    for (const [lux, plain] of /** @type {const} */ ([
      [U64_MAX, "18446744073.709551615"],
      [9_007_199_254_740_993n, "9007199.254740993"],
      [1n, "0.000000001"],
    ])) {
      assert.equal(formatDuskPlain(lux), plain);
      assert.equal(formatDuskPlain(lux.toString()), plain);
      assert.equal(parseDusk(plain), lux);
      assert.equal(readAmount(plain, "en-US").lux, lux);
      assert.equal(formatDusk(lux, { locale: "en-US" }).exact.replaceAll(",", ""), plain);
    }

    assert.deepEqual(readAmount("18446744073.709551616", "en-US"), { lux: null, problem: "That amount is too large." });
  });

  it("isn't taken from a number that can't hold it, nor from a fraction of DUSK", () => {
    for (const lux of [2 ** 53, 1.5, Number.NaN, 0.1]) {
      assert.throws(() => formatDusk(lux), TypeError, String(lux));
      assert.throws(() => formatAmount(lux), TypeError, String(lux));
      assert.throws(() => formatDuskPlain(lux), TypeError, String(lux));
    }
  });
});
