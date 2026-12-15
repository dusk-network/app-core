import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  accountToRawKey, checksumAddress, classifyIdentifier, decodeBase58, encodeBase58, isContractId, isMoonlightKey, isSchnorrKey, isTxHash,
  parseContractId, parseEvmAddress, parseMoonlightKey, parsePhoenixAddress, parsePrincipal, parseSchnorrKey, parseTxHash, rawKeyToAccount, toWireHex,
} from "@dusk-network/primitives";

const ACCOUNT = "21n5ncyuJkRr9JRoxvWRLMcqcWxmVSSLdefDMTwQeNyZZikU5dcXuawf9kNuG1CxFvz32oBM965PQ2PCcWrwX8YX9a7fqaaQ6fabDhxW5mveEyAt4LgdY3KLH9iKtSfMMLNz";
const ADDRESS = "3rTbMbu2ffd3kuUiq766HJBh3eYHpKbwZFZtXLFtadRMFw6dLqxAUr1n5PtAXfb3xnBhGssELCC64cxd4dSYyjEj";
const CONTRACT = "93de287b7d349d678a0038fe7772e8960e1a84a1b5da2d0b1f62f532616ce1d4";
const EVM = "0x3E5B8223e638CB414BEF8CF95393460cA1C3a11d";
// The first of a shielded address's two points is a key of the same kind.
const SCHNORR = encodeBase58(decodeBase58(ADDRESS).subarray(0, 32));

/** The same length and alphabet, and no key. */
const spoiled = (/** @type {string} */ text, /** @type {number} */ at) => {
  const bytes = decodeBase58(text);

  bytes[at] ^= 1;

  return encodeBase58(bytes);
};

describe("identifiers", () => {
  it("are told apart by their form, and named once they're checked", () => {
    for (const [kind, text, value] of [
      ["account", ACCOUNT, ACCOUNT],
      ["address", ADDRESS, ADDRESS],
      ["schnorr", SCHNORR, SCHNORR],
      ["contract", CONTRACT, CONTRACT],
      ["contract", `0x${CONTRACT.toUpperCase()}`, CONTRACT],
      ["evm", EVM, EVM],
      ["evm", EVM.toLowerCase(), EVM],
    ]) {
      assert.equal(classifyIdentifier(text), kind, text);
      assert.deepEqual(parsePrincipal(text), { kind, value }, text);
    }
  });

  it("that only look right are classified, and refused when they're to be used", () => {
    for (const [kind, text] of [
      ["account", spoiled(ACCOUNT, 95)],
      ["address", spoiled(ADDRESS, 0)],
      ["address", spoiled(ADDRESS, 32)],
      ["schnorr", spoiled(SCHNORR, 0)],
      // The identity and a point of order two: no one's key.
      ["schnorr", encodeBase58([1, ...new Uint8Array(31)])],
      ["evm", EVM.replace("E", "e")],
    ]) {
      assert.equal(classifyIdentifier(text), kind, text);
      assert.equal(parsePrincipal(text), null, text);
    }
  });

  it("of any other form are nothing, spaces around a right one included, and megabytes of text at once", () => {
    for (const text of ["", " ", "sofiadesign.dusk", ` ${ACCOUNT}`, `${ADDRESS}\n`, ` ${CONTRACT}`, `${EVM} `, CONTRACT.slice(1), `0x${CONTRACT}0`, EVM.slice(2), encodeBase58([...new Uint8Array(96).fill(1), 1]), null, 42, {}]) {
      assert.equal(classifyIdentifier(text), null, String(text));
      assert.equal(parsePrincipal(text), null, String(text));
    }

    const start = performance.now();

    assert.equal(classifyIdentifier("z".repeat(5_000_000)), null);
    assert.ok(performance.now() - start < 50, "its length is checked before it's decoded");
  });
});

describe("the branded identifiers", () => {
  it("are given exactly, without the spaces a typed account may have", () => {
    assert.equal(parseMoonlightKey(ACCOUNT), ACCOUNT);
    assert.equal(parsePhoenixAddress(ADDRESS), ADDRESS);
    assert.equal(parseSchnorrKey(SCHNORR), SCHNORR);

    for (const [parse, text] of /** @type {const} */ ([[parseMoonlightKey, ACCOUNT], [parsePhoenixAddress, ADDRESS], [parseSchnorrKey, SCHNORR]])) {
      assert.equal(parse(` ${text}`), null);
      assert.equal(parse(`${text}\n`), null);
      assert.equal(parse(spoiled(text, 1)), null);
      for (const other of [null, undefined, 42, {}, "", CONTRACT]) assert.equal(parse(other), null);
    }

    assert.equal(isMoonlightKey(ADDRESS), false);
    assert.equal(isSchnorrKey(ADDRESS), false);
  });

  it("read a raw key back as its account", () => {
    assert.equal(rawKeyToAccount(accountToRawKey(ACCOUNT)), ACCOUNT);
    assert.ok(isMoonlightKey(rawKeyToAccount(accountToRawKey(ACCOUNT))));
  });

  it("hold a contract ID and a hash as 64 lower-case digits, and write 0x only for the wire", () => {
    for (const parse of [parseContractId, parseTxHash]) {
      for (const given of [CONTRACT, CONTRACT.toUpperCase(), `0x${CONTRACT}`, `0X${CONTRACT.toUpperCase()}`]) assert.equal(parse(given), CONTRACT);
      for (const other of [` ${CONTRACT}`, CONTRACT.slice(2), `${CONTRACT}00`, `0x0x${CONTRACT}`, `g${CONTRACT.slice(1)}`, "", null, 1n, [CONTRACT]]) assert.equal(parse(other), null, String(other));
    }

    assert.ok(isContractId(CONTRACT) && isTxHash(CONTRACT));
    for (const other of [`0x${CONTRACT}`, CONTRACT.toUpperCase(), null]) assert.ok(!isContractId(other) && !isTxHash(other));
    assert.equal(toWireHex(parseContractId(CONTRACT)), `0x${CONTRACT}`);
  });

  it("hold an EVM address with its EIP-55 checksum, and take none that's mistyped", () => {
    assert.equal(parseEvmAddress(EVM.toLowerCase()), EVM);
    assert.equal(parseEvmAddress(`0x${EVM.slice(2).toUpperCase()}`), EVM);
    for (const other of [EVM.replace("E", "e"), ` ${EVM}`, EVM.toUpperCase(), EVM.slice(0, -1), null]) assert.equal(parseEvmAddress(other), null, String(other));

    // One on record already is written in its checksum whatever its case.
    assert.equal(checksumAddress(EVM.replace("E", "e")), EVM);
    assert.throws(() => checksumAddress("0x1234"), TypeError);
  });
});
