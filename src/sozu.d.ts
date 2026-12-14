/**
 * A person's stake with Sozu, for the Dusk apps: from their activity and the
 * status the apps read of Sozu (`readSozuStatus` of
 * `./sozu.js`), what they put in, what they took out, what
 * it's worth now and what it earned, what an amount earns in a year at the
 * present rate after Sozu's share and the deposit fee, and a line that says what
 * the rate is made of. Nothing here keeps state.
 *
 * @example
 * ```js
 * import { sozuFacts, sozuPointAt, sozuPosition, sozuRateLine, sozuYear, stDuskWorth } from "@dusk/app-core/sozu";
 *
 * const facts = await sozuFacts({ archive, account, rows, cache }); // optional: each stake's own deposit fee and stDUSK
 * sozuPosition({ rows, status, facts, complete });
 * // { putIn: 1050000000000n, takenOut: 0n, worthNow: 1784753386279n, depositFees: 2625000000n, earned: 737378386279n, … }
 *
 * sozuYear({ amount: 1_000_000_000_000n, nativeRate, status });
 * // { rate: 0.204, depositFee: 2500000000n, worth: 997500000000n, rewards: 203490000000n, earned: 200990000000n }
 *
 * sozuRateLine({ nativeRate, status, provisioners, tipHeight });
 * // "15.5 DUSK a block to stakers, 206.9M DUSK staked now: about 24% a year. Less Sozu's 15%: about 20%, and a little over as it restakes rewards every hour."
 *
 * // What stDUSK did, from the chain: then it's the rate, and the line says it.
 * const growth = await sozuGrowth({ archive, pool: status.contracts.pool, status, cache });
 * sozuRate(nativeRate, status, growth); // 0.204
 * sozuRateLine({ growth }); // "stDUSK went from 1.2740 to 1.2953 DUSK over the last 30 days, after Sozu's share."
 *
 * // What one stDUSK was worth at a moment, from the chain: the 2026 new year in Berlin.
 * const point = await sozuPointAt({ archive, pool: status.contracts.pool, at: Date.UTC(2025, 11, 31, 23), anchors, cache });
 * stDuskWorth(point); // 1056231313n
 * ```
 *
 * @module
 */

import type { NetworkRef } from "@dusk-network/networks";

/** The pool's rate: the DUSK staked through it over the stDUSK there is. */
export type SozuPool = { stake: bigint; supply: bigint };

/** A fee rate as Sozu's substrate gives it: the numerator over the denominator. */
export type SozuFeeRate = { numerator: bigint; denominator: bigint };

/** Sozu's fees: on each deposit, and on the rewards. */
export type SozuFees = { deposit: SozuFeeRate; reward: SozuFeeRate };

/**
 * Sozu's switches: maintenance stops deposits; while it synchronizes, a
 * stake or an unstake can fail. Each is null when it couldn't be read.
 */
export type SozuFlags = { maintenance: boolean | null; synchronization: boolean | null };

/** A contract read through the app's batcher: the reply's bytes, or a rejection. */
export type SozuRead = (
  contractId: string,
  fnName: string,
  args: Uint8Array
) => Promise<Uint8Array> | Uint8Array;

/** The contracts the figures are read from, as the hub named them; null where none is known. */
export type SozuContractIds = {
  pool: string | null;
  stDusk: string | null;
  substrate: string | null;
};

/** What a hub named last, and which of those it named itself. */
export type SozuNamed = {
  ids: SozuContractIds;
  fromHub: { pool: boolean; stDusk: boolean; substrate: boolean };
};

/** What an account has with Sozu. Each figure is null when it couldn't be read; `error` says why. */
export type SozuStatus = {
  contracts: { hub: string } & SozuContractIds;
  /** "hub" when the hub named all three contracts, else "fallback". */
  source: "hub" | "fallback";
  pool: SozuPool | null;
  /** Null when no account was given; each balance null when it couldn't be read. */
  position: {
    /** The DUSK the account has with Sozu, as the pool counts it: the Max to unstake. */
    balance: bigint | null;
    /** The account's stDUSK; unknown while the stDUSK token isn't. */
    stDusk: bigint | null;
  } | null;
  fees: SozuFees | null;
  flags: SozuFlags;
  error: string;
};

