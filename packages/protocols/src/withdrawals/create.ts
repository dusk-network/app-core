/**
 * A network's withdrawals on Dusk: where each is, the game its proof goes
 * against, and its proof's and claim's calls, checked before they're handed
 * over. Every read is written and read by its contract's own codec; only a
 * proof's encoding loads the Portal's data driver. Not an entry point.
 *
 * @module
 */

import { encodeFinalizeWithdrawalTransaction, type LatestGame, type ProveWithdrawalArgs } from "@dusk-network/contracts/codecs";
import { createDriverLoader, encodeProveWithdrawalTransactionWithDriver, type DuskDataDriver } from "@dusk-network/contracts/driver";
import type { Network } from "@dusk-network/networks";
import { wholeOf, withdrawalGasLimit } from "@dusk-network/primitives";
import { keccak256, numberToHex } from "viem";

import {
  BRIDGE_FUNCTIONS,
  GAME_STATUS,
  claimFrom,
  claimReadiness,
  contractClock,
  contractNow,
  duskEvmContracts,
  isCandidateGame,
  isEligibleGame,
  type ClaimDate,
  type DuskTip,
  type GameRules,
} from "../duskevm.ts";
import type { FactCache } from "../internal/cache.ts";
import { isObject, listOf, prop } from "../internal/util.ts";
import {
  MESSAGE_PASSER,
  WithdrawalError,
  ZERO_ADDRESS,
  ZERO_HASH,
  asError,
  blockNumberOf,
  bytesOf,
  checkedCall,
  driverJson,
  evmAddress,
  fixedBytes,
  hexOf,
  isHex,
  l2SequenceOf,
  outputRootOf,
  parseWithdrawalReceipt,
  proveInput,
  recipientSubmitter,
  requireSubmitter,
  settle,
  storageKey,
  submitterOf,
  toBigInt,
  withEmbeddedNode,
  withdrawalInput,
  withdrawalNetwork,
  type Settled,
} from "./core.ts";
import { createReads, evmRpc, type GameReads, type GameStatus, type ProvenRecord, type SearchedGame } from "./reads.ts";
import type {
  DataDriver,
  DriverSource,
  Hex,
  L2Withdrawal,
  OutputProof,
  PortalCall,
  PreparedProof,
  ReceiptWithdrawal,
  WaitReason,
  WithdrawalClaim,
  WithdrawalStage,
  WithdrawalStatus,
  WithdrawalTiming,
  Withdrawals,
  WithdrawalsOptions,
} from "./types.ts";

/** How many of the newest games a proof is looked for among, by default. */
export const GAME_SEARCH_DEPTH = 64;
/** Games one search for a resolved game reads at once. */
export const RESOLVED_PAGE = 32;
/** Pages of games a search for a resolved game reads at most. */
export const RESOLVED_PAGES = 3;
/**
 * How long past its clock running out a game's resolver is usually done:
 * an hour, in seconds. A game is old enough to have resolved once both
 * have passed.
 */
export const RESOLVER_LAG_SECONDS = 3_600;
/** Reads one query holds by default, as Multicall for Dusk's batcher sends them; each game checked takes 4. */
export const MAX_BATCH = 32;
/** The gas limit a proof or a claim is refused over by default: 1,000,000,000, the apps' bound. */
export const GAS_LIMIT_UPPER = 1_000_000_000n;

/** The stages, by name. */
export const STAGE: Readonly<{
  WAITING_FOR_OUTPUT: "waiting_for_output";
  READY_TO_PROVE: "ready_to_prove";
  PROVEN_WAITING: "proven_waiting";
  READY_TO_FINALIZE: "ready_to_finalize";
  FINALIZED: "finalized";
}> = Object.freeze({
  FINALIZED: "finalized",
  PROVEN_WAITING: "proven_waiting",
  READY_TO_FINALIZE: "ready_to_finalize",
  READY_TO_PROVE: "ready_to_prove",
  WAITING_FOR_OUTPUT: "waiting_for_output",
});

/** The latest games read for how often outputs come: five gaps. */
const OUTPUT_SAMPLE = 6n;
/** Games a scan for the newest covering game reads at once. */
const SCAN_PAGE = 32n;
/** Other accounts' proofs looked at, at most. */
const OTHER_PROOFS = 8n;

const PROVE = BRIDGE_FUNCTIONS.prove;
const CLAIM = BRIDGE_FUNCTIONS.claim;

/**
 * What the chain says of a game a proof went, or would go, against: its
 * status on its hub, whether the Portal blacklisted it, and whether the
 * anchor state registry calls it proper (registered, not blacklisted, not
 * retired) and respected, true for those two where the network names no
 * registry. Null where a read failed.
 */
type Standing = { status: number | null; blacklisted: boolean | null; proper: boolean | null; respected: boolean | null };

/**
 * Known to be refused: the Portal takes no proof against such a game, and
 * no claim with one. Whatever its own check says, which may take just the
 * proof and the game's registration.
 */
const isRefused = ({ blacklisted, proper, respected, status }: Standing): boolean =>
  blacklisted === true || proper === false || respected === false || status === GAME_STATUS.CHALLENGER_WINS;

/** Known to be taken: every read answered, and none of them refuses it. */
const isTaken = (game: Standing): boolean => !isRefused(game) && game.blacklisted === false && game.proper === true && game.respected === true && game.status !== null;

type Delays = { disputeGameFinalityDelaySeconds: bigint; proofMaturityDelaySeconds: bigint };
type GameSettled = [Settled<bigint>, Settled<bigint>, Settled<GameStatus>, Settled<bigint>];
type CheckSettled = { blacklisted: Settled<boolean>; check: Settled<void>; proper: Settled<boolean>; respected: Settled<boolean> };
type CheckReads = { blacklisted: Promise<boolean>; check: Promise<void>; proper: Promise<boolean> | boolean; respected: Promise<boolean> | boolean };
type ProvenValues = CheckSettled & { game: GameSettled };

/** What the Portal and the factory said of a withdrawal, in one query. */
type Snapshot = {
  ahead: { game: Hex; reads: Promise<ProvenValues> } | null;
  delays: Delays;
  finalized: boolean;
  gameCount: bigint;
  gameType: number;
  proofSubmitterCount: bigint;
  proven: ProvenRecord;
  tip: Promise<DuskTip> | null;
};

