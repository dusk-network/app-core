import { networkFor } from "@dusk-network/networks";

/** @param {import("@dusk-network/networks").NetworkRef | null | undefined} network */
export function resolveNetwork(network) {
  if (network == null) return null;
  return typeof network === "object" ? network : networkFor(network);
}

/** Protocol calls require a manifest. Activity and history can run without one.
 * @param {import("@dusk-network/networks").NetworkRef} network
 */
export function networkOf(network) {
  const net = resolveNetwork(network);
  if (!net || typeof net.chainId !== "number" || !net.display) throw new TypeError("Not one of the networks");
  return net;
}
