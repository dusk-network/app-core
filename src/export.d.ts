/**
 * Accounting CSV and calendar-year staking rewards from wallet activity.
 * @module
 */

import type { ActivityRow } from "./activity.js";
import type { BridgeNetwork, FactCache, FetchLike, MigrationApproval, MigrationEvm } from "./bridge.js";
import type { Archive } from "./history.js";
import type { SozuFact, SozuStatusLike } from "./sozu.js";

/** The file's columns: Koinly's universal twelve, then what it ignores. */
export declare const CSV_COLUMNS: ReadonlyArray<string>;

/** A span of time, `from` included and `to` not, in milliseconds, and how a file's name says it. */
export type ExportPeriod = { from: number; to: number; label: string };

/**
 * A quarter of a year, 1 to 4, on the clock of `timeZone` (the device's, unless
 * given), as a quarter's payments are counted there. A RangeError for anything else.
 */
export declare function quarterPeriod(year: number, quarter: number, options?: { timeZone?: string }): ExportPeriod;

/**
 * From one day to another, both whole, written "2026-10-01", on the clock of
 * `timeZone` (the device's, unless given). A RangeError for anything else.
 */
export declare function datesPeriod(from: string, to: string, options?: { timeZone?: string }): ExportPeriod;

/** A profile: the name the person gave it (the file's `Account Name`, and its name), and its public account and shielded address. */
export type ExportProfile = { name?: string | null; account?: string | null; address?: string | null };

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
  profiles?: ReadonlyArray<ExportProfile>;
  /** The span the file holds; all of the rows, without one. */
  period?: ExportPeriod;
  /**
   * What one DUSK was worth at a time, in `currency`: a decimal text or a
   * number, or null where it isn't known. It's asked once for each time, and
   * a row whose price isn't known, or whose lookup rejects, has those columns
   * empty.
   */
  price?: (at: { coin: "DUSK"; at: number }) => number | string | bigint | null | undefined | Promise<number | string | bigint | null | undefined>;
  /** The fiat currency `price` answers in: "EUR" by default. */
  currency?: string;
  /** What each stake and unstake with Sozu did (`sozuFacts` of `/sozu`). */
  facts?: ReadonlyMap<string, SozuFact>;
  /**
   * Each migration's side on its own chain, by its hash (`migrationFacts` of
   * `/bridge`): a payout's migration has a line of what its own approval and
   * it paid in gas there, each at its own time and hash, of its EVM address;
   * with `evmAddresses`, only one sent from one of them.
   */
  evm?: ReadonlyMap<string, MigrationEvm>;
  /**
   * The EVM addresses the app knows as the person's own, as those it
   * connected, in any case, beside those the profile's rows say it bridged
   * DUSK to (`bridgedTo` of `/bridge`), which are the person's too: given, a
   * migration's gas is in the file only where one of them sent it, as anyone
   * can migrate to an account, as a customer to a shop's. Without it, and
   * without `bridge`, every migration's is.
   */
  evmAddresses?: Iterable<string>;
  /**
   * Include gas paid for approvals and revokes once, including unused approvals. Supply all
   * other profiles to attribute costs to the migration payout, the first profile to bridge
   * to the owner, or the first public account. `evmAddresses` restricts owners. Check
   * evm.`approvalsUnread` when attribution is uncertain.
   */
  approvals?: Iterable<MigrationApproval>;
  /**
   * Fetch missing migration costs and approvals for the profile’s known EVM addresses. The
   * cache keeps final facts. `approvalOf` can recover a spent approval when logs are
   * unavailable. The archive memo index ties owners without migrations to profiles.
   */
  bridge?: {
    network: BridgeNetwork;
    fetch?: FetchLike;
    rpcUrl?: string;
    cache?: FactCache;
    approvalOf?: (migration: string) => string | null | undefined;
    archive?: Pick<Archive, "query">;
  };
  /**
   * The person's own name for a counterparty, only when they asked for their
   * contact names to be in the file: it goes before a verified `.dusk` name
   * and the name typed for it, a profile's own name aside.
   */
  contactName?: (counterparty: string) => string | null | undefined;
  /** The network's name: the file's name says it, unless it's "mainnet". */
  network?: string;
  /** Starts the file with a UTF-8 BOM, for Excel to read its accents as it opens: without one by default, as Koinly has refused a file's headers over one. */
  bom?: boolean;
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
    approvalsUnread: { owner: string; chain: string; state: "error" | "beyond" | "unread"; from: number | null }[];
  };
};

/** The profile's activity in the period, as a file. */
export declare function accountingCsv(options: ExportOptions): Promise<ExportResult>;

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

/**
 * What each of a year's rewards is called, in the words both wallets show:
 * "Native staking, claimed" (`claimed`), "Sozu, grown while held, after
 * deposit fees" (`sozuGrown`) and "Sozu, taken out by unstaking" (`sozu`).
 * Grown while held says it's after deposit fees, as Sozu's card says its
 * rewards so far are before them and shows the fees on their own
 * (`POSITION_WORDS` of `/sozu`), so the two figures explain each other.
 */
export declare const REWARD_WORDS: Readonly<{ claimed: "Native staking, claimed"; sozuGrown: "Sozu, grown while held, after deposit fees"; sozu: "Sozu, taken out by unstaking" }>;

/**
 * The one line both wallets show under a year's rewards: that taken out by
 * unstaking is part of grown while held, not more on top of it, and how
 * both are counted: average cost, deposit fees included.
 */
export declare const REWARDS_COUNTED: "Taken out by unstaking is part of grown while held: both count stDUSK at its average cost, deposit fees included.";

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
export declare function rewardWorth(worth: string | null | undefined, options: { currency: string; language?: string }): string;

/** How long a stake or an unstake with Sozu is being read, without its facts, before what it did counts as not known: 10 minutes, in milliseconds. */
export declare const FACTS_WAIT_MS: 600000;

/**
 * Return years oldest first in `timeZone`, with claimed rewards, realized Sozu earnings
 * and growth while held. Provide complete activity and facts, current status and the
 * archive for historical rates. Missing history makes Sozu totals unknown. Recent rows
 * awaiting facts contribute to reading.
 */
export declare function rewardsByYear(options: {
  rows: Iterable<ActivityRow>;
  facts?: ReadonlyMap<string, SozuFact>;
  price?: ExportOptions["price"];
  timeZone?: string;
  complete?: boolean;
  /** Sozu's status as read now (`readSozuStatus` of `./sozu.js`, or the extension's): what the stDUSK held is worth now, and the pool (`contracts.pool`), else the one the rows called. */
  status?: (SozuStatusLike & { contracts?: { pool?: string | null } | null }) | null;
  /** The archive the rate at each new year is read from. */
  archive?: Pick<Archive, "query">;
  /** A `Map` of text does: each new year's rate, once read. */
  cache?: FactCache;
  /** The clock, in milliseconds: when what's held is worth what the status says. */
  now?: number;
}): Promise<YearRewards[]>;
