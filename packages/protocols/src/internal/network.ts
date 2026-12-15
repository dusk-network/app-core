import { networkFor, type Network, type NetworkRef } from "@dusk-network/networks";

/** A network as given, by itself or by its chain ID, or null. Throws for a chain ID no network has. */
export function resolveNetwork(network: NetworkRef | null | undefined): Network | null {
  if (network === null || network === undefined) return null;

  return typeof network === "object" ? network : networkFor(network);
}

/** Protocol calls require a manifest. Activity and history can run without one. */
export function networkOf(network: NetworkRef): Network {
  const net = resolveNetwork(network);

  if (!net || typeof net.chainId !== "number" || !net.display) throw new TypeError("Not one of the networks");

  return net;
}
