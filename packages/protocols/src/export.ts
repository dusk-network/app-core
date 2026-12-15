/**
 * An account's activity as the file an accountant or a crypto tax tool reads.
 *
 * The format is Koinly's universal CSV: `Date`, `Sent Amount`, `Sent Currency`,
 * `Received Amount`, `Received Currency`, `Fee Amount`, `Fee Currency`, `Net
 * Worth Amount`, `Net Worth Currency`, `Tag`, `Description`, `TxHash`, with
 * dates as `YYYY-MM-DD HH:mm:ss` in UTC, a point for decimals and no grouping
 * (https://support.koinly.io/en/articles/9489976-how-to-create-a-custom-csv-file-with-your-data).
 *
 * Why this one. Exchanges each write their own columns, and no tool's import
 * reads them all, so what's common is a tax tool's template. This one is what
 * others follow: Coinpanda's generic template has these columns, and explorers
 * and converters write it for their users, as cspr.live and binance2koinly do.
 * It alone of the tools' templates holds all an accountant asks for: sent,
 * received and fee each with its coin, a fiat value at the time, a tag, a free
 * description and the transaction's hash. CoinTracker's has no hash,
 * description or fiat value, and CoinLedger's no fiat value, and both take US
 * dates. A spreadsheet opens it as it opens an exchange's file: comma-separated
 * with a point for decimals, by Data > From Text/CSV where the language writes
 * a comma for decimals. It has no BOM unless asked for: Koinly has refused a
 * file's headers over one.
 *
 * Koinly ignores columns it doesn't know, so what it has no column for (whose
 * account it is, who the other side is, and whether it's a transfer between
 * the person's own profiles) sits to the right of its twelve.
 *
 * A token's transfer has its amount, currency and recipient in those same columns,
 * from the wallet's own record of it (`sent.asset`): the chain's row says only that
 * the contract was called.
 *
 * Each file is one wallet's view, as the format wants: a transfer between two
 * profiles is a withdrawal in one's file and a deposit in the other's, with
 * the same time, amount and hash, which Koinly merges into a transfer. It has
 * no tag for it: no tag is what keeps it from reading as income.
 *
 * @module
 */

import type { Archive } from "@dusk-network/archive";
import { amountLocale, displayText, formatDuskPlain } from "@dusk-network/primitives";

import type { ActivityRow } from "./activity.ts";
import { bridgeSenders, bridgedTo, migrationApprovals, migrationFacts, migrationsOf } from "./bridge/evm.ts";
import { networkOf, routesOf } from "./bridge/common.ts";
import type { BridgeNetwork, FactCache, FetchLike, MigrationApproval, MigrationEvm } from "./bridge/types.ts";
import { memoTextOf } from "./internal/moved.ts";
import { prop } from "./internal/util.ts";
import { sozuPointAt, sozuPosition, stDuskWorth, type SozuFact, type SozuStatusLike } from "./sozu.ts";

/** The file's columns: Koinly's universal twelve, then what it ignores. */
export const CSV_COLUMNS: ReadonlyArray<string> = Object.freeze([
  "Date",
  "Sent Amount",
  "Sent Currency",
  "Received Amount",
  "Received Currency",
  "Fee Amount",
  "Fee Currency",
  "Net Worth Amount",
  "Net Worth Currency",
  "Tag",
  "Description",
  "TxHash",
  "Account Name",
  "Account",
  "Counterparty Name",
  "Counterparty",
  "Internal Transfer",
  "Memo",
]);

/** A span of time, `from` included and `to` not, in milliseconds, and how a file's name says it. */
export type ExportPeriod = { from: number; to: number; label: string };

/** A profile: the name the person gave it (the file's `Account Name`, and its name), and its public account and shielded address. */
export type ExportProfile = { name?: string | null | undefined; account?: string | null | undefined; address?: string | null | undefined };

/** What one DUSK was worth at a time, in the export's currency: a decimal text or a number, or null where it isn't known. */
export type ExportPrice = (at: { coin: "DUSK"; at: number }) => number | string | bigint | null | undefined | Promise<number | string | bigint | null | undefined>;

/** What `accountingCsv` takes. */
export type ExportOptions = {
  /**
   * `/activity`'s rows of the account, all of them for the period; with
   * `evm`, every migration's payout from the period's start on too, as a
   * migration's fees go in the period of their own time, which may be before
   * their payout's; with `approvals` or `bridge`, its whole history, as an
   * approval or a revoke in the period can go with a migration before it,
   * and the addresses it bridged to are the person's.
   */
  rows: Iterable<ActivityRow>;
  /** The profile the file is of. */
  profile: ExportProfile;
  /** The person's other profiles: what moves between them is a transfer, not income. */
  profiles?: ReadonlyArray<ExportProfile> | undefined;
  /** The span the file holds; all of the rows, without one. */
  period?: ExportPeriod | undefined;
  /**
   * What one DUSK was worth at a time, in `currency`: a decimal text or a
   * number, or null where it isn't known. It's asked once for each time, and
   * a row whose price isn't known, or whose lookup rejects, has those columns
   * empty.
   */
  price?: ExportPrice | undefined;
  /** The fiat currency `price` answers in: "EUR" by default. */
  currency?: string | undefined;
  /** What each stake and unstake with Sozu did (`sozuFacts` of `/sozu`). */
  facts?: ReadonlyMap<string, SozuFact> | undefined;
  /**
   * Each migration's side on its own chain, by its hash (`migrationFacts` of
   * `/bridge`): a payout's migration has a line of what its own approval and
   * it paid in gas there, each at its own time and hash, of its EVM address;
   * with `evmAddresses`, only one sent from one of them.
   */
  evm?: ReadonlyMap<string, MigrationEvm> | undefined;
  /**
   * The EVM addresses the app knows as the person's own, as those it
   * connected, in any case, beside those the profile's rows say it bridged
   * DUSK to (`bridgedTo` of `/bridge`), which are the person's too: given, a
   * migration's gas is in the file only where one of them sent it, as anyone
   * can migrate to an account, as a customer to a shop's. Without it, and
   * without `bridge`, every migration's is.
   */
  evmAddresses?: Iterable<string> | null | undefined;
  /**
   * Include gas paid for approvals and revokes once, including unused approvals. Supply all
   * other profiles to attribute costs to the migration payout, the first profile to bridge
   * to the owner, or the first public account. `evmAddresses` restricts owners. Check
   * evm.`approvalsUnread` when attribution is uncertain.
   */
  approvals?: Iterable<MigrationApproval> | undefined;
  /**
   * Fetch missing migration costs and approvals for the profile’s known EVM addresses. The
   * cache keeps final facts. `approvalOf` can recover a spent approval when logs are
   * unavailable. The archive memo index ties owners without migrations to profiles.
   */
  bridge?: ExportBridge | null | undefined;
  /**
   * The person's own name for a counterparty, only when they asked for their
   * contact names to be in the file: it goes before a verified `.dusk` name
   * and the name typed for it, a profile's own name aside.
   */
  contactName?: ((counterparty: string) => string | null | undefined) | undefined;
  /** The network's name: the file's name says it, unless it's "mainnet". */
  network?: string | undefined;
  /** Starts the file with a UTF-8 BOM, for Excel to read its accents as it opens: without one by default, as Koinly has refused a file's headers over one. */
  bom?: boolean | undefined;
};

