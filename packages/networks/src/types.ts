/**
 * What a network's file holds, and the routes read from it.
 *
 * @module
 */

import type { ContractId, EvmAddress, MoonlightKey } from "@dusk-network/primitives";

/** A chain's own coin, as wallets list it. */
export type Currency = Readonly<{ name: string; symbol: string; decimals: number }>;

/** What every EVM chain here has: its ID, name, coin, RPC and explorer. */
export type ChainFields = Readonly<{
  chainId: number;
  name: string;
  currency: Currency;
  rpcUrl: string;
  explorerUrl: string;
}>;

/** Whether a route runs, and how long it usually takes, in seconds. */
export type RouteState = Readonly<{ typicalSeconds: number | null; running: boolean }>;

/** A migration or a service as a network file holds it, by the ID of the chain it reaches. */
export type ChainRoute = RouteState & Readonly<{ id: string; chain: string }>;

/** An EVM chain a route reaches, with the DUSK token there. */
export type EvmChain = ChainFields &
  Readonly<{
    /** The DUSK token on this chain. */
    token: EvmAddress;
    tokenLabel: string;
  }>;

/** DuskEVM, the EVM chain that settles on a network. */
export type DuskEvm = ChainFields &
  Readonly<{
    /** The DuskEVM adapter's RPC beside the chain's own, which the bridge asks which DuskEVM deposit a Dusk transaction made. */
    l1AdapterUrl: string;
    blockscoutApiUrl: string;
    predeploys: Readonly<{
      l1Block: EvmAddress;
      l2CrossDomainMessenger: EvmAddress;
      l2StandardBridge: EvmAddress;
      l2ToL1MessagePasser: EvmAddress;
    }>;
    drivers: Readonly<{
      disputeGameFactory: Readonly<{ file: string; sha256: string }>;
      optimismPortal: Readonly<{ file: string; sha256: string }>;
    }>;
    /** Every DuskEVM contract on Dusk, by its name in duskevm-genesis. */
    contracts: Readonly<Record<string, Readonly<{ contractId: ContractId; evmAddress: EvmAddress }>>>;
    source: Readonly<{ files: Readonly<Record<string, string>>; repository: string }>;
  }>;

/** One network's file, as `networks/<name>.json` holds it. */
export type Network = Readonly<{
  /** 0 local, 1 mainnet, 2 testnet, 3 devnet: as /on/node/info gives it. */
  chainId: 0 | 1 | 2 | 3;
  name: "local" | "mainnet" | "testnet" | "devnet";
  label: string;
  urls: Readonly<{ node: string; archive: string; prover: string }>;
  /** Where each app is published; null where it isn't yet. */
  apps: Readonly<{ wallet: string | null; explorer: string | null; bridge: string | null }>;
  contracts: Readonly<{ transfer: ContractId; stake: ContractId; multicall: ContractId | null }>;
  /** Sozu's hub and the contracts it named when this was written: read the hub, use these until it answers. */
  sozu: Readonly<{
    hub: ContractId;
    fallbacks: Readonly<{
      pool: ContractId;
      relayer: ContractId;
      stDusk: ContractId;
      substrate: ContractId;
      vault: ContractId;
    }>;
  }> | null;
  /** Where Dusk Domains' release manifest is published. */
  duskDomains: Readonly<{
    site: string;
    manifest: Readonly<{ version: string; url: string; sha256: string }>;
  }> | null;
  duskEvm: DuskEvm | null;
  routes: Readonly<{
    chains: Readonly<Record<string, EvmChain>>;
    migrations: ReadonlyArray<ChainRoute & Readonly<{ contract: EvmAddress; payoutAccount: MoonlightKey | null }>>;
    services: ReadonlyArray<
      ChainRoute &
        Readonly<{
          account: MoonlightKey;
          /** The address on the chain that pays the route out, where it's known. */
          payoutAddress: EvmAddress | null;
          /** Lux, as a decimal string. */
          feeLux: string;
        }>
    >;
    duskEvm: ReadonlyArray<
      RouteState &
        Readonly<{ id: "dusk-to-dusk-evm" | "dusk-evm-to-dusk"; direction: "deposit" | "withdrawal" }>
    >;
    /** Migration contracts no longer offered. */
    retired: ReadonlyArray<Readonly<{ chain: string; contract: EvmAddress; token: EvmAddress }>>;
  }>;
  operator: Readonly<{ name: string; termsUrl: string; privacyUrl: string }>;
  display: Readonly<{
    /** Names by contract ID or account. */
    labels: Readonly<Record<string, string>>;
    blocklist: ReadonlyArray<Readonly<{ account: MoonlightKey; reason: "compromised" | "scam" }>>;
  }>;
}>;

/**
 * Hyperlane's routes between a network and an EVM chain, as the deployment's
 * record has them: DUSK, locked on Dusk and minted there, and tokens issued on
 * Dusk, locked in a route that holds them. `hyperlane/` has each network's.
 */
export type Hyperlane = Readonly<{
  /** The EVM chain, by its ID in the network's `routes.chains`. */
  chain: string;
  dusk: Readonly<{ domain: number; interchainGasPaymaster: ContractId; mailbox: ContractId }>;
  evm: Readonly<{ domain: number; mailbox: EvmAddress }>;
  tokens: ReadonlyArray<HyperlaneToken>;
  /** The data driver for the routes' and the Mailboxes' queries and events. */
  driver: Readonly<{ file: string; sha256: string; commit: string }>;
  source: Readonly<{ repository: string; record: string; sha256: string; read: string }>;
}>;

/** A token Hyperlane moves, the contracts that hold it on each side, and its route each way. */
export type HyperlaneToken = Readonly<{
  symbol: string;
  name: string;
  decimals: number;
  /** The route's contract on Dusk. */
  route: ContractId;
  /** The token's own contract on Dusk; null for DUSK itself. */
  token: ContractId | null;
  /** The token's contract on the EVM chain, which is its route there too. */
  evmToken: EvmAddress;
  routes: Readonly<{ in: HyperlaneRoute; out: HyperlaneRoute }>;
}>;

/** Directional Hyperlane route state identified by route ID. */
export type HyperlaneRoute = RouteState & Readonly<{ id: string }>;

/** The chain a route reaches, with its ID ("bsc", "ethereum", "dusk-evm"). */
export type RouteChain = ChainFields &
  Readonly<{ id: string; token?: EvmAddress; tokenLabel?: string }>;

/** What every route `routes` gives has. */
export type RouteBase = RouteState & Readonly<{ id: string; from: string; to: string; chain: RouteChain }>;

/** A route between Dusk and an EVM chain, as `routes` gives it, with the chain it reaches. */
export type Route =
  | (RouteBase &
      Readonly<{ kind: "migration"; contract: EvmAddress; payoutAccount: MoonlightKey | null }>)
  | (RouteBase &
      Readonly<{ kind: "service"; account: MoonlightKey; payoutAddress: EvmAddress | null; feeLux: bigint }>)
  | (RouteBase & Readonly<{ kind: "duskevm-deposit" | "duskevm-withdrawal" }>);

/** A network, or its chain ID. */
export type NetworkRef = Network | number | bigint | string;