/** Where a status read starts: a network's `sozu` as it is, or the hub and the contracts known before it answers. */
export type SozuStart =
  | { hub: string; fallbacks: { pool?: string | null; stDusk?: string | null; substrate?: string | null } }
  | { hub: string; pool?: string | null; stDusk?: string | null; substrate?: string | null };

/** The pool's functions a wallet calls. */
export declare const SOZU_FN: Readonly<{ STAKE: "sozu_stake"; UNSTAKE: "sozu_unstake" }>;

/**
 * Whether a call is a stake or an unstake with Sozu: `sozu_stake` or
 * `sozu_unstake` on the network's own pool, as its file has it, or on a pool
 * its hub named, in `pools`. The same functions on any other contract
 * aren't Sozu's. Throws a TypeError for a network there's no file for.
 */
export declare function isSozuCall(
  net: NetworkRef,
  call: { contractId?: string | null; fnName?: string | null },
  options?: { pools?: Iterable<string> }
): boolean;

export { SOZU_GAS } from "./gas.js";

/** `hub.contract(name)`'s argument for each name the hub keeps, in hex: the name as an rkyv 0.7 string. */
export declare const HUB_NAME_ARGS: Readonly<{
  pool: string;
  relayer: string;
  "staked-dusk": string;
  substrate: string;
  vault: string;
}>;

/** An amount as Sozu's pool takes it: a u64, in 8 bytes, little-endian. Throws past a u64. */
export declare function encodeU64(value: bigint): Uint8Array;

/** The pool's rate from `exchange_rate`'s `{ numerator, denominator }`, as numbers, strings or bigints. */
export declare function parsePool(rate: unknown): SozuPool;

/** A ratio as Sozu's contracts give it: two little-endian u64s, numerator first. Throws on any other length. */
export declare function parseFeeRate(bytes: Uint8Array): SozuFeeRate;

/** The fee Sozu takes from `amount` at `rate`, rounded up as its pool rounds it. */
export declare function sozuFee(amount: bigint, rate: SozuFeeRate): bigint;

/** A fee rate as a percentage: "0.25%", "15%". */
export declare function feePercent(rate: SozuFeeRate, locale?: string): string;

/**
 * About how much stDUSK `amount` gets now before any fee, rounded down: 1:1
 * while the pool is empty, as its contract mints then; null without a rate.
 */
export declare function stDuskFor(amount: bigint, pool: SozuPool | null): bigint | null;

/**
 * A stake of `amount` as the pool takes it: the deposit fee, rounded up; what
 * is left, which the stDUSK is worth now; and the stDUSK, rounded down. It
 * goes ahead (`ok`) only when that is at least 1 lux of stDUSK: anything
 * less, the pool refuses, and the call is charged its whole gas limit.
 */
export declare function sozuStake(
  amount: bigint,
  pool: SozuPool | null,
  depositFee?: SozuFeeRate | null
): { fee: bigint; ok: boolean; stDusk: bigint | null; worth: bigint };

/** Whether an unstake goes ahead: more than 0, and no more than `pool.balance_of` the account. It pays out in the same transaction, with no fee. */
export declare function sozuUnstakeAllowed(amount: bigint, balance: bigint): boolean;

/** The least stake that gets any stDUSK at the rate now, after the deposit fee; null when none can. */
export declare function leastSozuStake(pool: SozuPool | null, depositFee?: SozuFeeRate | null): bigint | null;

/** What one stDUSK is worth now, in lux; null without a rate. */
export declare function duskPerStDusk(pool: SozuPool | null): bigint | null;

/** An amount the pool's reads give, as lux: 0 for anything that isn't one. */
export declare function readLux(value: unknown): bigint;