/** Where `accountingCsv` reads what the app doesn't give of migrations and approvals. */
export type ExportBridge = {
  network: BridgeNetwork;
  fetch?: FetchLike | undefined;
  rpcUrl?: string | undefined;
  cache?: FactCache | undefined;
  approvalOf?: ((migration: string) => string | null | undefined) | undefined;
  archive?: Pick<Archive, "query"> | undefined;
};

/** The file, its name, and what was left out of it. */
export type ExportResult = {
  /** The CSV's text, as UTF-8 writes it: a line for the columns, and CRLF after each. */
  csv: string;
  fileName: string;
  /** The lines in it, under the columns. */
  count: number;
  /**
   * The rows left out: on their way (`pending`), without a time or an outcome
   * looked up yet (`notRead`), and outside the period (`outOfPeriod`).
   */
  left: { pending: number; notRead: number; outOfPeriod: number };
  /** The lines whose price `price` didn't say; 0 without a `price`. */
  unpriced: number;
  /**
   * Lowercase accounts with booked gas fees and gaps in migration or approval history. An
   * error may mean incomplete attribution. Beyond or unread means older blocks were
   * unavailable. Coverage is reported for bridge reads only.
   */
  evm: {
    booked: string[];
    unread: { hash: string; chain: string }[];
    approvalsUnread: ApprovalUnread[];
  };
};

/** An owner whose approvals couldn't all be read, or whose file can't be told. */
export type ApprovalUnread = { owner: string; chain: string; state: "error" | "beyond" | "unread"; from: number | null };

/**
 * Rewards that reached the account, in whole lux, toward nothing: what's
 * under a lux is no reward; Sozu's, their deposit fees off, to the nearest
 * lux. And what they were worth in the currency `price` answers in, each at
 * its own time, to 8 decimals: the sum of those whose price is known (null
 * without a `price`), and how many aren't (`unpriced`).
 */
export type RewardsSum = { lux: bigint; worth: string | null; unpriced: number };

/** A calendar year's staking rewards: as they reached the account, and what Sozu's stDUSK grew while held. */
export type YearRewards = {
  year: number;
  /** Native staking's rewards claimed that year, as the file's `reward` lines. */
  claimed: RewardsSum;
  /**
   * Taken out by unstaking: what the stDUSK Sozu's unstakes that year gave
   * back was worth at their own rates, beyond what it cost on average
   * (average cost, deposit fees included): what it was worth at the rates it
   * was staked at, and the deposit fees those stakes paid. The pool's
   * rounding is aside, as the pool rounds what each stake mints and each
   * unstake pays by a lux or so, and the year's sum is to the nearest lux. A
   * stake and its unstake at one rate lost their deposit fee: a year can take
   * out less than nothing. Null where a stake or an unstake before one of
   * them isn't known (`facts` lacks it, or the history isn't `complete`).
   */
  sozu: RewardsSum | null;
  /**
   * Growth of held `stDUSK` after deposit fees, including realized gains or losses. Each
   * interval uses its ending price, with year boundaries valued at the prior year’s last
   * moment. Missing history, current valuation or boundary rates yield null.
   */
  sozuGrown: RewardsSum | null;
  /**
   * The year's newest stakes and unstakes with Sozu, of the last
   * `FACTS_WAIT_MS`, whose facts aren't in `facts` yet, as the archive lists a
   * transaction's events a little after its block: left out until they are,
   * so `sozu` and `sozuGrown` are what they were before them, to show while
   * they're read again (`sozuFacts` of `/sozu`, a little later), rather than
   * that they couldn't be read. 0 for none.
   */
  reading: number;
};

/** Sozu's status as read now, with the pool it names. */
export type RewardsStatus = SozuStatusLike & { contracts?: { pool?: string | null | undefined } | null | undefined };

/** What `rewardsByYear` takes. */
export type RewardsOptions = {
  rows: Iterable<ActivityRow>;
  facts?: ReadonlyMap<string, SozuFact> | undefined;
  price?: ExportPrice | undefined;
  timeZone?: string | undefined;
  complete?: boolean | undefined;
  /** Sozu's status as read now (`readSozuStatus` of `/sozu`, or the extension's): what the stDUSK held is worth now, and the pool (`contracts.pool`), else the one the rows called. */
  status?: RewardsStatus | null | undefined;
  /** The archive the rate at each new year is read from. */
  archive?: Pick<Archive, "query"> | undefined;
  /** A `Map` of text does: each new year's rate, once read. */
  cache?: FactCache | undefined;
  /** The clock, in milliseconds: when what's held is worth what the status says. */
  now?: number | undefined;
};

const DUSK = "DUSK";
const ST_DUSK = "stDUSK";
const LUX_DECIMALS = 9;
/** The decimals of every value in fiat: one precision, from a fraction of a cent up. */
const WORTH_DECIMALS = 8;
// The most a token's decimals can be, as a contract's `u8` has them.
const MAX_TOKEN_DECIMALS = 255;
const BOM = "\ufeff";

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

/** How far ahead of UTC a zone is at a moment, in milliseconds. */
function offsetAt(at: number, timeZone: string | undefined): number {
  const parts = new Map<string, number>();

  for (const part of new Intl.DateTimeFormat("en-US", { day: "numeric", hour: "numeric", hourCycle: "h23", minute: "numeric", month: "numeric", second: "numeric", timeZone, year: "numeric" }).formatToParts(at)) {
    parts.set(part.type, Number(part.value));
  }

  const of = (type: string): number => parts.get(type) ?? NaN;

  return Date.UTC(of("year"), of("month") - 1, of("day"), of("hour"), of("minute"), of("second")) - Math.floor(at / 1000) * 1000;
}

/** The moment a day starts in a zone; `month` from 1. */
function dayStart(year: number, month: number, day: number, timeZone: string | undefined): number {
  const utc = Date.UTC(year, month - 1, day);
  const DAY = 86_400_000;
  // The zone's offset on either side of the day, as a clock change at midnight
  // can skip that midnight or have it twice: the first moment of that very day.
  const moments = [utc - offsetAt(utc - DAY, timeZone), utc - offsetAt(utc + DAY, timeZone)].filter((at) => {
    const local = new Date(at + offsetAt(at, timeZone));

    return local.getUTCFullYear() === new Date(utc).getUTCFullYear() && local.getUTCMonth() === new Date(utc).getUTCMonth() && local.getUTCDate() === new Date(utc).getUTCDate();
  });

  return moments.length ? Math.min(...moments) : utc - offsetAt(utc, timeZone);
}

/**
 * A quarter of a year, 1 to 4, on the clock of `timeZone` (the device's, unless
 * given), as a quarter's payments are counted there. A RangeError for anything else.
 */
export function quarterPeriod(year: number, quarter: number, { timeZone }: { timeZone?: string | undefined } = {}): ExportPeriod {
  if (!Number.isSafeInteger(year) || ![1, 2, 3, 4].includes(quarter)) throw new RangeError("A quarter is a year, and 1, 2, 3 or 4");

  const first = (quarter - 1) * 3 + 1;

  return { from: dayStart(year, first, 1, timeZone), label: `${year}-q${quarter}`, to: dayStart(year, first + 3, 1, timeZone) };
}

/**
 * From one day to another, both whole, written "2026-10-01", on the clock of
 * `timeZone` (the device's, unless given). A RangeError for anything else.
 */
