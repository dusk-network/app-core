/**
 * The network files as frozen objects, and a network from its chain ID.
 *
 * @module
 */

import { duskChainId } from "@dusk-network/primitives";

import devnet from "../networks/devnet.json" with { type: "json" };
import mainnet from "../networks/mainnet.json" with { type: "json" };
import testnet from "../networks/testnet.json" with { type: "json" };
import type { Network } from "./types.ts";

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }

  return value;
}

/** Every network there's a file for, by name. */
export const networks: Readonly<{ mainnet: Network; testnet: Network; devnet: Network }> = deepFreeze({
  mainnet: mainnet as unknown as Network,
  testnet: testnet as unknown as Network,
  devnet: devnet as unknown as Network,
});

/**
 * The network with this chain ID, or null: a number, the same as a string, or
 * "dusk:2". Text is read as `parseChainId` of @dusk-network/primitives reads
 * it, so " 2", "02" and "dusk:02" name no network.
 */
export function networkFor(chainId: number | bigint | string): Network | null {
  const id = duskChainId(chainId);

  return id === null ? null : (Object.values(networks).find((network) => network.chainId === id) ?? null);
}

/** A network, or the one with that chain ID; throws for anything else. */
export function networkOf(net: Network | number | bigint | string): Network {
  const network = net && typeof net === "object" ? net : networkFor(net);

  if (!network || typeof network.chainId !== "number" || !network.display) {
    throw new TypeError("Not one of the networks");
  }

  return network;
}
