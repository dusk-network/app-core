/**
 * Sozu's liquid staking: its pool's calls, the status the apps read of it
 * (`readSozuStatus`), a person's stake from their activity, and what an
 * amount earns in a year at the present rate. Every read and event goes
 * through `@dusk-network/contracts`' codecs: no data driver is fetched.
 *
 * @module
 */

import {
  HUB_NAME_ARGS as HUB_NAMES,
  decodeBool,
  decodeFeeRate,
  decodeHubContractId,
  decodeSozuDepositEvent,
  decodeSozuRewardEvent,
  decodeSozuUnstakeEvent,
  decodeStDuskTransferEvent,
  decodeU64 as decodeU64Le,
  encodeFeature,
  encodeFeeKind,
  encodeHubContract,
  encodeSozuAccount,
  encodeSozuAmount,
  encodeU64 as encodeU64Le,
} from "@dusk-network/contracts/codecs";
import { networks, type NetworkRef } from "@dusk-network/networks";
import { U64_MAX, amountLocale, fromHex, isContractId, isUint8Array, luxOf, parseContractId, positiveBigInt } from "@dusk-network/primitives";

import type { ActivityRow } from "./activity.ts";
import type { FactCache } from "./internal/cache.ts";
import { networkOf } from "./internal/network.ts";
import { batches, readInOrder } from "./internal/parallel.ts";
import { isObject, prop } from "./internal/util.ts";

export { SOZU_GAS } from "@dusk-network/primitives";

/** What the Sozu reads need of an archive: its GraphQL. */
export type ArchiveQuery = { query(text: string): Promise<unknown> };

/** The pool's rate: the DUSK staked through it over the stDUSK there is. */
export type SozuPool = { stake: bigint; supply: bigint };

type FeeRateInput = { numerator: bigint | number | string; denominator: bigint | number | string };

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
export type SozuRead = (contractId: string, fnName: string, args: Uint8Array) => Promise<Uint8Array> | Uint8Array;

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
  | { hub: string; fallbacks: { pool?: string | null | undefined; stDusk?: string | null | undefined; substrate?: string | null | undefined } }
  | { hub: string; pool?: string | null | undefined; stDusk?: string | null | undefined; substrate?: string | null | undefined };

/** The pool's functions a wallet calls. */
export const SOZU_FN: Readonly<{ STAKE: "sozu_stake"; UNSTAKE: "sozu_unstake" }> = Object.freeze({
  STAKE: "sozu_stake",
  UNSTAKE: "sozu_unstake",
});

const idOf = (id: unknown): string | null => (typeof id === "string" ? parseContractId(id.trim()) : null);

/**
 * Whether a call is a stake or an unstake with Sozu: `sozu_stake` or
 * `sozu_unstake` on the network's own pool, as its file has it, or on a pool
 * its hub named, in `pools`. The same functions on any other contract
 * aren't Sozu's, so it stays strict before the hub has answered. Throws a
 * TypeError for a network there's no file for.
 */
export function isSozuCall(
  net: NetworkRef,
  call: { contractId?: string | null | undefined; fnName?: string | null | undefined },
  { pools = [] }: { pools?: Iterable<string> | undefined } = {}
): boolean {
  const sozu = networkOf(net).sozu;
  const id = idOf(prop(call, "contractId"));
  const fn = prop(call, "fnName");

  if (!sozu || !id || (fn !== SOZU_FN.STAKE && fn !== SOZU_FN.UNSTAKE)) return false;

  const named: unknown[] = typeof pools === "string" ? [pools] : Array.from(pools ?? []);

  return id === sozu.fallbacks.pool || named.map(idOf).includes(id);
}

/** An amount as Sozu's pool takes it: a u64, in 8 bytes, little-endian. Throws a RangeError past a u64. */
export const encodeU64 = (value: bigint): Uint8Array => encodeU64Le(value);

/** The pool's rate from `exchange_rate`'s `{ numerator, denominator }`, as numbers, strings or bigints. */
export function parsePool(rate: unknown): SozuPool {
  return { stake: positiveBigInt(prop(rate, "numerator")), supply: positiveBigInt(prop(rate, "denominator")) };
}

/**
 * A ratio as Sozu's contracts give it: two little-endian u64s, numerator
 * first. The pool's `exchange_rate` (a `Rate`) and the substrate's
 * `stake_fee_rate` (a `FeeRate`) both answer so. Throws on any other length.
 */
export const parseFeeRate = (bytes: Uint8Array): SozuFeeRate => decodeFeeRate(bytes);

/** The fee Sozu takes from `amount` at `rate`, rounded up as its pool rounds it. */
export const sozuFee = (amount: bigint, { denominator, numerator }: SozuFeeRate): bigint =>
  denominator > 0n && amount > 0n ? (amount * numerator + denominator - 1n) / denominator : 0n;

/** A fee rate as a percentage: "0.25%", "15%". */
export const feePercent = ({ denominator, numerator }: SozuFeeRate, locale?: string): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 2, style: "percent" }).format(denominator > 0n ? Number(numerator) / Number(denominator) : 0);

/**
 * About how much stDUSK `amount` gets now before any fee, rounded down: 1:1
 * while the pool is empty, as its contract mints then; null without a rate.
 */
export function stDuskFor(amount: bigint, pool: SozuPool | null): bigint | null {
  if (!pool) return null;

  return pool.stake > 0n && pool.supply > 0n ? (amount * pool.supply) / pool.stake : amount;
}

/**
 * A stake of `amount` as the pool takes it: the deposit fee, rounded up; what
 * is left, which the stDUSK is worth now; and the stDUSK, rounded down. It
 * goes ahead (`ok`) only when that is at least 1 lux of stDUSK: anything
 * less, the pool refuses, and the call is charged its whole gas limit.
 */
export function sozuStake(amount: bigint, pool: SozuPool | null, depositFee: SozuFeeRate | null = null): { fee: bigint; ok: boolean; stDusk: bigint | null; worth: bigint } {
  const fee = depositFee ? sozuFee(amount, depositFee) : 0n;
  const worth = amount > fee ? amount - fee : 0n;
  const stDusk = worth > 0n ? stDuskFor(worth, pool) : 0n;

  return { fee, ok: amount > fee && stDusk !== null && stDusk >= 1n, stDusk, worth };
}

/** Whether an unstake goes ahead: more than 0, and no more than `pool.balance_of` the account. It pays out in the same transaction, with no fee. */
export const sozuUnstakeAllowed = (amount: bigint, balance: bigint): boolean => amount > 0n && amount <= balance;

/**
 * The least stake that gets any stDUSK at the rate now, after the deposit
 * fee where it's known: 1 without a rate. Null when no stake can: a fee of
 * 100% or more, or a least past the largest amount there is (a u64).
 */
export function leastSozuStake(pool: SozuPool | null, depositFee: SozuFeeRate | null = null): bigint | null {
  const least = pool && pool.stake > 0n && pool.supply > 0n ? (pool.stake + pool.supply - 1n) / pool.supply : 1n;

  if (!depositFee || depositFee.denominator <= 0n || depositFee.numerator <= 0n) return least;

  const { denominator: d, numerator: n } = depositFee;

  if (n >= d) return null;

  // What's left after the fee, amount − ⌈amount·n/d⌉, is ⌊amount·(d − n)/d⌋:
  // it reaches `least` from ⌈least·d/(d − n)⌉ on, worked out at once.
  const amount = (least * d + (d - n) - 1n) / (d - n);

  return amount <= U64_MAX ? amount : null;
}

const LUX_PER_DUSK = 1_000_000_000n;

/** What one stDUSK is worth now, in lux; null without a rate. */
export const duskPerStDusk = (pool: SozuPool | null): bigint | null => (pool && pool.stake > 0n && pool.supply > 0n ? (LUX_PER_DUSK * pool.stake) / pool.supply : null);

/** An amount the pool's reads give, as lux: 0 for anything that isn't one. */
export const readLux: (value: unknown) => bigint = positiveBigInt;

/** `hub.contract(name)`'s argument for each name the hub keeps, in hex: the name as an rkyv 0.7 string. */
export const HUB_NAME_ARGS: Readonly<{ pool: string; relayer: string; "staked-dusk": string; substrate: string; vault: string }> = HUB_NAMES;

