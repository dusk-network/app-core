import { networkFor, type Network, type NetworkRef } from "@dusk-network/networks";
import { duskChainId } from "@dusk-network/primitives";

/** A network as given, by itself or by its Dusk chain ID, or null for an unknown Dusk chain ID. Throws for anything else. */
export function resolveNetwork(network: NetworkRef | null | undefined): Network | null {
  if (network === null || network === undefined) return null;

  if (typeof network === "object") {
    if (typeof network.chainId !== "number") throw new TypeError("Not one of the networks");

    return network;
  }

  if (duskChainId(network) === null) throw new TypeError("Not one of the networks");

  return networkFor(network);
}

/** Protocol calls require a manifest. Activity and history can run without one. */
export function networkOf(network: NetworkRef): Network {
  const net = resolveNetwork(network);

  if (!net || typeof net.chainId !== "number" || !net.display) throw new TypeError("Not one of the networks");

  return net;
}