/** `hub.contract`'s reply, an `Option<ContractId>`: the ID in hex, or null when the hub names none. */
export declare function decodeContractId(bytes: Uint8Array): string | null;

/** A u64 reply, little-endian: a balance. */
export declare function decodeU64(bytes: Uint8Array): bigint;

/** Whether a switch is on: exactly one byte, 0 or 1. Anything else throws, so it reads as unknown. */
export declare function decodeSwitch(bytes: Uint8Array): boolean;

/**
 * A stake or an unstake as a transaction carries it, sent from a public
 * account: a stake sends the amount along as its deposit, an unstake
 * nothing; the argument is the amount as a u64.
 */
export declare function sozuCall(
  poolId: string,
  fnName: "sozu_stake" | "sozu_unstake",
  amount: bigint
): { contractId: string; deposit: bigint; fnArgs: Uint8Array; fnName: string };

/**
 * Reads what an account has with Sozu, in one query a refresh: the contracts
 * the hub names now, the pool's rate, the account's balances, Sozu's fees
 * and its two switches. The figures come from the contracts the hub named
 * last, and again from new ones only when it names others. `account` is
 * `balance_of`'s argument, as the pool's data driver encodes the account.
 */
export declare function readSozuStatus(options: {
  read: SozuRead;
  contracts: SozuStart;
  account?: Uint8Array | null;
  named?: Map<string, SozuNamed>;
}): Promise<SozuStatus>;

/**
 * About what native staking pays a year across the network, as a fraction
 * (0.235 is 23.5%): a simple rate, as rewards don't compound unless they're
 * claimed and staked again. `provisioners` is the node's
 * /on/node/provisioners reply. Null when nothing is staked.
 */
export declare function nativeRateEstimate(options: {
  provisioners: ReadonlyArray<{ amount?: number | string | bigint; eligibility?: number | bigint }>;
  tipHeight: number | bigint;
  /** 10 by default. */
  blockTimeSeconds?: number;
}): number | null;

/**
 * About what Sozu pays a year: native × (1 − Sozu's reward fee), the fee as
 * `readSozuStatus` gives it or as a fraction. Null without either.
 */
export declare function sozuRateEstimate(
  native: number | null,
  rewardFee:
    | { numerator: bigint | number | string; denominator: bigint | number | string }
    | number
    | null
): number | null;

import type { ActivityRow } from "./activity.js";
import type { FactCache } from "./bridge.js";
import type { Archive } from "./history.js";

/**
 * What the apps read of Sozu: `readSozuStatus`'s answer, or the same figures
 * with the extension's names (`pool.totalStakeLux`, `pool.tokenTotalSupply`,
 * `position.poolBalanceLux`, `position.stDuskBalanceLux`), amounts as bigints
 * or text. Each may be missing or null, where it wasn't read.
 */
export type SozuStatusLike = {
  pool?: { stake?: bigint | string; supply?: bigint | string; totalStakeLux?: bigint | string; tokenTotalSupply?: bigint | string } | null;
  position?: { balance?: bigint | string | null; stDusk?: bigint | string | null; poolBalanceLux?: bigint | string | null; stDuskBalanceLux?: bigint | string | null } | null;
  fees?: {
    deposit?: { numerator: bigint | number | string; denominator: bigint | number | string } | null;
    reward?: { numerator: bigint | number | string; denominator: bigint | number | string } | null;
  } | null;
};

/** What one stake or unstake did, as the pool's event says it, and an unstake's stDUSK as the token says it burned. Amounts are lux. */
export type SozuFact = {
  kind: "stake" | "unstake";
  /** What went in or came out, in DUSK's lux. */
  amount: bigint;
  /** The deposit fee a stake paid; 0 for an unstake. */
  fee: bigint;
  /** The stDUSK it got, or burned. */
  stDusk: bigint;
  /** The pool's rate as its event gives it: DUSK staked over stDUSK there is. */
  pool: { stake: bigint; supply: bigint };
};

