/* @ts-self-types="./sozu.d.ts" */
/**
 * A person's stake with Sozu, from their activity and the status the apps
 * read of Sozu (`readSozuStatus`): what went
 * in, what came out, what it's worth now and what it earned, and what an
 * amount earns in a year at the present rate.
 *
 * @module
 */

import { fromHex, toHex } from "./hex.js";
import { networkOf } from "./network.js";
import { networks } from "@dusk-network/networks";
import { U64_MAX, luxOf } from "./values.js";
import { amountLocale } from "./amounts.js";

/** @typedef {import("./sozu.js").SozuContractIds} SozuContractIds */
/** @typedef {import("./sozu.js").SozuFeeRate} SozuFeeRate */
/** @typedef {import("./sozu.js").SozuNamed} SozuNamed */
/** @typedef {import("./sozu.js").SozuRead} SozuRead */
/** @typedef {import("./sozu.js").SozuStart} SozuStart */
/** @typedef {import("./sozu.js").SozuStatus} SozuStatus */

/** The pool's functions a wallet calls. */
export const SOZU_FN = Object.freeze({
  STAKE: "sozu_stake",
  UNSTAKE: "sozu_unstake",
});

/**
 * A stake or an unstake with Sozu: one of the pool's two functions, called
 * on the network's own pool, or on one its hub named (`pools`, as
 * `readSozuStatus` gives them in `contracts.pool`). Any other contract with
 * those functions is someone else's, so it stays strict before the hub has
 * answered.
 *
 * @param {import("@dusk-network/networks").NetworkRef} net
 * @param {{ contractId?: string | null, fnName?: string | null }} call
 * @param {{ pools?: Iterable<string> }} [options]
 * @returns {boolean}
 */
export function isSozuCall(net, call, { pools = [] } = {}) {
  const sozu = networkOf(net).sozu;
  /** @param {unknown} id */
  const idOf = (id) => (typeof id === "string" ? contractIdOf(id.trim()) : null);
  const id = idOf(call?.contractId);

  if (!sozu || !id || (call?.fnName !== SOZU_FN.STAKE && call?.fnName !== SOZU_FN.UNSTAKE)) {
    return false;
  }

  const named = typeof pools === "string" ? [pools] : Array.from(pools ?? []);

  return id === sozu.fallbacks.pool || named.map(idOf).includes(id);
}

export { SOZU_GAS } from "./gas.js";

/**
 * An amount as Sozu's pool takes it: a u64, in 8 bytes, little-endian.
 *
 * @param {bigint} value
 * @returns {Uint8Array}
 */
export function encodeU64(value) {
  if (value < 0n || value > U64_MAX) {
    throw new RangeError("The amount doesn't fit in a u64");
  }

  const bytes = new Uint8Array(8);

  new DataView(bytes.buffer).setBigUint64(0, value, true);

  return bytes;
}

/**
 * @param {unknown} value
 * @returns {bigint}
 */
const toLux = (value) => {
  try {
    const lux = BigInt(/** @type {string | number | bigint} */ (value ?? 0));

    return lux > 0n ? lux : 0n;
  } catch {
    return 0n;
  }
};

/**
 * The pool's rate as its `exchange_rate` gives it: the DUSK staked through
 * the pool over the stDUSK there is.
 *
 * @param {unknown} rate `{ numerator, denominator }`, as numbers, strings or bigints
 * @returns {{ stake: bigint, supply: bigint }}
 */
export function parsePool(rate) {
  const { denominator, numerator } = /** @type {Record<string, unknown>} */ (
    rate ?? {}
  );

  return { stake: toLux(numerator), supply: toLux(denominator) };
}

/**
 * A ratio as Sozu's contracts give it: two little-endian u64s, the
 * numerator, then the denominator. The pool's `exchange_rate` (a `Rate`)
 * and the substrate's `stake_fee_rate` (a `FeeRate`) both answer so.
 *
 * @param {Uint8Array} bytes
 * @returns {{ numerator: bigint, denominator: bigint }}
 */
export function parseFeeRate(bytes) {
  if (bytes?.length !== 16) {
    throw new RangeError("A fee rate is 16 bytes");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);

  return {
    denominator: view.getBigUint64(8, true),
    numerator: view.getBigUint64(0, true),
  };
}

/**
 * The fee Sozu takes from `amount` at `rate`, in lux, rounded up as its pool
 * rounds it.
 *
 * @param {bigint} amount
 * @param {{ numerator: bigint, denominator: bigint }} rate
 */
export const sozuFee = (amount, { denominator, numerator }) =>
  denominator > 0n && amount > 0n
    ? (amount * numerator + denominator - 1n) / denominator
    : 0n;

/**
 * A fee rate as a percentage: "0.25%", "15%".
 *
 * @param {{ numerator: bigint, denominator: bigint }} rate
 * @param {string} [locale]
 */
export const feePercent = ({ denominator, numerator }, locale) =>
  new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
    style: "percent",
  }).format(denominator > 0n ? Number(numerator) / Number(denominator) : 0);

/**
 * About how much stDUSK a stake of `amount` gets now, before any fee Sozu
 * takes, rounded down as its pool rounds it: 1:1 while the pool has no stake
 * or no stDUSK, as its contract mints then; null without the pool's rate.
 *
 * @param {bigint} amount
 * @param {{ stake: bigint, supply: bigint } | null} pool
 * @returns {bigint | null}
 */
export function stDuskFor(amount, pool) {
  if (!pool) {
    return null;
  }

  return pool.stake > 0n && pool.supply > 0n
    ? (amount * pool.supply) / pool.stake
    : amount;
}

/**
 * A stake of `amount` with Sozu, as its pool takes it: the deposit fee,
 * rounded up; what's left, which the stDUSK is worth now; and the stDUSK,
 * rounded down. It goes ahead only when the fee leaves something and that
 * gets at least 1 lux of stDUSK. Anything less, the pool refuses, and the
 * call is charged its whole gas limit.
 *
 * @param {bigint} amount
 * @param {{ stake: bigint, supply: bigint } | null} pool
 * @param {{ numerator: bigint, denominator: bigint } | null} [depositFee]
 * @returns {{ fee: bigint, ok: boolean, stDusk: bigint | null, worth: bigint }}
 */
export function sozuStake(amount, pool, depositFee = null) {
  const fee = depositFee ? sozuFee(amount, depositFee) : 0n;
  const worth = amount > fee ? amount - fee : 0n;
  const stDusk = worth > 0n ? stDuskFor(worth, pool) : 0n;

  return {
    fee,
    ok: amount > fee && stDusk !== null && stDusk >= 1n,
    stDusk,
    worth,
  };
}

/**
 * Whether an unstake of `amount` goes ahead: more than nothing, and no more
 * than what the account has with Sozu (`pool.balance_of`), which is the
 * Max. It pays out in the same transaction, with no fee.
 *
 * @param {bigint} amount
 * @param {bigint} balance
 */
export const sozuUnstakeAllowed = (amount, balance) =>
  amount > 0n && amount <= balance;

/**
 * The least a stake gets any stDUSK for at the rate now, in lux, after the
 * deposit fee where it's known: 1 without a rate. Null when no stake can: a
 * fee of 100% or more, or a least past the largest amount there is (a u64).
 *
 * @param {{ stake: bigint, supply: bigint } | null} pool
 * @param {{ numerator: bigint, denominator: bigint } | null} [depositFee]
 * @returns {bigint | null}
 */
