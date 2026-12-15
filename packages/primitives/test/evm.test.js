import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checksumAddress, evmAddressOf, isEvmAddress, parseEvmAddress } from "@dusk-network/primitives";

const ACCOUNT = "24jFms4JqYdWb19jFn3CUjNUQz1AeRozYnwsHuUkLbXAj2gRBq598aLAJmqmsaPcsCNJTgTaJTaUZCXpT3s9UeWBsHTmd5hQx95JymZSUsmtwoibiB8AMp4bZjAiLMjmAH3x";

describe("the EIP-55 checksum", () => {
  const EXAMPLES = [
    "0x52908400098527886E0F7030069857D2E4169EE7",
    "0x8617E340B3D01FA5F11F306F4090FD50E238070D",
    "0xde709f2102306220921060314715629080e2fb77",
    "0x27b1fdb04752bbc536007a920d24acb045561c26",
    "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
    "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
    "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
  ];

  it("is EIP-55's own examples, from any case", () => {
    for (const address of EXAMPLES) {
      assert.equal(checksumAddress(address.toLowerCase()), address);
      assert.equal(checksumAddress(`0x${address.slice(2).toUpperCase()}`), address);
    }
  });

  it("refuses anything but 0x and 20 bytes in hex", () => {
    for (const address of ["52908400098527886E0F7030069857D2E4169EE7", "0x529084", `0x${"zz".repeat(20)}`, null]) {
      assert.throws(() => checksumAddress(/** @type {any} */ (address)), TypeError, String(address));
    }
  });

  it("catches one letter in the wrong case, where the case is mixed", () => {
    for (const address of EXAMPLES.slice(4)) {
      const at = address.slice(2).search(/[a-f]/) + 2;
      const wrong = address.slice(0, at) + address[at].toUpperCase() + address.slice(at + 1);

      assert.equal(parseEvmAddress(address), address);
      assert.equal(isEvmAddress(wrong), false, wrong);
      assert.equal(parseEvmAddress(wrong), null, wrong);
    }
  });
});

describe("evmAddressOf", () => {
  it("is the address duskevm-genesis gives each contract on Dusk", () => {
    assert.equal(evmAddressOf("14eeb3d4021aff09af2c515603a01f8d956a7f6411d11a1b1c0b0561a93fb1b9"), "0x19e05E040E2B35dD705EF031759c1697727CF6dE");
    assert.equal(evmAddressOf("0x2257E5F8FF49CF7C9704A14CA35ACBF48EB7ADE11A079D98D5CD5655EEA1B31D"), "0x2D2e08C0E8d64381Db56bF2c942Bc825602E61C3");
  });

  it("is one address for an account, with or without spaces around it", () => {
    assert.ok(isEvmAddress(evmAddressOf(ACCOUNT)));
    assert.equal(evmAddressOf(` ${ACCOUNT}\n`), evmAddressOf(ACCOUNT));
  });

  it("refuses what's neither a contract nor an account", () => {
    for (const value of ["", "0x1234", ACCOUNT.slice(1), "0x19e05E040E2B35dD705EF031759c1697727CF6dE", null]) {
      assert.throws(() => evmAddressOf(/** @type {any} */ (value)), TypeError, String(value));
    }
  });
});
