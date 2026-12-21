/**
 * What `/duskevm-withdrawals` takes and gives. Not an entry point.
 *
 * @module
 */

import type { DuskDataDriver } from "@dusk-network/contracts/driver";
import type { Network, NetworkRef } from "@dusk-network/networks";

import type { ClaimCall, ClaimDate, DuskTip, ProveCall, WithdrawalFacts } from "../duskevm.ts";
import type { FactCache } from "../internal/cache.ts";

export type { FactCache };

/** A 0x hex value, as DuskEVM and its contracts write one. */
export type Hex = `0x${string}`;

/**
 * Where a withdrawal is on Dusk, for the account whose proof counts:
 * waiting for a dispute game to cover it, ready to prove, proved and
 * waiting for its claim date, ready to claim, or claimed.
 */
export type WithdrawalStage = "waiting_for_output" | "ready_to_prove" | "proven_waiting" | "ready_to_finalize" | "finalized";

/**
 * Why a withdrawal waits, or must be proved again:
 * - "no-games": no dispute game has been proposed yet;
 * - "no-output": no game the Portal takes a proof against covers it yet (`error` says what couldn't be read while
 *   looking, if anything);
 * - "proof-rejected": the account's proof can't be claimed, as the Portal refuses its game (blacklisted, retired, no
 *   longer respected, or won by the challenger), whatever its own check says: it's ready to prove again against
 *   another game the Portal takes, or waits for one;
 * - "game-unreadable": the proof's game, or whether the Portal still takes it, can't be read now: no date, and nothing
 *   to claim;
 * - "portal-refuses": the claim's date has passed and the Portal still refuses the claim;
 * - "game-in-progress": the proof's game hasn't resolved;
 * - "game-not-final": its game has resolved, and the proof or the game isn't final yet.
 */
export type WaitReason = "no-games" | "no-output" | "proof-rejected" | "game-unreadable" | "portal-refuses" | "game-in-progress" | "game-not-final";

/**
 * Why the package refuses:
 * - "bad-hash": not a DuskEVM transaction hash;
 * - "not-found": DuskEVM has no receipt of it (yet);
 * - "failed": it failed on DuskEVM;
 * - "not-a-withdrawal": it records no DUSK withdrawal on the bridge's route that Dusk's L1 bridge pays out;
 * - "gas": its proof or claim needs more gas than the bound;
 * - "claimed": it's claimed already, so a proof does nothing;
 * - "proven": the account has a proof of it that stands, and another would cost its fee for nothing;
 * - "no-proof": no game covers it yet (`reason`);
 * - "not-ready": it isn't ready to claim for the account (`status`);
 * - "bad-call": the call its driver encoded doesn't read back as what it was built from.
 */
export type WithdrawalErrorCode = "bad-hash" | "not-found" | "failed" | "not-a-withdrawal" | "gas" | "claimed" | "proven" | "no-proof" | "not-ready" | "bad-call";

/** A withdrawal as DuskEVM's message passer recorded it. */
export type L2Withdrawal = {
  nonce: bigint;
  /** DuskEVM's messenger, with its checksum. */
  sender: Hex;
  /** Dusk's messenger, as DuskEVM names it, with its checksum. */
  target: Hex;
  /** In DuskEVM's 18 decimals. */
  value: bigint;
  /** The gas its own call asks for, which a proof's and a claim's limit add. */
  gasLimit: bigint;
  /** The relayed message, lower-case hex. */
  data: Hex;
};

/** A DuskEVM transaction's withdrawal: where DuskEVM recorded it, and what it does. */
export type ReceiptWithdrawal = {
  /** The DuskEVM transaction, lower case. */
  transactionHash: Hex;
  /** Its DuskEVM block: a game must cover it. */
  blockNumber: bigint;
  /** The hash the Portal keys its proofs and its claim by, lower case. */
  withdrawalHash: Hex;
  withdrawal: L2Withdrawal;
  /** What it pays, whom, from whom: `decodeWithdrawal`'s. */
  facts: WithdrawalFacts;
};

