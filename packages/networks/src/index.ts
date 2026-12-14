/* @ts-self-types="./index.d.ts" */
/**
 * Dusk's networks for the Dusk apps: each network's endpoints, contract IDs,
 * bridge routes, labels and recipient blocklist. Find a network by the chain
 * ID its node gives in `/on/node/info`, never by hostname. An app whose
 * deployment changes any of it compiles its own once, with
 * `compileDeployment`, and reads that everywhere.
 *
 * @example
 * ```js
 * import { compileDeployment, labelFor, networkFor, routeForAccount, routes } from "@dusk/networks";
 *
 * const net = networkFor(2); // testnet
 * labelFor(net, "51ced4fad52fc590def2736969c9e3e30013275a996c53714b81d8a08774aa37"); // "Sozu relayer"
 * routes(net).filter((route) => route.running).map((route) => route.id); // ["bsc-to-dusk", "dusk-to-bsc", "dusk-to-dusk-evm", "dusk-evm-to-dusk"]
 * routeForAccount(1, transfer.to, "out")?.id; // "dusk-to-bsc": a transfer to the BSC bridge's account
 *
 * const own = compileDeployment("testnet", { duskEvm: { rpcUrl: "https://rpc.example" } });
 * routes(own).at(-1).chain.rpcUrl; // "https://rpc.example", as own.duskEvm.rpcUrl
 * ```
 *
 * @module
 */

export { compileDeployment } from "./deployment.js";
export type { ChainOverrides, Deployment, DeploymentOverrides, DeploymentRef, DuskEvmOverrides, RouteOverrides } from "./deployment.js";
export { blockedReason, isBlocked, labelFor, routeForAccount, routes } from "./lookups.js";
export { networkFor, networks } from "./networks.js";
export type {
  ChainFields,
  ChainRoute,
  Currency,
  DuskEvm,
  EvmChain,
  Hyperlane,
  HyperlaneRoute,
  HyperlaneToken,
  Network,
  NetworkRef,
  Route,
  RouteBase,
  RouteChain,
  RouteState,
} from "./types.js";

/**
 * A Dusk contract ID: 64 lower-case hex digits, without 0x.
 *
 * @deprecated Plain text, for apps that name it. The fields here have the
 * primitives' `ContractId`, which only checked text has.
 */
export type ContractId = string;

/**
 * A Dusk public account, base58.
 *
 * @deprecated Plain text, for apps that name it. The fields here have the
 * primitives' `MoonlightKey`, which only checked text has.
 */
export type Account = string;

/**
 * An EVM address: 0x and 40 hex digits, with its EIP-55 checksum.
 *
 * @deprecated Plain text, for apps that name it. The fields here have the
 * primitives' `EvmAddress`, which only checked text has.
 */
export type EvmAddress = `0x${string}`;