export function leastSozuStake(pool, depositFee = null) {
  const least =
    pool && pool.stake > 0n && pool.supply > 0n
      ? (pool.stake + pool.supply - 1n) / pool.supply
      : 1n;

  if (
    !depositFee ||
    depositFee.denominator <= 0n ||
    depositFee.numerator <= 0n
  ) {
    return least;
  }

  const { denominator: d, numerator: n } = depositFee;

  if (n >= d) {
    return null;
  }

  // What's left after the fee, amount − ⌈amount·n/d⌉, is ⌊amount·(d − n)/d⌋:
  // it reaches `least` from ⌈least·d/(d − n)⌉ on, worked out at once.
  const amount = (least * d + (d - n) - 1n) / (d - n);

  return amount <= U64_MAX ? amount : null;
}

/**
 * What one stDUSK is worth now, in lux; null without a rate.
 *
 * @param {{ stake: bigint, supply: bigint } | null} pool
 * @returns {bigint | null}
 */
export const duskPerStDusk = (pool) =>
  pool && pool.stake > 0n && pool.supply > 0n
    ? (LUX_PER_DUSK * pool.stake) / pool.supply
    : null;

/**
 * An amount the pool's reads give, as lux: 0 for anything that isn't one.
 *
 * @param {unknown} value
 */
export const readLux = toLux;

/**
 * `hub.contract(name)`'s argument for each name the hub keeps: the name as
 * an rkyv 0.7 `String`, as Sozu's hub data driver encodes it. A name of up
 * to 7 bytes sits inline, with its length in the last byte; a longer one
 * comes first, then its length and its offset.
 */
export const HUB_NAME_ARGS = Object.freeze({
  pool: "706f6f6c00000004",
  relayer: "72656c6179657207",
  "staked-dusk": "7374616b65642d6475736b000b000000f4ffffff",
  substrate: "73756273747261746500000009000000f4ffffff",
  vault: "7661756c74000005",
});

/** The substrate's enums, one byte each: `StakeFeeKind` and `FeatureKind`. */
const SUBSTRATE_KINDS = Object.freeze({
  deposit: 0,
  maintenance: 0,
  reward: 1,
  synchronization: 1,
});

/**
 * `hub.contract`'s reply, an `Option<ContractId>`: a tag, 0 for none or 1,
 * then the 32 bytes of the ID.
 *
 * @param {Uint8Array} bytes
 * @returns {string | null} The ID in lower-case hex, or null when the hub names none
 */
export function decodeContractId(bytes) {
  if (bytes?.length !== 33 || bytes[0] > 1) {
    throw new RangeError("A contract ID reply is a tag and 32 bytes");
  }

  return bytes[0] === 1 ? toHex(bytes.subarray(1)) : null;
}

/**
 * A u64 reply, little-endian: a balance.
 *
 * @param {Uint8Array} bytes
 * @returns {bigint}
 */
export function decodeU64(bytes) {
  if (bytes?.length !== 8) {
    throw new RangeError("An amount is 8 bytes");
  }

  return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
}

/**
 * Whether a switch is on, as `is_feature_enabled` gives it: a bool, one
 * byte, 0 or 1. Anything else is a switch that couldn't be read, not one
 * that is off.
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function decodeSwitch(bytes) {
  if (bytes?.length !== 1 || bytes[0] > 1) {
    throw new RangeError("A switch is one byte, 0 or 1");
  }

  return bytes[0] === 1;
}

/**
 * A stake or an unstake as a transaction carries it: the pool, the function
 * and the amount in DUSK's lux, as a u64. A stake sends the amount along as
 * its deposit; an unstake sends nothing. Both go from a public account.
 *
 * @param {string} poolId The pool's contract ID, in hex
 * @param {"sozu_stake" | "sozu_unstake"} fnName
 * @param {bigint} amount
 * @returns {{ contractId: string, deposit: bigint, fnArgs: Uint8Array, fnName: string }}
 */
export function sozuCall(poolId, fnName, amount) {
  const contractId = String(poolId).toLowerCase().replace(/^0x/, "");

  if (!/^[0-9a-f]{64}$/.test(contractId)) {
    throw new TypeError("Not a contract ID");
  }

  if (fnName !== SOZU_FN.STAKE && fnName !== SOZU_FN.UNSTAKE) {
    throw new TypeError("Not one of Sozu's pool functions");
  }

  if (amount <= 0n) {
    throw new RangeError("The amount must be more than 0");
  }

  return {
    contractId,
    deposit: fnName === SOZU_FN.STAKE ? amount : 0n,
    fnArgs: encodeU64(amount),
    fnName,
  };
}

/** The names a status read asks the hub, and the key each is kept under. */
const NAMES = Object.freeze(
  /** @type {const} */ ([
    ["pool", "pool"],
    ["stDusk", "staked-dusk"],
    ["substrate", "substrate"],
  ])
);

/**
 * What each hub named last, and whether the hub named it: where the next
 * read takes the figures from.
 *
 * @type {Map<string, SozuNamed>}
 */
const namedLast = new Map();

/**
 * @param {unknown} error
 * @returns {string}
 */
const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

/**
 * @param {unknown} id
 * @returns {string | null}
 */
const contractIdOf = (id) => {
  const hex = typeof id === "string" ? id.toLowerCase().replace(/^0x/, "") : "";

  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
};

/**
 * A read through the app's `read`, started now: one that throws at once is
 * a read that failed.
 *
 * @param {SozuRead} read
 * @param {string} id
 * @param {string} fnName
 * @param {Uint8Array} args
 * @returns {Promise<Uint8Array>}
 */
const start = (read, id, fnName, args) =>
  new Promise((resolve) => resolve(read(id, fnName, args)));

/**
 * The figures, from the contracts `ids` names, all started at once so they
 * go in the query of the moment. Each is null when it couldn't be read, as
 * one from a contract that isn't known is.
 *
 * @param {SozuRead} read
 * @param {SozuContractIds} ids
 * @param {Uint8Array | null} account
 */
function readFigures(read, ids, account) {
  /**
   * @template T
   * @param {string | null} id
   * @param {string} fnName
   * @param {Uint8Array} args
   * @param {(bytes: Uint8Array) => T} decode
   * @returns {Promise<T>}
   */
  const at = (id, fnName, args, decode) =>
    id
      ? start(read, id, fnName, args).then(decode)
      : Promise.reject(new Error("Sozu's contracts aren't known"));
  /** @param {keyof typeof SUBSTRATE_KINDS} name */
  const kind = (name) => Uint8Array.of(SUBSTRATE_KINDS[name]);
  const { pool, stDusk, substrate } = ids;
  const reads = [
    at(pool, "exchange_rate", new Uint8Array(0), parseFeeRate),
    account ? at(pool, "balance_of", account, decodeU64) : null,
    account ? at(stDusk, "balance_of", account, decodeU64) : null,
    at(substrate, "stake_fee_rate", kind("deposit"), parseFeeRate),
    at(substrate, "stake_fee_rate", kind("reward"), parseFeeRate),
    at(substrate, "is_feature_enabled", kind("maintenance"), decodeSwitch),
    at(substrate, "is_feature_enabled", kind("synchronization"), decodeSwitch),
  ];

  return Promise.allSettled(reads).then((settled) => {
    const [rate, balance, staked, deposit, reward, maintenance, sync] =
      settled.map((r) => (r.status === "fulfilled" ? r.value : null));
    const failed = settled.find((r) => r.status === "rejected");

    return {
      error: failed?.status === "rejected" ? messageOf(failed.reason) : "",
      fees:
        deposit && reward
          ? {
              deposit: /** @type {SozuFeeRate} */ (deposit),
              reward: /** @type {SozuFeeRate} */ (reward),
            }
          : null,
      flags: {
        maintenance: /** @type {boolean | null} */ (maintenance),
        synchronization: /** @type {boolean | null} */ (sync),
      },
      pool: rate ? parsePool(rate) : null,
      // No balances without an account; with one, each is null when it
      // couldn't be read, the stDUSK token's too while no one names it.
      position: account
        ? {
            balance: typeof balance === "bigint" ? balance : null,
            stDusk: typeof staked === "bigint" ? staked : null,
          }
        : null,
    };
  });
}