/** Where a withdrawal is, as the chain says, for the account whose proof counts (`proofSubmitter`). */
export type WithdrawalStatus = ReceiptWithdrawal & {
  stage: WithdrawalStage;
  /** Why it waits; null when it doesn't. */
  reason: WaitReason | null;
  /** For "no-output": the last read that failed while a game was looked for. */
  error?: Error;
  /**
   * The Portal's address of the account whose proof the stage is, lower
   * case: the one asked for, else the recipient's own when it's an
   * account; null for neither.
   */
  proofSubmitter: Hex | null;
  /** How many accounts have proved it. */
  proofSubmitterCount: bigint;
  /** Whether the account's proof can't be claimed and must be made again. */
  proofRejected: boolean;
  /** For "ready_to_prove": another account holds a proof that stands, which this account can't claim with. */
  provenByOther?: boolean;
  /**
   * For "ready_to_prove": the game a proof would go against now, the newest
   * that covers it and that the Portal takes a proof against, else one
   * that has resolved, as `prepareProof` finds it; and the DuskEVM block it
   * covers.
   */
  disputeGameIndex?: bigint;
  proofL2BlockNumber?: bigint;
  /** Once proved: the game the account's proof went against, lower case. */
  disputeGameProxy?: Hex;
  /** Once proved: when, in seconds of wall-clock time, from the contracts' own clock. */
  provenAt?: bigint;
  /**
   * When it can be claimed, in seconds; null when there's no date (a proof
   * to make again, or a date past while the Portal still refuses). Absent
   * when it couldn't be worked out now, as when the proof's game can't be
   * read: the date known so far stands.
   */
  readyAt?: bigint | null;
  /** Whether `readyAt` is exact: its game has resolved. */
  readyAtExact?: boolean;
  /** Whether its game is more than an hour late to resolve. */
  claimOverdue?: boolean;
};

/**
 * When a proved withdrawal can be claimed (`ClaimDate`), whether it's
 * claimed, whether it can be claimed now (its game read and resolved for
 * the defender, the Portal taking the claim, its date come), and whether
 * its proof must be made again (the Portal refuses its game: blacklisted,
 * retired, no longer respected, or won by the challenger), with no date
 * then. Fits `/activity`'s `claims`.
 */
export type WithdrawalClaim = ClaimDate & { claimed: boolean; ready: boolean; reprove: boolean };

/** How long a withdrawal takes on the network, as the Portal and the games say. */
export type WithdrawalTiming = {
  /** The Portal's proof maturity delay, in seconds. */
  maturitySeconds: number;
  /** The Portal's dispute game finality delay, in seconds. */
  finalitySeconds: number;
  /** How often outputs come: the middle gap between the latest games, in the contracts' seconds; null without two games. */
  outputSeconds: number | null;
};

/** The game a proof goes against, and the proof. */
export type OutputProof = {
  /** The game's index in the factory. */
  disputeGameIndex: bigint;
  /** The game's address, lower case. */
  disputeGameProxy: Hex;
  /** The DuskEVM block the game's output is of. */
  l2BlockNumber: bigint;
  /** The output's root, the game's root claim. */
  outputRoot: Hex;
  outputRootProof: {
    version: Hex;
    stateRoot: Hex;
    messagePasserStorageRoot: Hex;
    latestBlockhash: Hex;
  };
  /** The message passer's storage proof of the withdrawal, its nodes as RLP. */
  withdrawalProof: Hex[];
};

/** A proof's or a claim's call on Dusk, for the app's wallet to sign. */
export type PortalCall = {
  /** The network's Portal. */
  contractId: string;
  fnName: "proveWithdrawalTransaction" | "finalizeWithdrawalTransaction";
  /** The arguments: a proof's as the Portal's data driver encoded `args`, a claim's as its codec writes them. */
  fnArgs: Uint8Array;
  /** The arguments, as the Portal's data driver takes them in JSON: bytes as arrays of numbers. */
  args: unknown;
  /** DUSK sent along: none. */
  deposit: 0n;
  /** 100M plus the withdrawal's own gas, with a 1M relay minimum. */
  gasLimit: bigint;
  /** What the call does, as `decodeBridgeCall` reads its `fnArgs`: what Dusk Wallet shows. */
  decoded: ProveCall | ClaimCall;
};

