// Types only: `npm run typecheck` checks that the declarations give an app
// what the code returns. It isn't run.
import { blockedReason, compileDeployment, isBlocked, labelFor, networkFor, networks, routeForAccount, routes, type Deployment, type DeploymentOverrides, type Network, type NetworkRef, type Route } from "@dusk-network/networks";
import testnet from "@dusk-network/networks/networks/testnet.json" with { type: "json" };

const net: Network | null = networkFor(2);
const same: Network = testnet;
const ref: NetworkRef[] = [networks.mainnet, 1, 1n, "dusk:1"];
const label: string | null = labelFor(1, "0100");
const blocked: boolean = isBlocked(networks.mainnet, "x");
const reason: "compromised" | "scam" | null = blockedReason(1n, "x");
const list: ReadonlyArray<Route> = routes(networks.mainnet);
for (const route of list) {
  if (route.kind === "service") { const fee: bigint = route.feeLux; void fee; }
  if (route.kind === "migration") { const c: `0x${string}` = route.contract; void c; }
}
const duskEvmChain: number | undefined = net?.duskEvm?.chainId;
const duskEvmName: string | undefined = net?.duskEvm?.name;
const adapter: string | undefined = net?.duskEvm?.l1AdapterUrl;
const hub: string | undefined = net?.sozu?.hub;
const route: Route | null = routeForAccount(1, "x", "out");
const payout: `0x${string}` | null | undefined = route?.kind === "service" ? route.payoutAddress : undefined;
void [same, ref, label, blocked, reason, duskEvmChain, duskEvmName, adapter, hub, payout];
// @ts-expect-error a direction is "in" or "out"
routeForAccount(1, "x", "self");
// @ts-expect-error the networks are frozen
networks.mainnet.chainId = 2;
const env: Record<string, string | undefined> = {};
const overrides: DeploymentOverrides = { duskEvm: { contracts: { anchor_state_registry: null }, rpcUrl: env.RPC }, routes: { "dusk-to-bsc": { feeLux: 1n } } };
const deployment: Deployment = compileDeployment("testnet", overrides);
// A deployment is a network wherever one is taken.
const own: ReadonlyArray<Route> = routes(deployment);
const symbols: string[] | undefined = deployment.hyperlane?.tokens.map((token) => token.symbol);
void [own, symbols];
// @ts-expect-error a chain's ID comes from the file
compileDeployment(2, { duskEvm: { chainId: 1 } });
// @ts-expect-error the portal can't be left out
compileDeployment(2, { duskEvm: { contracts: { optimism_portal: null } } });
// @ts-expect-error a deployment is frozen
deployment.urls.node = "https://nodes.example";
// @ts-expect-error text isn't a contract ID until it's parsed
const id: Network["contracts"]["transfer"] = "01";
void id;