/**
 * Reads what an account has with Sozu, in one query a refresh: the
 * contracts the hub names, the pool's rate, the account's balances there,
 * Sozu's fees and its two switches. Every read starts before this returns
 * to the caller's task, the hub's three names first, so a batcher sends
 * them as one query.
 *
 * The hub's guardian can name other contracts at any time, so each read
 * asks it again, in the same query as the figures. Those are read from the
 * contracts it named last (at first, the fallbacks), and read again from
 * the new ones only when it names others. A name it has no contract for,
 * or can't answer now, keeps the one it named last.
 *
 * @param {{
 *   read: SozuRead,
 *   contracts: SozuStart,
 *   account?: Uint8Array | null,
 *   named?: Map<string, SozuNamed>,
 * }} options `contracts` are the hub and the fallbacks: a network's `sozu`
 *   as it is, or `{ hub, pool, stDusk, substrate }`; `account` is
 *   `balance_of`'s argument, as the pool's data driver encodes the account,
 *   or null to read no balances; `named` keeps what each hub named last
 *   (one map for the app, by default).
 * @returns {Promise<SozuStatus>}
 */
export async function readSozuStatus({
  read,
  contracts,
  account = null,
  named = namedLast,
}) {
  const hub = contractIdOf(contracts?.hub);

  if (!hub) {
    throw new TypeError("Sozu's hub isn't a contract ID");
  }

  /** @type {Record<string, unknown>} */
  const known =
    "fallbacks" in contracts && contracts.fallbacks
      ? contracts.fallbacks
      : /** @type {Record<string, unknown>} */ (contracts);
  const fallback = /** @type {SozuContractIds} */ (
    Object.fromEntries(NAMES.map(([key]) => [key, contractIdOf(known[key])]))
  );
  const held = named.get(hub);
  let ids = held?.ids ?? fallback;
  // One task: the hub's names, then the figures from what it named last.
  const asked = Promise.allSettled(
    NAMES.map(([, name]) =>
      start(read, hub, "contract", fromHex(HUB_NAME_ARGS[name])).then(
        decodeContractId
      )
    )
  );
  let figures = readFigures(read, ids, account);
  const answers = await asked;
  const now = { ...ids };
  const fromHub = {
    ...(held?.fromHub ?? { pool: false, stDusk: false, substrate: false }),
  };

  NAMES.forEach(([key], i) => {
    const answer = answers[i];

    if (answer.status !== "fulfilled") {
      return;
    }

    if (answer.value) {
      now[key] = answer.value;
    }

    fromHub[key] = Boolean(answer.value);
  });
  named.set(hub, { fromHub, ids: now });

  // Read again only from others the hub names now.
  if (NAMES.some(([key]) => now[key] !== ids[key])) {
    ids = now;
    figures = readFigures(read, ids, account);
  }

  const result = await figures;
  const hubFailed = answers.find((a) => a.status === "rejected");

  return {
    contracts: { hub, ...ids },
    error:
      result.error ||
      (hubFailed?.status === "rejected" ? messageOf(hubFailed.reason) : ""),
    fees: result.fees,
    flags: result.flags,
    pool: result.pool,
    position: result.position,
    source: NAMES.every(([key]) => fromHub[key]) ? "hub" : "fallback",
  };
}

/** @typedef {import("./activity.js").ActivityRow} ActivityRow */
/** @typedef {import("./bridge.js").FactCache} FactCache */
/** @typedef {import("./history.js").Archive} Archive */
/** @typedef {import("./sozu.js").SozuFact} SozuFact */
/** @typedef {import("./sozu.js").SozuPosition} SozuPosition */
/** @typedef {import("./sozu.js").SozuStatusLike} SozuStatusLike */
/** @typedef {import("./sozu.js").SozuYear} SozuYear */
/** @typedef {import("./sozu.js").SozuGrowth} SozuGrowth */
/** @typedef {import("./sozu.js").SozuPoint} SozuPoint */
/** @typedef {{ numerator: bigint, denominator: bigint }} Rate */
/** @typedef {import("./sozu.js").NativeRewards} NativeRewards */
/** @typedef {Pick<NativeRewards, "days" | "from" | "to" | "perBlock" | "blocks">} NativeMeasure */

/**
 * DUSK minted per block, in lux, as Rusk 1.7.1 mints it: each period's last
 * height and what its blocks mint, from the block after the previous one's.
 * Nine periods of 12,614,400 blocks, each about half the one before, then
 * one last mint: 500,000,000 DUSK in all.
 *
 * @type {ReadonlyArray<readonly [number, bigint]>}
 */