/**
 * A proof, ready to sign: the withdrawal, the game and its proof, when it
 * can be claimed if proved now (null when that can't be read), and the
 * call. `at` is when it was prepared: the app decides how long it sends it
 * as is.
 */
export type PreparedProof = {
  at: number;
  receipt: ReceiptWithdrawal;
  proof: OutputProof;
  claim: ClaimDate | null;
  call: PortalCall;
};

/** A data driver, as the app loaded it: JSON in, rkyv out. Only a proof's encoding uses one. */
export type DataDriver = Pick<DuskDataDriver, "encodeInputFn"> & Partial<Pick<DuskDataDriver, "decodeOutputFn">>;

/** A driver, a promise of one, or what loads one, once, and again after it failed. */
export type DriverSource = DataDriver | PromiseLike<DataDriver> | (() => DataDriver | PromiseLike<DataDriver>);

/** DuskEVM's JSON-RPC: a viem client (its `request`), or a URL and the `fetch` to post to it. */
export type DuskEvmClient = { request(args: { method: string; params?: unknown }): Promise<unknown> } | { url: string; fetch?: typeof fetch | undefined };

/** What `createWithdrawals` takes. */
export type WithdrawalsOptions = {
  /** The network, or its chain ID: its file names the Portal, the factory, the registry and the bridge's route. */
  network: NetworkRef;
  /** The Dusk node the Portal and the games are read on. */
  nodeUrl: string;
  /** The `fetch` the reads go through: the app's Multicall for Dusk batcher sends those one task starts in one query. */
  fetch?: typeof fetch | undefined;
  /**
   * The Portal's data driver, which only a proof's encoding loads: what the
   * app loaded, a promise of it, or what loads it, called when a proof is
   * prepared and again after a load failed. Reads, statuses and claims
   * never load one. `disputeGameFactory` is no longer read.
   */
  drivers?: { optimismPortal?: DriverSource | undefined; disputeGameFactory?: DriverSource | undefined } | undefined;
  /**
   * Where the network file's drivers are published, the directory their
   * file names follow: without an `optimismPortal` driver, a proof fetches
   * the Portal's from there with the global `fetch`, checked against the
   * SHA-256 the file pins.
   */
  driversUrl?: string | undefined;
  /** DuskEVM's RPC; the network file's, by `fetch`, by default. */
  duskEvm?: DuskEvmClient | undefined;
  /** Dusk's latest block, which contract times count from; read from the node by default. */
  latestBlock?: (() => Promise<DuskTip>) | undefined;
  /** Reads one query holds: 32 by default. */
  maxBatch?: number | undefined;
  /** How many of the newest games a proof is looked for among: 64 by default, and for anything but a positive whole number. */
  gameSearchDepth?: number | bigint | undefined;
  /**
   * Where the deployment's fixed facts are kept: each game's hub and each
   * game type's hub, once the factory names one, each hub's clock limit, and
   * each withdrawal's receipt once its DuskEVM block is final.
   */
  cache?: FactCache | undefined;
  /** The clock, in milliseconds. */
  now?: (() => number) | undefined;
};

