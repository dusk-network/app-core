/**
 * One deployment's network: the network's file with what the deployment
 * changes in it, checked and frozen, as the one object its app reads.
 *
 * @module
 */

import {
  type ContractId,
  type EvmAddress,
  Fault,
  type MoonlightKey,
  evmAddressOf,
  luxOf,
  parseContractId,
  parseEvmAddress,
  parseMoonlightKey,
  parseServiceUrl,
} from "@dusk-network/primitives";

import testnetSepolia from "../hyperlane/testnet-sepolia.json" with { type: "json" };
import { isBlocked } from "./lookups.ts";
import { deepFreeze, networkFor, networks } from "./networks.ts";
import type { DuskEvm, Hyperlane, HyperlaneRoute, Network, RouteState } from "./types.ts";

/** Hyperlane's routes, by the network they're on. */
const HYPERLANE: Readonly<Partial<Record<Network["name"], Hyperlane>>> = { testnet: testnetSepolia as unknown as Hyperlane };

/** A network by its name, "testnet", or by its chain ID as `networkFor` takes it. */
export type DeploymentRef = string | number | bigint;

/**
 * A network as a deployment runs it, with Hyperlane's routes. Every lookup
 * that takes a network takes it too, and then reads the deployment's values.
 */
export type Deployment = Network &
  Readonly<{
    /**
     * Hyperlane's routes for the tokens the deployment runs; null where the
     * network has none. `evmContracts` has every contract of Hyperlane's on
     * the EVM chain, the tokens left out included: nobody could spend what's
     * sent to one.
     */
    hyperlane: (Hyperlane & Readonly<{ evmContracts: ReadonlyArray<EvmAddress> }>) | null;
  }>;

/** The fields of T that may be left out, or undefined, for the file's own. */
type Optional<T> = { readonly [K in keyof T]?: T[K] | undefined };

/** Per-chain RPC, explorer, and token overrides for a compiled deployment. */
export type ChainOverrides = Optional<{ rpcUrl: string; explorerUrl: string; token: string }>;

/** DuskEVM endpoint and contract overrides for a compiled deployment. */
export type DuskEvmOverrides = Optional<{
  rpcUrl: string;
  explorerUrl: string;
  l1AdapterUrl: string;
  blockscoutApiUrl: string;
  /** The contracts the bridge calls and reads; null leaves the anchor state registry out. */
  contracts: Optional<{
    anchor_state_registry: string | null;
    dispute_game_factory: string;
    l1_standard_bridge: string;
    optimism_portal: string;
  }>;
}>;

/** A route's changes. The contract and the payout account are a migration's; the account, the payout address and the fee a service route's. */
export type RouteOverrides = Optional<{
  running: boolean;
  typicalSeconds: number | null;
  contract: string;
  payoutAccount: string | null;
  account: string;
  payoutAddress: string | null;
  feeLux: bigint | number | string;
}>;

/**
 * What a deployment changes in its network's file. Which chains those are
 * isn't among it: a chain ID always comes from the file.
 */
export type DeploymentOverrides = Optional<{
  urls: Optional<{ node: string; archive: string; prover: string }>;
  apps: Optional<{ wallet: string | null; explorer: string | null; bridge: string | null }>;
  contracts: Optional<{ multicall: string | null }>;
  duskEvm: DuskEvmOverrides;
  /** By the chain's ID in the network's `routes.chains`. */
  chains: Readonly<Record<string, ChainOverrides>>;
  /** By the route's ID, Hyperlane's routes included. */
  routes: Readonly<Record<string, RouteOverrides>>;
  /** The symbols of the tokens Hyperlane's routes run for, in any case. */
  hyperlane: Optional<{ tokens: ReadonlyArray<string> }>;
}>;

/** The DuskEVM contracts a deployment can have its own of: those the bridge calls and reads. */
const DUSK_EVM_CONTRACTS = ["anchor_state_registry", "dispute_game_factory", "l1_standard_bridge", "optimism_portal"] as const;

const STATE = ["running", "typicalSeconds"];
const MIGRATION = [...STATE, "contract", "payoutAccount"];
const SERVICE = [...STATE, "account", "payoutAddress", "feeLux"];

const CONTRACT = "a contract ID";
const EVM_ADDRESS = "an EVM address";
const PAYEE = "a Dusk account the apps send to";

const asBoolean = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const asSeconds = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null);
const asLux = (value: unknown): string | null => luxOf(value)?.toString() ?? null;

const invalid = (message: string): Fault => new Fault(message, { code: "invalid_input", phase: "input" });

/**
 * The network `ref` names with the deployment's overrides in place: one
 * frozen object to read everything from, so no part of an app can be on
 * another endpoint or contract than the rest. The file's own network is left
 * as it is, and an override left out is the file's value.
 *
 * It throws a `Fault` that names every override it can't use: one it
 * doesn't know, for a chain, route or contract the network doesn't have, or
 * with a value that isn't valid there. URLs are https, or http on this
 * machine, and each is its own: DuskEVM's adapter doesn't follow its RPC. A
 * contract or account in place of another takes its label, and the one it
 * replaces keeps its own, for the transactions it's in.
 */
