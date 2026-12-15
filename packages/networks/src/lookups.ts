/**
 * What the apps look up in a network, or in a deployment compiled from one.
 *
 * @module
 */

import { deepFreeze, networkOf } from "./networks.ts";
import type { NetworkRef, Route, RouteChain } from "./types.ts";

/** What the explorer and Activity call a contract or an account, or null. */
export function labelFor(net: NetworkRef, id: string): string | null {
  const { labels } = networkOf(net).display;
  const key = typeof id === "string" ? id.trim() : "";
  const hex = key.toLowerCase().replace(/^0x/, "");
  const label = /^[0-9a-f]{64}$/.test(hex) ? labels[hex] : labels[key];

  return typeof label === "string" ? label : null;
}

/** Why the apps don't send to an account, or null when they do. */
export function blockedReason(net: NetworkRef, account: string): "compromised" | "scam" | null {
  const key = typeof account === "string" ? account.trim() : "";

  return networkOf(net).display.blocklist.find((entry) => entry.account === key)?.reason ?? null;
}

/** Whether the apps refuse to send to an account. This only guards the apps' own forms. */
export const isBlocked = (net: NetworkRef, account: string): boolean => blockedReason(net, account) !== null;

const routeCache = new WeakMap<object, ReadonlyArray<Route>>();

/**
 * The network's routes, running or not: one that isn't `running` stays
 * listed, so transfers already sent on it can be followed.
 */
export function routes(net: NetworkRef): ReadonlyArray<Route> {
  const network = networkOf(net);
  const known = routeCache.get(network);

  if (known) return known;

  const { chains, duskEvm, migrations, services } = network.routes;
  const chainOf = (id: string): RouteChain => {
    const chain = chains[id];

    if (!chain) throw new Error(`${network.name}: no chain ${id}`);

    return { id, ...chain };
  };
  const evm = network.duskEvm;
  const duskEvmChain: RouteChain | null = evm
    ? {
        chainId: evm.chainId,
        currency: evm.currency,
        explorerUrl: evm.explorerUrl,
        id: "dusk-evm",
        name: evm.name,
        rpcUrl: evm.rpcUrl,
      }
    : null;
  const list: Route[] = [
    ...migrations.map(
      (route): Route => ({
        chain: chainOf(route.chain),
        contract: route.contract,
        from: route.chain,
        id: route.id,
        kind: "migration",
        payoutAccount: route.payoutAccount,
        running: route.running,
        to: "dusk",
        typicalSeconds: route.typicalSeconds,
      })
    ),
    ...services.map(
      (route): Route => ({
        account: route.account,
        chain: chainOf(route.chain),
        feeLux: BigInt(route.feeLux),
        from: "dusk",
        id: route.id,
        kind: "service",
        payoutAddress: route.payoutAddress ?? null,
        running: route.running,
        to: route.chain,
        typicalSeconds: route.typicalSeconds,
      })
    ),
    ...(duskEvmChain
      ? duskEvm.map(
          (route): Route => ({
            chain: duskEvmChain,
            from: route.direction === "deposit" ? "dusk" : "dusk-evm",
            id: route.id,
            kind: route.direction === "deposit" ? "duskevm-deposit" : "duskevm-withdrawal",
            running: route.running,
            to: route.direction === "deposit" ? "dusk-evm" : "dusk",
            typicalSeconds: route.typicalSeconds,
          })
        )
      : []),
  ];
  const frozen = deepFreeze(list);

  routeCache.set(network, frozen);

  return frozen;
}

/**
 * The route a transfer with one of the bridge's accounts is on: "out", DUSK
 * sent to a service route's account; "in", DUSK received from a migration's
 * payout account. Null for any other account; a RangeError for any other
 * direction. One account can be both, as BSC's is on mainnet, so the
 * direction picks.
 */
export function routeForAccount(net: NetworkRef, account: string, direction: "in" | "out"): Route | null {
  if (direction !== "in" && direction !== "out") throw new RangeError('The direction is "in" or "out"');

  const list = routes(net);
  const key = typeof account === "string" ? account.trim() : "";

  if (!key) return null;

  return (
    list.find((route) =>
      direction === "out" ? route.kind === "service" && route.account === key : route.kind === "migration" && route.payoutAccount === key
    ) ?? null
  );
}