/** A search's outcome: the proof found, if any, the last read that failed, and whether a game covered the withdrawal. */
type Found = { proof: OutputProof | null; lastError: Error | null; covered: boolean };

/** What a status wants of a proof: the proof, why there's none, and what failed while looking. */
type Search = { proof: OutputProof | null; reason: WaitReason | null; error: Error | null; covered: boolean };

/** A refused proof's next step. */
type Replacement = { proofRejected: boolean; reason: WaitReason; stage: WithdrawalStage; disputeGameIndex?: bigint; proofL2BlockNumber?: bigint };

const settleGame = ([createdAt, resolvedAt, status, clock]: GameReads): Promise<GameSettled> => Promise.all([settle(createdAt), settle(resolvedAt), settle(status), settle(clock)]);

const settleChecks = ({ blacklisted, check, proper, respected }: CheckReads): Promise<CheckSettled> =>
  Promise.all([settle(blacklisted), settle(check), settle(proper), settle(respected)]).then(([b, c, p, r]) => ({ blacklisted: b, check: c, proper: p, respected: r }));

/** A positive whole number of games, or the default. */
function searchDepthOf(value: unknown): bigint {
  const n = Number(value ?? GAME_SEARCH_DEPTH);

  return Number.isSafeInteger(n) && n > 0 ? BigInt(n) : BigInt(GAME_SEARCH_DEPTH);
}

/** The proof's or the claim's gas limit, refused over the bound: less gas could leave the withdrawal's own call short. */
function gasFor(withdrawalGas: bigint, upper: unknown): bigint {
  const limit = withdrawalGasLimit(withdrawalGas);

  if (limit > wholeOf(upper ?? GAS_LIMIT_UPPER, "The gas bound")) throw new WithdrawalError("gas");

  return limit;
}

/** A driver, loaded once; one that failed to load is loaded again next time. */
function driverOf(source: DriverSource, what: string): () => Promise<DataDriver> {
  let pending: Promise<DataDriver> | null = null;

  return () => {
    if (!pending) {
      const loading = Promise.resolve(typeof source === "function" ? source() : source).then((driver: DataDriver) => {
        if (typeof prop(driver, "encodeInputFn") !== "function") throw new TypeError(`The ${what} data driver encodes nothing`);

        return driver;
      });

      pending = loading;
      loading.catch(() => {
        if (pending === loading) pending = null;
      });
    }

    return pending;
  };
}

/**
 * How a proof is encoded: by the Portal driver the app gives, read back
 * before it's handed over; else by the one the network file pins, fetched
 * from `driversUrl` with the global `fetch` when the first proof is
 * prepared, checked against its SHA-256 and kept (a failed load is tried
 * again). Null where there's neither: a proof can't be made.
 */
function proofEncoderOf(options: WithdrawalsOptions, net: Network): ((withdrawal: L2Withdrawal, proof: OutputProof, args: unknown) => Promise<Uint8Array>) | null {
  const source = options.drivers?.optimismPortal;

  if (source) {
    const driver = driverOf(source, "Portal's");

    return async (_withdrawal, _proof, args) => Uint8Array.from((await driver()).encodeInputFn(PROVE, driverJson(args)));
  }

  const pin = net.duskEvm?.drivers?.optimismPortal;
  const file = typeof pin?.file === "string" ? pin.file.trim() : "";
  const base = String(options.driversUrl ?? "")
    .trim()
    .replace(/\/+$/, "");

  if (!pin || !file || !base) return null;

  const url = `${base}/${file}`;
  const load = createDriverLoader();

  return async (withdrawal, proof) => {
    const driver: DuskDataDriver = await load(url, pin.sha256);

    return encodeProveWithdrawalTransactionWithDriver(driver, proveArgs(withdrawal, proof), { sha256: pin.sha256 });
  };
}

/** A proof's arguments as the Portal's codec reads them. */
const proveArgs = (withdrawal: L2Withdrawal, { disputeGameIndex, outputRootProof: root, withdrawalProof }: OutputProof): ProveWithdrawalArgs => ({
  disputeGameIndex,
  outputRootProof: {
    latestBlockhash: Uint8Array.from(fixedBytes(root.latestBlockhash, 32)),
    messagePasserStorageRoot: Uint8Array.from(fixedBytes(root.messagePasserStorageRoot, 32)),
    stateRoot: Uint8Array.from(fixedBytes(root.stateRoot, 32)),
    version: Uint8Array.from(fixedBytes(root.version, 32)),
  },
  withdrawal: claimArgs(withdrawal),
  withdrawalProof: withdrawalProof.map((node) => Uint8Array.from(bytesOf(node))),
});

/** A claim's withdrawal as the Portal's codec writes it. */
const claimArgs = ({ data, gasLimit, nonce, sender, target, value }: L2Withdrawal): ProveWithdrawalArgs["withdrawal"] => ({
  data: Uint8Array.from(bytesOf(data)),
  gasLimit,
  nonce,
  sender,
  target,
  value,
});

/** A game as a search of the factory lists it. A game ID packs its type, its creation time, then its address. */
const searchedGame = (game: LatestGame): SearchedGame => ({
  createdAt: game.timestamp,
  index: game.index,
  l2BlockNumber: l2SequenceOf(game.extra_data),
  proxy: hexOf(game.metadata.subarray(12)),
  rootClaim: hexOf(game.root_claim),
});

/** 32 bytes of hex, as a block's hash or a storage root is given. */
function word(value: unknown, what: string): Hex {
  if (isHex(value) && value.length === 66) return value;

  throw new TypeError(`${what} isn't 32 bytes in hex`);
}

