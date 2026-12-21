import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEPOSIT_GAS, SHIELD_GAS, SHIELDED_TRANSFER_GAS, SOZU_GAS, STAKE_GAS, TRANSFER_GAS, WITHDRAWAL_GAS, WITHDRAWAL_RELAY_GAS, withdrawalGasLimit } from "@dusk-network/primitives";

describe("gas", () => {
  it("sets Cerberus limits, warning thresholds and typical spend", () => {
    assert.deepEqual(TRANSFER_GAS, { limit: 8_000_000n, minimum: 5_500_000n, typical: 4_200_000n });
    assert.deepEqual(SHIELDED_TRANSFER_GAS, { limit: 50_000_000n, minimum: 35_000_000n });
    assert.deepEqual(SHIELD_GAS, { limit: 70_000_000n, minimum: 45_000_000n, typical: 42_000_000n });
    assert.deepEqual(STAKE_GAS, {
      stake: { limit: 80_000_000n, minimum: 50_000_000n, typical: 46_200_000n },
      unstake: { limit: 80_000_000n, minimum: 55_000_000n, typical: 49_300_000n },
      withdrawReward: { limit: 80_000_000n, minimum: 60_000_000n, typical: 55_300_000n },
    });
    assert.deepEqual(SOZU_GAS, {
      sozu_stake: { limit: 35_000_000n, minimum: 18_000_000n },
      sozu_unstake: { limit: 60_000_000n, minimum: 20_000_000n },
    });
    assert.deepEqual(DEPOSIT_GAS, { limit: 30_000_000n, minimum: 15_000_000n, typical: 14_000_000n });
    assert.deepEqual(WITHDRAWAL_GAS, { limit: 100_000_000n, typical: 25_000_000n });
    assert.equal(WITHDRAWAL_RELAY_GAS, 1_000_000n);
  });

  it("freezes every default and leaves headroom above the warning threshold", () => {
    assert.ok(Object.isFrozen(STAKE_GAS));
    assert.ok(Object.isFrozen(SOZU_GAS));
    assert.ok(Object.isFrozen(WITHDRAWAL_GAS));
    assert.ok(WITHDRAWAL_GAS.typical < WITHDRAWAL_GAS.limit);

    for (const gas of [TRANSFER_GAS, SHIELDED_TRANSFER_GAS, SHIELD_GAS, DEPOSIT_GAS, ...Object.values(STAKE_GAS), ...Object.values(SOZU_GAS)]) {
      assert.ok(Object.isFrozen(gas));
      assert.ok(gas.minimum < gas.limit);
      if ("typical" in gas) assert.ok(gas.typical < gas.minimum);
    }
  });

  it("gives a withdrawal's proof and its claim one limit: 100M and the withdrawal's own gas, at least 1M", () => {
    // A 10 DUSK testnet withdrawal's own call, raised by DuskEVM's messenger.
    assert.equal(withdrawalGasLimit(519_542n), 101_000_000n);
    assert.equal(withdrawalGasLimit(), 101_000_000n);
    assert.equal(withdrawalGasLimit(9_000_000n), 109_000_000n);
    assert.equal(withdrawalGasLimit("2000000"), 102_000_000n);
    assert.equal(withdrawalGasLimit(1_000_001), 101_000_001n);
    assert.throws(() => withdrawalGasLimit(-1n), RangeError);
  });
});