/** `hub.contract`'s reply, an `Option<ContractId>`: the ID in hex, or null when the hub names none. */
export const decodeContractId = (bytes: Uint8Array): string | null => decodeHubContractId(bytes);

/** A u64 reply, little-endian: a balance. */
export const decodeU64 = (bytes: Uint8Array): bigint => decodeU64Le(bytes);

/** Whether a switch is on: exactly one byte, 0 or 1. Anything else throws, so it reads as unknown. */
export const decodeSwitch = (bytes: Uint8Array): boolean => decodeBool(bytes);

/**
 * A stake or an unstake as a transaction carries it, sent from a public
 * account: a stake sends the amount along as its deposit, an unstake
 * nothing; the argument is the amount as a u64.
 */
export function sozuCall(poolId: string, fnName: "sozu_stake" | "sozu_unstake", amount: bigint): { contractId: string; deposit: bigint; fnArgs: Uint8Array; fnName: string } {
  const contractId = String(poolId).toLowerCase().replace(/^0x/, "");

  if (!isContractId(contractId)) throw new TypeError("Not a contract ID");

  if (fnName !== SOZU_FN.STAKE && fnName !== SOZU_FN.UNSTAKE) throw new TypeError("Not one of Sozu's pool functions");

  if (amount <= 0n) throw new RangeError("The amount must be more than 0");

  return { contractId, deposit: fnName === SOZU_FN.STAKE ? amount : 0n, fnArgs: encodeSozuAmount(amount), fnName };
}

/** The names a status read asks the hub, and the key each is kept under. */
const NAMES = Object.freeze([
  ["pool", "pool"],
  ["stDusk", "staked-dusk"],
  ["substrate", "substrate"],
] as const);

/** What each hub named last, and whether the hub named it: where the next read takes the figures from. */
const namedLast = new Map<string, SozuNamed>();

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A read through the app's `read`, started now: one that throws at once is a read that failed. */
const start = (read: SozuRead, id: string, fnName: string, args: Uint8Array): Promise<Uint8Array> => new Promise((resolve) => resolve(read(id, fnName, args)));

type Figures = Pick<SozuStatus, "error" | "fees" | "flags" | "pool" | "position">;

const settledValue = <T>(result: PromiseSettledResult<T> | undefined): T | null => (result?.status === "fulfilled" ? result.value : null);

/**
 * The figures, from the contracts `ids` names, all started at once so they
 * go in the query of the moment. Each is null when it couldn't be read, as
 * one from a contract that isn't known is.
 */
async function readFigures(read: SozuRead, ids: SozuContractIds, account: Uint8Array | null): Promise<Figures> {
  const at = <T>(id: string | null, fnName: string, args: Uint8Array, decode: (bytes: Uint8Array) => T): Promise<T> =>
    id ? start(read, id, fnName, args).then(decode) : Promise.reject(new Error("Sozu's contracts aren't known"));
  const { pool, stDusk, substrate } = ids;
  const unread = Promise.resolve(null);
  const [rate, balance, staked, deposit, reward, maintenance, sync] = await Promise.allSettled([
    at(pool, "exchange_rate", new Uint8Array(0), parseFeeRate),
    account ? at(pool, "balance_of", account, decodeU64) : unread,
    account ? at(stDusk, "balance_of", account, decodeU64) : unread,
    at(substrate, "stake_fee_rate", encodeFeeKind("deposit"), parseFeeRate),
    at(substrate, "stake_fee_rate", encodeFeeKind("reward"), parseFeeRate),
    at(substrate, "is_feature_enabled", encodeFeature("maintenance"), decodeSwitch),
    at(substrate, "is_feature_enabled", encodeFeature("synchronization"), decodeSwitch),
  ]);
  const failed = [rate, balance, staked, deposit, reward, maintenance, sync].find((r) => r.status === "rejected");
  const depositFee = settledValue(deposit);
  const rewardFee = settledValue(reward);
  const exchange = settledValue(rate);
  const ownBalance = settledValue(balance);
  const ownStDusk = settledValue(staked);

  return {
    error: failed?.status === "rejected" ? reasonOf(failed.reason) : "",
    fees: depositFee && rewardFee ? { deposit: depositFee, reward: rewardFee } : null,
    flags: { maintenance: settledValue(maintenance), synchronization: settledValue(sync) },
    pool: exchange ? parsePool(exchange) : null,
    // No balances without an account; with one, each is null when it
    // couldn't be read, the stDUSK token's too while no one names it.
    position: account ? { balance: typeof ownBalance === "bigint" ? ownBalance : null, stDusk: typeof ownStDusk === "bigint" ? ownStDusk : null } : null,
  };
}

/** `balance_of`'s argument: the bytes as given, or a Moonlight account, encoded once for both balances. */
function accountArg(account: Uint8Array | string | null): Uint8Array | null {
  if (account === null || isUint8Array(account)) return account;

  return encodeSozuAccount(account);
}

/**
 * Reads what an account has with Sozu, in one query a refresh: the contracts
 * the hub names now, the pool's rate, the account's balances, Sozu's fees
 * and its two switches. Every read starts before this returns to the
 * caller's task, the hub's three names first, so a batcher sends them as one
 * query.
 *
 * The hub's guardian can name other contracts at any time, so each read asks
 * it again, in the same query as the figures. Those are read from the
 * contracts it named last (at first, the fallbacks), and again from new ones
 * only when it names others. A name it has no contract for, or can't answer
 * now, keeps the one it named last.
 *
 * `account` is the Moonlight account, which Sozu's codec writes once for
 * both balances, or `balance_of`'s argument as bytes; null reads no
 * balances. `named` keeps what each hub named last (one map for the app, by
 * default).
 */
export async function readSozuStatus({
  read,
  contracts,
  account = null,
  named = namedLast,
}: {
  read: SozuRead;
  contracts: SozuStart;
  account?: Uint8Array | string | null | undefined;
  named?: Map<string, SozuNamed> | undefined;
}): Promise<SozuStatus> {
  const hub = parseContractId(prop(contracts, "hub"));

  if (!hub) throw new TypeError("Sozu's hub isn't a contract ID");

  const balanceArg = accountArg(account);
  const fallbacks = prop(contracts, "fallbacks");
  const known = isObject(fallbacks) ? fallbacks : contracts;
  const fallback: SozuContractIds = {
    pool: parseContractId(prop(known, "pool")),
    stDusk: parseContractId(prop(known, "stDusk")),
    substrate: parseContractId(prop(known, "substrate")),
  };
  const held = named.get(hub);
  let ids = held?.ids ?? fallback;
  // One task: the hub's names, then the figures from what it named last.
  const asked = Promise.allSettled(NAMES.map(([, name]) => start(read, hub, "contract", encodeHubContract(name)).then(decodeContractId)));
  let figures = readFigures(read, ids, balanceArg);
  const answers = await asked;
  const now: SozuContractIds = { ...ids };
  const fromHub = { ...(held?.fromHub ?? { pool: false, stDusk: false, substrate: false }) };

  NAMES.forEach(([key], i) => {
    const answer = answers[i];

    if (answer?.status !== "fulfilled") return;

    if (answer.value) now[key] = answer.value;

    fromHub[key] = Boolean(answer.value);
  });
  named.set(hub, { fromHub, ids: now });

  // Read again only from others the hub names now.
  if (NAMES.some(([key]) => now[key] !== ids[key])) {
    ids = now;
    figures = readFigures(read, ids, balanceArg);
  }

  const result = await figures;
  const hubFailed = answers.find((a) => a.status === "rejected");

  return {
    contracts: { hub, ...ids },
    error: result.error || (hubFailed?.status === "rejected" ? reasonOf(hubFailed.reason) : ""),
    fees: result.fees,
    flags: result.flags,
    pool: result.pool,
    position: result.position,
    source: NAMES.every(([key]) => fromHub[key]) ? "hub" : "fallback",
  };
}

/**
 * DUSK minted per block, in lux, as Rusk 1.7.1 mints it: each period's last
 * height and what its blocks mint, from the block after the previous one's.
 * Nine periods of 12,614,400 blocks, each about half the one before, then
 * one last mint: 500,000,000 DUSK in all.
 */