export function datesPeriod(from: string, to: string, { timeZone }: { timeZone?: string | undefined } = {}): ExportPeriod {
  const day = (text: string): [number, number, number] => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));

    if (!match) throw new RangeError("A day is written 2026-10-01");

    const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const real = new Date(Date.UTC(year, month - 1, date));

    if (real.getUTCMonth() !== month - 1 || real.getUTCDate() !== date) throw new RangeError(`There's no day ${text}`);

    return [year, month, date];
  };
  const [fromYear, fromMonth, fromDay] = day(from);
  const [toYear, toMonth, toDay] = day(to);
  const period = { from: dayStart(fromYear, fromMonth, fromDay, timeZone), label: `${from}-to-${to}`, to: dayStart(toYear, toMonth, toDay + 1, timeZone) };

  if (period.to <= period.from) throw new RangeError("The last day is after the first");

  return period;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/**
 * A line of the file, before its value in fiat.
 *
 * `valued` is the DUSK it's worth, null for what isn't DUSK. `sentDecimals` is a
 * token's own, and `counterparty` who it went to where that isn't the row's. A
 * line of another chain's has its own time, hash, account and memo.
 */
type Line = {
  sent?: bigint;
  sentCoin?: string;
  sentDecimals?: number;
  received?: bigint;
  receivedCoin?: string;
  fee?: bigint | null;
  tag?: string;
  words: string;
  valued: bigint | null;
  counterparty?: string | undefined;
  partyName?: string;
  at?: number;
  hash?: string;
  account?: string;
  accountName?: string;
  memo?: string;
};

/** What the wallet's own record says a call to a token did. */
type Token = { decimals: number; isMax: boolean; op: "transfer" | "approve"; party: string | undefined; symbol: string; units: bigint };

/** What one DUSK was worth, as digits. */
type Price = { digits: bigint; places: number };

/** A row with its time. */
type TimedRow = ActivityRow & { time: number };

const feeLine = (lux: bigint, words: string): Line => ({ sent: lux, sentCoin: DUSK, tag: "cost", valued: lux, words });

const moved = (row: ActivityRow): Line =>
  row.direction === "in" ? { received: row.value, receivedCoin: DUSK, valued: row.value, words: "" } : { sent: row.value, sentCoin: DUSK, valued: row.value, words: "" };

/**
 * A line of what a row moved under a tag the format skips on import, with its
 * fee on a line of its own, which stays in.
 */
const skipped = (row: ActivityRow, tag: string, words: string, fee: bigint | null): Line[] => [{ ...moved(row), tag, words }, ...(fee ? [feeLine(fee, `Network fee: ${words}`)] : [])];

const sozuWord = (row: ActivityRow): string => (row.sozu === "stake" ? "Staked with Sozu" : row.sozu === "unstake" ? "Unstaked from Sozu" : "");

/** What one stDUSK was worth when a stake or an unstake went through, in DUSK. */
function rateWords(fact: SozuFact): string {
  const worth = stDuskWorth(fact.pool);

  return worth === null ? "" : `1 stDUSK = ${formatDuskPlain(worth)} DUSK`;
}

/**
 * The lines a stake or an unstake with Sozu makes: a trade of DUSK and stDUSK
 * where its stDUSK is known, as the format records a token received for what
 * was staked; else what it moved, under the staking tags.
 */
function sozuLines(row: ActivityRow, fact: SozuFact | undefined, fee: bigint | null): Line[] {
  const stake = row.sozu === "stake";

  if (!fact) return skipped(row, stake ? "stake" : "unstake", `${sozuWord(row)}, its stDUSK not read`, fee);

  const deposit = fact.fee > 0n ? `, deposit fee ${formatDuskPlain(fact.fee)} DUSK` : "";
  const words = `${sozuWord(row)}${deposit}, ${rateWords(fact)}`;

  return stake
    ? [{ fee, received: fact.stDusk, receivedCoin: ST_DUSK, sent: row.value, sentCoin: DUSK, valued: row.value, words }]
    : [{ fee, received: row.value, receivedCoin: DUSK, sent: fact.stDusk, sentCoin: ST_DUSK, valued: row.value, words }];
}

/**
 * The lines of a transfer with one of the bridge's accounts. One out to
 * another chain sends what reached it there, and pays the bridge's fee as a
 * fee, beside the network's: what's sent is what a tax tool matches with
 * what came in on the other side.
 */
function routeLines(row: ActivityRow, route: NonNullable<ActivityRow["route"]>, fee: bigint | null): Line[] {
  const chain = route.chain?.name ?? route.id;

  if (row.direction === "in") return [{ ...moved(row), fee, words: `From ${chain}` }];
  if (route.kind !== "service") return [{ ...moved(row), fee, words: `To ${chain}` }];

  // What the bridge keeps: its fee, or all of what was sent where that's less.
  const kept = row.value < route.feeLux ? row.value : route.feeLux;
  const sent = row.value - kept;

  return [{ fee: fee === null ? kept : fee + kept, sent, sentCoin: DUSK, valued: sent, words: `To ${chain}, bridge fee ${formatDuskPlain(kept)} DUSK` }];
}

/** The lines of a call to DuskEVM's bridge or Portal. */
function bridgeLines(row: ActivityRow, bridge: NonNullable<ActivityRow["bridge"]>, fee: bigint | null): Line[] {
  if (bridge.step === "deposit") return [{ ...moved(row), fee, words: `To DuskEVM${bridge.to ? ` ${bridge.to}` : ""}` }];
  if (bridge.step === "withdrawal") return [{ ...moved(row), fee, words: "From DuskEVM" }];

  const words = bridge.step === "proof" ? "Proof of a DuskEVM withdrawal" : bridge.step === "claim" ? "Claim of a DuskEVM withdrawal" : "Call of DuskEVM's bridge";

  return fee ? [feeLine(fee, words)] : [];
}

/**
 * The lines of a migration's side on its own chain, for the payout on Dusk it
 * was paid with: the gas its own approval and it paid there, in that chain's
 * coin, each at its own time and hash, of the address that sent it, as costs.
 * What it moved is the payout's line.
 */
function evmLines(row: ActivityRow, fact: MigrationEvm | undefined): Line[] {
  const { route } = row;

  if (fact?.state !== "mined" || !fact.from || fact.at === null || route?.kind !== "migration") return [];

  const chain = route.chain?.name ?? route.id;
  const decimals = route.chain?.currency?.decimals ?? 18;
  const base = { account: fact.from, accountName: chain, counterparty: String(route.contract ?? "").toLowerCase() || undefined, memo: "", partyName: "", sentCoin: fact.coin, sentDecimals: decimals, tag: "cost", valued: null };
  const lines: Line[] = [];

  if (fact.approvalState === "found" && fact.approval?.gasWei && fact.approval.at !== null) {
    lines.push({ ...base, at: fact.approval.at, hash: fact.approval.hash, sent: fact.approval.gasWei, words: `Network fee on ${chain}: approval for a migration to Dusk` });
  }

  if (fact.gasWei) {
    const movedHere = fact.lux === null ? "" : ` of ${formatDuskPlain(fact.lux)} ${route.chain?.tokenLabel ?? DUSK}`;

    lines.push({ ...base, at: fact.at, hash: fact.hash, sent: fact.gasWei, words: `Network fee on ${chain}: migration${movedHere} to Dusk` });
  }

  return lines;
}