export function compileDeployment(ref: DeploymentRef, overrides: DeploymentOverrides = {}): Deployment {
  const network = Object.values(networks).find((each) => each.name === ref) ?? networkFor(ref);

  if (!network) throw invalid(`Not one of the networks: ${String(ref)}`);
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) throw invalid("The overrides aren't an object");

  const { apps, contracts, routes, urls } = network;
  const record = HYPERLANE[network.name] ?? null;
  const tokens = record?.tokens ?? [];
  const labels: Record<string, string> = { ...network.display.labels };
  const problems: string[] = [];

  /** Reports each key of `group` that isn't one of `known`, and gives the rest. */
  const keysOf = (group: unknown, at: string, known: readonly string[]): string[] => {
    if (group === undefined) return [];
    if (group === null || typeof group !== "object" || Array.isArray(group)) {
      problems.push(`${at} isn't an object`);
      return [];
    }

    const unknown = Object.keys(group).filter((key) => !known.includes(key));

    for (const key of unknown) problems.push(`${at && `${at}.`}${key} isn't one of ${network.name}'s`);

    return Object.keys(group).filter((key) => known.includes(key));
  };

  /** The file's `own` value, or the override that `parse` reads, which gives null for one that isn't `what`. */
  const read = <T>(value: unknown, at: string, own: T, parse: (value: unknown) => NonNullable<T> | null, what: string): T => {
    if (value === undefined) return own;

    const parsed = parse(value);

    if (parsed === null) problems.push(`${at} isn't ${what}`);

    return parsed ?? own;
  };
  const orNull = <T>(value: unknown, at: string, own: T | null, parse: (value: unknown) => NonNullable<T> | null, what: string): T | null =>
    value === null ? null : read<T | null>(value, at, own, parse, what);
  const url = (value: unknown, at: string, own: string): string => read(value, at, own, parseServiceUrl, "an https URL");
  const urlOrNull = (value: unknown, at: string, own: string | null): string | null => orNull(value, at, own, parseServiceUrl, "an https URL");
  const payee = (value: unknown): MoonlightKey | null => {
    const account = parseMoonlightKey(value);

    return account && !isBlocked(network, account) ? account : null;
  };
  const label = (id: string | null, own: string | null): void => {
    const text = own === null ? undefined : labels[own];

    if (id !== null && text !== undefined && !Object.hasOwn(labels, id)) labels[id] = text;
  };
  const state = (route: RouteState & Readonly<{ id: string }>): RouteState => {
    const own = overrides.routes?.[route.id];
    const at = `routes.${route.id}`;

    return {
      running: read(own?.running, `${at}.running`, route.running, asBoolean, "true or false"),
      typicalSeconds: orNull(own?.typicalSeconds, `${at}.typicalSeconds`, route.typicalSeconds, asSeconds, "a number of seconds"),
    };
  };
  const hyperlaneRoute = (route: HyperlaneRoute): HyperlaneRoute => ({ ...route, ...state(route) });

  const duskEvmOf = (evm: DuskEvm): DuskEvm => {
    const own = overrides.duskEvm;
    const contracts: Record<string, Readonly<{ contractId: ContractId; evmAddress: EvmAddress }>> = { ...evm.contracts };

    keysOf(own, "duskEvm", ["rpcUrl", "explorerUrl", "l1AdapterUrl", "blockscoutApiUrl", "contracts"]);
    keysOf(own?.contracts, "duskEvm.contracts", DUSK_EVM_CONTRACTS);

    for (const name of DUSK_EVM_CONTRACTS) {
      const value = own?.contracts?.[name];
      const before = evm.contracts[name]?.contractId ?? null;

      if (value === undefined) continue;
      if (value === null && name === "anchor_state_registry") {
        delete contracts[name];
        continue;
      }

      const contractId = read(value, `duskEvm.contracts.${name}`, before, parseContractId, CONTRACT);

      if (!contractId) continue;
      contracts[name] = { contractId, evmAddress: evmAddressOf(contractId) };
      label(contractId, before);
    }

    return {
      ...evm,
      blockscoutApiUrl: url(own?.blockscoutApiUrl, "duskEvm.blockscoutApiUrl", evm.blockscoutApiUrl),
      contracts,
      explorerUrl: url(own?.explorerUrl, "duskEvm.explorerUrl", evm.explorerUrl),
      l1AdapterUrl: url(own?.l1AdapterUrl, "duskEvm.l1AdapterUrl", evm.l1AdapterUrl),
      rpcUrl: url(own?.rpcUrl, "duskEvm.rpcUrl", evm.rpcUrl),
    };
  };

  /** The tokens Hyperlane's routes run for: all, or those the deployment names. */
  const tokensRun = (): Hyperlane["tokens"] => {
    const symbols: unknown = overrides.hyperlane?.tokens;

    keysOf(overrides.hyperlane, "hyperlane", ["tokens"]);
    if (symbols === undefined) return tokens;
    if (!Array.isArray(symbols)) {
      problems.push("hyperlane.tokens isn't a list of symbols");
      return tokens;
    }

    const wanted = new Set(symbols.map((symbol) => String(symbol).toLowerCase()));
    const known = tokens.map((token) => token.symbol.toLowerCase());

    for (const symbol of wanted) if (!known.includes(symbol)) problems.push(`hyperlane.tokens: ${network.name} has no route for ${symbol}`);

    return tokens.filter((token) => wanted.has(token.symbol.toLowerCase()));
  };

  const fieldsOf = new Map<string, readonly string[]>([
    ...routes.migrations.map(({ id }) => [id, MIGRATION] as const),
    ...routes.services.map(({ id }) => [id, SERVICE] as const),
    ...routes.duskEvm.map(({ id }) => [id, STATE] as const),
    ...tokens.flatMap((token) => [token.routes.in, token.routes.out]).map(({ id }) => [id, STATE] as const),
  ]);

  keysOf(overrides, "", ["urls", "apps", "contracts", "chains", "routes", ...(network.duskEvm ? ["duskEvm"] : []), ...(record ? ["hyperlane"] : [])]);
  keysOf(overrides.urls, "urls", ["node", "archive", "prover"]);
  keysOf(overrides.apps, "apps", ["wallet", "explorer", "bridge"]);
  keysOf(overrides.contracts, "contracts", ["multicall"]);
  for (const id of keysOf(overrides.chains, "chains", Object.keys(routes.chains))) keysOf(overrides.chains?.[id], `chains.${id}`, ["rpcUrl", "explorerUrl", "token"]);
  for (const id of keysOf(overrides.routes, "routes", [...fieldsOf.keys()])) keysOf(overrides.routes?.[id], `routes.${id}`, fieldsOf.get(id) ?? []);

  const multicall = orNull(overrides.contracts?.multicall, "contracts.multicall", contracts.multicall, parseContractId, CONTRACT);

  label(multicall, contracts.multicall);

  const compiledHyperlaneTokens = tokens.map((token) => ({
    ...token,
    routes: { in: hyperlaneRoute(token.routes.in), out: hyperlaneRoute(token.routes.out) },
  }));
  const activeHyperlaneSymbols = new Set(tokensRun().map((token) => token.symbol.toLowerCase()));

  const deployment: Deployment = {
    ...network,
    apps: {
      bridge: urlOrNull(overrides.apps?.bridge, "apps.bridge", apps.bridge),
      explorer: urlOrNull(overrides.apps?.explorer, "apps.explorer", apps.explorer),
      wallet: urlOrNull(overrides.apps?.wallet, "apps.wallet", apps.wallet),
    },
    contracts: { ...contracts, multicall },
    duskEvm: network.duskEvm && duskEvmOf(network.duskEvm),
    hyperlane: record && {
      ...record,
      evmContracts: [record.evm.mailbox, ...tokens.map((token) => token.evmToken)],
      tokens: compiledHyperlaneTokens.filter((token) => activeHyperlaneSymbols.has(token.symbol.toLowerCase())),
    },
    routes: {
      ...routes,
      chains: Object.fromEntries(
        Object.entries(routes.chains).map(([id, chain]) => {
          const own = overrides.chains?.[id];

          return [
            id,
            {
              ...chain,
              explorerUrl: url(own?.explorerUrl, `chains.${id}.explorerUrl`, chain.explorerUrl),
              rpcUrl: url(own?.rpcUrl, `chains.${id}.rpcUrl`, chain.rpcUrl),
              token: read(own?.token, `chains.${id}.token`, chain.token, parseEvmAddress, EVM_ADDRESS),
            },
          ];
        })
      ),
      duskEvm: routes.duskEvm.map((route) => ({ ...route, ...state(route) })),
      migrations: routes.migrations.map((route) => {
        const own = overrides.routes?.[route.id];
        const payoutAccount = orNull(own?.payoutAccount, `routes.${route.id}.payoutAccount`, route.payoutAccount, payee, PAYEE);

        label(payoutAccount, route.payoutAccount);

        return { ...route, ...state(route), contract: read(own?.contract, `routes.${route.id}.contract`, route.contract, parseEvmAddress, EVM_ADDRESS), payoutAccount };
      }),
      services: routes.services.map((route) => {
        const own = overrides.routes?.[route.id];
        const at = `routes.${route.id}`;
        const account = read(own?.account, `${at}.account`, route.account, payee, PAYEE);

        label(account, route.account);

        return {
          ...route,
          ...state(route),
          account,
          feeLux: read(own?.feeLux, `${at}.feeLux`, route.feeLux, asLux, "a whole number of lux"),
          payoutAddress: orNull(own?.payoutAddress, `${at}.payoutAddress`, route.payoutAddress, parseEvmAddress, EVM_ADDRESS),
        };
      }),
    },
    urls: {
      archive: url(overrides.urls?.archive, "urls.archive", urls.archive),
      node: url(overrides.urls?.node, "urls.node", urls.node),
      prover: url(overrides.urls?.prover, "urls.prover", urls.prover),
    },
    display: { ...network.display, labels },
  };

  if (problems.length) throw invalid(problems.join("; "));

  return deepFreeze(deployment);
}