const EMISSION = [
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

/**
 * @param {unknown} value
 * @returns {number | null}
 */
const heightOf = (value) => {
  const height = typeof value === "bigint" ? Number(value) : value;

  return typeof height === "number" && Number.isSafeInteger(height) && height >= 0
    ? height
    : null;
};

/**
 * @param {unknown} value
 * @returns {bigint}
 */
const provisionerLux = (value) => {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Amounts above 2^53 lux reach here a few lux off, from JSON.parse.
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
};

/**
 * What a block at `height` mints, in lux, without its fees.
 *
 * @param {number} height
 */
const emissionAt = (height) => EMISSION.find(([last]) => height <= last)?.[1] ?? 0n;

/**
 * The stake consensus counts at `tip`, in lux: `amount` (not `locked`) of
 * the provisioners eligible at the tip with at least 1,000 DUSK.
 *
 * @param {ReadonlyArray<{ amount?: unknown, eligibility?: unknown }>} provisioners
 * @param {number} tip
 */
function eligibleStake(provisioners, tip) {
  let sum = 0n;

  for (const provisioner of provisioners) {
    const amount = provisionerLux(provisioner?.amount);
    const eligibility = heightOf(provisioner?.eligibility);

    if (eligibility !== null && eligibility <= tip && amount >= MINIMUM_STAKE_LUX) {
      sum += amount;
    }
  }

  return sum;
}

/**
 * E × s × Y ÷ S: what a block at the tip mints, the provisioners' share,
 * the blocks in a year of 365.25 days, and the eligible stake.
 *
 * @param {{
 *   provisioners: ReadonlyArray<{ amount?: unknown, eligibility?: unknown }>,
 *   tipHeight: number | bigint,
 *   blockTimeSeconds?: number,
 * }} options
 * @returns {number | null}
 */
export function nativeRateEstimate({
  provisioners,
  tipHeight,
  blockTimeSeconds = BLOCK_TIME_SECONDS,
}) {
  if (!(typeof blockTimeSeconds === "number" && blockTimeSeconds > 0)) {
    throw new RangeError("A block time is a number of seconds, more than 0");
  }

  const tip = heightOf(tipHeight);

  if (!Array.isArray(provisioners) || tip === null) {
    throw new TypeError("Give the node's provisioners and a block height");
  }

  const stake = eligibleStake(provisioners, tip);

  if (stake === 0n) {
    return null;
  }

  return (
    (Number(emissionAt(tip)) * PROVISIONER_SHARE * (SECONDS_PER_YEAR / blockTimeSeconds)) /
    Number(stake)
  );
}

/**
 * @param {unknown} fee
 * @returns {number | null}
 */
function feeFraction(fee) {
  if (typeof fee === "number") {
    return Number.isFinite(fee) ? fee : null;
  }

  if (fee && typeof fee === "object") {
    const { numerator, denominator } = /** @type {Record<string, unknown>} */ (
      fee
    );
    const d = Number(denominator);
    const n = Number(numerator);

    if (!Number.isFinite(n) || !Number.isFinite(d)) return null;

    // As Sozu's pool counts a fee rate without a denominator: no fee.
    return d > 0 ? n / d : 0;
  }

  return null;
}

/**
 * native × (1 − fee). Sozu restakes every hour, so its stDUSK compounds a
 * little over this.
 *
 * @param {number | null} native
 * @param {{ numerator: bigint | number | string, denominator: bigint | number | string } | number | null} rewardFee
 * @returns {number | null}
 */
export function sozuRateEstimate(native, rewardFee) {
  const fee = feeFraction(rewardFee);

  if (typeof native !== "number" || !Number.isFinite(native) || fee === null) {
    return null;
  }

  return native * (1 - Math.min(Math.max(fee, 0), 1));
}

const LUX_PER_DUSK = 1_000_000_000n;
/** A rate's digits a bigint sum takes: a billionth. */
const RATE_SCALE = 1_000_000_000;
/** The stake consensus counts from, as `nativeRateEstimate` counts it: 1,000 DUSK. */
const MINIMUM_STAKE_LUX = 1_000_000_000_000n;
/** Blocks in a year of 365.25 days at one block every 10 seconds, as `nativeRateEstimate` counts them. */
const BLOCKS_PER_YEAR = SECONDS_PER_YEAR / BLOCK_TIME_SECONDS;
/** Stakes read in one request. */
const FACTS_BATCH = 25;
const CONTRACT_ID = /^[0-9a-f]{64}$/;
/** The pool's event as rkyv writes it, last in its data: four u64s and an account, to 8 bytes. */
const POOL_EVENT_BYTES = 232;
/** An account in Sozu's events: a tag, then a contract's 32 bytes or a key's 193. */
const ACCOUNT_BYTES = 194;
/** A provisioner's key, as an unstake's event lists them ahead of itself. */
const PROVISIONER_BYTES = 193;
/** The stDUSK token's transfer: a u64, then the two accounts, to 8 bytes. */
const TRANSFER_BYTES = 400;
/** The zero address the token burns to: a contract's tag and 32 bytes of zero. */
const ZERO_ADDRESS = "00".repeat(33);

/** How long `sozuGrowth` keeps what it read: an hour, as Sozu restakes every hour. */
export const GROWTH_MAX_AGE_MS = 60 * 60_000;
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
/** A reward event's stake and stDUSK: the last u64s but one, from the end of its data. */
const REWARD_STAKE_FROM_END = 24;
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
/** @type {WeakMap<object, Map<string, Promise<SozuGrowth | null>>>} */
const growthsUnderWay = new WeakMap();
/** @type {WeakMap<object, Map<string, Promise<NativeMeasure | null>>>} */
const nativeUnderWay = new WeakMap();
/** The stake contract, whose event in each block says what that block paid. */
const STAKE_CONTRACT = networks.mainnet.contracts.stake;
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

/**
 * @param {unknown} rate
 * @returns {Rate | null}
 */
function rateOf(rate) {
  const { denominator, numerator } = /** @type {Record<string, unknown>} */ (rate ?? {});
  const n = luxOf(numerator);
  const d = luxOf(denominator);

  return n !== null && d !== null ? { denominator: d, numerator: n } : null;
}

/**
 * What a status says, whichever way an app keeps it: as `readSozuStatus`
 * gives it, or with its amounts as text under the names the extension's
 * engine gives them. Each figure is null where it wasn't read.
 *
 * @param {SozuStatusLike | null | undefined} status
 */
function readStatus(status) {
  const pool = /** @type {Record<string, unknown>} */ (status?.pool ?? {});
  const position = /** @type {Record<string, unknown>} */ (status?.position ?? {});
  const stake = luxOf(pool.stake ?? pool.totalStakeLux);
  const supply = luxOf(pool.supply ?? pool.tokenTotalSupply);

  return {
    balance: luxOf(position.balance ?? position.poolBalanceLux),
    depositFee: rateOf(status?.fees?.deposit),
    pool: stake !== null && supply !== null ? { stake, supply } : null,
    rewardFee: rateOf(status?.fees?.reward),
    stDusk: luxOf(position.stDusk ?? position.stDuskBalanceLux),
  };
}

/**
 * @param {ActivityRow} row
 */
const went = (row) => row.status === "executed" && (row.sozu === "stake" || row.sozu === "unstake");

/**
 * Hex an event's data is, in lower case: "" for anything else.
 *
 * @param {unknown} data
 */
const hexOf = (data) => (typeof data === "string" && /^(?:[0-9a-f]{2})+$/i.test(data) ? data.toLowerCase() : "");

/**
 * A little-endian u64 of hex, from a byte.
 *
 * @param {string} hex
 * @param {number} at
 */
function u64At(hex, at) {
  let value = 0n;

  for (let byte = 7; byte >= 0; byte -= 1) value = (value << 8n) | BigInt(Number.parseInt(hex.slice((at + byte) * 2, (at + byte) * 2 + 2), 16));

  return value;
}

/**
 * An account as Sozu's events write it, from a byte: its tag and what its
 * kind has, a contract's 32 bytes or a key's 193. Null for another tag.
 *
 * @param {string} hex
 * @param {number} at
 */
function accountAt(hex, at) {
  const tag = hex.slice(at * 2, at * 2 + 2);
  const size = tag === "00" ? 32 : tag === "01" ? 193 : 0;

  return size ? hex.slice(at * 2, (at + 1 + size) * 2) : null;
}

/**
 * A pool event's four u64s and the account it names. rkyv writes the event
 * last, after what it points to: an unstake's provisioners come first, as
 * many as its first u64's upper half says. A stake's event has nothing before it.
 *
 * @param {unknown} data
 * @param {ActivityRow["sozu"]} kind
 */
function poolEvent(data, kind) {
  const hex = hexOf(data);
  const start = hex.length / 2 - POOL_EVENT_BYTES;

  if (start < 0) return null;

  const figures = Array.from({ length: 4 }, (_, i) => u64At(hex, start + i * 8));
  const before = kind === "unstake" ? Math.ceil((Number(figures[0] >> 32n) * PROVISIONER_BYTES) / 8) * 8 : 0;

  return start === before ? { account: accountAt(hex, start + 32), figures } : null;
}

/**
 * The stDUSK an unstake burned, as the token says it in the same transaction:
 * its transfer from the account to the zero address.
 *
 * @param {any[]} events
 * @param {string | null} account
 * @returns {bigint | null}
 */
function burnedBy(events, account) {
  for (const event of events) {
    const hex = event.topic === "transfer" ? hexOf(event.data) : "";

    if (account && hex.length === TRANSFER_BYTES * 2 && accountAt(hex, 8) === account && accountAt(hex, 8 + ACCOUNT_BYTES) === ZERO_ADDRESS) return u64At(hex, 0);
  }

  return null;
}

/**
 * What a stake or an unstake did, from its transaction's entry in the
 * archive: the pool's own event, as it says it, of the row's amount, and the
 * stDUSK an unstake burned, as the token says it: where an unstake takes all
 * there is, the pool burns all the account's stDUSK, a lux over what its rate
 * can come to.
 *
 * @param {any} raw
 * @param {ActivityRow} row
 * @returns {SozuFact | null}
 */
function factOf(raw, row) {
  const pool = String(row.contractId ?? "").toLowerCase();
  const topic = row.sozu === "stake" ? "deposit" : "unstake";
  const events = (Array.isArray(raw?.events) ? raw.events : []).filter((/** @type {any} */ event) => event && event.reverted !== true);

  for (const event of events) {
    const read = event.topic === topic && String(event.target ?? "").toLowerCase() === pool ? poolEvent(event.data, row.sozu) : null;

    if (!read) continue;

    const [first, second, stake, supply] = read.figures;

    if (row.sozu === "stake") {
      if (first !== row.value || second > first) continue;

      const stDusk = stDuskFor(first - second, { stake, supply });

      if (stDusk !== null) return { amount: first, fee: second, kind: "stake", pool: { stake, supply }, stDusk };
    } else if (second === row.value && stake > 0n) {
      const stDusk = burnedBy(events, read.account);

      if (stDusk !== null) return { amount: second, fee: 0n, kind: "unstake", pool: { stake, supply }, stDusk };
    }
  }

  return null;
}

/** @param {SozuFact} fact */
const keptOf = (fact) => JSON.stringify({ ...fact, amount: `${fact.amount}`, fee: `${fact.fee}`, pool: { stake: `${fact.pool.stake}`, supply: `${fact.pool.supply}` }, stDusk: `${fact.stDusk}` });

/**
 * @param {string | null | undefined} text
 * @returns {SozuFact | null}
 */
function factKept(text) {
  try {
    const kept = JSON.parse(String(text));

    return { amount: BigInt(kept.amount), fee: BigInt(kept.fee), kind: kept.kind, pool: { stake: BigInt(kept.pool.stake), supply: BigInt(kept.pool.supply) }, stDusk: BigInt(kept.stDusk) };
  } catch {
    return null;
  }
}

// What a cache keeps a fact under. 0.7.1 read some unstakes a lux short and
// kept them under "sozu:": a new key reads them again.
const CACHE_KEY = "sozu2:";

/**
 * @param {{ stake: bigint, supply: bigint } | null | undefined} pool
 * @returns {bigint | null}
 */
export function stDuskWorth(pool) {
  const stake = pool?.stake;
  const supply = pool?.supply;

  return typeof stake === "bigint" && typeof supply === "bigint" && supply > 0n ? (LUX_PER_DUSK * stake) / supply : null;
}

/**
 * @param {{ archive: Pick<Archive, "query">, account: string, rows: Iterable<ActivityRow>, cache?: FactCache }} options
 * @returns {Promise<Map<string, SozuFact>>}
 */
export async function sozuFacts({ account, archive, cache, rows }) {
  /** @type {Map<string, SozuFact>} */
  const facts = new Map();
  /** @type {ActivityRow[]} */
  const asked = [];

  for (const row of rows ?? []) {
    if (!went(row) || row.source !== "public" || row.blockHeight === null || facts.has(row.hash) || !CONTRACT_ID.test(String(row.contractId ?? ""))) continue;

    const kept = factKept(cache?.get(`${CACHE_KEY}${row.hash}`));

    if (kept) facts.set(row.hash, kept);
    else asked.push(row);
  }

  for (let start = 0; start < asked.length; start += FACTS_BATCH) {
    const batch = asked.slice(start, start + FACTS_BATCH);
    const heights = [...new Set(batch.map((row) => row.blockHeight))];
    const data = await archive.query(`query { ${heights.map((height, i) => `h${i}: moonlightHistory(sender: ${JSON.stringify(account)}, fromBlock: ${height}, toBlock: ${height}) { json }`).join(" ")} }`);
    const found = heights.flatMap((_, i) => {
      const list = data?.[`h${i}`]?.json;

      return Array.isArray(list) ? list : [];
    });

    for (const row of batch) {
      const fact = factOf(found.find((raw) => String(raw?.origin ?? "").toLowerCase() === row.hash), row);

      if (!fact) continue;

      facts.set(row.hash, fact);
      cache?.set(`${CACHE_KEY}${row.hash}`, keptOf(fact));
    }
  }

  return facts;
}

/**
 * A restake of the pool's, from a transaction the archive lists calling it:
 * a `recycle` that went through. Null for any other.
 *
 * @param {any} listed
 * @param {string} pool
 * @returns {{ id: string, height: number, at: number } | null}
 */
function restakeOf(listed, pool) {
  /** @type {any} */
  let tx = null;

  try {
    tx = JSON.parse(String(listed?.tx?.json ?? "null"));
  } catch {
    tx = null;
  }

  const height = Number(listed?.blockHeight);
  const at = Number(listed?.blockTimestamp) * 1000;
  const id = String(listed?.id ?? "").toLowerCase();

  if (listed?.err || tx?.call?.fn_name !== "recycle" || String(tx?.call?.contract ?? "").toLowerCase() !== pool || !CONTRACT_ID.test(id)) return null;

  return Number.isSafeInteger(height) && Number.isFinite(at) && at > 0 ? { at, height, id } : null;
}

/**
 * What one stDUSK was worth once a restake went through: the pool's stake
 * and its stDUSK, as its reward event says them in that block's events.
 *
 * @param {unknown} list The block's events, as the archive gives them
 * @param {{ id: string, height: number, at: number }} restake
 * @param {string} pool
 * @returns {SozuPoint | null}
 */
function pointOf(list, restake, pool) {
  const event = (Array.isArray(list) ? list : []).find(
    (each) => each && each.reverted !== true && each.topic === "reward" && String(each.origin ?? "").toLowerCase() === restake.id && String(each.source ?? each.target ?? "").toLowerCase() === pool
  );
  const hex = hexOf(event?.data);
  const end = hex.length / 2;

  if (end < REWARD_STAKE_FROM_END) return null;

  const stake = u64At(hex, end - REWARD_STAKE_FROM_END);
  const supply = u64At(hex, end - REWARD_STAKE_FROM_END + 8);

  return stake > 0n && supply > 0n ? { at: restake.at, height: restake.height, stake, supply } : null;
}

/**
 * How much more a's stDUSK is worth than b's, as a share: null where either
 * has nothing to divide by.
 *
 * @param {{ stake: bigint, supply: bigint }} a
 * @param {{ stake: bigint, supply: bigint }} b
 */
const grownBy = (a, b) => (a.supply > 0n && b.stake > 0n ? Number((a.stake * b.supply * GROWTH_SCALE) / (a.supply * b.stake) - GROWTH_SCALE) / Number(GROWTH_SCALE) : null);

/**
 * What's kept of a growth or a point, as text: its bigints in digits.
 *
 * @param {SozuGrowth | SozuPoint} read
 */
const keptText = (read) => JSON.stringify(read, (_, value) => (typeof value === "bigint" ? `${value}` : value));

/**
 * @param {string | null | undefined} text
 * @returns {{ readAt: number, growth: SozuGrowth } | null}
 */
function growthRead(text) {
  try {
    const { growth, readAt } = JSON.parse(String(text));
    /** @param {any} point */
    const point = (point) => ({ at: Number(point.at), height: Number(point.height), stake: BigInt(point.stake), supply: BigInt(point.supply) });

    return { growth: { days: Number(growth.days), from: point(growth.from), rate: Number(growth.rate), to: point(growth.to) }, readAt: Number(readAt) };
  } catch {
    return null;
  }
}

/**
 * @param {{ archive: Pick<Archive, "query">, pool?: string | null, status?: SozuStatusLike | null, days?: number, tipHeight?: number | bigint | null, cache?: FactCache, maxAgeMs?: number, now?: number }} options
 * @returns {Promise<SozuGrowth | null>}
 */
export async function sozuGrowth({ archive, cache, days = GROWTH_DAYS, maxAgeMs = GROWTH_MAX_AGE_MS, now = Date.now(), pool, status, tipHeight }) {
  const id = String(pool ?? /** @type {any} */ (status)?.contracts?.pool ?? "").toLowerCase();

  if (!CONTRACT_ID.test(id)) return null;
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("A period is a whole number of days");

  const key = `sozu-growth:${id}:${days}`;
  const figures = readStatus(status).pool;
  // The growth as this caller has it: none where its status's rate now isn't
  // the latest restake's, as then what was read isn't the pool's figures.
  /** @param {SozuGrowth | null} growth */
  const ofCaller = (growth) => {
    const apart = growth && figures ? grownBy(growth.to, figures) : 0;

    return growth && apart !== null && Math.abs(apart) <= RATE_TOLERANCE ? growth : null;
  };
  const kept = growthRead(cache?.get(key));

  if (kept && now - kept.readAt >= 0 && now - kept.readAt < maxAgeMs) return ofCaller(kept.growth);

  const under = cache ? growthsUnderWay.get(cache)?.get(key) : undefined;

  if (under) return ofCaller(await under);

  const answer = readGrowth(archive, id, days, tipHeight);
  const reads = cache ? (growthsUnderWay.get(cache) ?? new Map()) : null;

  if (cache && reads) {
    growthsUnderWay.set(cache, reads);
    reads.set(key, answer);
  }

  try {
    const growth = await answer;

    // Kept where this caller's status agrees with it, or it has none to say.
    if (growth && ofCaller(growth)) cache?.set(key, JSON.stringify({ growth: JSON.parse(keptText(growth)), readAt: now }));

    return ofCaller(growth);
  } finally {
    reads?.delete(key);
  }
}

/**
 * How the pool's stDUSK grew over `days`, as the chain says: null where it
 * can't be read. Nothing here knows what any caller's status says.
 *
 * @param {Pick<Archive, "query">} archive
 * @param {string} id The pool's contract ID
 * @param {number} days
 * @param {number | bigint | null | undefined} tipHeight
 * @returns {Promise<SozuGrowth | null>}
 */
async function readGrowth(archive, id, days, tipHeight) {
  try {
    const tip = tipHeight === undefined || tipHeight === null ? Number((await archive.query("query { tip: block(height: -1) { header { height } } }"))?.tip?.header?.height) : Number(tipHeight);
    const then = tip - days * BLOCKS_PER_DAY;

    if (!Number.isSafeInteger(tip) || then < TXS_BLOCKS * TXS_WINDOWS) return null;

    // The latest restake, and the one nearest the period's start.
    const latest = Array.from({ length: TXS_WINDOWS }, (_, i) => [`n${i}`, tip - TXS_BLOCKS * (i + 1) + 1, tip - TXS_BLOCKS * i]);
    const first = Array.from({ length: TXS_WINDOWS }, (_, i) => [`t${i}`, then - (TXS_BLOCKS * TXS_WINDOWS) / 2 + TXS_BLOCKS * i, then - (TXS_BLOCKS * TXS_WINDOWS) / 2 + TXS_BLOCKS * (i + 1) - 1]);
    const listed = await archive.query(
      `query { ${[...latest, ...first].map(([alias, from, to]) => `${alias}: blockTxs(range: [${from}, ${to}], contract: ${JSON.stringify(id)}) { id blockHeight blockTimestamp err tx { json } }`).join(" ")} }`
    );
    /** @param {(string | number)[][]} windows */
    const restakesIn = (windows) => windows.flatMap(([alias]) => (Array.isArray(listed?.[alias]) ? listed[alias] : [])).map((each) => restakeOf(each, id)).filter((each) => each !== null);
    const end = restakesIn(latest).sort((a, b) => b.height - a.height)[0];
    const start = restakesIn(first).sort((a, b) => Math.abs(a.height - then) - Math.abs(b.height - then))[0];

    if (!end || !start || start.height >= end.height) return null;

    const blocks = await archive.query(`query { a: contractEvents(height: ${start.height}) { json } b: contractEvents(height: ${end.height}) { json } }`);
    const from = pointOf(blocks?.a?.json, start, id);
    const to = pointOf(blocks?.b?.json, end, id);
    const span = from && to ? to.at - from.at : 0;

    if (!from || !to || span <= 0) return null;

    const grown = grownBy(to, from);

    return grown === null ? null : { days: Math.round(span / DAY_MS), from, rate: (grown * YEAR_MS) / span, to };
  } catch {
    // What can't be read says nothing: the rate as it's worked out stands.
    return null;
  }
}

/**
 * A block's height and time, in milliseconds, as the archive gives it: null
 * for none.
 *
 * @param {any} block
 * @returns {{ height: number, at: number } | null}
 */
function headerOf(block) {
  const height = Number(block?.header?.height);
  const at = Number(block?.header?.timestamp) * 1000;

  return Number.isSafeInteger(height) && height >= 0 && Number.isFinite(at) && at > 0 ? { at, height } : null;
}

/**
 * The height of a block within NEAR_MS of a moment, found by blocks' times:
 * between the nearest known on either side of it (`anchors`, and the tip
 * where none is after it, read with the first guess), each guess where the
 * time between them puts the moment, and every fourth halfway, as a halt of
 * the chain stretches that time. Null where none is found, or the archive's
 * tip hasn't passed the moment.
 *
 * @param {Pick<Archive, "query">} archive
 * @param {number} at
 * @param {Iterable<{ height: number, at: number }>} anchors
 * @returns {Promise<number | null>}
 */
async function heightNear(archive, at, anchors) {
  /** @typedef {{ height: number, at: number }} Block */
  /** @type {{ below: Block | null, above: Block | null }} */
  const nearest = { above: null, below: null };
  /** @param {Block} block */
  const place = (block) => {
    if (block.at <= at) {
      if (!nearest.below || block.height > nearest.below.height) nearest.below = block;
    } else if (!nearest.above || block.height < nearest.above.height) {
      nearest.above = block;
    }
  };

  for (const anchor of anchors) {
    if (Number.isSafeInteger(anchor?.height) && anchor.height >= 0 && Number.isFinite(anchor?.at)) place({ at: anchor.at, height: anchor.height });
  }

  // Guesses between two blocks, every fourth of which is halfway.
  let between = 0;

  for (let probe = 0; probe < PROBES; probe += 1) {
    const { above: after, below: before } = nearest;

    if (before && at - before.at <= NEAR_MS) return before.height;
    if (after && after.at - at <= NEAR_MS) return after.height;
    if (before && after && after.height - before.height <= 1) return before.height;

    /** @type {number | null} */
    let guess = null;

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
      const tip = headerOf(read?.tip);

      // A moment the archive hasn't passed: a restake may still come before it.
      if (!tip || tip.at <= at) return null;

      place(tip);
    }

    const block = height === null ? null : headerOf(read?.b);

    // A guess past the tip has no block: the tip read with it is the next one's end.
    if (block) place(block);
    else if (height !== null && after) return null;
  }

  return null;
}

