/**
 * Operation gas limits and bounded gas price recommendations.
 * @module
 */

/** The lowest gas price a network takes, in lux, where its settings say none: 1. */
export declare const GAS_PRICE_MINIMUM: 1n;

/** How many times its minimum a network's default gas price goes up to, where its settings say no ceiling: 5. */
export declare const GAS_PRICE_CEILING_TIMES: 5n;

/** "The network is busy. You can raise the gas price for it to go out sooner.": what Review says while `busy`. */
export declare const GAS_PRICE_BUSY: "The network is busy. You can raise the gas price for it to go out sooner.";

/** The most transactions a block takes, as Rusk's consensus has it: 1,000. */
export declare const BLOCK_TRANSACTIONS: 1000;

/** The gas a block takes, as Rusk's settings have it on mainnet and testnet: 3,000,000,000. */
export declare const BLOCK_GAS: 3000000000n;

/** The default gas price, and what it was worked out from, in lux. */
export type DefaultGasPrice = {
  /** The gas price a transaction starts from: the minimum while what waits fits in a block, else the median, within the minimum and the ceiling. */
  price: bigint;
  /** Whether the median the price follows is over the ceiling: the default is the ceiling, and Review says `GAS_PRICE_BUSY` while the price is under the median. */
  busy: boolean;
  /** The median of what waits in the node's mempool, or the node's own; null until it answers, where it can't, or where nothing waits. */
  median: bigint | null;
  minimum: bigint;
  ceiling: bigint;
};

/**
 * Use the network minimum while pending transactions fit below both block limits.
 * Otherwise clamp the median to the minimum and ceiling and report busy above the ceiling.
 * Without a mempool, use the supplied median or the minimum.
 */
export declare function defaultGasPrice(network?: {
  mempool?: ReadonlyArray<{ gasPrice?: bigint | number | string | null; gasLimit?: bigint | number | string | null }> | null;
  median?: bigint | number | string | null;
  minimum?: bigint | number | string | null;
  ceiling?: bigint | number | string | null;
}): DefaultGasPrice;

/** An operation's gas: its limit, the floor to warn under while typing, and what it usually spends. */
export type OperationGas = Readonly<{ limit: bigint; minimum: bigint; typical: bigint }>;

/**
 * Gas for a wallet's own calls of the pool, at the node's price: the limit,
 * and the floor to warn under while typing. A failed call is charged its
 * whole limit.
 */
export declare const SOZU_GAS: Readonly<{
  sozu_stake: Readonly<{ limit: bigint; minimum: bigint }>;
  sozu_unstake: Readonly<{ limit: bigint; minimum: bigint }>;
}>;

/** A public transfer: a 2.5M limit, a 2M floor, 1.85M spent. */
export declare const TRANSFER_GAS: OperationGas;

/** A deposit to DuskEVM: a 5M limit, a 2.5M floor, 2M spent. */
export declare const DEPOSIT_GAS: OperationGas;

/**
 * A DuskEVM withdrawal's proof or claim, which has no gas editor: a 50M
 * limit before the withdrawal's own gas is added (`withdrawalGasLimit`),
 * 2.3M spent.
 */
export declare const WITHDRAWAL_GAS: Readonly<{ limit: bigint; typical: bigint }>;

/** The most gas a withdrawal's own call asks for before it's known: 1M. */
export declare const WITHDRAWAL_RELAY_GAS: bigint;

/**
 * The limit to prove or to claim a withdrawal with, one for both steps:
 * 50M, and the gas the withdrawal's own call asks for, at least 1M. Throws
 * a RangeError for a negative gas. An app refuses it over its own upper
 * bound: less gas could leave the withdrawal's call short.
 */
export declare function withdrawalGasLimit(withdrawalGas?: bigint | number | string): bigint;