/** A network's withdrawals: the reads go through the app's clients, and nothing is kept outside the object. */
export function createWithdrawals(options: WithdrawalsOptions): Withdrawals {
  const net = withdrawalNetwork(options?.network);
  const found = duskEvmContracts(net);

  if (!found?.disputeGameFactory) throw new TypeError("The network has no DuskEVM Portal and dispute game factory");

  const contracts = { anchorStateRegistry: found.anchorStateRegistry, disputeGameFactory: found.disputeGameFactory, portal: found.portal };
  const cache: FactCache = options.cache ?? new Map<string, string>();
  const now = options.now ?? Date.now;
  const searchDepth = searchDepthOf(options.gameSearchDepth);
  // Four reads a game checked: its status, the Portal's blacklist, the registry's two answers.
  const perQuery = Math.max(1, Math.floor(Number(options.maxBatch ?? MAX_BATCH) / 4) || 1);
  const rpc = evmRpc(options.duskEvm, net);
  const passer = net.duskEvm?.predeploys?.l2ToL1MessagePasser ?? MESSAGE_PASSER;
  const reads = createReads({ cache, contracts, fetch: options.fetch, nodeUrl: options.nodeUrl });
  const encodeProof = proofEncoderOf(options, net);
  const { factory, hub, portal, registry } = reads;

  /** Dusk's latest block, from the node's GraphQL. */
  async function nodeTip(): Promise<DuskTip> {
    const response = await reads.send(`${reads.base}/on/graphql/query`, {
      body: "query { block(height: -1) { header { height timestamp } } }",
      headers: { "Content-Type": "text/plain" },
      method: "POST",
    });

    if (!response.ok) throw new Error(`The latest block's read failed with HTTP ${response.status}`);

    const body: unknown = await response.json();
    const header = prop(prop(isObject(body) && "data" in body ? prop(body, "data") : body, "block"), "header");
    const height = prop(header, "height");
    const timestamp = prop(header, "timestamp");

    if (height === undefined || height === null || timestamp === undefined || timestamp === null) throw new Error("The latest block is unavailable");

    return { height: toBigInt(height), timestamp: toBigInt(timestamp) };
  }

  const latestBlock = options.latestBlock ?? nodeTip;

  /** Whether the registry calls a game proper and respected, where the network names one; yes for both where it doesn't. */
  const registryReads = (proxy: string): [Promise<boolean> | boolean, Promise<boolean> | boolean] =>
    registry ? [registry.proper(proxy).then(Boolean), registry.respected(proxy).then(Boolean)] : [true, true];

  /**
   * A game's standing: its status on its own hub, which the factory names
   * (a type's hub answers for a game it doesn't hold as in progress), with
   * the Portal's blacklist and the registry's two answers. Those don't wait
   * for the hub: they go in one query with it, or with the status once the
   * hub was read.
   */
  const standingOf = (proxy: string): Promise<Standing> => {
    const status = reads
      .hubOfGame(proxy)
      .then((hubId) => hub(hubId).status(proxy))
      .then(Number, () => null);
    const blacklisted = portal.blacklisted(proxy).then(Boolean, () => null);
    const [proper, respected] = registryReads(proxy);

    return Promise.all([status, blacklisted, Promise.resolve(proper).catch(() => null), Promise.resolve(respected).catch(() => null)]).then(
      ([statusRead, blacklistRead, properRead, respectedRead]) => ({ blacklisted: blacklistRead, proper: properRead, respected: respectedRead, status: statusRead })
    );
  };

  /** Where a final receipt is kept: by the network, its Portal and the transaction's hash, so another network's or deployment's stays apart. */
  const receiptKey = (hash: string): string => `receipt:${net.chainId}:${contracts.portal}:${hash}`;

  let finalizing: Promise<bigint | null> | null = null;

  /** DuskEVM's finalized block's height, or null where it can't be read; the receipts read at the same time share one read. */
  function finalizedHeight(): Promise<bigint | null> {
    if (!finalizing) {
      const reading = Promise.resolve()
        .then(() => rpc("eth_getBlockByNumber", ["finalized", false]))
        .then(
          (block) => blockNumberOf(prop(block, "number")),
          () => null
        );

      finalizing = reading;
      reading.then(() => {
        if (finalizing === reading) finalizing = null;
      });
    }

    return finalizing;
  }

  const receiptReads = new Map<string, Promise<unknown>>();

  /** The withdrawal a kept receipt records, as when it was kept; null when none is kept, or what is kept isn't this transaction's withdrawal. */
  function keptReceipt(hash: string): ReceiptWithdrawal | null {
    try {
      const text = cache.get(receiptKey(hash));

      if (typeof text !== "string" || !text) return null;

      const kept: unknown = JSON.parse(text);
      const withdrawal = parseWithdrawalReceipt(net, kept);

      return withdrawal.transactionHash === hash ? withdrawal : null;
    } catch {
      return null;
    }
  }

  /**
   * Keeps a receipt that can't change any more: a withdrawal's, of this
   * transaction, in a block at or under `final`, the finalized height read
   * before the receipt was. A failed or missing receipt, or one that isn't
   * a withdrawal's, isn't kept. Kept as the RPC gave it, once its text
   * reads back as the same withdrawal.
   */
  function keepIfFinal(hash: string, raw: unknown, final: bigint): void {
    try {
      const withdrawal = parseWithdrawalReceipt(net, raw);
      const block = blockNumberOf(prop(raw, "blockNumber"));

      if (block === null || block !== withdrawal.blockNumber || block > final || withdrawal.transactionHash !== hash) return;

      const text = JSON.stringify(raw);
      const reread: unknown = JSON.parse(text);
      const again = parseWithdrawalReceipt(net, reread);

      if (again.withdrawalHash !== withdrawal.withdrawalHash || again.blockNumber !== block || again.transactionHash !== hash) return;

      cache.set(receiptKey(hash), text);
    } catch {
      // Not kept: it's read again next time.
    }
  }

  /**
   * A transaction's receipt as DuskEVM gives it, read after DuskEVM's
   * finalized block: a receipt read once its block is final is the final
   * chain's, and is kept. The callers asking for one receipt at the same
   * time share one read.
   */
  function readReceipt(hash: string): Promise<unknown> {
    let reading = receiptReads.get(hash);

    if (!reading) {
      const pending = (async () => {
        const final = await finalizedHeight();
        const raw = await rpc("eth_getTransactionReceipt", [hash]);

        if (final !== null) keepIfFinal(hash, raw, final);

        return raw;
      })();

      reading = pending;
      receiptReads.set(hash, pending);
      pending.then(
        () => receiptReads.delete(hash),
        () => receiptReads.delete(hash)
      );
    }

    return reading;
  }

  /** A transaction's withdrawal, from its receipt: the one kept once its block was final, else the one DuskEVM gives now. */
  async function receipt(txHash: string): Promise<ReceiptWithdrawal> {
    if (typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new WithdrawalError("bad-hash");

    const hash = txHash.toLowerCase();

    return keptReceipt(hash) ?? parseWithdrawalReceipt(net, await readReceipt(hash));
  }

  /** The withdrawal's proof against the output of DuskEVM block `l2Block`: the block, and the message passer's storage proof of it there. */
  async function outputProof(withdrawalHash: Hex, l2Block: bigint): Promise<Pick<OutputProof, "outputRoot" | "outputRootProof" | "withdrawalProof">> {
    const key = storageKey(withdrawalHash);
    const [block, proof] = await Promise.all([rpc("eth_getBlockByNumber", [numberToHex(l2Block), false]), rpc("eth_getProof", [passer, [key], numberToHex(l2Block)])]);

    if (!block) throw new Error(`DuskEVM block ${l2Block} isn't available`);

    const nodes = listOf(prop(listOf(prop(proof, "storageProof"))[0], "proof"));
    const storageHash = prop(proof, "storageHash");

    if (!storageHash || !nodes.length) throw new Error("The withdrawal's storage proof isn't available");
    if (!nodes.every(isHex)) throw new TypeError("The withdrawal's storage proof isn't hex");

    const outputRootProof = {
      latestBlockhash: word(prop(block, "hash"), "The block's hash"),
      messagePasserStorageRoot: word(storageHash, "The storage root"),
      stateRoot: word(prop(block, "stateRoot"), "The block's state root"),
      version: ZERO_HASH,
    };

    return { outputRoot: outputRootOf(outputRootProof), outputRootProof, withdrawalProof: withEmbeddedNode(keccak256(key), nodes.filter(isHex)) };
  }

  /**
   * The first of a page of games that covers the withdrawal, whose root
   * claim is its output's, and that the Portal takes a proof against, with
   * its proof, and whether any covered it. The page's metadata goes in one
   * query.
   */
  async function proofInGames(games: LatestGame[], withdrawal: ReceiptWithdrawal): Promise<Found> {
    let lastError: Error | null = null;
    let covered = false;
    const metadata = await Promise.all(games.map((game) => settle(factory.metadataAt(game.index)).then((read) => ({ index: game.index, read }))));

    for (const { index, read } of metadata) {
      try {
        if (read.error !== null) throw read.error;

        const { l2BlockNumber, rootClaim } = read.value;

        if (l2BlockNumber < withdrawal.blockNumber) continue;

        covered = true;

        const proof = await outputProof(withdrawal.withdrawalHash, l2BlockNumber);

        if (proof.outputRoot.toLowerCase() !== rootClaim) continue;

        const disputeGameProxy = await factory.gameAt(index);
        const standing = await standingOf(disputeGameProxy);

        // Not one blacklisted, retired, no longer respected, or won by the
        // challenger: the Portal takes no proof against it. Nor one whose
        // standing can't be read. An older game that covers the withdrawal
        // may do.
        if (!isTaken(standing)) {
          if (!isRefused(standing)) lastError = new Error(`Whether the Portal takes a proof against game ${index} can't be read`);

          continue;
        }

        return { covered, lastError, proof: { ...proof, disputeGameIndex: index, disputeGameProxy, l2BlockNumber } };
      } catch (error) {
        lastError = asError(error);
      }
    }

    return { covered, lastError, proof: null };
  }

  /**
   * The newest game of the Portal's type that covers the withdrawal and
   * that the Portal takes a proof against, among the newest `searchDepth`,
   * a page at a time.
   */
  async function scanGames({ gameType, start, withdrawal }: { gameType: number; start: bigint; withdrawal: ReceiptWithdrawal }): Promise<Found> {
    let from = start;
    let remaining = searchDepth;
    let lastError: Error | null = null;
    let covered = false;

    while (remaining > 0n) {
      const games = await factory.latestGames(gameType, from, remaining > SCAN_PAGE ? SCAN_PAGE : remaining);
      const oldest = games.at(-1);

      if (!oldest) break;

      const searched = await proofInGames(games, withdrawal);

      if (searched.proof) return searched;

      lastError = searched.lastError ?? lastError;
      covered ||= searched.covered;

      if (oldest.index === 0n) break;

      from = oldest.index - 1n;
      remaining -= BigInt(games.length);
    }

    return { covered, lastError, proof: null };
  }

  /**
   * The first of `games` that covers the withdrawal, has resolved for its
   * proposal, and that the Portal would take a proof against, with the
   * withdrawal's proof against it. Each game's standing (`standingOf`) goes
   * to the node a batch at a time, newest first, until one passes. `stop`
   * when DuskEVM no longer gives a block's proof: an older game's won't
   * come either.
   */
  async function resolvedIn(games: SearchedGame[], { rules, withdrawal }: { rules: GameRules; withdrawal: ReceiptWithdrawal }): Promise<{ proof?: OutputProof; stop?: boolean }> {
    for (let from = 0; from < games.length; from += perQuery) {
      const batch = games.slice(from, from + perQuery);
      const checked = await Promise.all(batch.map((game) => standingOf(game.proxy).then((standing) => ({ ...game, ...standing }))));

      for (const game of checked.filter((each) => isEligibleGame(each, rules) && isTaken(each))) {
        try {
          const proof = await outputProof(withdrawal.withdrawalHash, game.l2BlockNumber);

          if (proof.outputRoot.toLowerCase() === game.rootClaim) {
            return { proof: { ...proof, disputeGameIndex: game.index, disputeGameProxy: game.proxy, l2BlockNumber: game.l2BlockNumber } };
          }
        } catch {
          return { stop: true };
        }
      }
    }

    return {};
  }

  /**
   * A game covering the withdrawal that has already resolved for its
   * proposal, and that the Portal would take a proof against: a proof
   * against it can be claimed exactly its maturity delay later. Games come
   * at a steady pace, so the search starts about where games are old enough
   * to have resolved, and goes back a few pages; other game types share the
   * factory's index. Null when none covers the withdrawal yet, none of them
   * has resolved and passes, or the anchor state registry isn't known.
   */
  async function resolvedProof({ gameCount, gameType, tip, withdrawal }: { gameCount: bigint; gameType: number; tip: DuskTip; withdrawal: ReceiptWithdrawal }): Promise<OutputProof | null> {
    if (!registry) return null;

    const page = async (from: bigint): Promise<SearchedGame[]> => (await factory.latestGames(gameType, from, BigInt(RESOLVED_PAGE))).map(searchedGame);
    // In one query: the type's hub, whose clock says which games are old
    // enough to have resolved, the newest games, and when the respected game
    // type last changed. Games created then or before are retired.
    const [hubId, newest, updatedAt] = await Promise.all([reads.hubOfType(gameType), page(gameCount - 1n), registry.updatedAt()]);
    const [first] = newest;
    const last = newest.at(-1);

    if (!first || !last || newest.length < 2) return null;

    // Its clock ran out, and its resolver's usual lag has passed.
    const cutoff = contractNow(contractClock(first.createdAt, tip), tip) - (await reads.hubClock(hubId)) - BigInt(RESOLVER_LAG_SECONDS);
    const pace = (first.createdAt - last.createdAt) / (first.index - last.index || 1n) || 1n;
    const back = first.createdAt > cutoff ? (first.createdAt - cutoff + pace - 1n) / pace : 0n;
    let from = first.index > back ? first.index - back : 0n;
    const rules: GameRules = { respectedGameTypeUpdatedAt: updatedAt, withdrawalBlockNumber: withdrawal.blockNumber };

    for (let pages = 0; pages < RESOLVED_PAGES; pages += 1) {
      const games = await page(from);
      const old = games.filter((game) => game.createdAt <= cutoff);
      const [newestOld] = old;

      // The newest of them doesn't cover the withdrawal: none does.
      if (newestOld && newestOld.l2BlockNumber < withdrawal.blockNumber) return null;

      const resolved = await resolvedIn(
        old.filter((game) => isCandidateGame(game, rules)),
        { rules, withdrawal }
      );

      if (resolved.proof || resolved.stop) return resolved.proof ?? null;

      const oldest = games.at(-1);

      if (!oldest || oldest.index === 0n) break;

      from = oldest.index - 1n;
    }

    return null;
  }

  /**
   * The game to prove the withdrawal against, with its proof: the newest
   * game covering it, or with `tip`, one that has already resolved where
   * there is one.
   */
  async function findProof({ snapshot, tip = null, withdrawal }: { snapshot: Snapshot; withdrawal: ReceiptWithdrawal; tip?: DuskTip | null }): Promise<Search> {
    const { gameCount, gameType } = snapshot;

    if (gameCount === 0n) return { covered: false, error: null, proof: null, reason: "no-games" };

    if (tip) {
      const resolved = await resolvedProof({ gameCount, gameType, tip, withdrawal }).catch(() => null);

      if (resolved) return { covered: true, error: null, proof: resolved, reason: null };
    }

    const scanned = await scanGames({ gameType, start: gameCount - 1n, withdrawal });

    return scanned.proof
      ? { covered: true, error: null, proof: scanned.proof, reason: null }
      : { covered: scanned.covered, error: scanned.lastError, proof: null, reason: "no-output" };
  }

  /**
   * The game a status says a proof would go against now: the newest the
   * Portal takes, among the newest `searchDepth`; where none of those
   * covering the withdrawal is one (`covered`: a proof went against one),
   * one that has resolved, as `prepareProof` finds it. A status then offers
   * a proof wherever one can be prepared.
   */
  async function provableProof({
    covered = false,
    snapshot,
    tip = null,
    withdrawal,
  }: {
    snapshot: Snapshot;
    withdrawal: ReceiptWithdrawal;
    tip?: Promise<DuskTip> | DuskTip | null;
    covered?: boolean;
  }): Promise<Search> {
    const searched = await findProof({ snapshot, withdrawal });

    if (searched.proof || snapshot.gameCount === 0n || !(covered || searched.covered)) return searched;

    const resolved = await Promise.resolve(tip ?? latestBlock())
      .then((at) => resolvedProof({ gameCount: snapshot.gameCount, gameType: snapshot.gameType, tip: at, withdrawal }))
      .catch(() => null);

    return resolved ? { covered: true, error: null, proof: resolved, reason: null } : searched;
  }

  /**
   * What a proven withdrawal's stage and date need beyond the Portal's
   * record: its game on its hub, whether the Portal blacklisted it, the
   * Portal's own check, and whether the registry calls it proper and
   * respected. Started together, so they go in one query.
   */
  const provenReads = (hubId: string, hash: Hex, proxy: Hex, submitter: Hex): Promise<ProvenValues> => {
    const game = reads.gameReads(hubId, proxy);
    const blacklisted = portal.blacklisted(proxy);
    const check = portal.check(hash, submitter);
    const [proper, respected] = registryReads(proxy);

    return Promise.all([settleGame(game), settleChecks({ blacklisted, check, proper, respected })]).then(([gameRead, checks]) => ({ ...checks, game: gameRead }));
  };

  async function portalDelays(): Promise<Delays> {
    const [maturity, finality] = await Promise.all([portal.maturity(), portal.finality()]);

    return { disputeGameFinalityDelaySeconds: finality, proofMaturityDelaySeconds: maturity };
  }

  /**
   * The Portal's and the factory's values a status needs, in one query: the
   * record of `submitter`'s proof, the delays, the game type and count. The
   * game the last check found the proof against (`game`) goes in the same
   * query, once its hub was read.
   */
  async function readSnapshot(
    withdrawalHash: Hex,
    submitter: Hex | null,
    { game = null, tip = null }: { game?: string | null | undefined; tip?: Promise<DuskTip> | null | undefined } = {}
  ): Promise<Snapshot> {
    const id = hexOf(fixedBytes(withdrawalHash, 32));
    const proxy = game ? evmAddress(game, "The proof's game") : null;
    const hubId = proxy && submitter ? reads.knownHubOf(proxy) : null;
    const ahead = proxy && hubId && submitter ? { game: proxy, reads: provenReads(hubId, id, proxy, submitter) } : null;
    const [finalized, count, proven, delays, gameType, gameCount] = await Promise.all([
      portal.finalized(id),
      portal.submitterCount(id),
      submitter ? portal.proven(id, submitter) : null,
      portalDelays(),
      portal.gameType(),
      factory.gameCount(),
    ]);

    return { ahead, delays, finalized, gameCount, gameType, proofSubmitterCount: count, proven: proven ?? { disputeGameProxy: ZERO_ADDRESS, timestamp: 0n }, tip };
  }

  /**
   * Whether another account holds a proof that still stands. A game known
   * to be refused never stands: blacklisted, retired, not respected, or won
   * by the challenger, whatever the Portal's check says. Otherwise the
   * Portal's own check decides first: it passes, or fails only on maturity,
   * for a proof that stands; else a game read and not refused stands, and
   * an unreadable one doesn't count. The Portal only lets the account that
   * proved claim with that proof.
   */
  async function provenByOther(withdrawalHash: Hex, own: Hex | null, count: bigint): Promise<boolean> {
    const n = Number(count > OTHER_PROOFS ? OTHER_PROOFS : count);

    if (n === 0) return false;

    const id = hexOf(fixedBytes(withdrawalHash, 32));
    const submitters = (await Promise.all(Array.from({ length: n }, (_, index) => portal.submitterAt(id, BigInt(index))))).filter((address) => address !== own);

    if (!submitters.length) return false;

    const proofs = await Promise.all(submitters.map((address) => portal.proven(id, address).then(({ disputeGameProxy, timestamp }) => ({ address, proxy: disputeGameProxy, timestamp }))));
    const standing = proofs.filter(({ proxy, timestamp }) => timestamp !== 0n && proxy !== ZERO_ADDRESS);
    // Read together, so a multicall carries each check's own refusal.
    const checks = await Promise.all(
      standing.map(({ address, proxy }) =>
        Promise.all([
          portal.check(id, address).then(
            () => "ready",
            (error: unknown) => asError(error).message
          ),
          standingOf(proxy),
        ])
      )
    );

    for (const [check, game] of checks) {
      if (isRefused(game)) continue;
      if (check === "ready" || /maturity delay not met/i.test(check)) return true;
      if (game.status !== null) return true;
    }

    return false;
  }

  /** A withdrawal no proof of the account's covers yet: ready to prove once a game covers it. */
  async function unproven(base: WithdrawalStatus, snapshot: Snapshot): Promise<WithdrawalStatus> {
    const searched = await provableProof({ snapshot, tip: snapshot.tip, withdrawal: base });

    if (!searched.proof) {
      return { ...base, ...(searched.error ? { error: searched.error } : {}), reason: searched.reason, stage: STAGE.WAITING_FOR_OUTPUT };
    }

    return {
      ...base,
      disputeGameIndex: searched.proof.disputeGameIndex,
      proofL2BlockNumber: searched.proof.l2BlockNumber,
      provenByOther: await provenByOther(base.withdrawalHash, base.proofSubmitter, snapshot.proofSubmitterCount),
      stage: STAGE.READY_TO_PROVE,
    };
  }

  /** A proof the Portal won't take: proved again against another game it takes, where there is one, as `prepareProof` would find it. */
  async function replacement(base: WithdrawalStatus, snapshot: Snapshot, proxy: Hex, tip: DuskTip): Promise<Replacement> {
    const searched = await provableProof({ covered: true, snapshot, tip, withdrawal: base });

    if (searched.proof && searched.proof.disputeGameProxy !== proxy) {
      return {
        disputeGameIndex: searched.proof.disputeGameIndex,
        proofL2BlockNumber: searched.proof.l2BlockNumber,
        proofRejected: false,
        reason: "proof-rejected",
        stage: STAGE.READY_TO_PROVE,
      };
    }

    return { proofRejected: true, reason: "proof-rejected", stage: STAGE.PROVEN_WAITING };
  }

  /**
   * A proven withdrawal's stage and claim date. The proof's game is read on
   * its own hub, as the Portal reads it, with whether the Portal blacklisted
   * it, whether the registry calls it proper and respected, and the Portal's
   * own check; Dusk's latest block gives the contracts' time. A proof time
   * on testnet's height clock is converted, not dropped. A game the Portal
   * refuses makes the proof one to make again, whatever its check says. A
   * game, or its standing, that can't be read leaves the date known so far
   * (no `readyAt`), and nothing to claim; a date past while the Portal still
   * refuses the claim says nothing more. A claim is ready from its date
   * only, its game resolved for the defender: a Portal whose check takes
   * just the proof and its game says yes before it, and refuses the claim
   * itself.
   */
  async function proven(base: WithdrawalStatus, snapshot: Snapshot, submitter: Hex): Promise<WithdrawalStatus> {
    const { disputeGameProxy: proxy, timestamp } = snapshot.proven;
    const id = hexOf(fixedBytes(base.withdrawalHash, 32));
    const read =
      snapshot.ahead?.game === proxy
        ? snapshot.ahead.reads
        : (() => {
            // The Portal's and the registry's don't wait for the game's hub.
            const blacklisted = portal.blacklisted(proxy);
            const check = portal.check(id, submitter);
            const [proper, respected] = registryReads(proxy);
            const checkReads = settleChecks({ blacklisted, check, proper, respected });
            const gameRead = reads.hubOfGame(proxy).then(
              (hubId) => settleGame(reads.gameReads(hubId, proxy)),
              (error: unknown): GameSettled => {
                const failed = { error: asError(error), value: null };

                return [failed, failed, failed, failed];
              }
            );

            return Promise.all([gameRead, checkReads]).then(([gameValues, checks]): ProvenValues => ({ ...checks, game: gameValues }));
          })();
    const [tip, values] = await Promise.all([snapshot.tip ?? latestBlock(), read]);
    const clock = contractClock(timestamp, tip);
    const provenAt = clock === "height" ? BigInt(tip.timestamp) + timestamp - 10n * BigInt(tip.height) : timestamp;
    const { blacklisted, check, proper, respected } = values;
    const [createdAt, resolvedAt, status, maxClock] = values.game;
    const game =
      createdAt.error === null && resolvedAt.error === null && status.error === null && maxClock.error === null
        ? reads.asGame([createdAt.value, resolvedAt.value, status.value, maxClock.value])
        : null;
    const standing: Standing = {
      blacklisted: blacklisted.error ? null : blacklisted.value === true,
      proper: proper.error ? null : Boolean(proper.value),
      respected: respected.error ? null : Boolean(respected.value),
      status: status.error ? null : Number(status.value),
    };
    const record: WithdrawalStatus = { ...base, disputeGameProxy: proxy, provenAt };

    // A proof whose game the Portal refuses is made again, whatever the
    // Portal's own check says: it may take just the proof and its game.
    if (isRefused(standing)) {
      return { ...record, claimOverdue: false, readyAt: null, readyAtExact: false, ...(await replacement(base, snapshot, proxy, tip)) };
    }

    // Nothing is ready, nor dated, before all of that is read.
    if (!game || game.createdAt === 0n || !isTaken(standing)) return { ...record, reason: "game-unreadable", stage: STAGE.PROVEN_WAITING };

    const claim = claimFrom({ clock, game, portal: snapshot.delays, provenAt: timestamp, tip });
    const { claimOverdue, ready, readyAt, readyAtExact, refused } = claimReadiness({ claim, portalAccepts: !check.error, tip });

    // Ready once the Portal takes the claim and its date has come, its game
    // resolved for the defender: before, the date is only the earliest.
    if (ready && claim.exact) return { ...record, claimOverdue, readyAt, readyAtExact, stage: STAGE.READY_TO_FINALIZE };

    return {
      ...record,
      // Not ready while its game hasn't resolved, however long it's late.
      claimOverdue: ready ? claim.overdue : claimOverdue,
      readyAt,
      readyAtExact,
      // Past its date and still refused: the date says nothing more.
      reason: refused ? "portal-refuses" : game.status === GAME_STATUS.IN_PROGRESS ? "game-in-progress" : "game-not-final",
      stage: STAGE.PROVEN_WAITING,
    };
  }

  async function statusOf(withdrawal: ReceiptWithdrawal, submitter: Hex | null, snapshot: Snapshot): Promise<WithdrawalStatus> {
    const base: WithdrawalStatus = {
      ...withdrawal,
      proofRejected: false,
      proofSubmitter: submitter,
      proofSubmitterCount: snapshot.proofSubmitterCount,
      reason: null,
      stage: STAGE.WAITING_FOR_OUTPUT,
    };

    if (snapshot.finalized) return { ...base, stage: STAGE.FINALIZED };

    const { disputeGameProxy, timestamp } = snapshot.proven;

    if (!submitter || snapshot.proofSubmitterCount === 0n || timestamp === 0n || disputeGameProxy === ZERO_ADDRESS) return unproven(base, snapshot);

    return proven(base, snapshot, submitter);
  }

  async function status(
    txHash: string,
    { proofGame = null, submitter = null }: { submitter?: string | null | undefined; proofGame?: string | null | undefined } = {}
  ): Promise<WithdrawalStatus> {
    const withdrawal = await receipt(txHash);
    const owner = submitterOf(submitter) ?? recipientSubmitter(withdrawal.facts);
    // With the proof's game known from the last check, the latest block is
    // read alongside: the proof's claim date needs it.
    const tip = proofGame ? latestBlock() : null;

    tip?.catch(() => {});

    return statusOf(withdrawal, owner, await readSnapshot(withdrawal.withdrawalHash, owner, { game: proofGame, tip }));
  }

  /** A call to the Portal, read back as Dusk Wallet reads it before it's handed over. */
  function portalCall(fnName: PortalCall["fnName"], args: unknown, fnArgs: Uint8Array, gasLimit: bigint, built: { facts: ReceiptWithdrawal["facts"]; proof: OutputProof | null }): PortalCall {
    const decoded = checkedCall(net, contracts.portal, fnName, fnArgs, built);

    return { args, contractId: contracts.portal, decoded, deposit: 0n, fnArgs, fnName, gasLimit };
  }

  /**
   * When a proof made now against `proof`'s game can be claimed: exact when
   * the game has resolved, the earliest otherwise; null when that can't be
   * read.
   */
  async function claimIfProvedNow(snapshot: Snapshot, proof: OutputProof, tip: DuskTip): Promise<ClaimDate | null> {
    try {
      const game = await reads.readGame(await reads.hubOfGame(proof.disputeGameProxy), proof.disputeGameProxy);
      const claim = claimFrom({ game, portal: snapshot.delays, tip });

      return claim.at === null ? null : claim;
    } catch {
      return null;
    }
  }

  /** The proof's call: encoded by the Portal's driver, the only use of one, and read back. */
  async function proveCall(withdrawal: ReceiptWithdrawal, proof: OutputProof, gasLimit: bigint): Promise<PortalCall> {
    const args = proveInput(withdrawal.withdrawal, proof);

    if (!encodeProof) throw new TypeError("The Portal's data driver is needed to prove: pass drivers.optimismPortal or driversUrl");

    return portalCall(PROVE, args, await encodeProof(withdrawal.withdrawal, proof, args), gasLimit, { facts: withdrawal.facts, proof });
  }

  async function prepareProof(txHash: string, options: { submitter: string; gasLimitUpper?: bigint | number | undefined }): Promise<PreparedProof> {
    const owner = requireSubmitter(prop(options, "submitter"));
    const withdrawal = await receipt(txHash);
    // A withdrawal whose claim couldn't be sent isn't proved either: they take the same gas.
    const gasLimit = gasFor(withdrawal.facts.gasLimit, prop(options, "gasLimitUpper"));
    const tipRead = latestBlock();

    tipRead.catch(() => {});

    const snapshot = await readSnapshot(withdrawal.withdrawalHash, owner, { tip: tipRead });

    // A proof of a claimed withdrawal, or one this account has already,
    // costs its fee for nothing. Only a proof the Portal rejected is made
    // again, where its status found a game to make it against.
    let current: WithdrawalStatus | null = null;

    if (snapshot.finalized || (snapshot.proven.timestamp !== 0n && snapshot.proven.disputeGameProxy !== ZERO_ADDRESS)) {
      current = await statusOf(withdrawal, owner, snapshot);

      if (current.stage === STAGE.FINALIZED) throw new WithdrawalError("claimed", undefined, { status: current });
      if (current.stage !== STAGE.READY_TO_PROVE) throw new WithdrawalError("proven", undefined, { status: current });
    }

    const tip = await tipRead;
    const searched = await findProof({ snapshot, tip, withdrawal });

    if (!searched.proof) throw new WithdrawalError("no-proof", undefined, { cause: searched.error ?? undefined, reason: searched.reason });
    // Never again against the game the Portal refuses the account's proof against.
    if (current && searched.proof.disputeGameProxy === snapshot.proven.disputeGameProxy) throw new WithdrawalError("proven", undefined, { status: current });

    const [claim, call] = await Promise.all([claimIfProvedNow(snapshot, searched.proof, tip), proveCall(withdrawal, searched.proof, gasLimit)]);

    return { at: now(), call, claim, proof: searched.proof, receipt: withdrawal };
  }

  async function claimCall(txHash: string, options: { submitter: string; gasLimitUpper?: bigint | number | undefined; proofGame?: string | null | undefined }): Promise<PortalCall> {
    const owner = requireSubmitter(prop(options, "submitter"));
    const proofGame = prop(options, "proofGame");
    const current = await status(txHash, { proofGame: typeof proofGame === "string" ? proofGame : null, submitter: owner });

    if (current.stage !== STAGE.READY_TO_FINALIZE) throw new WithdrawalError("not-ready", undefined, { status: current });

    const gasLimit = gasFor(current.facts.gasLimit, prop(options, "gasLimitUpper"));

    return portalCall(CLAIM, withdrawalInput(current.withdrawal), encodeFinalizeWithdrawalTransaction(claimArgs(current.withdrawal)), gasLimit, { facts: current.facts, proof: null });
  }

  type ClaimRecord = { claimed: boolean; provenAt: bigint; proxy: Hex; ready: boolean };
  type ProofGame = Standing & { createdAt: bigint; maxClockDuration: bigint; resolvedAt: bigint; status: GameStatus };

  /**
   * The games of the proofs still waiting, each on its hub, with whether
   * the Portal blacklisted it and whether the registry calls it proper and
   * respected, in one query. A game any of that can't be read of is null.
   */
  async function proofGames(records: ClaimRecord[]): Promise<Map<Hex, ProofGame | null>> {
    const proxies = [...new Set(records.filter((record) => !record.claimed && record.provenAt !== 0n && record.proxy !== ZERO_ADDRESS).map((record) => record.proxy))];
    const hubs = await Promise.all(proxies.map((proxy) => reads.hubOfGame(proxy).catch(() => null)));
    const games = await Promise.all(
      proxies.map((proxy, at): Promise<ProofGame | null> | null => {
        const hubId = hubs[at];

        if (!hubId) return null;

        const game = reads.readGame(hubId, proxy);
        const blacklisted = portal.blacklisted(proxy).then(Boolean);
        const [proper, respected] = registryReads(proxy);

        return Promise.all([game, blacklisted, proper, respected])
          .then(([read, isBlacklisted, isProper, isRespected]) => ({ ...read, blacklisted: isBlacklisted, proper: isProper, respected: isRespected }))
          .catch(() => null);
      })
    );

    return new Map(proxies.map((proxy, at) => [proxy, games[at] ?? null]));
  }

  async function claims(hashes: ReadonlyArray<string>, options: { submitter: string }): Promise<Map<string, WithdrawalClaim>> {
    const account = requireSubmitter(prop(options, "submitter"));
    const ids = hashes.map((hash) => hexOf(fixedBytes(hash, 32)));
    const tip = settle(latestBlock());
    const [delays, ...records] = await Promise.all([
      portalDelays(),
      ...ids.map((id) =>
        Promise.all([portal.finalized(id), portal.proven(id, account), settle(portal.check(id, account))]).then(
          ([finalized, proof, check]): ClaimRecord => ({ claimed: finalized, provenAt: proof.timestamp, proxy: proof.disputeGameProxy, ready: check.error === null })
        )
      ),
    ]);
    const games = await proofGames(records);
    const latest = (await tip).value ?? null;

    return new Map(
      hashes.flatMap((hash, at): [string, WithdrawalClaim][] => {
        const record = records[at];

        if (!record) return [];

        const game = record.claimed ? null : (games.get(record.proxy) ?? null);
        // The Portal takes no claim of a proof whose game was blacklisted,
        // retired or is no longer respected, or that the challenger won,
        // whatever its own check says: it must be made again.
        const reprove = Boolean(game && isRefused(game));
        const claim: ClaimDate =
          game && latest && !reprove
            ? claimFrom({ clock: contractClock(record.provenAt, latest), game, portal: delays, provenAt: record.provenAt, tip: latest })
            : { at: null, exact: false, overdue: false };
        // Ready once the Portal takes the claim and its date has come, its
        // game resolved for the defender: all of it read, never on the
        // Portal's check alone.
        const ready = Boolean(!record.claimed && game && latest && isTaken(game) && claim.exact && claimReadiness({ claim, portalAccepts: record.ready, tip: latest }).ready);

        return [[hash.toLowerCase(), { ...claim, claimed: record.claimed, ready, reprove }]];
      })
    );
  }

  async function timing(): Promise<WithdrawalTiming> {
    const [delays, gameType, count] = await Promise.all([portalDelays(), portal.gameType(), factory.gameCount()]);
    const games = count > 1n ? await factory.latestGames(gameType, count - 1n, count < OUTPUT_SAMPLE ? count : OUTPUT_SAMPLE) : [];
    const times = games.map((game) => Number(game.timestamp)).sort((a, b) => b - a);
    const gaps = times
      .slice(1)
      .map((time, index) => (times[index] ?? time) - time)
      .filter((gap) => gap > 0)
      .sort((a, b) => a - b);

    return {
      finalitySeconds: Number(delays.disputeGameFinalityDelaySeconds),
      maturitySeconds: Number(delays.proofMaturityDelaySeconds),
      outputSeconds: gaps[Math.floor(gaps.length / 2)] ?? null,
    };
  }

  return Object.freeze({ claimCall, claims, network: net, prepareProof, receipt, status, timing });
}