const EMISSION: ReadonlyArray<readonly [number, bigint]> = [
  [0, 0n],
  [12_614_400, 19_857_400_000n],
  [25_228_800, 9_928_700_000n],
  [37_843_200, 4_964_350_000n],
  [50_457_600, 2_482_180_000n],
  [63_072_000, 1_241_090_000n],
  [75_686_400, 620_540_000n],
  [88_300_800, 310_270_000n],
  [100_915_200, 155_140_000n],
  [113_529_596, 77_570_000n],
  [113_529_597, 54_280_000n],
];

/**
 * The share of each block's reward that reaches provisioners. 10% goes to
 * Dusk's development fund, 70% to the block's generator, and up to 10% each
 * to the generator's extra and to the voters, by the credits the block
 * carries; credit shares that aren't used are never minted. So it lies
 * between 0.767 (quorum only) and 0.90 (all 128 credits). 0.78 is what
 * mainnet blocks and Sozu's harvests paid in October 2026; measure it again
 * now and then.
 */
const PROVISIONER_SHARE = 0.78;

/** Seconds per block: the target, and mainnet's average over October 2026. */
const BLOCK_TIME_SECONDS = 10;

const SECONDS_PER_YEAR = 365.25 * 24 * 60 * 60;

function heightOf(value: unknown): number | null {
  const height = typeof value === "bigint" ? Number(value) : value;

  return typeof height === "number" && Number.isSafeInteger(height) && height >= 0 ? height : null;
}

function provisionerLux(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  // Amounts above 2^53 lux reach here a few lux off, from JSON.parse.
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return BigInt(value.trim());

  return 0n;
}

/** What a block at `height` mints, in lux, without its fees. */
const emissionAt = (height: number): bigint => EMISSION.find(([last]) => height <= last)?.[1] ?? 0n;

type Provisioner = { amount?: unknown; eligibility?: unknown };

/**
 * The stake consensus counts at `tip`, in lux: `amount` (not `locked`) of
 * the provisioners eligible at the tip with at least 1,000 DUSK.
 */
function eligibleStake(provisioners: ReadonlyArray<Provisioner>, tip: number): bigint {
  let sum = 0n;

  for (const provisioner of provisioners) {
    const amount = provisionerLux(prop(provisioner, "amount"));
    const eligibility = heightOf(prop(provisioner, "eligibility"));

    if (eligibility !== null && eligibility <= tip && amount >= MINIMUM_STAKE_LUX) sum += amount;
  }

  return sum;
}

/**
 * About what native staking pays a year across the network, as a fraction
 * (0.235 is 23.5%): E × s × Y ÷ S, what a block at the tip mints, the
 * provisioners' share, the blocks in a year of 365.25 days, and the eligible
 * stake. A simple rate, as rewards don't compound unless they're claimed and
 * staked again. `provisioners` is the node's /on/node/provisioners reply.
 * Null when nothing is staked.
 */
export function nativeRateEstimate({
  provisioners,
  tipHeight,
  blockTimeSeconds = BLOCK_TIME_SECONDS,
}: {
  provisioners: ReadonlyArray<{ amount?: number | string | bigint | undefined; eligibility?: number | bigint | undefined }>;
  tipHeight: number | bigint;
  /** 10 by default. */
  blockTimeSeconds?: number | undefined;
}): number | null {
  if (!(typeof blockTimeSeconds === "number" && blockTimeSeconds > 0)) throw new RangeError("A block time is a number of seconds, more than 0");

  const tip = heightOf(tipHeight);

  if (!Array.isArray(provisioners) || tip === null) throw new TypeError("Give the node's provisioners and a block height");

  const stake = eligibleStake(provisioners, tip);

  if (stake === 0n) return null;

  return (Number(emissionAt(tip)) * PROVISIONER_SHARE * (SECONDS_PER_YEAR / blockTimeSeconds)) / Number(stake);
}

function feeFraction(fee: unknown): number | null {
  if (typeof fee === "number") return Number.isFinite(fee) ? fee : null;

  if (isObject(fee)) {
    const d = Number(prop(fee, "denominator"));
    const n = Number(prop(fee, "numerator"));

    if (!Number.isFinite(n) || !Number.isFinite(d)) return null;

    // As Sozu's pool counts a fee rate without a denominator: no fee.
    return d > 0 ? n / d : 0;
  }

  return null;
}

/**
 * About what Sozu pays a year: native × (1 − Sozu's reward fee), the fee as
 * `readSozuStatus` gives it or as a fraction. Sozu restakes every hour, so
 * its stDUSK compounds a little over this. Null without either.
 */
export function sozuRateEstimate(native: number | null, rewardFee: FeeRateInput | number | null): number | null {
  const fee = feeFraction(rewardFee);

  if (typeof native !== "number" || !Number.isFinite(native) || fee === null) return null;

  return native * (1 - Math.min(Math.max(fee, 0), 1));
}

/** A rate's digits a bigint sum takes: a billionth. */
const RATE_SCALE = 1_000_000_000;
/** The stake consensus counts from, as `nativeRateEstimate` counts it: 1,000 DUSK. */
const MINIMUM_STAKE_LUX = 1_000_000_000_000n;
/** Blocks in a year of 365.25 days at one block every 10 seconds, as `nativeRateEstimate` counts them. */
const BLOCKS_PER_YEAR = SECONDS_PER_YEAR / BLOCK_TIME_SECONDS;
/** Stakes read in one request. */
const FACTS_BATCH = 25;

/** How long `sozuGrowth` keeps what it read in `cache`: an hour, in milliseconds, as Sozu restakes every hour. */
export const GROWTH_MAX_AGE_MS = 3_600_000;
/** The period `sozuGrowth` measures, unless asked another, in days. */
const GROWTH_DAYS = 30;
/** Blocks a day, at one block every 10 seconds. */
const BLOCKS_PER_DAY = 8_640;
/** The most blocks the archive lists a contract's transactions of in one field. */
const TXS_BLOCKS = 200;
/** Windows read at each end: 600 blocks, where Sozu restakes every 360. */
const TXS_WINDOWS = 3;
const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;
/** How far the latest restake's stDUSK may be from the pool's rate now, as a share: further, and it isn't the pool's. */
const RATE_TOLERANCE = 0.005;
/** How near a moment the block found for it is: ten minutes, where Sozu restakes every hour. */
const NEAR_MS = 10 * 60_000;
/** How far the archive's tip is past a moment before what was read of it is kept: ten minutes, past the blocks at a tip that may still change. */
const KEEP_AFTER_MS = 10 * 60_000;
/** The most blocks whose time is read to find one near a moment. */
const PROBES = 16;
/** A block every 10 seconds, for a first guess of a height from a time. */
const BLOCK_MS = 10_000;
/** Windows read for a moment's restake, by how far each ends from its block: 800 blocks up to it, where Sozu restakes every 360, and 200 after, as that block may be a little early. */
const POINT_WINDOW_ENDS = [TXS_BLOCKS, 0, -TXS_BLOCKS, -2 * TXS_BLOCKS, -3 * TXS_BLOCKS];
/** Digits a growth's ratio is worked out to. */
const GROWTH_SCALE = 1_000_000_000_000n;
/** The stake contract, whose event in each block says what that block paid. */
const STAKE_CONTRACT: string = networks.mainnet.contracts.stake;
/** Blocks read across the period, at fixed heights, one in each sixth of it. */
const NATIVE_SAMPLES = 6;
/** How far past the middle of its sixth a block read is: off the round heights epochs start at, where testnet's blocks pay further from the rest. */
const NATIVE_OFFSET = 997;
/** Blocks native staking's period keeps clear of the tip, an hour's: it ends on a final block the archive has. */
const NATIVE_MARGIN = 360;
/** A reward in the stake contract's event, as rkyv writes it: a key's 193 bytes, to 8, its u64 value and its reason. */
const REWARD_BYTES = 216;
const REWARD_VALUE_AT = 200;
const REWARD_REASON_AT = 208;
/** A reward's reasons: a generator's fixed share and its extra, a voter's, and another, which is Dusk's own: not a staker's. */
const REWARD_OTHER = 3;

