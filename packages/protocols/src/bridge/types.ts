/**
 * What `/bridge` takes and gives. Not an entry point.
 *
 * @module
 */

import type { Archive, Direction, EntryKind } from "@dusk-network/archive";
import type { Network, NetworkRef, Route } from "@dusk-network/networks";

import type { ActivityRow } from "../activity.ts";
import type { FactCache } from "../internal/cache.ts";

export type { FactCache };

/**
 * A network an app builds from its own settings, for a chain there's no
 * network file for: its chain ID as the node gives it, and DuskEVM's bridge,
 * RPC (for "rpc") and explorer API (for "explorer"), as a network file has
 * them. Its fields are checked as a file's are: a TypeError for one that
 * isn't (an address that isn't 0x and 40 hex digits, a URL that isn't
 * http(s) or ends with a slash). It has no routes to other chains unless it
 * gives them as a file does: transfers out and migrations on it are
 * `no-route`.
 */
export type NetworkSettings = {
  chainId: number;
  /** DuskEVM, or null where it has none: then no deposit is followed. */
  duskEvm?: {
    rpcUrl?: string | undefined;
    blockscoutApiUrl?: string | undefined;
    predeploys: { l2StandardBridge: string };
    /**
     * DuskEVM's contracts on Dusk, by their names in a network file: with
     * the bridge's and the Portal's (`l1_standard_bridge`,
     * `optimism_portal`), a deposit's sender's history is read on "rpc".
     */
    contracts?: Record<string, { contractId: string; evmAddress?: string | undefined }> | undefined;
  } | null | undefined;
  routes?: Network["routes"] | undefined;
};

/** The network a read takes: a network file, its chain ID, or one built from an app's settings. */
export type BridgeNetwork = NetworkRef | NetworkSettings;

/**
 * How far a transfer's own history is read: what it was read for (`of`),
 * all of it from `lo` up to the transfer's block once `lo` is set, the
 * range read next (`next`: its first block, its last and the page it
 * carries on from), and the transfers found in it that could be equal to
 * it, each with what it paid, in lux (`value`).
 */
export type HistoryScan = {
  of: string;
  lo: number | null;
  next: { from: number; to: number; page: number } | null;
  found: ReadonlyArray<{ hash: string; height: number; value: string }>;
};

/**
 * Persist this cursor with the credits it was built from and pass it back unchanged. The
 * search resumes from its next block, accounting for prior credits, rechecks, refused
 * RPC window sizes and partial archive history. A changed search starts over.
 */
export type Scan = {
  from?: string;
  basis?: number;
  search?: string;
  seen?: ReadonlyArray<{ hash: string; block: string; at: number; sender: string | null; pass?: number }>;
  start?: string;
  recheck?: { from: string | null; at: number; passes: number; since: number; size?: number };
  size?: number;
  refused?: number;
  history?: HistoryScan;
};

/**
 * Why a transfer's credit is unknown:
 * - "unsure": a credit could be another transfer's;
 * - "late": its window closed without a credit, and one coming later can't be told apart;
 * - "beyond": the explorer's pages don't reach back to it;
 * - "searching": the search used its windows before it read all it needs; it carries on from `scan`;
 * - "expired": sent longer ago than it's waited for;
 * - "no-route": the network has no such route, or the route's payout account or address isn't known;
 * - "no-payout": a transfer out pays nothing out, as the chain shows it (`problem`);
 * - "error": a read failed (`error`).
 */
export type UnknownReason = "unsure" | "late" | "beyond" | "searching" | "expired" | "no-route" | "no-payout" | "error";

/**
 * Why a transfer out pays nothing out, as the chain shows it: it "failed"
 * on Dusk, went "elsewhere" than the route's account, paid it no more than
 * the bridge's fee ("under-fee"), or has a memo that isn't an address as
 * the route's bridge reads it ("no-address").
 */
export type NoPayout = "failed" | "elsewhere" | "under-fee" | "no-address";

/**
 * What became of a transfer on the other side: "arrived", with the
 * transaction there that paid it (an EVM transaction's hash, lower case, or
 * a Dusk one's for a migration's payout), its block's time in milliseconds
 * (null for a payout whose details aren't read yet), the lux it paid and its
 * block; "waiting" for it; or "unknown", and why. `scan` is where the next
 * search starts.
 */