/**
 * What one stDUSK was worth when a stake or an unstake went through, in lux
 * of DUSK, rounded down: the DUSK staked over the stDUSK there was, as the
 * pool's event gave them (`pool` of a `SozuFact`). The rate a stake's or an
 * unstake's details and the export say: "1 stDUSK = 1.840349526 DUSK". Null
 * for a pool of no stDUSK.
 */
export declare function stDuskWorth(pool: { stake: bigint; supply: bigint } | null | undefined): bigint | null;

/**
 * What each stake and unstake that went through did, by its row's hash, from
 * the pool's event in its transaction, and the stDUSK an unstake burned from
 * the token's own transfer in it: a request for each 25, of the account's
 * own history at their heights. No data driver is needed. With `cache`, a `Map`
 * of text does, each is read once. A transaction the archive doesn't list yet
 * isn't in the map: read it again later.
 */
export declare function sozuFacts(options: {
  archive: Pick<Archive, "query">;
  account: string;
  rows: Iterable<ActivityRow>;
  cache?: FactCache;
}): Promise<Map<string, SozuFact>>;

/** A stake with Sozu, in lux. */
export type SozuPosition = {
  /** DUSK put in, by the stakes that went through, deposit fees included. */
  putIn: bigint;
  /** DUSK taken out, by the unstakes that went through. */
  takenOut: bigint;
  /** What it's worth now, as the pool counts it; null where it wasn't read. */
  worthNow: bigint | null;
  /** The stDUSK held now; null where it wasn't read. */
  stDusk: bigint | null;
  /** Deposit fees paid; null where neither `facts` nor the status says. */
  depositFees: bigint | null;
  /** Whether `depositFees` is what was paid, read from each stake's own event, not what the rate now comes to. */
  feesExact: boolean;
  /**
   * What the stake earned so far, its deposit fees aside: worth now, plus
   * taken out, less put in, plus deposit fees, so the four add up to the lux.
   * Null until the history is whole, or while worth now or the fees aren't known.
   */
  earned: bigint | null;
  /** Stakes and unstakes on their way, which aren't counted yet. */
  waiting: number;
};

/**
 * What each figure of a position is called on Sozu's card, in the words both
 * wallets show, by `SozuPosition`'s names: "Put in", "Taken out", "Worth
 * now", "stDUSK", "Deposit fees" (or "Deposit fees, about" where they're
 * worked out at today's rate, `feesExact` false), and "Rewards so far, before
 * deposit fees" (`earned`): rewards by year's grown while held is after them
 * (`REWARD_WORDS` of `/export`), so what the card says, less the deposit fees
 * it shows, is what the year table counts.
 */
export declare const POSITION_WORDS: Readonly<{
  putIn: "Put in";
  takenOut: "Taken out";
  worthNow: "Worth now";
  stDusk: "stDUSK";
  depositFees: "Deposit fees";
  depositFeesAbout: "Deposit fees, about";
  earned: "Rewards so far, before deposit fees";
}>;

/**
 * The position from the account's rows, all of them, as `/activity` gives
 * them, and the status read. `complete`: whether the rows hold all of the
 * account's history (`read()`'s `complete` in `/history`), or `earned` can't be
 * known. It counts what went through Sozu's pool: stDUSK moved from or to another
 * account shows in worth now alone.
 */
export declare function sozuPosition(input?: {
  rows?: Iterable<ActivityRow> | null;
  status?: SozuStatusLike | null;
  facts?: ReadonlyMap<string, SozuFact> | null;
  complete?: boolean;
}): SozuPosition;

/** How long `sozuGrowth` keeps what it read in `cache`: an hour, in milliseconds, as Sozu restakes every hour. */
export declare const GROWTH_MAX_AGE_MS: 3600000;

/** What one stDUSK was worth once a restake of the pool's went through: the pool's stake over its stDUSK, both in lux, at its block. */
export type SozuPoint = { height: number; at: number; stake: bigint; supply: bigint };