function rateOf(rate: unknown): SozuFeeRate | null {
  const n = luxOf(prop(rate, "numerator"));
  const d = luxOf(prop(rate, "denominator"));

  return n !== null && d !== null ? { denominator: d, numerator: n } : null;
}

/**
 * What the apps read of Sozu: `readSozuStatus`'s answer, or the same figures
 * with the extension's names (`pool.totalStakeLux`, `pool.tokenTotalSupply`,
 * `position.poolBalanceLux`, `position.stDuskBalanceLux`), amounts as bigints
 * or text. Each may be missing or null, where it wasn't read.
 */
export type SozuStatusLike = {
  pool?: { stake?: bigint | string | undefined; supply?: bigint | string | undefined; totalStakeLux?: bigint | string | undefined; tokenTotalSupply?: bigint | string | undefined } | null | undefined;
  position?: { balance?: bigint | string | null | undefined; stDusk?: bigint | string | null | undefined; poolBalanceLux?: bigint | string | null | undefined; stDuskBalanceLux?: bigint | string | null | undefined } | null | undefined;
  fees?: { deposit?: FeeRateInput | null | undefined; reward?: FeeRateInput | null | undefined } | null | undefined;
};

/**
 * What a status says, whichever way an app keeps it: as `readSozuStatus`
 * gives it, or with its amounts as text under the names the extension's
 * engine gives them. Each figure is null where it wasn't read.
 */
function readStatus(status: SozuStatusLike | null | undefined): { balance: bigint | null; depositFee: SozuFeeRate | null; pool: SozuPool | null; rewardFee: SozuFeeRate | null; stDusk: bigint | null } {
  const pool = status?.pool;
  const position = status?.position;
  const stake = luxOf(pool?.stake ?? pool?.totalStakeLux);
  const supply = luxOf(pool?.supply ?? pool?.tokenTotalSupply);

  return {
    balance: luxOf(position?.balance ?? position?.poolBalanceLux),
    depositFee: rateOf(status?.fees?.deposit),
    pool: stake !== null && supply !== null ? { stake, supply } : null,
    rewardFee: rateOf(status?.fees?.reward),
    stDusk: luxOf(position?.stDusk ?? position?.stDuskBalanceLux),
  };
}

const went = (row: ActivityRow): boolean => row.status === "executed" && (row.sozu === "stake" || row.sozu === "unstake");

/** An event's data as bytes, from its hex: null for anything else. */
const dataOf = (data: unknown): Uint8Array | null => (typeof data === "string" && /^(?:[0-9a-f]{2})+$/i.test(data) ? fromHex(data) : null);

/** A decoder's reading, or null where it refuses the bytes. */
function decoded<T>(data: unknown, decode: (bytes: Uint8Array) => T): T | null {
  const bytes = dataOf(data);

  if (!bytes) return null;

  try {
    return decode(bytes);
  } catch {
    return null;
  }
}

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
  pool: SozuPool;
};

/** The zero contract the token burns to. */
const ZERO_CONTRACT = "00".repeat(32);

/**
 * The stDUSK an unstake burned, as the token says it in the same
 * transaction: its transfer from the account to the zero contract.
 */
function burnedBy(events: readonly unknown[], account: string): bigint | null {
  for (const event of events) {
    const transfer = prop(event, "topic") === "transfer" ? decoded(prop(event, "data"), decodeStDuskTransferEvent) : null;

    if (transfer && "Account" in transfer.from && transfer.from.Account === account && "Contract" in transfer.to && transfer.to.Contract === ZERO_CONTRACT) return transfer.value;
  }

  return null;
}

const lower = (value: unknown): string => String(value ?? "").toLowerCase();

/**
 * What a stake or an unstake did, from its transaction's entry in the
 * archive: the pool's own event, as it says it, of the row's amount, and the
 * stDUSK an unstake burned, as the token says it: where an unstake takes all
 * there is, the pool burns all the account's stDUSK, a lux over what its rate
 * can come to.
 */
function factOf(raw: unknown, row: ActivityRow): SozuFact | null {
  const pool = lower(row.contractId);
  const topic = row.sozu === "stake" ? "deposit" : "unstake";
  const listed = prop(raw, "events");
  const events = (Array.isArray(listed) ? listed : []).filter((event: unknown) => Boolean(event) && prop(event, "reverted") !== true);

  for (const event of events) {
    if (prop(event, "topic") !== topic || lower(prop(event, "target")) !== pool) continue;

    if (row.sozu === "stake") {
      const read = decoded(prop(event, "data"), decodeSozuDepositEvent);

      if (!read || read.amount !== row.value || read.fee > read.amount) continue;

      const rate = { stake: read.stake, supply: read.supply };
      const stDusk = stDuskFor(read.amount - read.fee, rate);

      if (stDusk !== null) return { amount: read.amount, fee: read.fee, kind: "stake", pool: rate, stDusk };
    } else {
      const read = decoded(prop(event, "data"), decodeSozuUnstakeEvent);

      if (!read || read.amount !== row.value || read.stake <= 0n) continue;

      const stDusk = burnedBy(events, read.account);

      if (stDusk !== null) return { amount: read.amount, fee: 0n, kind: "unstake", pool: { stake: read.stake, supply: read.supply }, stDusk };
    }
  }

  return null;
}

const bigintOf = (value: unknown): bigint => {
  if (typeof value === "bigint" || typeof value === "number" || typeof value === "string" || typeof value === "boolean") return BigInt(value);

  throw new TypeError("Not a whole number");
};

function factKept(text: string | null | undefined): SozuFact | null {
  try {
    const kept: unknown = JSON.parse(String(text));
    const kind = prop(kept, "kind");

    if (kind !== "stake" && kind !== "unstake") return null;

    const pool = prop(kept, "pool");

    return {
      amount: bigintOf(prop(kept, "amount")),
      fee: bigintOf(prop(kept, "fee")),
      kind,
      pool: { stake: bigintOf(prop(pool, "stake")), supply: bigintOf(prop(pool, "supply")) },
      stDusk: bigintOf(prop(kept, "stDusk")),
    };
  } catch {
    return null;
  }
}

// What a cache keeps a fact under. 0.7.1 read some unstakes a lux short and
// kept them under "sozu:": a new key reads them again.
const CACHE_KEY = "sozu2:";

/**
 * What one stDUSK was worth when a stake or an unstake went through, in lux
 * of DUSK, rounded down: the DUSK staked over the stDUSK there was, as the
 * pool's event gave them (`pool` of a `SozuFact`). The rate a stake's or an
 * unstake's details and the export say: "1 stDUSK = 1.840349526 DUSK". Null
 * for a pool of no stDUSK.
 */
export function stDuskWorth(pool: SozuPool | null | undefined): bigint | null {
  const stake = pool?.stake;
  const supply = pool?.supply;

  return typeof stake === "bigint" && typeof supply === "bigint" && supply > 0n ? (LUX_PER_DUSK * stake) / supply : null;
}

/** A list field of an archive's answer, or none. */
const listAt = (data: unknown, ...path: string[]): unknown[] => {
  const field = path.reduce<unknown>((at, key) => prop(at, key), data);

  return Array.isArray(field) ? field : [];
};

/**
 * What each stake and unstake that went through did, by its row's hash, from
 * the pool's event in its transaction, and the stDUSK an unstake burned from
 * the token's own transfer in it: a request for each 25, of the account's
 * own history at their heights. No data driver is needed. With `cache`, a `Map`
 * of text does, each is read once. A transaction the archive doesn't list yet
 * isn't in the map: read it again later.
 */