export type Arrival =
  | { state: "arrived"; hash: string; at: number | null; amount: bigint; block: number | null }
  | { state: "waiting"; scan?: Scan }
  | { state: "unknown"; reason: UnknownReason; error?: string; problem?: NoPayout; scan?: Scan };

/**
 * A `fetch`, as these reads use it: a GET of the explorer's JSON, a POST of
 * JSON-RPC or to a node, and the answer's status and text; for a contract's
 * reply, its bytes. Global `fetch` does.
 */
export type FetchLike = (
  input: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string | ArrayBuffer; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>;

/** The app's cache of a chain's block times, in milliseconds, by number, as a `Map` is. */
export type BlockTimes = {
  get(block: number): number | undefined;
  set(block: number, at: number): unknown;
};

/** A deposit to DuskEVM that went through on Dusk (`depositOf`). Amounts in lux. */
export type Deposit = {
  /** Its Dusk transaction's hash. */
  hash: string;
  amount: bigint | number | string;
  /** The DuskEVM address it pays. */
  to: string;
  /** Its Dusk block's time, in milliseconds; null until the node gave it: it isn't looked for until then. */
  at: number | null;
  /** The Dusk account that sent it: on the RPC, its credit is found by that account's DuskEVM address. */
  sender?: string | null | undefined;
  /** Its Dusk block's height: where the sender's history is read back from. */
  height?: number | null | undefined;
  /** A DuskEVM block its credit can't be before: the head the app read before sending it. */
  notBefore?: bigint | number | string | null | undefined;
  /** Where the last search for it stopped, as its result gave it. */
  scan?: Scan | null | undefined;
};

/** What `depositArrivals` takes. */
export type DepositArrivalOptions = {
  /** The Dusk network, its chain ID, or one built from the app's settings: its DuskEVM, and its URLs. */
  network: BridgeNetwork;
  /** The deposits waited for: each once, by hash. */
  deposits: Iterable<Deposit>;
  /**
   * Where the credits are read: "explorer", the recipients' incoming calls
   * on DuskEVM's explorer (its Blockscout API), the default; or "rpc",
   * DuskEVM's bridge events on its RPC, by the sender's DuskEVM address.
   */
  via?: "explorer" | "rpc" | undefined;
  /** The `fetch` to send requests with; `globalThis.fetch` when not given. */
  fetch?: FetchLike | undefined;
  /** DuskEVM's explorer API; the network's by default. */
  explorerUrl?: string | undefined;
  /** DuskEVM's RPC; the network's by default. */
  rpcUrl?: string | undefined;
  /**
   * `/history`'s archive, for "rpc": each sender's equal deposits in the
   * hours before its own are read from its history, those given but not
   * looked for too, and paid first. Each deposit reads its own hours, once
   * the archive lists it there, `HISTORY_PAGES` pages a call: a deposit
   * whose history is read on in the next call waits, with its `scan`.
   * Without it, while it can't be read, on a network that doesn't name
   * DuskEVM's bridge and Portal on Dusk, or for a deposit without its sender
   * and height, its credit is a deposit's only as where they can't be told
   * apart; a deposit is an `error` only when DuskEVM's RPC can't be read
   * either.
   */
  archive?: Archive | undefined;
  /**
   * DuskEVM transactions the app's other deposits arrived with: pass those
   * deposits through these alone, not among `deposits`. No deposit looked
   * for takes them; one read from a sender's history may, as its own.
   */
  taken?: Iterable<string> | undefined;
  /** DuskEVM's block times the app keeps, for "rpc". */
  blockTimes?: BlockTimes | undefined;
  /**
   * Where the calls of the deposits a sender's history lists are kept, for
   * "rpc" with the archive: each is kept once its block is final and its
   * answer says all a match reads of it (that it failed, that it's another
   * call than a deposit, or a deposit's amount and DuskEVM address), and
   * isn't asked for again. One whose arguments come cut short is asked for
   * again.
   */
  cache?: FactCache | undefined;
  /** The clock, in milliseconds. */
  now?: number | undefined;
  /** How long a deposit is waited for; `WAIT_MS` by default. */
  waitMs?: number | undefined;
  /** `CREDIT_WINDOW_MS` by default. */
  windowMs?: number | undefined;
  /** `EXPLORER_PAGES` by default. */
  maxPages?: number | undefined;
  /** `LOG_WINDOWS` by default. */
  maxWindows?: number | undefined;
  /** How long one request may take, in milliseconds: 8,000 by default. */
  timeoutMs?: number | undefined;
};

/** What `depositArrivalsFromExplorer` takes: `depositArrivals`' options for the explorer. */
export type ExplorerDepositOptions = Omit<DepositArrivalOptions, "via" | "rpcUrl" | "archive" | "blockTimes" | "cache" | "maxWindows">;

/**
 * A transfer out to another chain on a service route, sent to the route's
 * account on Dusk (`serviceTransferOf`). What it paid that account, the
 * address its memo gives, and its block's height and time are read from
 * the chain.
 */
export type ServiceTransfer = {
  /** Its Dusk transaction's hash. */
  hash: string;
  /** Its route's ID, as "dusk-to-bsc". */
  route: string;
  /** The bridge's fee, in lux; the route's by default. */
  fee?: bigint | number | string | null | undefined;
  /** A block of the other chain its payout can't be before: the head the app read before sending it. */
  notBefore?: bigint | number | string | null | undefined;
  scan?: Scan | null | undefined;
};

/** What `serviceArrivals` takes. */
export type ServiceArrivalOptions = {
  network: BridgeNetwork;
  transfers: Iterable<ServiceTransfer>;
  /** `/history`'s archive: each transfer, and the route's account's history, which lists the equal ones paid before. */
  archive: Archive;
  fetch?: FetchLike | undefined;
  /** The other chain's RPC; the route's by default. */
  rpcUrl?: string | undefined;
  /** Transactions on the other chain that paid the app's other transfers, which aren't among `transfers`. */
  taken?: Iterable<string> | undefined;
  /**
   * The block times the app keeps for each chain, by its chain ID: or one
   * cache, for a network whose service routes are all on one chain (it
   * isn't used for any other).
   */
  blockTimes?: BlockTimes | ((chainId: number) => BlockTimes | undefined) | undefined;
  now?: number | undefined;
  waitMs?: number | undefined;
  maxWindows?: number | undefined;
  timeoutMs?: number | undefined;
};

/** A migration into Dusk, as its chain shows it. */
export type Migration = {
  /** Its transaction's hash on its chain. */
  hash: string;
  /** Its route's ID, as "bsc-to-dusk". */
  route: string;
  /** The DUSK it migrates, in lux. */
  amount: bigint | number | string;
  /** When it was sent, in milliseconds: it's waited for `waitMs` from then. */
  at?: number | null | undefined;
};

/** A payout of a migration, as the account's history has it (`migrationPayoutOf`). */
export type MigrationPayout = {
  /** The migration's transaction hash, from the memo, lower case. */
  hash: `0x${string}`;
  /**
   * Its route's ID; null where its payer pays out more than one route's
   * migrations, as one account set for both chains does: its transfer
   * doesn't say which.
   */
  route: string | null;
  /** The Dusk account that paid it: its route's payout account. */
  payer: string;
  /** What it paid, in lux: a gas refund paid to the account with it aside. */
  amount: bigint;
  /** The payout's Dusk transaction. */
  payout: string;
  /** Its block's time, in milliseconds; null before its details are read. */
  at: number | null;
  /** Its block's height. */
  block: number;
};

/** An entry of an account's public history, as `/history` reads or keeps it: amounts as bigints or decimal strings. */
export type HistoryLike = {
  hash: string;
  blockHeight: number;
  direction: Direction;
  kind: EntryKind;
  counterparty: string | null;
  value: bigint | string;
  /** Of `value`, a gas refund paid to another account than the sender. */
  refund?: bigint | string | null | undefined;
  memo: string;
  /** True when `memo` is bytes that aren't text, given as 0x hex: no address or hash is read from it. */
  memoBinary?: boolean | undefined;
  payer: boolean;
  timestamp?: number | null | undefined;
  success?: boolean | null | undefined;
  bridge?: { kind: string; amount?: string | undefined; to?: string | undefined } | null | undefined;
  [field: string]: unknown;
};

/** What `migrationPayouts` takes: the account's entries, or the archive and the account. */
export type MigrationPayoutOptions = {
  network: BridgeNetwork;
  migrations: Iterable<Migration>;
  /** The account's public history, as `/history` reads or keeps it. */
  entries?: Iterable<HistoryLike> | undefined;
  /** Without `entries`: the archive's memo index is asked for each migration's payout, in one request. */
  archive?: Archive | undefined;
  /** The account the migrations pay, which the archive is read for. */
  account?: string | undefined;
  /** Payouts other migrations have. */
  taken?: Iterable<string> | undefined;
  now?: number | undefined;
  waitMs?: number | undefined;
};

/** A transfer to a service route's account, and why it pays nothing out, if it doesn't. */
export type ServiceTransferFacts = {
  hash: string;
  route: string;
  /** What left the account: the transfer, and any gas refund it paid another account, which the entry doesn't tell apart. */
  sent: bigint;
  /** What the route's account received: known only where no gas was left to refund; null otherwise. */
  amount: bigint | null;
  fee: bigint;
  /** The address its memo gives, exactly as the bridge reads it; null when it isn't one, or the memo isn't text. */
  to: string | null;
  at: number | null;
  height: number | null;
  /** "failed" on Dusk; "under-fee": no more than the fee left the account; "no-address": a memo that isn't an address; null when none is known. */
  problem: "failed" | "under-fee" | "no-address" | null;
};

/**
 * One amount of a transfer: `amount` in units of `decimals` decimals, of
 * `coin`, as a row writes it (`text`: short, by `formatAmount`'s rule of
 * `/amounts`) and as its detail writes it (`exact`).
 */
export type LedgerLine = {
  key: "sent" | "bridgeFee" | "networkFee" | "received" | "gas";
  amount: bigint;
  decimals: number;
  /** "DUSK", "BEP20 DUSK", "ERC20 DUSK", or the gas coin, "ETH" or "BNB". */
  coin: string;
  text: string;
  exact: string;
  /** Worked out from what was sent: what will arrive, not yet what did. */
  expected: boolean;
  /** A migration's gas, read by `migrationFacts`: what it's for, the approval it spent and the migration, or the migration alone. */
  parts?: ReadonlyArray<"approval" | "migration">;
};

/**
 * One transfer in amounts, the same in every app: each is null where it isn't
 * known, and a route without such a fee has none. `lines` are those known, in
 * their order: sent, bridge fee, network fee, received, gas.
 */
export type TransferLedger = {
  route: string | null;
  kind: Route["kind"];
  /** It failed on Dusk: nothing moved, and its fee stands alone. */
  failed: boolean;
  /** What arrived is known: `received` isn't worked out. */
  arrived: boolean;
  sent: LedgerLine | null;
  /** The bridge's own fee, taken from what's sent. */
  bridgeFee: LedgerLine | null;
  /** What the transfer's transactions on Dusk paid, the proof's and the claim's together for a withdrawal. */
  networkFee: LedgerLine | null;
  received: LedgerLine | null;
  /** What it paid in the other chain's coin, for its own gas. */
  gas: LedgerLine | null;
  lines: LedgerLine[];
};

/**
 * A migration's side on its own chain, BNB Smart Chain or Ethereum: what it
 * sent and paid there, and the approval it spent. Amounts in that chain's
 * smallest unit (wei), but what it sent, which is in lux.
 */
export type MigrationEvm = {
  /** The migration's transaction there, in lower case. */
  hash: string;
  route: string;
  /**
   * "mined": it went through; "failed": it's in a block but failed, its gas
   * paid; "pending": the RPC has no receipt of it yet; "not-migration": it's
   * no call of the route's contract; "error": the RPC couldn't be read (`error`).
   */
  state: "mined" | "failed" | "pending" | "not-migration" | "error";
  /** The EVM address that sent it, in lower case. */
  from: string | null;
  block: number | null;
  /** Its block's time, in milliseconds. */
  at: number | null;
  /** What it sent of the token, in lux. */
  lux: bigint | null;
  /** What it paid in gas: `gasUsed` × `effectiveGasPrice`. */
  gasWei: bigint | null;
  /** The approval it spent: its transaction, block, time and gas. */
  approval: { hash: string; block: number; at: number | null; gasWei: bigint | null } | null;
  /**
   * "found": the approval it spent, its own; "earlier": the approval it spent,
   * which an earlier migration spent from first, and whose fee is that one's;
   * "uncertain": the approval it spent, with a transfer to the contract
   * between them that a token writing no `Approval` as it's spent doesn't say
   * drew on it or not, so its fee isn't counted; "beyond": none in the blocks
   * read back, over 75,000 at most (an hour on BSC at 5,000, up to about 15
   * hours); "unread": the RPC no longer gives logs that far back, or refuses them; "none": not
   * looked for, as for a migration that failed, which spent none.
   */
  approvalState: "found" | "earlier" | "uncertain" | "beyond" | "unread" | "none";
  /** What the migration and its own approval paid in gas together, to the wei: the migration's alone while the approval's receipt can't be read. */
  totalWei: bigint | null;
  /** The chain's coin, "BNB" or "ETH". */
  coin: string;
  error?: string;
};

/** What `transferLedger` takes: a row of `/activity`, what the app keeps of the transfer, or both. What's given goes before what the row says. */
export type LedgerInput = {
  /** The transfer's row of `/activity`: a transfer with a route's account, or a call of DuskEVM's bridge or Portal. */
  row?: ActivityRow | null | undefined;
  /** The route: as the network's file gives it (a row's `route`), or its ID with `network`. */
  route?: Route | string | { id: string } | null | undefined;
  network?: BridgeNetwork | null | undefined;
  /** What was sent, in lux. */
  sent?: bigint | number | string | null | undefined;
  /** What the bridge took, in lux: the route's fee, unless given. */
  bridgeFee?: bigint | number | string | null | undefined;
  /** What it paid on Dusk, in lux: a withdrawal's proof and claim, as a list. */
  networkFee?: bigint | number | string | null | ReadonlyArray<bigint | number | string | null | undefined> | undefined;
  /** What arrived, in lux, where the app has it; else `arrival`, or worked out. */
  received?: bigint | number | string | null | undefined;
  /** What `/bridge` found of it on the other side. */
  arrival?: Arrival | null | undefined;
  /** The gas it paid on the other chain, in wei: `gasUsed` × `effectiveGasPrice` of its receipt. */
  gasWei?: bigint | number | string | null | undefined;
  /** A migration's side on its own chain, as `migrationFacts` read it: its gas, with the approval it spent, and what it sent. `gasWei` goes first. */
  evm?: MigrationEvm | null | undefined;
  /** It failed on Dusk: the row's status says, unless given. */
  failed?: boolean | undefined;
  /** Whose separators the amounts are written in; `amountLocale()`'s by default. */
  locale?: string | undefined;
};

/**
 * An approval of a migration's contract on its token, or its revoke, that
 * an owner sent on the route's own chain, and what it paid there. Amounts in
 * that chain's smallest unit (wei).
 */
export type MigrationApproval = {
  /** Its transaction there, in lower case. */
  hash: string;
  route: string;
  /** The chain's name, "BSC test chain", its coin, "ETH" or "BNB", and that coin's decimals. */
  chain: string;
  coin: string;
  decimals: number;
  /** The route's contract, and the owner that sent it, in lower case. */
  contract: string;
  owner: string;
  block: number;
  /** Its block's time, in milliseconds. */
  at: number | null;
  /** What it lets the contract take of the token; 0 for a revoke. */
  allowance: bigint;
  /** What it paid in gas: `gasUsed` × `effectiveGasPrice`. */
  gasWei: bigint | null;
  /**
   * The migration it goes with, by its transaction there, in lower case: the
   * first that drew on it; a revoke's, the one its owner's approval or revoke
   * before it went with, as it takes that approval away; another approval's,
   * the owner's next migration, else their last. Null where the owner sent
   * none in the blocks read. `accountingCsv` of `/export` books it in the file
   * of the profile that migration paid.
   */
  migration: string | null;
  /**
   * "spent": a migration drew on it before the owner's next approval, and its
   * gas is that migration's (`migrationFacts`'s approval); "unused": the
   * owner's next approval or revoke came first; "open": none of those since;
   * "uncertain": a transfer to the contract came between whose transaction
   * can't be read, so whether a migration drew on it isn't known; "revoke":
   * it took the approval away. A migration's draw is a transfer to the
   * contract the token writes an Approval beside, or, for a token that
   * writes none, one in a transaction sent to the contract or with an event
   * of its own: the owner's own transfer to the contract draws on nothing.
   */
  state: "spent" | "unused" | "open" | "uncertain" | "revoke";
};

/**
 * How far back an owner's approvals of a route were read: from block `from`
 * to the head (`to`). "read": back to the chain's start; "beyond": the
 * windows read stop at `from`; "unread": the RPC keeps no logs before
 * `from`; "error": it couldn't be read (`error`).
 */
export type ApprovalsRead = {
  route: string;
  owner: string;
  from: number | null;
  to: number | null;
  state: "read" | "beyond" | "unread" | "error";
  error?: string;
};

/**
 * How a route is doing, as far as the chains say.
 *
 * What can't be known cheaply isn't here: how many transfers wait to be paid
 * takes matching each transfer in to its payout, as `serviceArrivals` does for
 * one person's; and a DuskEVM withdrawal's last claim, which no read finds
 * without paging all the bridge's events.
 */
export type BridgeStatus = {
  route: string;
  /** The network's file offers the route. */
  running: boolean;
  /**
   * "stopped": the route isn't running. "late": a transfer in went past twice
   * the route's usual time (a day, where it has none) with no payout since.
   * "yes": a payout came in the last week, or four times the usual time.
   * "quiet": none did, and nothing says one is due. "on-claim": a DuskEVM
   * withdrawal pays when its owner claims it, so no one is waited for.
   * "unknown": the reads failed.
   */
  paying: "yes" | "quiet" | "late" | "stopped" | "on-claim" | "unknown";
  /** The newest payout found: the transaction that paid it, its time in milliseconds, the lux it paid, its block. */
  lastPayout: { hash: string; at: number | null; amount: bigint; block: number | null } | null;
  /** With no payout found: how far back it was looked for, in milliseconds. A later read looks further, up to 30 days. */
  readSince: number | null;
  /** The newest transfer in with no payout since, on a route that's paid from a transfer in: its time. */
  waitingSince: number | null;
  /** What it can pay, in lux, where a balance says: the payout account's on Dusk, or the bridge's for a withdrawal. */
  canPay: bigint | null;
  /**
   * What limits a payout: "balance", `canPay`; or "mints": what's paid is minted
   * as it's paid, by DuskEVM for a deposit and by BSC's payout address, which
   * holds none between payouts, so no balance says how much it can pay.
   */
  limit: "balance" | "mints";
  /** What the address that pays holds of its chain's coin for gas, where it pays with its own. */
  gas: { wei: bigint; coin: string } | null;
  /** When it was read, in milliseconds. */
  readAt: number;
  /** The requests this call made: 0 when it's what was kept. */
  requests: number;
  /** Why a part couldn't be read; "" when all were. */
  error: string;
};

/** What `bridgeStatus` takes. */
export type BridgeStatusOptions = {
  network: BridgeNetwork;
  /** The route's ID, as "dusk-to-bsc". */
  route: string;
  /** Where the read is kept: a `Map` of text does, or the app's own store. Without one, each call reads. */
  cache?: FactCache | undefined;
  /** `STATUS_MAX_AGE_MS` by default. */
  maxAgeMs?: number | undefined;
  fetch?: FetchLike | undefined;
  /** `/history`'s archive of Dusk: made from `nodeUrl` and `fetch` when not given. */
  archive?: Archive | undefined;
  /** The Dusk node; the network's by default. */
  nodeUrl?: string | undefined;
  /** The other chain's RPC; the route's by default. */
  rpcUrl?: string | undefined;
  now?: number | undefined;
  timeoutMs?: number | undefined;
};
