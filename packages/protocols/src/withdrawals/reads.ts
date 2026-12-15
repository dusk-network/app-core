/**
 * DuskEVM's RPC, and the reads of the bridge's contracts on Dusk, each
 * written and read by its contract's own codec: no data driver is loaded
 * for any read. Not an entry point.
 *
 * @module
 */

import {
  decodeCheckWithdrawal,
  decodeCreatedAtForGame,
  decodeDisputeGameBlacklist,
  decodeDisputeGameFinalityDelaySeconds,
  decodeFinalizedWithdrawals,
  decodeGameAtIndex,
  decodeGameContractId,
  decodeGameCount,
  decodeGameMetadataAtIndex,
  decodeIsGameProper,
  decodeIsGameRespected,
  decodeLatestGames,
  decodeMaxClockDuration,
  decodeNumProofSubmitters,
  decodeProofMaturityDelaySeconds,
  decodeProofSubmitters,
  decodeProvenWithdrawals,
  decodeResolvedAtForGame,
  decodeRespectedGameType,
  decodeRespectedGameTypeUpdatedAt,
  decodeStatusForGame,
  decodeVirtualGameHubId,
  encodeCheckWithdrawal,
  encodeCreatedAtForGame,
  encodeDisputeGameBlacklist,
  encodeDisputeGameFinalityDelaySeconds,
  encodeFinalizedWithdrawals,
  encodeFindLatestGames,
  encodeGameAtIndex,
  encodeGameContractId,
  encodeGameCount,
  encodeGameMetadataAtIndex,
  encodeIsGameProper,
  encodeIsGameRespected,
  encodeMaxClockDuration,
  encodeNumProofSubmitters,
  encodeProofMaturityDelaySeconds,
  encodeProofSubmitters,
  encodeProvenWithdrawals,
  encodeResolvedAtForGame,
  encodeRespectedGameType,
  encodeRespectedGameTypeUpdatedAt,
  encodeStatusForGame,
  encodeVirtualGameHubId,
  type LatestGame,
} from "@dusk-network/contracts/codecs";
import type { Network } from "@dusk-network/networks";

import { readContract } from "../history.ts";
import type { FactCache } from "../internal/cache.ts";
import { prop } from "../internal/util.ts";
import { addressHex, hexOf } from "./core.ts";
import type { DuskEvmClient, Hex } from "./types.ts";

/** A JSON-RPC call to DuskEVM: its result, as the RPC gives it. */
export type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;