export async function sozuFacts({ account, archive, cache, rows }: { archive: ArchiveQuery; account: string; rows: Iterable<ActivityRow>; cache?: FactCache | undefined }): Promise<Map<string, SozuFact>> {
  const facts = new Map<string, SozuFact>();
  const asked: ActivityRow[] = [];

  for (const row of rows ?? []) {
    if (!went(row) || row.source !== "public" || row.blockHeight === null || facts.has(row.hash) || !isContractId(String(row.contractId ?? ""))) continue;

    const kept = factKept(cache?.get(`${CACHE_KEY}${row.hash}`));

    if (kept) facts.set(row.hash, kept);
    else asked.push(row);
  }

  await readInOrder(
    batches(asked, FACTS_BATCH),
    async (batch) => {
      const heights = [...new Set(batch.map((row) => row.blockHeight))];
      const data = await archive.query(
        `query { ${heights.map((height, i) => `h${i}: moonlightHistory(sender: ${JSON.stringify(account)}, fromBlock: ${height}, toBlock: ${height}) { json }`).join(" ")} }`
      );

      return heights.flatMap((_, i) => listAt(data, `h${i}`, "json"));
    },
    (found, batch) => {
      for (const row of batch) {
        const fact = factOf(
          found.find((raw) => lower(prop(raw, "origin")) === row.hash),
          row
        );

        if (!fact) continue;

        facts.set(row.hash, fact);
        cache?.set(`${CACHE_KEY}${row.hash}`, keptText(fact));
      }
    }
  );

  return facts;
}

type Restake = { id: string; height: number; at: number };

/**
 * A restake of the pool's, from a transaction the archive lists calling it:
 * a `recycle` that went through. Null for any other.
 */
function restakeOf(listed: unknown, pool: string): Restake | null {
  let tx: unknown = null;

  try {
    tx = JSON.parse(String(prop(prop(listed, "tx"), "json") ?? "null"));
  } catch {
    tx = null;
  }

  const height = Number(prop(listed, "blockHeight"));
  const at = Number(prop(listed, "blockTimestamp")) * 1000;
  const id = lower(prop(listed, "id"));
  const call = prop(tx, "call");

  if (prop(listed, "err") || prop(call, "fn_name") !== "recycle" || lower(prop(call, "contract")) !== pool || !isContractId(id)) return null;

  return Number.isSafeInteger(height) && Number.isFinite(at) && at > 0 ? { at, height, id } : null;
}

/** What one stDUSK was worth once a restake of the pool's went through: the pool's stake over its stDUSK, both in lux, at its block. */
export type SozuPoint = { height: number; at: number; stake: bigint; supply: bigint };

/**
 * What one stDUSK was worth once a restake went through: the pool's stake
 * and its stDUSK, as its reward event says them in that block's events.
 */
function pointOf(list: unknown, restake: Restake, pool: string): SozuPoint | null {
  const event = (Array.isArray(list) ? list : []).find(
    (each: unknown) =>
      Boolean(each) &&
      prop(each, "reverted") !== true &&
      prop(each, "topic") === "reward" &&
      lower(prop(each, "origin")) === restake.id &&
      lower(prop(each, "source") ?? prop(each, "target")) === pool
  );
  const rate = decoded(prop(event, "data"), decodeSozuRewardEvent);

  return rate && rate.stake > 0n && rate.supply > 0n ? { at: restake.at, height: restake.height, stake: rate.stake, supply: rate.supply } : null;
}

/**
 * How much more a's stDUSK is worth than b's, as a share: null where either
 * has nothing to divide by.
 */
const grownBy = (a: SozuPool, b: SozuPool): number | null =>
  a.supply > 0n && b.stake > 0n ? Number((a.stake * b.supply * GROWTH_SCALE) / (a.supply * b.stake) - GROWTH_SCALE) / Number(GROWTH_SCALE) : null;

/** Cached facts, growth and points, as text: its bigints in digits. */
const keptText = (read: unknown): string => JSON.stringify(read, (_, value: unknown) => (typeof value === "bigint" ? `${value}` : value));

const pointOfRecord = (point: unknown): SozuPoint => ({
  at: Number(prop(point, "at")),
  height: Number(prop(point, "height")),
  stake: bigintOf(prop(point, "stake")),
  supply: bigintOf(prop(point, "supply")),
});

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

function growthRead(text: string | null | undefined): { readAt: number; growth: SozuGrowth } | null {
  try {
    const kept: unknown = JSON.parse(String(text));
    const growth = prop(kept, "growth");

    if (!isObject(growth)) return null;

    return {
      growth: { days: Number(prop(growth, "days")), from: pointOfRecord(prop(growth, "from")), rate: Number(prop(growth, "rate")), to: pointOfRecord(prop(growth, "to")) },
      readAt: Number(prop(kept, "readAt")),
    };
  } catch {
    return null;
  }
}

const growthsUnderWay = new WeakMap<object, Map<string, Promise<SozuGrowth | null>>>();

type NativeMeasure = Pick<NativeRewards, "days" | "from" | "to" | "perBlock" | "blocks">;

const nativeUnderWay = new WeakMap<object, Map<string, Promise<NativeMeasure | null>>>();

/**
 * How Sozu's stDUSK grew over `days` (30 by default), from the pool's reward
 * events. With a status, its rate now must agree with the latest restake's
 * within 0.5%. Concurrent reads through one `cache` are shared, and kept for
 * `maxAgeMs` (an hour by default). Missing, inconsistent or unreadable data
 * gives null.
 */
export async function sozuGrowth({
  archive,
  cache,
  days = GROWTH_DAYS,
  maxAgeMs = GROWTH_MAX_AGE_MS,
  now = Date.now(),
  pool,
  status,
  tipHeight,
}: {
  archive: ArchiveQuery;
  pool?: string | null | undefined;
  status?: (SozuStatusLike & { contracts?: { pool?: string | null | undefined } | null | undefined }) | null | undefined;
  days?: number | undefined;
  tipHeight?: number | bigint | null | undefined;
  cache?: FactCache | undefined;
  maxAgeMs?: number | undefined;
  now?: number | undefined;
}): Promise<SozuGrowth | null> {
  const id = lower(pool ?? status?.contracts?.pool ?? "");

  if (!isContractId(id)) return null;
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("A period is a whole number of days");

  const key = `sozu-growth:${id}:${days}`;
  const figures = readStatus(status).pool;
  // The growth as this caller has it: none where its status's rate now isn't
  // the latest restake's, as then what was read isn't the pool's figures.
  const ofCaller = (growth: SozuGrowth | null): SozuGrowth | null => {
    const apart = growth && figures ? grownBy(growth.to, figures) : 0;

    return growth && apart !== null && Math.abs(apart) <= RATE_TOLERANCE ? growth : null;
  };
  const kept = growthRead(cache?.get(key));

  if (kept && now - kept.readAt >= 0 && now - kept.readAt < maxAgeMs) return ofCaller(kept.growth);

  const under = cache ? growthsUnderWay.get(cache)?.get(key) : undefined;

  if (under) return ofCaller(await under);

  const answer = readGrowth(archive, id, days, tipHeight);
  const reads = cache ? (growthsUnderWay.get(cache) ?? new Map<string, Promise<SozuGrowth | null>>()) : null;

  if (cache && reads) {
    growthsUnderWay.set(cache, reads);
    reads.set(key, answer);
  }

  try {
    const growth = await answer;
    // Kept where this caller's status agrees with it, or it has none to say.
    const accepted = ofCaller(growth);

    if (accepted) cache?.set(key, keptText({ growth, readAt: now }));

    return accepted;
  } finally {
    reads?.delete(key);
  }
}

/** The archive's tip, as the app gives it or as the archive says. */
async function tipOf(archive: ArchiveQuery, tipHeight: number | bigint | null | undefined): Promise<number> {
  if (tipHeight !== undefined && tipHeight !== null) return Number(tipHeight);

  const read = await archive.query("query { tip: block(height: -1) { header { height } } }");

  return Number(prop(prop(prop(read, "tip"), "header"), "height"));
}

/**
 * How the pool's stDUSK grew over `days`, as the chain says: null where it
 * can't be read. Nothing here knows what any caller's status says.
 */
