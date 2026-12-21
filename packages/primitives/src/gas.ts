/**
 * Default transaction pricing. The caller sets the safety ceiling. Eligible
 * demand and the node's minimum determine the quote within that ceiling.
 *
 * @module
 */

/** The lowest gas price a network takes, in lux, where its settings say none: 1. */
export const GAS_PRICE_MINIMUM = 1n;

/** Multiplier for the client minimum when no ceiling is configured. */
export const GAS_PRICE_CEILING_TIMES = 5n;

/** What Review says while the network asks more than the default gas price pays. */
export const GAS_PRICE_BUSY = "The network is busy. You can raise the gas price for it to go out sooner.";

/** The most transactions a block takes, as Rusk's consensus has it: 1,000. */
export const BLOCK_TRANSACTIONS = 1000;

/** The gas a block takes, as Rusk's settings have it on mainnet and testnet: 3,000,000,000. */
export const BLOCK_GAS = 3_000_000_000n;

/** Block capacity and minimum price at the admission height. */
export type FeeSummaryLimits = Readonly<{
  blockGas: bigint;
  blockTransactions: number;
  blockBytes: number;
  minGasPrice: bigint;
}>;

/** Gas prices in lux over all eligible transactions. */
export type FeeSummaryGasPrice = Readonly<{
  min: bigint;
  median: bigint;
  p50: bigint;
  p75: bigint;
  p90: bigint;
  max: bigint;
  average: bigint;
}>;

/** The node's v1 fee snapshot. Queued transactions do not compete for this block. */
export type FeeSummary = Readonly<{
  version: 1;
  tipHeight: bigint;
  admissionHeight: bigint;
  eligibleCount: number;
  queuedCount: number;
  eligibleGas: bigint;
  eligibleBytes: number;
  limits: FeeSummaryLimits;
  gasPrice: FeeSummaryGasPrice | null;
}>;

/**
 * A whole number of lux as given, or null for what isn't one.
 */
function luxOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) return BigInt(value.trim());

  return null;
}

/**
 * A whole number a node's answer gives, however large, or null for what isn't one.
 */
function wholeOf(value: unknown): bigint | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? BigInt(value) : null;

  return luxOf(value);
}

/**
 * What waits in a node's mempool: how many transactions, the gas they may
 * use, and the median of their gas prices, as the node's own `gas-price`
 * works it out: the middle one, or the two middle ones' mean, rounded down.
 */
function waiting(mempool: Iterable<unknown>): { count: number; gas: bigint; median: bigint | null } {

  const prices: bigint[] = [];
  let count = 0;
  let gas = 0n;

  for (const tx of mempool) {
    const waits = tx !== null && typeof tx === "object" ? tx : {};
    const price = wholeOf("gasPrice" in waits ? waits.gasPrice : null);

    count += 1;
    gas += wholeOf("gasLimit" in waits ? waits.gasLimit : null) ?? 0n;
    if (price !== null) prices.push(price);
  }

  prices.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const mid = Math.floor(prices.length / 2);
  const upper = prices[mid];
  const lower = prices.length % 2 ? upper : prices[mid - 1];
  const median = upper === undefined || lower === undefined ? null : (lower + upper) / 2n;

  return { count, gas, median };
}

/** The default gas price, and what it was worked out from, in lux. */
export type DefaultGasPrice = {
  /** The gas price a transaction starts from: the minimum while what waits fits in a block, else the median, within the minimum and the ceiling. */
  price: bigint;
  /** True when the node minimum or the median used for pricing exceeds the client ceiling. */
  busy: boolean;
  /** The median of what waits in the node's mempool, or the node's own; null until it answers, where it can't, or where nothing waits. */
  median: bigint | null;
  /** The higher of the client and node minima, or the client minimum if the node exceeds the ceiling. */
  minimum: bigint;
  ceiling: bigint;
};

/** A whole number of lux or gas, as a node or a setting gives it. */
type Whole = bigint | number | string | null;

/**
 * The ceiling defaults to five times the client minimum (at least 1 lux).
 * A higher node minimum raises the floor only up to the ceiling. Above it,
 * quote the ceiling and flag the network as busy even if there is room.
 * Prefer the node summary, using the floor while count, gas and bytes all fit.
 * A legacy mempool reports only count and gas.
 * Otherwise clamp the median to the minimum and ceiling and report busy above the ceiling.
 * Without a mempool, use the supplied median or the minimum.
 */
export function defaultGasPrice({
  ceiling,
  mempool,
  median,
  minimum,
  summary,
}: {
  summary?: FeeSummary | null | undefined;
  mempool?: ReadonlyArray<{ gasPrice?: Whole; gasLimit?: Whole }> | null | undefined;
  median?: Whole | undefined;
  minimum?: Whole | undefined;
  ceiling?: Whole | undefined;
} = {}): DefaultGasPrice {
  const given = luxOf(minimum);
  // Never under 1 lux, which no transaction can pay.
  const baseLeast = given !== null && given > GAS_PRICE_MINIMUM ? given : GAS_PRICE_MINIMUM;
  const top = luxOf(ceiling) ?? baseLeast * GAS_PRICE_CEILING_TIMES;
  const most = top > baseLeast ? top : baseLeast;

  if (summary) {
    const { eligibleCount, eligibleGas, eligibleBytes, limits } = summary;
    const asked = summary.gasPrice?.median ?? null;
    const nodeMin = luxOf(limits.minGasPrice) ?? GAS_PRICE_MINIMUM;
    const effectiveFloor = nodeMin > baseLeast ? nodeMin : baseLeast;

    if (effectiveFloor > most) {
      return { busy: true, ceiling: most, median: asked, minimum: baseLeast, price: most };
    }

    if (eligibleCount < limits.blockTransactions && eligibleGas < limits.blockGas && eligibleBytes < limits.blockBytes) {
      return { busy: false, ceiling: most, median: asked, minimum: effectiveFloor, price: effectiveFloor };
    }

    return priced(asked, effectiveFloor, most);
  }

  if (Array.isArray(mempool)) {
    const queue = waiting(mempool);

    // What waits fits in the next block, which takes every transaction at the minimum too: a price above it buys
    // nothing, as with Sozu's own activation at 2 waiting alone after each stake.
    if (queue.count < BLOCK_TRANSACTIONS && queue.gas < BLOCK_GAS) return { busy: false, ceiling: most, median: queue.median, minimum: baseLeast, price: baseLeast };

    return priced(queue.median, baseLeast, most);
  }

  return priced(luxOf(median), baseLeast, most);
}