/**
 * How Sozu's stDUSK grew over a period, from the pool's own records on chain:
 * after a restake about `days` before the latest, and after the latest. Its
 * growth is what a holder earned, Sozu's share already off.
 */
export type SozuGrowth = {
  from: SozuPoint;
  to: SozuPoint;
  /** The days between the two, rounded. */
  days: number;
  /** What that growth comes to in a year of 365.25 days, simply, as a fraction: `sozuRate`'s, given this. */
  rate: number;
};

/**
 * How Sozu's stDUSK grew over the last `days` (30 unless asked), read from
 * the chain: the pool's restakes, its hourly `recycle`, found among the
 * transactions calling it near the tip and near the period's start, and what
 * one stDUSK was worth after each, as the pool's reward event says. Two
 * requests of the archive, or three without the app's `tipHeight`: about
 * 120 kB on mainnet. `pool` is the pool's contract ID, or `status`'s
 * `contracts.pool`; with `status`'s pool figures, the latest restake's must
 * be its rate now, within half a percent. With `cache`, a `Map` of text does,
 * what it read is kept for `maxAgeMs`, an hour unless asked, and two reads at
 * once make one. Null where no restake is found at either end (a pool younger
 * than the period), the figures don't agree, or the archive can't be read:
 * then the rate is worked out as before.
 */
export declare function sozuGrowth(options: {
  archive: Pick<Archive, "query">;
  pool?: string | null;
  status?: (SozuStatusLike & { contracts?: { pool?: string | null } | null }) | null;
  days?: number;
  tipHeight?: number | bigint | null;
  cache?: FactCache;
  maxAgeMs?: number;
  now?: number;
}): Promise<SozuGrowth | null>;

/**
 * What one stDUSK was worth at a moment, read from the chain as `sozuGrowth`
 * reads it: the pool's figures after its last restake by then, among the
 * transactions calling it around the block of that moment, as its reward
 * event says them. That block is found by its time, between blocks whose
 * height and time are known (`anchors`, as an account's rows) and the tip:
 * three requests with rows on both sides of the moment, about six without
 * any. Null until the archive's tip has passed the moment, as a restake may
 * still come before it; where no restake is found in the 800 blocks before
 * the moment's (about two hours, where Sozu restakes every hour), as while
 * the pool was idle; or where the archive can't be read. With `cache`, a
 * `Map` of text does, what it found is kept for good once the tip is ten
 * minutes past the moment, past the blocks at a tip that may still change.
 */
export declare function sozuPointAt(options: {
  archive: Pick<Archive, "query">;
  pool: string;
  /** The moment, in milliseconds. */
  at: number;
  anchors?: Iterable<{ height: number; at: number }>;
  cache?: FactCache;
}): Promise<SozuPoint | null>;

/**
 * What native staking paid over a period, from the chain: what a block paid
 * stakers, every reward of the stake contract's event in it but Dusk's own
 * tenth, on average over blocks read across the period, and what that comes
 * to in a year at the period's pace, shared with what's staked now.
 */
export type NativeRewards = {
  /** The period's first block and its last, on the last whole day of blocks (8,640) an hour or more below the tip, with their times in milliseconds. */
  from: { height: number; at: number };
  to: { height: number; at: number };
  /** The days between the two, rounded: the period the figure is of. */
  days: number;
  /** What a block paid stakers, in lux, on average over the blocks read, the most and the least of them left out. */
  perBlock: bigint;
  /** The blocks read across the period, at fixed heights: one in each sixth of it. */
  blocks: number;
  /**
   * What's staked now, in lux: every provisioner's stake of at least the minimum, eligible yet or not. One
   * suspended for a fault, or waiting for its first epoch, shares the pay again within days, so the rate doesn't
   * jump by points at an epoch's start, as it did counted only while eligible.
   */
  staked: bigint;
  /** What a year of such blocks pays, at the period's pace, over `staked`, simply, as a fraction: 0.87 is 87%. */
  rate: number;
};