async function readGrowth(archive: ArchiveQuery, id: string, days: number, tipHeight: number | bigint | null | undefined): Promise<SozuGrowth | null> {
  try {
    const tip = await tipOf(archive, tipHeight);
    const then = tip - days * BLOCKS_PER_DAY;

    if (!Number.isSafeInteger(tip) || then < TXS_BLOCKS * TXS_WINDOWS) return null;

    // The latest restake, and the one nearest the period's start.
    const latest = Array.from({ length: TXS_WINDOWS }, (_, i): [string, number, number] => [`n${i}`, tip - TXS_BLOCKS * (i + 1) + 1, tip - TXS_BLOCKS * i]);
    const first = Array.from({ length: TXS_WINDOWS }, (_, i): [string, number, number] => [
      `t${i}`,
      then - (TXS_BLOCKS * TXS_WINDOWS) / 2 + TXS_BLOCKS * i,
      then - (TXS_BLOCKS * TXS_WINDOWS) / 2 + TXS_BLOCKS * (i + 1) - 1,
    ]);
    const listed = await archive.query(
      `query { ${[...latest, ...first].map(([alias, from, to]) => `${alias}: blockTxs(range: [${from}, ${to}], contract: ${JSON.stringify(id)}) { id blockHeight blockTimestamp err tx { json } }`).join(" ")} }`
    );
    const restakesIn = (windows: [string, number, number][]): Restake[] =>
      windows.flatMap(([alias]) => listAt(listed, alias)).flatMap((each) => restakeOf(each, id) ?? []);
    const end = restakesIn(latest).sort((a, b) => b.height - a.height)[0];
    const begin = restakesIn(first).sort((a, b) => Math.abs(a.height - then) - Math.abs(b.height - then))[0];

    if (!end || !begin || begin.height >= end.height) return null;

    const blocks = await archive.query(`query { a: contractEvents(height: ${begin.height}) { json } b: contractEvents(height: ${end.height}) { json } }`);
    const from = pointOf(prop(prop(blocks, "a"), "json"), begin, id);
    const to = pointOf(prop(prop(blocks, "b"), "json"), end, id);
    const span = from && to ? to.at - from.at : 0;

    if (!from || !to || span <= 0) return null;

    const grown = grownBy(to, from);

    return grown === null ? null : { days: Math.round(span / DAY_MS), from, rate: (grown * YEAR_MS) / span, to };
  } catch {
    // What can't be read says nothing: the rate as it's worked out stands.
    return null;
  }
}

type Block = { height: number; at: number };

/** A block's height and time, in milliseconds, as the archive gives it: null for none. */
function headerOf(block: unknown): Block | null {
  const header = prop(block, "header");
  const height = Number(prop(header, "height"));
  const at = Number(prop(header, "timestamp")) * 1000;

  return Number.isSafeInteger(height) && height >= 0 && Number.isFinite(at) && at > 0 ? { at, height } : null;
}

/**
 * The height of a block within NEAR_MS of a moment, found by blocks' times:
 * between the nearest known on either side of it (`anchors`, and the tip
 * where none is after it, read with the first guess), each guess where the
 * time between them puts the moment, and every fourth halfway, as a halt of
 * the chain stretches that time. Null where none is found, or the archive's
 * tip hasn't passed the moment.
 */
async function heightNear(archive: ArchiveQuery, at: number, anchors: Iterable<Block>): Promise<number | null> {
  const nearest: { below: Block | null; above: Block | null } = { above: null, below: null };
  const place = (block: Block): void => {
    if (block.at <= at) {
      if (!nearest.below || block.height > nearest.below.height) nearest.below = block;
    } else if (!nearest.above || block.height < nearest.above.height) {
      nearest.above = block;
    }
  };

  for (const anchor of anchors) {
    const height = prop(anchor, "height");
    const time = prop(anchor, "at");

    if (typeof height === "number" && Number.isSafeInteger(height) && height >= 0 && typeof time === "number" && Number.isFinite(time)) place({ at: time, height });
  }

  // Guesses between two blocks, every fourth of which is halfway.
  let between = 0;

  for (let probe = 0; probe < PROBES; probe += 1) {
    const { above: after, below: before } = nearest;

    if (before && at - before.at <= NEAR_MS) return before.height;
    if (after && after.at - at <= NEAR_MS) return after.height;
    if (before && after && after.height - before.height <= 1) return before.height;

    let guess: number | null = null;

    if (before && after) {
      between += 1;
      guess =
        between % 4 === 0
          ? before.height + Math.floor((after.height - before.height) / 2)
          : before.height + Math.round(((at - before.at) * (after.height - before.height)) / (after.at - before.at));
    } else if (before) {
      guess = before.height + Math.ceil((at - before.at) / BLOCK_MS);
    } else if (after) {
      guess = after.height - Math.ceil((after.at - at) / BLOCK_MS);
    }

    const height = guess === null ? null : Math.min(after ? after.height - 1 : Infinity, Math.max(before ? before.height + 1 : 0, guess));
    const read = await archive.query(
      `query { ${height === null ? "" : `b: block(height: ${height}) { header { height timestamp } } `}${after ? "" : "tip: block(height: -1) { header { height timestamp } } "}}`
    );

    if (!after) {
      const tip = headerOf(prop(read, "tip"));

      // A moment the archive hasn't passed: a restake may still come before it.
      if (!tip || tip.at <= at) return null;

      place(tip);
    }

    const block = height === null ? null : headerOf(prop(read, "b"));

    // A guess past the tip has no block: the tip read with it is the next one's end.
    if (block) place(block);
    else if (height !== null && after) return null;
  }

  return null;
}

function pointRead(text: string | null | undefined): SozuPoint | null {
  try {
    const kept: unknown = JSON.parse(String(text));

    return isObject(kept) ? pointOfRecord(kept) : null;
  } catch {
    return null;
  }
}

/**
 * The last restake at or before `at`, its block found by time from
 * `anchors`. Null until the archive's tip passes `at`, or with no restake in
 * the 800 blocks before it. A point well past the tip's ten minutes is kept
 * in `cache` for good.
 */
export async function sozuPointAt({
  anchors = [],
  archive,
  at,
  cache,
  pool,
}: {
  archive: ArchiveQuery;
  pool: string;
  /** The moment, in milliseconds. */
  at: number;
  anchors?: Iterable<{ height: number; at: number }> | undefined;
  cache?: FactCache | undefined;
}): Promise<SozuPoint | null> {
  const id = lower(pool ?? "");

  if (!isContractId(id) || !Number.isFinite(at)) return null;

  const key = `sozu-point:${id}:${at}`;
  const kept = pointRead(cache?.get(key));

  if (kept) return kept;

  try {
    const near = await heightNear(archive, at, anchors);

    if (near === null) return null;

    // The pool's last restake by the moment, among the transactions calling it around the block found, and the
    // archive's tip with them: until it's past the moment, a restake may still come before it.
    const ends = POINT_WINDOW_ENDS.map((end) => near + end).filter((end) => end >= 0);
    const listed = await archive.query(
      `query { tip: block(height: -1) { header { height timestamp } } ${ends.map((end, i) => `w${i}: blockTxs(range: [${Math.max(0, end - TXS_BLOCKS + 1)}, ${end}], contract: ${JSON.stringify(id)}) { id blockHeight blockTimestamp err tx { json } }`).join(" ")} }`
    );
    const tip = headerOf(prop(listed, "tip"));

    if (!tip || tip.at <= at) return null;

    const [restake] = ends
      .flatMap((_, i) => listAt(listed, `w${i}`))
      .flatMap((each) => restakeOf(each, id) ?? [])
      .filter((each) => each.at <= at)
      .sort((a, b) => b.height - a.height);

    if (!restake) return null;

    const events = await archive.query(`query { e: contractEvents(height: ${restake.height}) { json } }`);
    const point = pointOf(prop(prop(events, "e"), "json"), restake, id);

    // What the chain says of a moment well past doesn't change: kept for good.
    if (point && tip.at - at >= KEEP_AFTER_MS) cache?.set(key, keptText(point));

    return point;
  } catch {
    // What can't be read says nothing.
    return null;
  }
}

/**
 * What a block paid stakers, from its stake contract's reward event: every
 * reward in it but Dusk's own. Null where it has none, or one that doesn't
 * read as rewards.
 */
