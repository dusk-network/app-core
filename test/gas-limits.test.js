import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as gas from "@dusk-network/app-core/gas";
import { SOZU_GAS } from "@dusk-network/app-core/sozu";
import * as primitives from "@dusk-network/primitives";

describe("gas", () => {
  it("shares the primitives' operation defaults and withdrawal calculation", () => {
    assert.equal(gas.TRANSFER_GAS, primitives.TRANSFER_GAS);
    assert.equal(gas.SHIELDED_TRANSFER_GAS, primitives.SHIELDED_TRANSFER_GAS);
    assert.equal(gas.SHIELD_GAS, primitives.SHIELD_GAS);
    assert.equal(gas.STAKE_GAS, primitives.STAKE_GAS);
    assert.equal(gas.SOZU_GAS, primitives.SOZU_GAS);
    assert.equal(gas.SOZU_GAS, SOZU_GAS);
    assert.equal(gas.DEPOSIT_GAS, primitives.DEPOSIT_GAS);
    assert.equal(gas.WITHDRAWAL_GAS, primitives.WITHDRAWAL_GAS);
    assert.equal(gas.WITHDRAWAL_RELAY_GAS, primitives.WITHDRAWAL_RELAY_GAS);
    assert.equal(gas.withdrawalGasLimit, primitives.withdrawalGasLimit);
    assert.equal(gas.withdrawalGasLimit(), 101_000_000n);
  });
});