/** What an approval that's no migration's own did, after "approval for a migration to Dusk". */
const APPROVAL_WORDS: Readonly<Record<MigrationApproval["state"], string>> = Object.freeze({ open: ", not used yet", revoke: ", revoked", spent: "", uncertain: "", unused: ", never used" });

/**
 * The line of an approval or a revoke of a migration's contract on its own
 * chain: the gas it paid there, at its own time and hash, of the address that
 * sent it, as a cost.
 */
const approvalLine = ({ chain, coin, contract, decimals, hash, owner, state }: MigrationApproval, at: number, gasWei: bigint): Line => ({
  account: owner,
  accountName: chain,
  at,
  counterparty: contract,
  hash,
  memo: "",
  partyName: "",
  sent: gasWei,
  sentCoin: coin,
  sentDecimals: decimals,
  tag: "cost",
  valued: null,
  words: `Network fee on ${chain}: ${state === "revoke" ? "approval for migrations to Dusk revoked" : `approval for a migration to Dusk${APPROVAL_WORDS[state]}`}`,
});

/** What a contract call is, in words. */
function callWords(row: ActivityRow): string {
  const named = row.nameCall;

  if (named) return `${named.name ? `${named.name}: ` : ""}${named.kind}`;

  // A token's transfer this wallet has no record of: the chain's row doesn't say what it moved.
  if (/^transfer(_from)?$/.test(row.fnName ?? "")) return `Call ${row.fnName}, which may have moved a token: its amount isn't in this wallet's record`;

  return row.fnName ? `Call ${row.fnName}` : "Contract call";
}

/** An amount with a point and no grouping, exact to its decimals. */
function plainUnits(units: bigint, decimals: number): string {
  const digits = units.toString().padStart(decimals + 1, "0");
  const point = digits.length - decimals;
  const fraction = digits.slice(point).replace(/0+$/, "");

  return `${digits.slice(0, point)}${fraction ? `.${fraction}` : ""}`;
}

/**
 * What the wallet's own record says a call to a token did. Null for a record
 * that isn't one, or whose amount can't be read: no amount is made up.
 */
function tokenOf(row: ActivityRow): Token | null {
  const asset = row.sent?.asset;
  const op = String(prop(asset, "op") ?? "").toLowerCase();
  const units = String(prop(asset, "valueUnits") ?? prop(asset, "value") ?? "");
  const decimals = prop(asset, "decimals");

  if (row.kind !== "contract_call" || prop(asset, "type") !== "DRC20" || (op !== "transfer" && op !== "approve")) return null;
  if (typeof decimals !== "number" || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS || !/^\d+$/.test(units)) return null;

  return {
    decimals,
    isMax: prop(asset, "isMax") === true,
    op,
    party: String((op === "approve" ? prop(asset, "spender") : prop(asset, "to")) ?? "").trim() || undefined,
    symbol: String(prop(asset, "symbol") ?? "").trim() || row.contractId || "Token",
    units: BigInt(units),
  };
}

/**
 * The lines of a call to a token: a transfer as what it moved, to whom, and an
 * allowance or a transfer that moved nothing as its fee, saying what it was. What
 * a token moved has no value in DUSK.
 */
function tokenLines(row: ActivityRow, { decimals, isMax, op, party, symbol, units }: Token, { fee, own, self }: { fee: bigint | null; own: ReadonlyMap<string, string>; self: ReadonlySet<string> }): Line[] {
  const contract = row.contractId ? `, contract ${row.contractId}` : "";
  // DUSK the call itself moved, as a deposit with a token's call, whatever the token did.
  const native = row.value > 0n ? [{ ...moved(row), words: callWords(row) }] : [];
  const onlyFee = (words: string): Line[] => [...(fee ? [{ ...feeLine(fee, words), counterparty: party }] : []), ...native];

  if (op === "approve") {
    const allowed = isMax ? `Unlimited allowance of ${symbol}` : units === 0n ? `Allowance of ${symbol} removed` : `Allowance of ${plainUnits(units, decimals)} ${symbol}`;

    return onlyFee(`${allowed}${contract}`);
  }

  if (party && self.has(party)) return onlyFee(`Transfer of ${symbol} to the account itself`);
  if (units === 0n) return onlyFee(`Transfer of no ${symbol}${contract}`);

  const other = party ? own.get(party) : undefined;

  return [{ counterparty: party, fee, sent: units, sentCoin: symbol, sentDecimals: decimals, valued: null, words: `Transfer of ${symbol}${other ? ` to own profile ${other}` : ""}${contract}` }, ...native];
}

/**
 * The lines one row of an account's activity makes: most make one. An outcome
 * the chain says failed moved nothing, and its fee stands alone. What's only
 * a fee, a call that moved nothing as it is, is the format's `cost`, and a
 * transfer between the profile's own balances moves nothing either.
 */