function paidToStakers(list: unknown): bigint | null {
  const event = (Array.isArray(list) ? list : []).find(
    (each: unknown) => Boolean(each) && prop(each, "reverted") !== true && prop(each, "topic") === "reward" && lower(prop(each, "source") ?? prop(each, "target")) === STAKE_CONTRACT
  );
  const bytes = dataOf(prop(event, "data"));
  const end = bytes ? bytes.length - 8 : -1;

  // Only values and reasons are read: the stake contract's decoder would
  // check every reward's key too, some 400 a refresh, and none is used.
  if (!bytes || end < 0) return null;

  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // rkyv's vector, last: where its rewards start, from itself, and how many.
  const count = data.getUint32(end + 4, true);
  const start = end + data.getInt32(end, true);

  if (start < 0 || start + count * REWARD_BYTES !== end) return null;

  let paid = 0n;

  for (let i = 0; i < count; i += 1) {
    const at = start + i * REWARD_BYTES;
    const reason = data.getUint8(at + REWARD_REASON_AT);

    if (reason > REWARD_OTHER) return null;
    if (reason !== REWARD_OTHER) paid += data.getBigUint64(at + REWARD_VALUE_AT, true);
  }

  return paid;
}

/**
 * The period native staking's pay is measured over at a tip: `days` of
 * blocks ending on the last whole day of them (8,640) an hour or more below
 * the tip, so every app that reads in that day reads the same blocks; and
 * the heights of the blocks it reads, fixed ones, one in each sixth of the
 * time, so the next day's period reads all of them but one at most.
 */
function nativePeriod(tip: number, days: number): { end: number; heights: number[]; start: number } {
  const end = Math.floor((tip - NATIVE_MARGIN) / BLOCKS_PER_DAY) * BLOCKS_PER_DAY;
  const begin = end - days * BLOCKS_PER_DAY;
  const step = (days * BLOCKS_PER_DAY) / NATIVE_SAMPLES;
  const first = begin + ((((step / 2 + NATIVE_OFFSET - begin) % step) + step) % step);

  return { end, heights: Array.from({ length: NATIVE_SAMPLES }, (_, i) => first + i * step), start: begin };
}

/**
 * What native staking paid over `days`, as the chain says: null where it
 * can't be read. Nothing here knows what's staked.
 */
async function readNative(archive: ArchiveQuery, days: number, tipHeight: number | bigint | null | undefined): Promise<NativeMeasure | null> {
  try {
    const tip = await tipOf(archive, tipHeight);

    if (!Number.isSafeInteger(tip)) return null;

    const { end, heights, start: begin } = nativePeriod(tip, days);

    if (begin < 1) return null;

    const read = await archive.query(
      `query { a: block(height: ${begin}) { header { height timestamp } } b: block(height: ${end}) { header { height timestamp } } ${heights.map((height, i) => `e${i}: contractEvents(height: ${height}) { json }`).join(" ")} }`
    );
    const paid = heights.flatMap((_, i) => paidToStakers(prop(prop(read, `e${i}`), "json")) ?? []);
    const from = { at: Number(prop(prop(prop(read, "a"), "header"), "timestamp")) * 1000, height: begin };
    const to = { at: Number(prop(prop(prop(read, "b"), "header"), "timestamp")) * 1000, height: end };
    const span = to.at - from.at;

    // Most blocks read, or it says too little.
    if (paid.length * 2 < NATIVE_SAMPLES || !(span > 0)) return null;

    // Without the most and the least of them: a block that took a large fee, as testnet's do now and then, would
    // hold the figure off for every app for days, its height being theirs for that long.
    const middle = paid.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(1, -1);

    return { blocks: paid.length, days: Math.round(span / DAY_MS), from, perBlock: middle.reduce((sum, each) => sum + each, 0n) / BigInt(middle.length), to };
  } catch {
    // What can't be read says nothing: the rate is estimated as before.
    return null;
  }
}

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

function measureKept(text: string | null | undefined, still: (measure: NativeMeasure, readAt: number) => boolean): NativeMeasure | null {
  try {
    const kept: unknown = JSON.parse(String(text));
    const measure = prop(kept, "measure");
    const from = prop(measure, "from");
    const to = prop(measure, "to");

    if (!isObject(measure)) return null;

    const read: NativeMeasure = {
      blocks: Number(prop(measure, "blocks")),
      days: Number(prop(measure, "days")),
      from: { at: Number(prop(from, "at")), height: Number(prop(from, "height")) },
      perBlock: bigintOf(prop(measure, "perBlock")),
      to: { at: Number(prop(to, "at")), height: Number(prop(to, "height")) },
    };

    return still(read, Number(prop(kept, "readAt"))) ? read : null;
  } catch {
    return null;
  }
}

/**
 * Native staking's returns from six reward samples over whole days of
 * blocks (30 by default), without the extremes and Dusk's share, over what's
 * staked now, awaiting eligibility included. Caches are kept by network.
 * Missing data, or no stake, gives null, for `nativeRateEstimate` to stand
 * in.
 */
export async function nativeRewards({
  archive,
  cache,
  days = GROWTH_DAYS,
  maxAgeMs = GROWTH_MAX_AGE_MS,
  network = "",
  now = Date.now(),
  provisioners,
  tipHeight,
}: {
  archive: ArchiveQuery;
  provisioners: ReadonlyArray<Provisioner>;
  tipHeight?: number | bigint | null | undefined;
  days?: number | undefined;
  network?: unknown;
  cache?: FactCache | undefined;
  maxAgeMs?: number | undefined;
  now?: number | undefined;
}): Promise<NativeRewards | null> {
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("A period is a whole number of days");

  // What 0.11 kept, over a period that moved with the tip, is under another key: read again.
  const key = `native-rewards2:${String(network)}:${days}`;
  const appTip = tipHeight === undefined || tipHeight === null ? null : Number(tipHeight);
  // The day of blocks the app's tip is in, where it says one: what was read of it is what would be read again.
  const period = appTip !== null && Number.isSafeInteger(appTip) ? nativePeriod(appTip, days).end : null;
  let measure = measureKept(cache?.get(key), (kept, readAt) => (period === null ? now - readAt >= 0 && now - readAt < maxAgeMs : kept.to.height === period));

  if (!measure) {
    const reads = cache ? (nativeUnderWay.get(cache) ?? new Map<string, Promise<NativeMeasure | null>>()) : null;
    const reading = period === null ? key : `${key}:${period}`;
    const under = reads?.get(reading) ?? readNative(archive, days, tipHeight);

    if (cache && reads) {
      nativeUnderWay.set(cache, reads);
      reads.set(reading, under);
    }

    try {
      measure = await under;
    } finally {
      reads?.delete(reading);
    }

    if (measure) cache?.set(key, keptText({ measure, readAt: now }));
  }

  if (!measure || !Array.isArray(provisioners)) return null;

  const staked = stakedNow(provisioners);
  const blocksAYear = ((measure.to.height - measure.from.height) * YEAR_MS) / (measure.to.at - measure.from.at);

  return staked > 0n ? { ...measure, rate: (Number(measure.perBlock) * blocksAYear) / Number(staked), staked } : null;
}

/**
 * What each figure of a position is called on Sozu's card, in the words both
 * wallets show, by `SozuPosition`'s names: "Put in", "Taken out", "Worth
 * now", "stDUSK", "Deposit fees" (or "Deposit fees, about" where they're
 * worked out at today's rate, `feesExact` false), and "Rewards so far, before
 * deposit fees" (`earned`): rewards by year's grown while held is after them
 * (`REWARD_WORDS` of `/export`), so what the card says, less the deposit fees
 * it shows, is what the year table counts.
 */
export const POSITION_WORDS: Readonly<{
  putIn: "Put in";
  takenOut: "Taken out";
  worthNow: "Worth now";
  stDusk: "stDUSK";
  depositFees: "Deposit fees";
  depositFeesAbout: "Deposit fees, about";
  earned: "Rewards so far, before deposit fees";
}> = Object.freeze({
  depositFees: "Deposit fees",
  depositFeesAbout: "Deposit fees, about",
  earned: "Rewards so far, before deposit fees",
  putIn: "Put in",
  stDusk: "stDUSK",
  takenOut: "Taken out",
  worthNow: "Worth now",
});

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
 * The position from the account's rows, all of them, as `/activity` gives
 * them, and the status read. `complete`: whether the rows hold all of the
 * account's history (`read()`'s `complete` in `/history`), or `earned` can't be
 * known. It counts what went through Sozu's pool: stDUSK moved from or to another
 * account shows in worth now alone.
 */