/** DuskEVM's JSON-RPC, through the app's client or a URL. */
export function evmRpc(client: DuskEvmClient | null | undefined, net: Network | null): Rpc {
  if (client && "request" in client && typeof client.request === "function") {
    const viem = client;

    return (method, params = []) => viem.request({ method, params });
  }

  const url = (client && "url" in client ? client.url : null) ?? net?.duskEvm?.rpcUrl;

  if (!url) throw new TypeError("No DuskEVM RPC to read");

  const send: typeof fetch = (client && "fetch" in client ? client.fetch : null) ?? ((input, init) => globalThis.fetch(input, init));

  return async (method, params = []) => {
    const response = await send(url, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    if (!response.ok) throw new Error(`${method} failed with HTTP ${response.status}`);

    const body: unknown = await response.json();
    const error = prop(body, "error");

    if (error) throw Object.assign(new Error(String(prop(error, "message") ?? `${method} failed`)), { code: prop(error, "code") });

    return prop(body, "result");
  };
}

/** A game's status on its hub: 0 in progress, 1 the challenger won, 2 the defender won. */
export type GameStatus = 0 | 1 | 2;

/** A game as its hub gives it, with the hub's clock limit. */
export type HubGame = { createdAt: bigint; maxClockDuration: bigint; resolvedAt: bigint; status: GameStatus };

/** A game as a search of the factory lists it: its index, creation time, address, root claim and DuskEVM block. */
export type SearchedGame = { createdAt: bigint; index: bigint; l2BlockNumber: bigint; proxy: Hex; rootClaim: Hex };

/** A proof's record at the Portal: the game it went against, lower case, and when. */
export type ProvenRecord = { disputeGameProxy: Hex; timestamp: bigint };

/** The contracts a network's withdrawals are read on. */
export type WithdrawalContracts = { portal: string; disputeGameFactory: string; anchorStateRegistry: string | null };

/** The Portal's reads. */
export type PortalReads = {
  blacklisted(proxy: string): Promise<boolean>;
  check(hash: string, submitter: string): Promise<void>;
  finality(): Promise<bigint>;
  finalized(hash: string): Promise<boolean>;
  gameType(): Promise<number>;
  maturity(): Promise<bigint>;
  proven(hash: string, submitter: string): Promise<ProvenRecord>;
  submitterAt(hash: string, index: bigint): Promise<Hex>;
  submitterCount(hash: string): Promise<bigint>;
};

/** The dispute game factory's reads. */
export type FactoryReads = {
  gameAt(index: bigint): Promise<Hex>;
  gameCount(): Promise<bigint>;
  hubOfGame(proxy: string): Promise<string>;
  hubOfType(gameType: number): Promise<string>;
  latestGames(gameType: number, from: bigint, count: bigint): Promise<LatestGame[]>;
  metadataAt(index: bigint): Promise<{ rootClaim: Hex; l2BlockNumber: bigint }>;
};

/** A game hub's reads. */
export type HubReads = {
  createdAt(proxy: string): Promise<bigint>;
  maxClock(): Promise<bigint>;
  resolvedAt(proxy: string): Promise<bigint>;
  status(proxy: string): Promise<GameStatus>;
};

/** The anchor state registry's reads. */
export type RegistryReads = {
  proper(proxy: string): Promise<boolean>;
  respected(proxy: string): Promise<boolean>;
  updatedAt(): Promise<bigint>;
};

/** A game's reads on its hub: when it was created, resolved, its status, the hub's clock limit. */
export type GameReads = [Promise<bigint>, Promise<bigint>, Promise<GameStatus>, Promise<bigint>];

/** The reads `createReads` gives. */
export type Reads = {
  base: string;
  send: typeof globalThis.fetch;
  portal: PortalReads;
  factory: FactoryReads;
  hub(hubId: string): HubReads;
  registry: RegistryReads | null;
  hubOfGame(proxy: string): Promise<string>;
  knownHubOf(proxy: string): string | null;
  hubOfType(gameType: number): Promise<string>;
  hubClock(hubId: string): Promise<bigint>;
  gameReads(hubId: string, proxy: string): GameReads;
  readGame(hubId: string, proxy: string): Promise<HubGame>;
  asGame(values: [bigint, bigint, GameStatus, bigint]): HubGame;
};

/** A read kept once it succeeded, in the app's cache as text; one that failed is read again next time. */
function known(cache: FactCache, inflight: Map<string, Promise<string>>, key: string, load: () => Promise<string>): Promise<string> {
  const kept = cache.get(key);

  if (typeof kept === "string" && kept) return Promise.resolve(kept);

  let pending = inflight.get(key);

  if (!pending) {
    const reading = load().then((value) => {
      cache.set(key, value);

      return value;
    });

    pending = reading;
    inflight.set(key, reading);
    reading.then(
      () => inflight.delete(key),
      () => inflight.delete(key)
    );
  }

  return pending;
}

/** The reads of a network's Portal, factory, games' hubs and anchor state registry. */
export function createReads({
  cache,
  contracts,
  fetch,
  nodeUrl,
}: {
  cache: FactCache;
  contracts: WithdrawalContracts;
  fetch?: typeof globalThis.fetch | undefined;
  nodeUrl: string;
}): Reads {
  const base = String(nodeUrl ?? "")
    .trim()
    .replace(/\/+$/, "");

  if (!/^https?:\/\//i.test(base)) throw new TypeError("The node's URL is an http(s) URL");

  const send: typeof globalThis.fetch = fetch ?? ((input, init) => globalThis.fetch(input, init));

  /**
   * One read: its input written, the query sent at once, as the reads one
   * task starts go together, and its answer read by the method's codec.
   */
  async function read<T>(contractId: string, fnName: string, args: () => Uint8Array, decode: (bytes: Uint8Array) => T): Promise<T> {
    const input = args();

    return decode(await readContract({ args: input, contractId, fetch: send, fnName, nodeUrl: base }));
  }

  const { anchorStateRegistry: registryId, disputeGameFactory: factoryId, portal: portalId } = contracts;
  const lower = (address: string): Hex => addressHex(address);

  const portal: PortalReads = {
    blacklisted: (proxy: string): Promise<boolean> => read(portalId, "disputeGameBlacklist", () => encodeDisputeGameBlacklist(proxy), decodeDisputeGameBlacklist),
    check: (hash: string, submitter: string): Promise<void> => read(portalId, "checkWithdrawal", () => encodeCheckWithdrawal(hash, submitter), decodeCheckWithdrawal),
    finality: (): Promise<bigint> => read(portalId, "disputeGameFinalityDelaySeconds", encodeDisputeGameFinalityDelaySeconds, decodeDisputeGameFinalityDelaySeconds),
    finalized: (hash: string): Promise<boolean> => read(portalId, "finalizedWithdrawals", () => encodeFinalizedWithdrawals(hash), decodeFinalizedWithdrawals),
    gameType: (): Promise<number> => read(portalId, "respectedGameType", encodeRespectedGameType, decodeRespectedGameType),
    maturity: (): Promise<bigint> => read(portalId, "proofMaturityDelaySeconds", encodeProofMaturityDelaySeconds, decodeProofMaturityDelaySeconds),
    proven: (hash: string, submitter: string): Promise<ProvenRecord> =>
      read(portalId, "provenWithdrawals", () => encodeProvenWithdrawals(hash, submitter), (bytes) => {
        const [proxy, timestamp] = decodeProvenWithdrawals(bytes);

        return { disputeGameProxy: lower(proxy), timestamp };
      }),
    submitterAt: (hash: string, index: bigint): Promise<Hex> =>
      read(portalId, "proofSubmitters", () => encodeProofSubmitters(hash, index), (bytes) => lower(decodeProofSubmitters(bytes))),
    submitterCount: (hash: string): Promise<bigint> => read(portalId, "numProofSubmitters", () => encodeNumProofSubmitters(hash), decodeNumProofSubmitters),
  };

  const factory: FactoryReads = {
    gameAt: (index: bigint): Promise<Hex> => read(factoryId, "gameAtIndex", () => encodeGameAtIndex(index), (bytes) => lower(decodeGameAtIndex(bytes)[2])),
    gameCount: (): Promise<bigint> => read(factoryId, "gameCount", encodeGameCount, decodeGameCount),
    hubOfGame: (proxy: string): Promise<string> => read(factoryId, "gameContractId", () => encodeGameContractId(proxy), decodeGameContractId),
    hubOfType: (gameType: number): Promise<string> => read(factoryId, "virtualGameHubId", () => encodeVirtualGameHubId(gameType), decodeVirtualGameHubId),
    latestGames: (gameType: number, from: bigint, count: bigint): Promise<LatestGame[]> =>
      read(factoryId, "findLatestGames", () => encodeFindLatestGames(gameType, from, count), (bytes) => decodeLatestGames(bytes, count)),
    metadataAt: (index: bigint): Promise<{ rootClaim: Hex; l2BlockNumber: bigint }> =>
      read(factoryId, "gameMetadataAtIndex", () => encodeGameMetadataAtIndex(index), (bytes) => {
        const [claim, , sequence] = decodeGameMetadataAtIndex(bytes);

        return { l2BlockNumber: sequence, rootClaim: hexOf(claim) };
      }),
  };

  /** A game hub's reads. */
  const hub = (hubId: string): HubReads => ({
    createdAt: (proxy: string): Promise<bigint> => read(hubId, "createdAtForGame", () => encodeCreatedAtForGame(proxy), decodeCreatedAtForGame),
    maxClock: (): Promise<bigint> => read(hubId, "maxClockDuration", encodeMaxClockDuration, decodeMaxClockDuration),
    resolvedAt: (proxy: string): Promise<bigint> => read(hubId, "resolvedAtForGame", () => encodeResolvedAtForGame(proxy), decodeResolvedAtForGame),
    status: (proxy: string): Promise<GameStatus> => read(hubId, "statusForGame", () => encodeStatusForGame(proxy), decodeStatusForGame),
  });

  const registry: RegistryReads | null = registryId
    ? {
        proper: (proxy: string): Promise<boolean> => read(registryId, "isGameProper", () => encodeIsGameProper(proxy), decodeIsGameProper),
        respected: (proxy: string): Promise<boolean> => read(registryId, "isGameRespected", () => encodeIsGameRespected(proxy), decodeIsGameRespected),
        updatedAt: (): Promise<bigint> => read(registryId, "respectedGameTypeUpdatedAt", encodeRespectedGameTypeUpdatedAt, decodeRespectedGameTypeUpdatedAt),
      }
    : null;

  const inflight = new Map<string, Promise<string>>();
  const gameKey = (proxy: string): string => `hub:${factoryId}:${proxy.toLowerCase()}`;

  /**
   * The hub a game is on, as the Portal reads it: the factory names it, as
   * it was the game type's when the game was made. A type's hub can change
   * since; its games stay where they were. None, and nothing kept, for a
   * game the factory didn't make.
   */
  const hubOfGame = (proxy: string): Promise<string> => known(cache, inflight, gameKey(proxy), () => factory.hubOfGame(proxy));

  /** A game's hub, if it was read before: a check can then read the game in the same query as the Portal. */
  const knownHubOf = (proxy: string): string | null => {
    const kept = cache.get(gameKey(proxy));

    return typeof kept === "string" && kept ? kept : null;
  };

  /** The hub that holds a game type's games. None, and nothing kept, for a type the factory names no hub for yet. */
  const hubOfType = (gameType: number): Promise<string> => known(cache, inflight, `type:${factoryId}:${gameType}`, () => factory.hubOfType(gameType));

  /** A hub's clock limit, `maxClockDuration`, in seconds. */
  const hubClock = (hubId: string): Promise<bigint> =>
    known(cache, inflight, `clock:${hubId}`, () => hub(hubId).maxClock().then((seconds) => seconds.toString())).then(BigInt);

  /** A game's reads on its hub, started together so they go in one query: when it was created, resolved, its status, the hub's clock limit. */
  const gameReads = (hubId: string, proxy: string): GameReads => {
    const reads = hub(hubId);

    return [reads.createdAt(proxy), reads.resolvedAt(proxy), reads.status(proxy), hubClock(hubId)];
  };

  const asGame = ([createdAt, resolvedAt, status, maxClockDuration]: [bigint, bigint, GameStatus, bigint]): HubGame => ({ createdAt, maxClockDuration, resolvedAt, status });

  /** A game as its hub gives it, with the hub's clock limit. */
  const readGame = (hubId: string, proxy: string): Promise<HubGame> => Promise.all(gameReads(hubId, proxy)).then(asGame);

  return { asGame, base, factory, gameReads, hub, hubClock, hubOfGame, hubOfType, knownHubOf, portal, readGame, registry, send };
}