function linesOf(
  row: ActivityRow,
  { address, facts, own, self }: { own: ReadonlyMap<string, string>; self: ReadonlySet<string>; address: boolean; facts: ReadonlyMap<string, SozuFact> | undefined }
): Line[] {
  const { fee } = row;
  const onlyFee = (words: string): Line[] => (fee ? [feeLine(fee, words)] : []);
  const other = row.counterparty && !self.has(row.counterparty) ? own.get(row.counterparty) : undefined;

  if (row.status === "failed") return onlyFee(`Failed: ${sozuWord(row) || (row.kind === "contract_call" ? callWords(row) : "transfer")}`);

  const token = tokenOf(row);

  if (token) return tokenLines(row, token, { fee, own, self });
  if (row.sozu) return sozuLines(row, facts?.get(row.hash), fee);
  if (row.kind === "stake") return skipped(row, "stake", "Native stake", fee);
  if (row.kind === "unstake") return skipped(row, "unstake", "Native unstake", fee);
  if (row.kind === "withdraw_reward") return [{ ...moved(row), fee, tag: "reward", words: "Staking rewards claimed" }];

  if (row.kind === "shield" || row.kind === "unshield") {
    const word = row.kind === "shield" ? "Shield" : "Unshield";
    // A shield to the profile's own address, where the app says which that is,
    // and an unshield the profile's shielded history has. A shield received
    // from anyone else is money coming in.
    const fromElsewhere = row.direction === "in" && !(row.counterparty && self.has(row.counterparty));
    const within = row.kind === "shield" ? !fromElsewhere && (!address || !row.counterparty || self.has(row.counterparty)) : row.privacy === "shielded";

    return within
      ? onlyFee(`${word} of ${formatDuskPlain(row.value)} DUSK, within the profile`)
      : [{ ...moved(row), fee, words: other ? `${word} ${row.direction === "in" ? "from" : "to"} own profile ${other}` : word }];
  }

  if (row.bridge) return bridgeLines(row, row.bridge, fee);
  if (row.route) return routeLines(row, row.route, fee);
  if (row.direction === "self") return onlyFee("Transfer to the account itself");
  if (row.value === 0n) return onlyFee(row.kind === "contract_call" ? callWords(row) : "Transfer of nothing");

  const words = other ? `Transfer ${row.direction === "in" ? "from" : "to"} own profile ${other}` : row.kind === "contract_call" ? callWords(row) : "";

  return [{ ...moved(row), fee, words }];
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

/** A field of the file, quoted when it holds a separator, a quote or a line break. */
function field(value: unknown): string {
  const text = String(value ?? "");

  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Text someone else chose, as a memo or a name: nothing in it hides or
 * reorders what it says, line breaks aside, and it's never read as a formula.
 */
function textField(value: unknown): string {
  const { text } = displayText(value ?? "", { lineBreaks: true });

  return field(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
}

const dateOf = (at: number): string => new Date(at).toISOString().slice(0, 19).replace("T", " ");

/** An amount: in DUSK, or in a token's own decimals where given. */
function amountOf(units: bigint | null | undefined, decimals?: number): string {
  if (units === undefined || units === null) return "";

  return decimals === undefined ? formatDuskPlain(units) : plainUnits(units, decimals);
}

/** A price as digits: its text, a number's in full, or null for what isn't one. */
function priceOf(price: unknown): Price | null {
  const text = typeof price === "number" ? (Number.isFinite(price) ? price.toFixed(12) : "") : typeof price === "bigint" ? price.toString() : String(price ?? "").trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);

  if (!match) return null;

  const fraction = (match[2] ?? "").slice(0, 18);

  return { digits: BigInt(`${match[1] ?? ""}${fraction}`), places: fraction.length };
}

/** What an amount of DUSK comes to at a price, in units of `WORTH_DECIMALS`, rounded half up. */
const worthUnits = (lux: bigint, { digits, places }: Price): bigint => {
  const scale = 10n ** BigInt(LUX_DECIMALS + places);

  return (lux * digits * 10n ** BigInt(WORTH_DECIMALS) + scale / 2n) / scale;
};

/**
 * Units of `WORTH_DECIMALS` as the file writes them: every value to the same
 * 8 decimals, a cent's worth or a fraction of one.
 */
function worthText(units: bigint): string {
  const size = units < 0n ? -units : units;
  const step = 10n ** BigInt(WORTH_DECIMALS);

  return `${units < 0n ? "-" : ""}${size / step}.${(size % step).toString().padStart(WORTH_DECIMALS, "0")}`;
}

const worthOf = (lux: bigint, price: Price): string => worthText(worthUnits(lux, price));

/**
 * A price lookup that asks once for each time: what one DUSK was worth then,
 * as digits, or null where `price` doesn't say or its lookup fails.
 */
function pricesOf(price: ExportPrice | undefined): (at: number) => Promise<Price | null> {
  const asked = new Map<number, Promise<Price | null>>();

  return (at) => {
    let known = asked.get(at);

    if (!known) {
      known = Promise.resolve()
        .then(() => price?.({ at, coin: DUSK }))
        .then(priceOf, () => null);
      asked.set(at, known);
    }

    return known;
  };
}

/** A profile's name in a file's name: its letters and digits, without accents. */
function slugOf(name: unknown): string {
  const plain = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");

  return Array.from(
    plain
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
  )
    .slice(0, 60)
    .join("")
    .replace(/-+$/, "");
}

/** The profile's activity in the period, as a file. */
export async function accountingCsv({
  approvals,
  bom = false,
  bridge,
  contactName,
  currency = "EUR",
  evm,
  evmAddresses,
  facts,
  network,
  period,
  price,
  profile,
  profiles = [],
  rows,
}: ExportOptions): Promise<ExportResult> {
  const account = String(profile?.account ?? "");
  const all = [...(rows ?? [])];
  // The EVM addresses this profile bridged DUSK to, as its rows say: the person's own.
  const bridged = bridgedTo(all);
  // And those the app knows as the person's, where it gives them, as both wallets do: anyone can migrate to an account.
  const given = evmAddresses === undefined || evmAddresses === null ? (bridge ? [] : null) : [...evmAddresses];
  const ownEvm = given === null ? null : new Set([...given.map((address) => String(address ?? "").toLowerCase()), ...bridged]);
  // The migrations this profile's rows were paid for: an approval or a revoke that goes with one of them is this file's.
  const paidHere = new Set(migrationsOf(all).map(({ hash }) => hash));
  // Each migration's side on its own chain and the person's approvals and revokes there, read here where the app doesn't give them.
  const reads = bridge && ownEvm?.size ? bridge : null;
  const asked = migrationsOf(period ? all.filter(({ time }) => typeof time === "number" && time >= period.from) : all).map((migration) => ({
    ...migration,
    approval: reads?.approvalOf?.(migration.hash) ?? null,
  }));
  // Whether each migration's side couldn't be read at all.
  let factsFailed = false;
  const approvalsUnread: ApprovalUnread[] = [];
  /** A route's chain, by its ID. */
  const chainNamed = (id: string | null | undefined): string => {
    try {
      return String(routesOf(networkOf(reads?.network)).find((route) => route.id === id)?.chain?.name ?? id ?? "");
    } catch {
      return String(id ?? "");
    }
  };
  const evmFacts: ReadonlyMap<string, MigrationEvm> | undefined =
    evm ??
    (reads && asked.length
      ? await migrationFacts({ cache: reads.cache, fetch: reads.fetch, migrations: asked, network: reads.network, rpcUrl: reads.rpcUrl }).catch(() => {
          factsFailed = true;

          return new Map<string, MigrationEvm>();
        })
      : undefined);
  // The approvals and revokes, and what of them couldn't be read: an owner's that failed, or that stop at a block, as
  // their read windows did or the RPC keeps nothing older. None of theirs is left out without a word.
  const approvalsRead =
    approvals ??
    (reads && ownEvm
      ? await migrationApprovals({ cache: reads.cache, fetch: reads.fetch, network: reads.network, owners: ownEvm, rpcUrl: reads.rpcUrl }).then(
          ({ approvals: found, reads: done }) => {
            for (const read of done) if (read.state !== "read") approvalsUnread.push({ chain: chainNamed(read.route), from: read.from, owner: read.owner, state: read.state });

            return found;
          },
          (): MigrationApproval[] => {
            for (const owner of ownEvm) approvalsUnread.push({ chain: "", from: null, owner, state: "error" });

            return [];
          }
        )
      : undefined);
  // The file of an approval or a revoke whose owner sent no migration: the profile of the person's that bridged DUSK to
  // that owner first, as the archive's memo index lists the transfers naming it; where none did, as an address only
  // connected, their first profile, by its public account. The same profile, whichever of theirs is exported. With no
  // other profile of theirs given, this file is their only one, and has it, with a public account or not.
  const others = profiles.some((each) => typeof each?.account === "string" && each.account !== "" && each.account !== account);
  const people = [...new Set([profile?.account, ...profiles.map((each) => each?.account)].flatMap((id) => (typeof id === "string" && id !== "" ? [id] : [])))].sort();
  const approvalList: MigrationApproval[] = [...(approvalsRead ?? [])];
  const unmigrated = [...new Set(approvalList.filter((approval) => !approval.migration && (!ownEvm || ownEvm.has(approval.owner))).map((approval) => approval.owner))];
  const chainOf = (owner: string): string => String(approvalList.find((approval) => approval.owner === owner)?.chain ?? "");
  // The profile of the person's that bridged DUSK out to each such owner first, as the memo index lists it: that profile's
  // rows say so, and it reads that owner. Null where the index couldn't be read.
  let bridgedFirst: Map<string, string> | null = new Map();

  if (unmigrated.length && others && reads?.archive) {
    const senders = await bridgeSenders({ addresses: unmigrated, archive: reads.archive, network: reads.network }).catch(() => null);

    if (!senders) bridgedFirst = null;
    else {
      for (const [owner, list] of senders) {
        const first = list.find((each) => people.includes(each.sender));

        if (first) bridgedFirst.set(owner, first.sender);
      }
    }
  }

  const firstFound = bridgedFirst;
  const homeOf = (owner: string): string | null | undefined => (firstFound ? (firstFound.get(owner) ?? people[0]) : null);

  // One booked here, or by the profile the index says bridged to it, which reads it, needs no word. Any other this profile
  // knows of may be another's to book that never reads it, as the first profile, by an address only this one's rows or
  // the app here give, or a deposit to DuskEVM the index doesn't list: whose file it is can't be told, and it's said.
  if (others) {
    for (const owner of unmigrated) {
      if (homeOf(owner) !== account && !firstFound?.has(owner)) approvalsUnread.push({ chain: chainOf(owner), from: null, owner, state: "error" });
    }
  }

  const self: ReadonlySet<string> = new Set([profile?.account, profile?.address].flatMap((id) => (typeof id === "string" && id !== "" ? [id] : [])));
  const own = new Map<string, string>();

  for (const each of [...profiles, ...(profile ? [profile] : [])]) {
    for (const id of [each?.account, each?.address]) if (typeof id === "string" && id !== "" && each?.name) own.set(id, String(each.name));
  }

  const left = { notRead: 0, outOfPeriod: 0, pending: 0 };
  const priceAt = pricesOf(price);
  let unpriced = 0;
  const chronological = [...all].sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  // The EVM addresses whose gas the file has, and the migrations whose side on their own chain couldn't be read.
  const evmBooked = new Set<string>();
  const evmUnread: { hash: string; chain: string }[] = [];
  const written: { at: number; text: string }[] = [];
  let count = 0;
  // The transactions on another chain a migration's own lines have: an approval among them is booked once.
  const booked = new Set<string>();
  const inPeriod = (at: number): boolean => !period || (at >= period.from && at < period.to);

  /** Writes a line, of a row where it's one's, in the period of its own time. */
  const write = async (line: Line, row: ActivityRow | null): Promise<void> => {
    const at = line.at ?? row?.time;

    if (typeof at !== "number" || !inPeriod(at)) return;
    // A line of another chain's names its EVM address as its account.
    if (line.account) evmBooked.add(line.account);

    // A token's own line says who it went to, or that it isn't known: never the contract called.
    const ownParty = "counterparty" in line;
    const party = ownParty ? line.counterparty : row?.counterparty;
    const internal = party && !self.has(party) ? own.get(party) : undefined;
    // The person's own names first, where they asked for them: their contact's over a verified .dusk name.
    const name = line.partyName ?? internal ?? ((party && contactName?.(party)) || null) ?? (ownParty ? null : row?.counterpartyName) ?? (ownParty && !party ? null : row?.toName) ?? "";
    const memo = line.memo ?? row?.memo ?? "";
    const unit = price && line.valued !== null ? await priceAt(at) : null;

    if (price && !unit) unpriced += 1;

    written.push({
      at,
      text: [
        field(dateOf(at)),
        field(amountOf(line.sent, line.sentDecimals)),
        line.sent === undefined ? "" : textField(line.sentCoin),
        field(amountOf(line.received)),
        field(line.received === undefined ? "" : line.receivedCoin),
        field(amountOf(line.fee)),
        field(line.fee ? DUSK : ""),
        field(unit && line.valued !== null ? worthOf(line.valued, unit) : ""),
        field(unit ? currency : ""),
        field(line.tag ?? ""),
        textField([line.words, memo].filter(Boolean).join(" · ")),
        field(line.hash ?? row?.hash),
        textField(line.accountName ?? profile?.name ?? ""),
        field(line.account ?? account),
        textField(name),
        textField(party ?? ""),
        field(internal ? "yes" : ""),
        textField(memo),
      ].join(","),
    });
    count += 1;
  };

  for (const row of chronological) {
    // Never on the chain, so it never happened.
    if (row.dropped) continue;

    if (row.status === "pending" || row.status === "unknown") {
      left[row.status === "pending" ? "pending" : "notRead"] += 1;
      continue;
    }

    if (row.time === null || row.incomplete) {
      left.notRead += 1;
      continue;
    }

    // A migration's side on its own chain, with the payout it was paid with: named by its memo, as text,
    // and, where the app gives the person's EVM addresses, sent from one of them. Another's gas is no cost of theirs.
    const paidFor = row.route?.kind === "migration" && row.direction === "in" ? (memoTextOf(row) ?? "").toLowerCase() : "";
    const fact = paidFor ? evmFacts?.get(paidFor) : undefined;
    const migration = !ownEvm || (fact?.from && ownEvm.has(fact.from.toLowerCase())) ? fact : undefined;
    const unreadHere = fact?.state === "pending" || fact?.state === "error" || (factsFailed && !fact && paidHere.has(paidFor));

    if (unreadHere && (!period || row.time >= period.from)) evmUnread.push({ chain: String(row.route?.chain?.name ?? row.route?.id ?? ""), hash: paidFor });
    const rowIn = inPeriod(row.time);
    const evmOwn = evmLines(row, migration);

    for (const line of evmOwn) booked.add(String(line.hash));

    // Each line goes in the period of its own time: a migration's fees on its
    // own chain may be in one before its payout's, the rest of a row in its.
    if (!rowIn) {
      left.outOfPeriod += 1;
      if (!migration) continue;
    }

    for (const line of [...evmOwn, ...(rowIn ? linesOf(row, { address: Boolean(profile?.address), facts, own, self }) : [])]) await write(line, row);
  }

  // The approvals and revokes on a migration's own chain that no migration's lines have, each once, in the file
  // of the profile its migration paid: one of an owner who sent none, as above.
  for (const approval of approvalList) {
    const here = approval.migration ? paidHere.has(approval.migration) : !others || (account !== "" && homeOf(approval.owner) === account);
    const { at, gasWei } = approval;

    if (here && !booked.has(approval.hash) && at !== null && gasWei !== null && (!ownEvm || ownEvm.has(approval.owner))) await write(approvalLine(approval, at, gasWei), null);
  }

  const slug = slugOf(profile?.name) || "profile";
  const on = network && String(network).toLowerCase() !== "mainnet" ? `-${slugOf(network)}` : "";

  return {
    count,
    // Oldest first, as a migration's lines on its own chain come before its payout.
    csv: `${bom ? BOM : ""}${[CSV_COLUMNS.map(field).join(","), ...written.sort((a, b) => a.at - b.at).map((line) => line.text)].join("\r\n")}\r\n`,
    evm: { approvalsUnread, booked: [...evmBooked], unread: evmUnread },
    fileName: `dusk-${slug}${on}-${period?.label ?? "all"}.csv`,
    left,
    unpriced,
  };
}

// ---------------------------------------------------------------------------
// Rewards by year
// ---------------------------------------------------------------------------

/**
 * What each of a year's rewards is called, in the words both wallets show:
 * "Native staking, claimed" (`claimed`), "Sozu, grown while held, after
 * deposit fees" (`sozuGrown`) and "Sozu, taken out by unstaking" (`sozu`).
 * Grown while held says it's after deposit fees, as Sozu's card says its
 * rewards so far are before them and shows the fees on their own
 * (`POSITION_WORDS` of `/sozu`), so the two figures explain each other.
 */
export const REWARD_WORDS: Readonly<{ claimed: "Native staking, claimed"; sozuGrown: "Sozu, grown while held, after deposit fees"; sozu: "Sozu, taken out by unstaking" }> = Object.freeze({
  claimed: "Native staking, claimed",
  sozu: "Sozu, taken out by unstaking",
  sozuGrown: "Sozu, grown while held, after deposit fees",
});

/**
 * The one line both wallets show under a year's rewards: that taken out by
 * unstaking is part of grown while held, not more on top of it, and how
 * both are counted: average cost, deposit fees included.
 */
export const REWARDS_COUNTED = "Taken out by unstaking is part of grown while held: both count stDUSK at its average cost, deposit fees included.";

/** The minus sign amounts are shown with, as `/amounts` writes a negative one. */
const MINUS = "\u2212";

/** Digits as `Intl.NumberFormat` reads them exactly. */
const isNumeric = (text: string): text is `${number}` => /^-?\d+(?:\.\d+)?$/.test(text);

/**
 * What a year's rewards were worth, a `RewardsSum`'s `worth`, in the words
 * both wallets show in `currency` (the one `price` answered in), in the
 * person's language (`language`, the browser's unless given): "6,43 €";
 * "under 0,01 €" for less than the currency's smallest coin and more than
 * nothing; a loss, as what unstaking took out can be once deposit fees are
 * counted, with the minus sign amounts have, "−52,38 €", or "a loss under
 * 0,01 €" for less than a coin; never 0 for what isn't. "" for no worth, as
 * without a price.
 */
export function rewardWorth(worth: string | null | undefined, options: { currency: string; language?: string | undefined }): string {
  const { currency, language } = options ?? {};
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(worth ?? "").trim());
  const code = String(currency ?? "")
    .trim()
    .toUpperCase();

  if (!match || !/^[A-Z]{3}$/.test(code)) return "";

  const money = new Intl.NumberFormat(amountLocale(language), { currency: code, style: "currency" });
  const places = money.resolvedOptions().maximumFractionDigits ?? 2;
  const minus = match[1] ?? "";
  const whole = match[2] ?? "";
  const fraction = match[3] ?? "";
  const loss = minus === "-" && /[1-9]/.test(`${whole}${fraction}`);
  // Exact, as Intl rounds it once.
  const shown = (value: string): string => (isNumeric(value) ? money.format(value) : "").replace(/-/g, MINUS);

  // More than nothing, and less than the currency's smallest coin: under it, as a loss where it is one; never 0.
  if (/^0+$/.test(whole) && !/[1-9]/.test(fraction.slice(0, places)) && /[1-9]/.test(fraction.slice(places))) {
    const least = shown(places ? `0.${"1".padStart(places, "0")}` : "1");

    return loss ? `a loss under ${least}` : `under ${least}`;
  }

  return shown(`${loss ? "-" : ""}${whole}.${fraction || "0"}`);
}

/**
 * How long a stake or an unstake with Sozu is being read, without its facts,
 * before what it did counts as not known: 10 minutes, in milliseconds. The
 * archive lists a transaction's events a little after its block, a minute or so.
 */
export const FACTS_WAIT_MS = 600_000;

/**
 * A lux in parts fine enough that what a pool's rates leave below a lux
 * adds up to none: rewards are summed in them, and a year's come to whole
 * lux, toward nothing.
 */
const FINE = 10n ** 18n;

/** `FINE` parts of a lux in whole lux, to the nearest, a half away from nothing. */
const nearestLux = (fine: bigint): bigint => {
  const whole = fine / FINE;
  const rest = fine % FINE;

  return 2n * (rest < 0n ? -rest : rest) >= FINE ? whole + (rest < 0n ? -1n : 1n) : whole;
};

type Pool = { stake: bigint; supply: bigint };
type Reward = { at: number; fine: bigint };

/**
 * What an amount of stDUSK was worth at a pool's figures, in `FINE` parts of
 * a lux: one for one in a pool of none, as it mints its first.
 */
const fineWorth = (stDusk: bigint, { stake, supply }: Pool): bigint => (supply > 0n ? (stDusk * stake * FINE) / supply : stDusk * FINE);

/** A fact's pool figures, which say its rate: null where it has none. */
const poolOf = (fact: SozuFact | undefined): Pool | null => (typeof fact?.pool?.stake === "bigint" && typeof fact.pool.supply === "bigint" ? fact.pool : null);

/** Lux from a status' figure, as the apps' statuses write one: null for none. */
const luxIn = (value: unknown): bigint | null => (typeof value === "bigint" ? value : /^\d+$/.test(String(value ?? "")) ? BigInt(String(value)) : null);

/**
 * What one stDUSK is worth now, as a status says it: by what's held. While
 * a stake or an unstake is read (`reading`), what's held now isn't what the
 * year's figures hold, as an unstake that took all of it, or all but a lux,
 * whose worth is a rounding: then by the pool's own figures, where the
 * status has them. Null where it says neither.
 */
function rateNow(status: RewardsStatus | null | undefined, reading: boolean): Pool | null {
  const { stDusk, worthNow } = sozuPosition({ status });
  const pool = status?.pool;
  const stake = luxIn(pool?.stake ?? pool?.totalStakeLux);
  const supply = luxIn(pool?.supply ?? pool?.tokenTotalSupply);

  if (reading && stake !== null && supply) return { stake, supply };

  return worthNow !== null && stDusk ? { stake: worthNow, supply: stDusk } : null;
}

/**
 * Return years oldest first in `timeZone`, with claimed rewards, realized Sozu earnings
 * and growth while held. Provide complete activity and facts, current status and the
 * archive for historical rates. Missing history makes Sozu totals unknown. Recent rows
 * awaiting facts contribute to reading.
 */
export async function rewardsByYear({ archive, cache, complete = true, facts, now = Date.now(), price, rows, status, timeZone }: RewardsOptions): Promise<YearRewards[]> {
  const yearOf = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" });
  const yearAt = (at: number): number => Number(yearOf.format(at));
  const priceAt = pricesOf(price);
  const years = new Map<number, { claimed: Reward[]; sozu: Reward[] | null; reading: number }>();
  // Sozu's stDUSK held and what it cost, deposit fees included, in FINE parts of a lux, while every stake and
  // unstake before is known.
  let held = 0n;
  let cost = 0n;
  let known = complete;
  // What's held after each stake and unstake, at the pool's figures as it went through, while all before it is
  // known; and from when what's held isn't, as from the first of them where the history isn't whole.
  const moves: { at: number; held: bigint; pool: Pool }[] = [];
  // The deposit fee each of those stakes paid, at its moment: what grown while held counts off, as part of what
  // stDUSK cost, as taken out by unstaking does.
  const fees: Reward[] = [];
  let unknownFrom: number | null = null;
  const all = [...(rows ?? [])];
  const went = all.filter((row): row is TimedRow => row.status === "executed" && !row.dropped && typeof row.time === "number" && (row.kind === "withdraw_reward" || Boolean(row.sozu)));
  // In the chain's order, as far as the rows say it: by block, and within one a stake before an unstake, as the rows don't say which
  // went first and an unstake can't give back stDUSK its own block's stake hadn't minted yet.
  const blockOf = (row: TimedRow): [number, number, number] => [row.time, row.blockHeight ?? 0, row.sozu === "unstake" ? 1 : 0];
  const inOrder = went.sort((a, b) => {
    const [x, y] = [blockOf(a), blockOf(b)];

    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
  });
  // The newest stakes and unstakes with Sozu, of the last minutes, whose facts the archive doesn't list yet:
  // left out until it does, as one on its way is, so what's said is what was said before them.
  const sozuMoves = inOrder.filter((row) => row.sozu);
  let firstUnread = sozuMoves.length;

  while (complete && facts) {
    const move = sozuMoves[firstUnread - 1];

    if (!move || facts.has(move.hash) || !(now - move.time <= FACTS_WAIT_MS)) break;
    firstUnread -= 1;
  }

  const unread = new Set(sozuMoves.slice(firstUnread));
  const readingFrom = sozuMoves[firstUnread]?.time ?? null;

  for (const row of inOrder) {
    const at = row.time;
    const year = yearAt(at);
    const rewards = years.get(year) ?? { claimed: [], reading: 0, sozu: [] };

    years.set(year, rewards);

    if (!row.sozu) {
      rewards.claimed.push({ at, fine: row.value * FINE });
      continue;
    }

    if (unread.has(row)) {
      rewards.reading += 1;
      continue;
    }

    const fact = facts?.get(row.hash);
    const pool = poolOf(fact);

    if (row.sozu === "stake") {
      known &&= fact !== undefined;
      held += fact?.stDusk ?? 0n;
      // What its stDUSK was worth at the rate it was minted at, the pool's rounding aside, and its deposit fee, which
      // is part of what it cost; what went in, where the fact has no rate.
      cost += fact && pool ? fineWorth(fact.stDusk, pool) + fact.fee * FINE : row.value * FINE;
    } else if (!known || !fact || fact.stDusk > held || held === 0n) {
      known = false;
      rewards.sozu = null;
    } else {
      // An unstake: what its stDUSK was worth at its own rate, as the pool rounds it aside, or what came back where
      // the fact has no rate, beyond what that stDUSK cost on average, its deposit fees among it.
      const spent = (cost * fact.stDusk) / held;

      rewards.sozu?.push({ at, fine: (pool ? fineWorth(fact.stDusk, pool) : row.value * FINE) - spent });
      held -= fact.stDusk;
      cost -= spent;
    }

    // One without the pool's figures says nothing of the rate.
    if (known && pool) {
      moves.push({ at, held, pool });

      if (row.sozu === "stake" && fact) fees.push({ at, fine: -fact.fee * FINE });
    } else unknownFrom ??= at;
  }

  // What the stDUSK held grew, in each year: between each two moments its rate is known, its stakes and
  // unstakes, each new year, read from the chain, and now, at what the status says it's worth.
  const grown = new Map<number, Reward[] | null>();
  const grownIn = (year: number): Reward[] | null => {
    if (!grown.has(year)) grown.set(year, []);
    return grown.get(year) ?? null;
  };
  const [first] = moves;
  const last = moves.at(-1);

  if (first && last) {
    // Up to now, or to the first stake or unstake still being read: what's held after it isn't known yet.
    const until = unknownFrom ?? (last.held > 0n ? Math.max(readingFrom ?? now, last.at) : last.at);
    const anchors = all.flatMap((row) => (row.status === "executed" && typeof row.time === "number" && typeof row.blockHeight === "number" ? [{ at: row.time, height: row.blockHeight }] : []));
    // The pool the status names, else the one the last stake or unstake called.
    const pool = String(status?.contracts?.pool ?? [...inOrder].reverse().find((row) => row.sozu)?.contractId ?? "");
    const worthNowOf = rateNow(status, readingFrom !== null);
    const marks: { at: number; held: bigint; pool: Pool | null | Promise<Pool | null>; yearEnd: boolean }[] = [];
    let holding = 0n;
    let next = dayStart(yearAt(first.at) + 1, 1, 1, timeZone);

    for (const move of [...moves, null]) {
      // Each new year before it while something is held, at the pool's last restake by then.
      for (; next <= (move?.at ?? until); next = dayStart(yearAt(next) + 1, 1, 1, timeZone)) {
        if (holding > 0n) marks.push({ at: next, held: holding, pool: archive && pool ? sozuPointAt({ anchors, archive, at: next, cache, pool }) : null, yearEnd: true });
      }

      if (move) {
        marks.push({ at: move.at, held: move.held, pool: move.pool, yearEnd: false });
        holding = move.held;
      }
    }

    // Still held, all of it known: now, at what one stDUSK is worth as the status says.
    if (holding > 0n && unknownFrom === null) {
      marks.push({ at: until, held: 0n, pool: worthNowOf, yearEnd: false });
    }

    const pools = await Promise.all(marks.map((mark) => mark.pool));

    for (const [i, from] of marks.entries()) {
      const to = marks[i + 1];
      const [then, after] = [pools[i], pools[i + 1]];

      if (!to || from.held === 0n) continue;
      const year = yearAt(from.at);

      // Each part at its end's price: a year's own last moment, where a new year ends it.
      if (then && after) grownIn(year)?.push({ at: to.yearEnd ? to.at - 1 : to.at, fine: fineWorth(from.held, after) - fineWorth(from.held, then) });
      else grown.set(year, null);
    }

    // Each stake's deposit fee off its year's, at its own moment: grown while held is what the stDUSK grew beyond what it
    // cost, its deposit fees among it, as taken out by unstaking is, so what that took out is part of it, a loss too.
    for (const fee of fees) grownIn(yearAt(fee.at))?.push(fee);

    for (const [year, parts] of grown) {
      parts?.sort((a, b) => a.at - b.at);
      if (!years.has(year)) years.set(year, { claimed: [], reading: 0, sozu: [] });
    }
  }

  /**
   * A year's rewards in whole lux, toward nothing: what's under a lux is no reward, as the pool's rounding in a
   * stake or an unstake is none. Sozu's, its deposit fees off, are to the nearest lux: a stake and its unstake at
   * one rate lost their fee, the pool's rounding either way aside, and what grew while held is what they took out.
   * Each part brings the lux it takes the year's to, and is worth those at its price.
   */
  const sumOf = async (list: Reward[], nearest = false): Promise<RewardsSum> => {
    let fine = 0n;
    let lux = 0n;
    let units = 0n;
    let unpriced = 0;

    for (const part of list) {
      fine += part.fine;

      const brings = (nearest ? nearestLux(fine) : fine / FINE) - lux;

      lux += brings;

      if (brings === 0n) continue;

      const unit = price ? await priceAt(part.at) : null;

      if (unit) units += brings < 0n ? -worthUnits(-brings, unit) : worthUnits(brings, unit);
      else if (price) unpriced += 1;
    }

    return { lux, unpriced, worth: price ? worthText(units) : null };
  };
  // From the year what's held isn't known on, what it grew isn't either.
  const lost = unknownFrom === null ? Infinity : yearAt(unknownFrom);

  return Promise.all(
    [...years.entries()]
      .sort(([a], [b]) => a - b)
      .map(async ([year, { claimed, reading, sozu }]) => {
        const parts = year >= lost ? null : grownIn(year);

        return { claimed: await sumOf(claimed), reading, sozu: sozu && (await sumOf(sozu, true)), sozuGrown: parts && (await sumOf(parts, true)), year };
      })
  );
}