/**
 * @param {string | null | undefined} text
 * @returns {SozuPoint | null}
 */
function pointRead(text) {
  try {
    const { at, height, stake, supply } = JSON.parse(String(text));

    return { at: Number(at), height: Number(height), stake: BigInt(stake), supply: BigInt(supply) };
  } catch {
    return null;
  }
}

/**
 * @param {{ archive: Pick<Archive, "query">, pool: string, at: number, anchors?: Iterable<{ height: number, at: number }>, cache?: FactCache }} options
 * @returns {Promise<SozuPoint | null>}
 */
export async function sozuPointAt({ anchors = [], archive, at, cache, pool }) {
  const id = String(pool ?? "").toLowerCase();

  if (!CONTRACT_ID.test(id) || !Number.isFinite(at)) return null;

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
    const tip = headerOf(listed?.tip);

    if (!tip || tip.at <= at) return null;
    const [restake] = ends
      .flatMap((_, i) => (Array.isArray(listed?.[`w${i}`]) ? listed[`w${i}`] : []))
      .map((each) => restakeOf(each, id))
      .filter((each) => each !== null)
      .filter((each) => each.at <= at)
      .sort((a, b) => b.height - a.height);

    if (!restake) return null;

    const point = pointOf((await archive.query(`query { e: contractEvents(height: ${restake.height}) { json } }`))?.e?.json, restake, id);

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
 *
 * @param {unknown} list The block's events, as the archive gives them
 * @returns {bigint | null}
 */
function paidToStakers(list) {
  const event = (Array.isArray(list) ? list : []).find((each) => each && each.reverted !== true && each.topic === "reward" && String(each.source ?? each.target ?? "").toLowerCase() === STAKE_CONTRACT);
  const hex = hexOf(event?.data);
  const end = hex.length / 2 - 8;

  if (end < 0) return null;

  // rkyv's vector, last: where its rewards start, from itself, and how many.
  const root = u64At(hex, end);
  const count = Number(root >> 32n);
  const start = end + Number(BigInt.asIntN(32, root));

  if (start < 0 || start + count * REWARD_BYTES !== end) return null;

  let paid = 0n;

  for (let i = 0; i < count; i += 1) {
    const at = start + i * REWARD_BYTES;
    const reason = Number.parseInt(hex.slice((at + REWARD_REASON_AT) * 2, (at + REWARD_REASON_AT) * 2 + 2), 16);

    if (reason > REWARD_OTHER) return null;
    if (reason !== REWARD_OTHER) paid += u64At(hex, at + REWARD_VALUE_AT);
  }

  return paid;
}

/**
 * The period native staking's pay is measured over at a tip: `days` of
 * blocks ending on the last whole day of them (8,640) an hour or more below
 * the tip, so every app that reads in that day reads the same blocks; and
 * the heights of the blocks it reads, fixed ones, one in each sixth of the
 * time, so the next day's period reads all of them but one at most.
 *
 * @param {number} tip
 * @param {number} days
 */
function nativePeriod(tip, days) {
  const end = Math.floor((tip - NATIVE_MARGIN) / BLOCKS_PER_DAY) * BLOCKS_PER_DAY;
  const start = end - days * BLOCKS_PER_DAY;
  const step = (days * BLOCKS_PER_DAY) / NATIVE_SAMPLES;
  const first = start + ((((step / 2 + NATIVE_OFFSET - start) % step) + step) % step);

  return { end, heights: Array.from({ length: NATIVE_SAMPLES }, (_, i) => first + i * step), start };
}

/**
 * What native staking paid over `days`, as the chain says: null where it
 * can't be read. Nothing here knows what's staked.
 *
 * @param {Pick<Archive, "query">} archive
 * @param {number} days
 * @param {number | bigint | null | undefined} tipHeight
 * @returns {Promise<NativeMeasure | null>}
 */
async function readNative(archive, days, tipHeight) {
  try {
    const tip = tipHeight === undefined || tipHeight === null ? Number((await archive.query("query { tip: block(height: -1) { header { height } } }"))?.tip?.header?.height) : Number(tipHeight);

    if (!Number.isSafeInteger(tip)) return null;

    const { end, heights, start } = nativePeriod(tip, days);

    if (start < 1) return null;

    const read = await archive.query(
      `query { a: block(height: ${start}) { header { height timestamp } } b: block(height: ${end}) { header { height timestamp } } ${heights.map((height, i) => `e${i}: contractEvents(height: ${height}) { json }`).join(" ")} }`
    );
    const paid = heights.map((_, i) => paidToStakers(read?.[`e${i}`]?.json)).filter((each) => each !== null);
    const from = { at: Number(read?.a?.header?.timestamp) * 1000, height: start };
    const to = { at: Number(read?.b?.header?.timestamp) * 1000, height: end };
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
 * @param {{ archive: Pick<Archive, "query">, provisioners: ReadonlyArray<{ amount?: unknown, eligibility?: unknown }>, tipHeight?: number | bigint | null, days?: number, network?: unknown, cache?: FactCache, maxAgeMs?: number, now?: number }} options
 * @returns {Promise<NativeRewards | null>}
 */
export async function nativeRewards({ archive, cache, days = GROWTH_DAYS, maxAgeMs = GROWTH_MAX_AGE_MS, network = "", now = Date.now(), provisioners, tipHeight }) {
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("A period is a whole number of days");

  // What 0.11 kept, over a period that moved with the tip, is under another key: read again.
  const key = `native-rewards2:${String(network)}:${days}`;
  const appTip = tipHeight === undefined || tipHeight === null ? null : Number(tipHeight);
  // The day of blocks the app's tip is in, where it says one: what was read of it is what would be read again.
  const period = appTip !== null && Number.isSafeInteger(appTip) ? nativePeriod(appTip, days).end : null;
  /** @param {string | null | undefined} text */
  const kept = (text) => {
    try {
      const { measure, readAt } = JSON.parse(String(text));
      const still = period === null ? now - readAt >= 0 && now - readAt < maxAgeMs : measure.to.height === period;

      return still ? { ...measure, perBlock: BigInt(measure.perBlock) } : null;
    } catch {
      return null;
    }
  };
  let measure = kept(cache?.get(key));

  if (!measure) {
    const reads = cache ? (nativeUnderWay.get(cache) ?? new Map()) : null;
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

    if (measure) cache?.set(key, JSON.stringify({ measure: { ...measure, perBlock: `${measure.perBlock}` }, readAt: now }));
  }

  if (!measure || !Array.isArray(provisioners)) return null;

  const staked = stakedNow(provisioners);
  const blocksAYear = ((measure.to.height - measure.from.height) * YEAR_MS) / (measure.to.at - measure.from.at);

  return staked > 0n ? { ...measure, rate: (Number(measure.perBlock) * blocksAYear) / Number(staked), staked } : null;
}

/**
 * What each figure of a position is called on Sozu's card, in the words both wallets show: what it earned so far
 * says it's before deposit fees, which the card shows on their own, as rewards by year's grown while held says it's
 * after them.
 */
export const POSITION_WORDS = Object.freeze({
  depositFees: "Deposit fees",
  depositFeesAbout: "Deposit fees, about",
  earned: "Rewards so far, before deposit fees",
  putIn: "Put in",
  stDusk: "stDUSK",
  takenOut: "Taken out",
  worthNow: "Worth now",
});

/**
 * @param {{ rows?: Iterable<ActivityRow> | null, status?: SozuStatusLike | null, facts?: ReadonlyMap<string, SozuFact> | null, complete?: boolean }} [input]
 * @returns {SozuPosition}
 */
export function sozuPosition({ complete = true, facts, rows, status } = {}) {
  const { balance, depositFee, stDusk } = readStatus(status);
  let putIn = 0n;
  let takenOut = 0n;
  /** @type {bigint | null} */
  let depositFees = 0n;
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

/**
 * @param {number | null | undefined} nativeRate
 * @param {unknown} rewardFee
 * @returns {number | null}
 */
const rateAfterFee = (nativeRate, rewardFee) =>
  sozuRateEstimate(typeof nativeRate === "number" && Number.isFinite(nativeRate) ? Math.round(nativeRate * 100) / 100 : null, /** @type {any} */ (rateOf(rewardFee)));

/**
 * @param {number | null | undefined} nativeRate
 * @param {SozuStatusLike | null | undefined} status
 * @param {SozuGrowth | null} [growth]
 * @returns {number | null}
 */
export const sozuRate = (nativeRate, status, growth) => growth?.rate ?? rateAfterFee(nativeRate, status?.fees?.reward);

/**
 * @param {{ amount: bigint | number | string, nativeRate?: number | null, status?: SozuStatusLike | null, growth?: SozuGrowth | null }} input
 * @returns {SozuYear}
 */
export function sozuYear({ amount, growth, nativeRate, status }) {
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
 * start, from one minute to the next.
 *
 * @param {ReadonlyArray<{ amount?: unknown }>} provisioners
 */
function stakedNow(provisioners) {
  let staked = 0n;

  for (const provisioner of provisioners) {
    const stake = typeof provisioner?.amount === "number" ? BigInt(Math.trunc(provisioner.amount)) : luxOf(provisioner?.amount);

    if (stake !== null && stake >= MINIMUM_STAKE_LUX) staked += stake;
  }

  return staked;
}

/**
 * The stake consensus counts at the tip, as `nativeRateEstimate` counts it,
 * and what a block pays it.
 *
 * @param {ReadonlyArray<{ amount?: unknown, eligibility?: unknown }>} provisioners
 * @param {number | bigint} tipHeight
 * @param {number} native
 */
function working(provisioners, tipHeight, native) {
  const tip = BigInt(tipHeight);
  let staked = 0n;

  for (const provisioner of provisioners) {
    const stake = typeof provisioner?.amount === "number" ? BigInt(Math.trunc(provisioner.amount)) : luxOf(provisioner?.amount);
    const eligibility = luxOf(provisioner?.eligibility);

    if (stake !== null && stake >= MINIMUM_STAKE_LUX && eligibility !== null && eligibility <= tip) staked += stake;
  }

  return { perBlock: (Number(staked) * native) / BLOCKS_PER_YEAR / Number(LUX_PER_DUSK), staked };
}

/**
 * What one stDUSK was worth, in DUSK, to four decimals; more where the two
 * ends would read the same.
 *
 * @param {{ stake: bigint, supply: bigint }} point
 * @param {number} decimals
 */
const valueOf = ({ stake, supply }, decimals) => {
  const scale = 10n ** BigInt(decimals);

  return Number((stake * scale + supply / 2n) / supply) / Number(scale);
};

/**
 * @param {{ nativeRate?: number | null, native?: NativeRewards | null, status?: SozuStatusLike | null, provisioners?: ReadonlyArray<{ amount?: unknown, eligibility?: unknown }> | null, tipHeight?: number | bigint | null, locale?: string, growth?: SozuGrowth | null }} input
 * @returns {string | null}
 */
export function sozuRateLine({ growth, locale = amountLocale(), native: measured, nativeRate, provisioners, status, tipHeight }) {
  /** @param {number} days */
  const period = (days) => (days === 1 ? "the last day" : `the last ${new Intl.NumberFormat(locale).format(days)} days`);

  if (growth) {
    const decimals = valueOf(growth.from, 4) === valueOf(growth.to, 4) ? 6 : 4;
    const value = new Intl.NumberFormat(locale, { maximumFractionDigits: decimals, minimumFractionDigits: decimals });

    return `stDUSK went from ${value.format(valueOf(growth.from, decimals))} to ${value.format(valueOf(growth.to, decimals))} DUSK over ${period(growth.days)}, after Sozu's share.`;
  }

  const read = provisioners && tipHeight !== null && tipHeight !== undefined;
  const native = measured?.rate ?? nativeRate ?? (read ? nativeRateEstimate({ provisioners: /** @type {any} */ (provisioners), tipHeight }) : null);

  if (typeof native !== "number" || !Number.isFinite(native)) return null;

  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 0, style: "percent" });
  const shown = percent.format(Math.round(native * 100) / 100);
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, notation: "compact" });
  /** @type {string} */
  let start = `About ${shown} a year across the network`;

  if (measured) {
    // What the chain paid, over the period it was measured.
    start = `${one.format(Number(measured.perBlock) / Number(LUX_PER_DUSK))} DUSK a block to stakers over ${period(measured.days)}, ${compact.format(Number(measured.staked / LUX_PER_DUSK))} DUSK staked now: about ${shown} a year`;
  } else if (read) {
    const { perBlock, staked } = working(/** @type {any} */ (provisioners), tipHeight, native);

    start = `${one.format(perBlock)} DUSK a block to stakers, ${compact.format(Number(staked / LUX_PER_DUSK))} DUSK staked now: about ${shown} a year`;
  }

  const fee = rateOf(status?.fees?.reward);
  const after = sozuRate(native, status);

  if (!fee || after === null) return `${start}, before Sozu's share.`;

  return `${start}. Less Sozu's ${feePercent(fee, locale)}: about ${percent.format(after)}, and a little over as it restakes rewards every hour.`;
}