/**
 * The median, within the minimum and the ceiling; the minimum without one.
 */
function priced(asked: bigint | null, least: bigint, most: bigint): DefaultGasPrice {
  if (asked === null) return { busy: false, ceiling: most, median: null, minimum: least, price: least };

  return { busy: asked > most, ceiling: most, median: asked, minimum: least, price: asked < least ? least : asked > most ? most : asked };
}

/**
 * Cerberus gas defaults. `minimum` is the wallet's warning threshold and
 * `typical` estimates actual spend. Successful calls refund unused gas.
 * Failed calls cost the full `limit`.
 */
export type OperationGas = Readonly<{ limit: bigint; minimum: bigint; typical: bigint }>;

/**
 * Sozu stake and unstake each spent about 16M with one provisioner.
 * Each newly occupied 4 KiB state block adds 6.144M. Unstaking can also
 * reach up to 14 provisioners through nested calls on mainnet.
 */
export const SOZU_GAS: Readonly<{
  sozu_stake: Readonly<{ limit: bigint; minimum: bigint }>;
  sozu_unstake: Readonly<{ limit: bigint; minimum: bigint }>;
}> = Object.freeze({
  sozu_stake: Object.freeze({ limit: 35_000_000n, minimum: 18_000_000n }),
  sozu_unstake: Object.freeze({ limit: 60_000_000n, minimum: 20_000_000n }),
});

/**
 * Moonlight admission requires 4.3M plus 1,000 gas per byte, up to 5.113M
 * with a 512-byte memo. A plain transfer spends about 4.14M.
 */
export const TRANSFER_GAS: OperationGas = Object.freeze({ limit: 8_000_000n, minimum: 5_500_000n, typical: 4_200_000n });

/** Phoenix transfers and unshielding need 28.7M plus transaction data (about 1.7M–2.8M) for admission. */
export const SHIELDED_TRANSFER_GAS: Readonly<{ limit: bigint; minimum: bigint }> = Object.freeze({ limit: 50_000_000n, minimum: 35_000_000n });

/** Shielding from Moonlight to Phoenix spent 41.51M on a sparse notes tree. Allow for deeper trees. */
export const SHIELD_GAS: OperationGas = Object.freeze({ limit: 70_000_000n, minimum: 45_000_000n, typical: 42_000_000n });

/** Native staking. Withdrawing rewards alone spent 55.26M under Cerberus. */
export const STAKE_GAS: Readonly<{
  stake: OperationGas;
  unstake: OperationGas;
  withdrawReward: OperationGas;
}> = Object.freeze({
  stake: Object.freeze({ limit: 80_000_000n, minimum: 50_000_000n, typical: 46_200_000n }),
  unstake: Object.freeze({ limit: 80_000_000n, minimum: 55_000_000n, typical: 49_300_000n }),
  withdrawReward: Object.freeze({ limit: 80_000_000n, minimum: 60_000_000n, typical: 55_300_000n }),
});

/** A DuskEVM deposit spent 13.81M, plus 6.144M for each newly occupied 4 KiB state block. */
export const DEPOSIT_GAS: OperationGas = Object.freeze({ limit: 30_000_000n, minimum: 15_000_000n, typical: 14_000_000n });

/**
 * A DuskEVM proof or claim can cost 25M–45M or more for contract loads,
 * proof verification, events and state growth. The Portal consumes a
 * withdrawal even if the inner call runs out of gas, so both steps get
 * extra headroom plus the withdrawal's own gas.
 */
export const WITHDRAWAL_GAS: Readonly<{ limit: bigint; typical: bigint }> = Object.freeze({ limit: 100_000_000n, typical: 25_000_000n });

/**
 * Minimum relay budget. DuskEVM's messenger raises the bridge's 200,000
 * minimum to about 520,000 gas (519,542 for a 10 DUSK testnet withdrawal).
 */
export const WITHDRAWAL_RELAY_GAS = 1_000_000n;

/**
 * Proving and claiming each get 100M plus the withdrawal's own gas,
 * with a 1M relay minimum. Negative gas throws a RangeError. Apps should
 * reject limits above their ceiling to avoid underfunding the relay.
 */
export function withdrawalGasLimit(withdrawalGas: bigint | number | string = 0n): bigint {
  const own = BigInt(withdrawalGas);

  if (own < 0n) {
    throw new RangeError("A withdrawal's gas isn't negative");
  }

  return WITHDRAWAL_GAS.limit + (own > WITHDRAWAL_RELAY_GAS ? own : WITHDRAWAL_RELAY_GAS);
}