/** A network's withdrawals, read on its Dusk node and DuskEVM. */
export type Withdrawals = {
  readonly network: Network;
  /**
   * A DuskEVM transaction's withdrawal, from its receipt; refuses as
   * `parseWithdrawalReceipt` does. The receipt is read after DuskEVM's
   * finalized block, which the receipts read at the same time share, and
   * kept in `cache` once its block is at or under that one: a final
   * receipt is read once. One that isn't final yet, or isn't a
   * withdrawal's, is read again each time.
   */
  receipt(txHash: string): Promise<ReceiptWithdrawal>;
  /**
   * Where a withdrawal is, for `submitter` (a Dusk account, or its
   * Portal address), or else its recipient's account. `proofGame`, the game
   * the last check found the proof against, puts that game's reads in the
   * same query as the Portal's.
   */
  status(txHash: string, options?: { submitter?: string | null | undefined; proofGame?: string | null | undefined }): Promise<WithdrawalStatus>;
  /**
   * When the withdrawals `submitter` proved can be claimed, by their hashes
   * (lower case keys): claimed, ready, a date, none, or to prove again.
   * Each one's record and the Portal's check go in one query, their games
   * in the next.
   */
  claims(hashes: ReadonlyArray<string>, options: { submitter: string }): Promise<Map<string, WithdrawalClaim>>;
  /** How long a withdrawal takes: the Portal's delays with the game count in one query, then the latest games. */
  timing(): Promise<WithdrawalTiming>;
  /**
   * The proof `submitter` signs: against a resolved game where one covers
   * the withdrawal, else the newest that covers it that the Portal takes a
   * proof against. Refused ("claimed", "proven", "gas", "no-proof",
   * "not-a-withdrawal") where it would do nothing or can't be made. The
   * only call that loads the Portal's data driver.
   */
  prepareProof(txHash: string, options: { submitter: string; gasLimitUpper?: bigint | number | undefined }): Promise<PreparedProof>;
  /** The claim `submitter` signs, once its status is ready to claim; refused ("not-ready", "gas") before. */
  claimCall(txHash: string, options: { submitter: string; gasLimitUpper?: bigint | number | undefined; proofGame?: string | null | undefined }): Promise<PortalCall>;
};

/** What `withdrawalCall` takes. */
export type WithdrawalCallInput = {
  /** What it moves, in DuskEVM's 18 decimals: whole lux, more than 0, at most a u64 of lux. */
  amountWei: bigint | number | string;
  /** The Dusk account it pays. */
  to: string;
  /** The DuskEVM address that sends it, which its message names as its recipient address. */
  sender: string;
  /** The gas it leaves its message on Dusk: `WITHDRAWAL_MIN_GAS_LIMIT` by default. */
  minGasLimit?: number | bigint | undefined;
};

/** A withdrawal found in DuskEVM's bridge's logs. */
export type FoundWithdrawal = {
  /** Its DuskEVM transaction, lower case. */
  hash: Hex;
  blockNumber: number;
  /** What it moves, in DuskEVM's 18 decimals, as text. */
  amountWei: string;
  /** Whom it pays on Dusk, as its extra data says: an account, a contract's ID, or null for neither. */
  destination: string | null;
};

/** Where `syncWithdrawals` got to, kept by the app and passed back as it is. */
export type WithdrawalScan = {
  /** The final blocks covered, as ranges, highest first. */
  covered: number[][];
  /**
   * Where the RPC has no finalized block: the blocks covered within
   * `UNFINALIZED_MARGIN` under the head a run read them under, as ranges,
   * highest first, the newest 16, read again once they're under a later
   * run's margin. Older ones are left to the passes over all the blocks.
   */
  open?: number[][];
  /** What was found, by hash. */
  entries: Record<string, FoundWithdrawal>;
  /** The final head the last run read under. */
  target: number | null;
  /** The blocks one search asks for. */
  window: number;
  /**
   * Its passes over the final blocks, read again once they're all covered:
   * the highest block the one under way reads next, downwards (`from`, null
   * between two), when the next one begins (`at`), and when the blocks were
   * first all covered (`since`), in milliseconds.
   */
  recheck?: { from: number | null; at: number; since: number };
  updatedAt?: number;
};

/** A withdrawal as DuskEVM's explorer lists it. */
export type ExplorerWithdrawal = {
  /** Its DuskEVM transaction, lower case. */
  hash: Hex;
  /** Who sent it, lower case. */
  from: Hex | null;
  /** Its DuskEVM block, as text; null where the list doesn't say. */
  blockNumber: string | null;
  /** In DuskEVM's 18 decimals, as text. */
  amountWei: string | null;
  /** Whom it pays on Dusk, as its call says: an account, a contract's ID, or null. */
  destination: string | null;
  /** When it was sent, ISO; null where the explorer doesn't say. */
  timestamp: string | null;
  /** The explorer's own word for where it is ("Ready to prove"); see `explorerStage`. */
  explorerStatus: string | null;
  /** Its claim's transaction, where the explorer knows it. */
  l1TransactionHash: Hex | null;
};