export function sozuPosition({
  complete = true,
  facts,
  rows,
  status,
}: {
  rows?: Iterable<ActivityRow> | null | undefined;
  status?: SozuStatusLike | null | undefined;
  facts?: ReadonlyMap<string, SozuFact> | null | undefined;
  complete?: boolean | undefined;
} = {}): SozuPosition {
  const { balance, depositFee, stDusk } = readStatus(status);
  let putIn = 0n;
  let takenOut = 0n;
  let depositFees: bigint | null = 0n;
  let feesExact = true;
  let waiting = 0;

  for (const row of rows ?? []) {
    if (!row?.sozu) continue;

    if (row.status === "pending") waiting += 1;
    if (!went(row)) continue;

    if (row.sozu === "unstake") {
      takenOut += row.value;
      continue;
    }

    putIn += row.value;

    const known = facts?.get(row.hash)?.fee;

    if (known !== undefined) {
      if (depositFees !== null) depositFees += known;
    } else {
      // Not read from its transaction: at the rate there is now, which may not be the one it paid.
      feesExact = false;
      depositFees = depositFee && depositFees !== null ? depositFees + sozuFee(row.value, depositFee) : null;
    }
  }

  return {
    depositFees,
    earned: complete && balance !== null && depositFees !== null ? balance + takenOut - putIn + depositFees : null,
    feesExact,
    putIn,
    stDusk,
    takenOut,
    waiting,
    worthNow: balance,
  };
}

const rateAfterFee = (nativeRate: number | null | undefined, rewardFee: unknown): number | null =>
  sozuRateEstimate(typeof nativeRate === "number" && Number.isFinite(nativeRate) ? Math.round(nativeRate * 100) / 100 : null, rateOf(rewardFee));

/**
 * About what Sozu pays a year, as a fraction: with `growth`, how its stDUSK
 * grew, as a year; else native staking's rate as the wallets show it, to the
 * percent, less Sozu's share of rewards, as both wallets work it out. Null
 * without either.
 */
export const sozuRate = (nativeRate: number | null | undefined, status: SozuStatusLike | null | undefined, growth?: SozuGrowth | null): number | null =>
  growth?.rate ?? rateAfterFee(nativeRate, status?.fees?.reward);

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
export function sozuYear({
  amount,
  growth,
  nativeRate,
  status,
}: {
  amount: bigint | number | string;
  nativeRate?: number | null | undefined;
  status?: SozuStatusLike | null | undefined;
  growth?: SozuGrowth | null | undefined;
}): SozuYear {
  const lux = luxOf(amount) ?? 0n;
  const { depositFee: fee } = readStatus(status);
  const rate = sozuRate(nativeRate, status, growth);
  const depositFee = fee ? sozuFee(lux, fee) : null;
  const worth = depositFee === null ? null : lux > depositFee ? lux - depositFee : 0n;
  const rewards = rate === null || worth === null ? null : (worth * BigInt(Math.round(rate * RATE_SCALE))) / BigInt(RATE_SCALE);

  return { depositFee, earned: rewards === null || depositFee === null ? null : rewards - depositFee, rate, rewards, worth };
}

/**
 * What's staked now, in lux: every provisioner's stake of at least the
 * minimum, eligible yet or not. One suspended for a fault, or waiting for its
 * first epoch, is staked all the same and shares the pay again within days:
 * counted only while eligible, it made the rate jump by points at an epoch's
 * start, from one minute to the next. With `tip`, only the stake eligible at
 * it, as consensus counts it.
 */
function stakedNow(provisioners: ReadonlyArray<Provisioner>, tip?: bigint): bigint {
  let staked = 0n;

  for (const provisioner of provisioners) {
    const amount = prop(provisioner, "amount");
    const stake = typeof amount === "number" ? BigInt(Math.trunc(amount)) : luxOf(amount);

    if (stake === null || stake < MINIMUM_STAKE_LUX) continue;

    const eligible = tip === undefined ? null : luxOf(prop(provisioner, "eligibility"));

    if (tip === undefined || (eligible !== null && eligible <= tip)) staked += stake;
  }

  return staked;
}

/**
 * The stake consensus counts at the tip, as `nativeRateEstimate` counts it,
 * and what a block pays it.
 */
function working(provisioners: ReadonlyArray<Provisioner>, tipHeight: number | bigint, native: number): { perBlock: number; staked: bigint } {
  const staked = stakedNow(provisioners, BigInt(tipHeight));

  return { perBlock: (Number(staked) * native) / BLOCKS_PER_YEAR / Number(LUX_PER_DUSK), staked };
}

/** What one stDUSK was worth, in DUSK, to `decimals`. */
function valueOf({ stake, supply }: SozuPool, decimals: number): number {
  const scale = 10n ** BigInt(decimals);

  return Number((stake * scale + supply / 2n) / supply) / Number(scale);
}

/** A provisioner list's amounts as `nativeRateEstimate` takes them; anything else counts as nothing. */
const asEstimated = (provisioners: ReadonlyArray<Provisioner>): { amount?: number | string | bigint; eligibility?: number | bigint }[] =>
  provisioners.map((provisioner) => {
    const amount = prop(provisioner, "amount");
    const eligibility = prop(provisioner, "eligibility");

    return {
      ...(typeof amount === "number" || typeof amount === "string" || typeof amount === "bigint" ? { amount } : {}),
      ...(typeof eligibility === "number" || typeof eligibility === "bigint" ? { eligibility } : {}),
    };
  });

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
export function sozuRateLine({
  growth,
  locale = amountLocale(),
  native: measured,
  nativeRate,
  provisioners,
  status,
  tipHeight,
}: {
  growth?: SozuGrowth | null | undefined;
  native?: NativeRewards | null | undefined;
  nativeRate?: number | null | undefined;
  status?: SozuStatusLike | null | undefined;
  provisioners?: ReadonlyArray<Provisioner> | null | undefined;
  tipHeight?: number | bigint | null | undefined;
  locale?: string | undefined;
}): string | null {
  const period = (days: number): string => (days === 1 ? "the last day" : `the last ${new Intl.NumberFormat(locale).format(days)} days`);

  if (growth) {
    const decimals = valueOf(growth.from, 4) === valueOf(growth.to, 4) ? 6 : 4;
    const value = new Intl.NumberFormat(locale, { maximumFractionDigits: decimals, minimumFractionDigits: decimals });

    return `stDUSK went from ${value.format(valueOf(growth.from, decimals))} to ${value.format(valueOf(growth.to, decimals))} DUSK over ${period(growth.days)}, after Sozu's share.`;
  }

  const read = provisioners && tipHeight !== null && tipHeight !== undefined ? { provisioners, tipHeight } : null;
  const native = measured?.rate ?? nativeRate ?? (read ? nativeRateEstimate({ provisioners: asEstimated(read.provisioners), tipHeight: read.tipHeight }) : null);

  if (typeof native !== "number" || !Number.isFinite(native)) return null;

  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 0, style: "percent" });
  const shown = percent.format(Math.round(native * 100) / 100);
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, notation: "compact" });
  let begin = `About ${shown} a year across the network`;

  if (measured) {
    // What the chain paid, over the period it was measured.
    begin = `${one.format(Number(measured.perBlock) / Number(LUX_PER_DUSK))} DUSK a block to stakers over ${period(measured.days)}, ${compact.format(Number(measured.staked / LUX_PER_DUSK))} DUSK staked now: about ${shown} a year`;
  } else if (read) {
    const { perBlock, staked } = working(read.provisioners, read.tipHeight, native);

    begin = `${one.format(perBlock)} DUSK a block to stakers, ${compact.format(Number(staked / LUX_PER_DUSK))} DUSK staked now: about ${shown} a year`;
  }

  const fee = rateOf(status?.fees?.reward);
  const after = sozuRate(native, status);

  if (!fee || after === null) return `${begin}, before Sozu's share.`;

  return `${begin}. Less Sozu's ${feePercent(fee, locale)}: about ${percent.format(after)}, and a little over as it restakes rewards every hour.`;
}