/**
 * What native staking paid over the last `days` (30 unless asked), measured
 * from the chain: the stake contract's reward event in six blocks across the
 * period, Dusk's own tenth left out, the most and the least of them aside,
 * and the period's two ends for its pace; shared with what's staked now,
 * from the node's provisioners, eligible yet or not. The period is fixed to
 * whole days of blocks:
 * it ends on the last day's line (a multiple of 8,640 blocks) an hour or more
 * below the tip, and its six blocks are at fixed heights, so every app that
 * reads it in the same day reads the same blocks and says the same rate, and
 * a day on, one of the six is another at most. Two requests of the archive,
 * or one with the app's `tipHeight`: about 110 kB on mainnet. With `cache`,
 * a `Map` of text does, what it read is kept under `network`'s name, for an
 * app that keeps one cache for more than one network: with `tipHeight`,
 * while the tip is in the same day of blocks, as reading again would read
 * the same; without, for `maxAgeMs`, an hour unless asked. Two reads at once
 * make one. Null where it can't be read, or nothing is staked: then the rate
 * is estimated as before (`nativeRateEstimate` of
 * `./sozu.js`). Its `rate` goes where that one did, as
 * `nativeRate`; `days` says over what.
 */
export declare function nativeRewards(options: {
  archive: Pick<Archive, "query">;
  provisioners: ReadonlyArray<{ amount?: unknown; eligibility?: unknown }>;
  tipHeight?: number | bigint | null;
  days?: number;
  network?: unknown;
  cache?: FactCache;
  maxAgeMs?: number;
  now?: number;
}): Promise<NativeRewards | null>;

/**
 * About what Sozu pays a year, as a fraction: with `growth`, how its stDUSK
 * grew, as a year; else native staking's rate as the wallets show it, to the
 * percent, less Sozu's share of rewards, as both wallets work it out. Null
 * without either.
 */
export declare function sozuRate(nativeRate: number | null | undefined, status: SozuStatusLike | null | undefined, growth?: SozuGrowth | null): number | null;

/** What an amount does in a year at the present rate, in lux; each is null where its figures weren't read. */
export type SozuYear = {
  /** `sozuRate`. */
  rate: number | null;
  /** The deposit fee, rounded up as the pool rounds it. */
  depositFee: bigint | null;
  /** What's staked once the fee is off. */
  worth: bigint | null;
  /** What that earns in a year at `rate`, after Sozu's share. */
  rewards: bigint | null;
  /** The rewards, less the deposit fee. */
  earned: bigint | null;
};

/** What `amount` (lux) earns in a year at the present rate, after Sozu's share and the deposit fee. `nativeRate`: `nativeRateEstimate`'s; `growth`: `sozuGrowth`'s, which goes first. */
export declare function sozuYear(input: { amount: bigint | number | string; nativeRate?: number | null; status?: SozuStatusLike | null; growth?: SozuGrowth | null }): SozuYear;

/**
 * One line of what the rate is made of. With `growth`, what stDUSK was worth
 * at each end and over how many days, after Sozu's share: "stDUSK went from
 * 1.2740 to 1.2953 DUSK over the last 30 days, after Sozu's share.", to four
 * decimals, or six where four would read the same. Else whether it compounds,
 * and over what. With `native` (`nativeRewards`), what a block paid stakers
 * over its period and what's staked now: "15.3 DUSK a block to stakers over
 * the last 30 days, 207.3M DUSK staked now: about 23% a year." With
 * `provisioners` and `tipHeight`, the node's own figures, what a block pays
 * stakers as estimated and what's staked; with `nativeRate` alone, the rate
 * across the network. Without Sozu's fee it stops before Sozu's share; null
 * without a rate.
 */
export declare function sozuRateLine(input: {
  growth?: SozuGrowth | null;
  native?: NativeRewards | null;
  nativeRate?: number | null;
  status?: SozuStatusLike | null;
  provisioners?: ReadonlyArray<{ amount?: unknown; eligibility?: unknown }> | null;
  tipHeight?: number | bigint | null;
  locale?: string;
}): string | null;
