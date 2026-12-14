# @dusk-network/networks

What the Dusk apps need to know about each Dusk network, in one place: endpoints, contract IDs, bridge routes, labels and the recipient blocklist, one JSON file per network, with the lookups the apps make in them. It holds data only: the rules the apps share (Sozu, DuskEVM's bridge calls, reward-rate estimates) are in [`@dusk-network/app-core`](https://github.com/dusk-network/app-core), and the identifiers and formats in [`@dusk-network/primitives`](../primitives).

The web wallet, the wallet extension, the explorer and the bridge use it.

## Install

From npm:

```sh
npm i @dusk-network/networks
```

From JSR, where it's `@dusk/networks`:

```sh
npx jsr add @dusk/networks
deno add jsr:@dusk/networks
```

The entry points are the same on both, under each registry's name: `@dusk-network/networks/schema.json` on npm is `@dusk/networks/schema.json` on JSR.

## Entry points

| Import | What it gives |
|---|---|
| `@dusk-network/networks` | `networks`, `networkFor(chainId)`, `labelFor(net, id)`, `isBlocked(net, account)`, `blockedReason(net, account)`, `routes(net)`, `routeForAccount(net, account, direction)`, `compileDeployment(ref, overrides)` |
| `@dusk-network/networks/networks/<name>.json` | `mainnet`, `testnet` or `devnet` as data |
| `@dusk-network/networks/schema.json` | The files' JSON Schema |

The root and the network files have their `.d.ts`. The one runtime dependency is `@dusk-network/primitives`, which has none, and there are no Node built-ins. The networks are frozen.

## Using it

- Pin an exact version, and import it at build time. The extension bundles it like any other module, so nothing is fetched at runtime.
- Find the network by the chain ID the node gives in `/on/node/info` (0 local, 1 mainnet, 2 testnet, 3 devnet), never by hostname. A custom node then gets its network's contracts and labels.

```js
import { isBlocked, labelFor, networkFor, routeForAccount, routes } from "@dusk-network/networks";

const net = networkFor(info.chain_id); // null for a chain there's no file for
labelFor(net, contractId); // "Sozu relayer", or null
isBlocked(net, recipient); // the apps don't send to it
routes(net).filter((route) => route.running);
routeForAccount(net, transfer.to, "out"); // the route a transfer to one of the bridge's accounts is on, or null
```

`networkFor` gives null for a chain there's no file for, and reads a chain ID as `@dusk-network/primitives` does: `2`, `2n`, `"2"` or `"dusk:2"`, and not `"dusk:02"` or `" 2"`. The other lookups take a network or its chain ID, and throw a TypeError for anything else.

## A deployment's own values

An app that runs on other endpoints or contracts than the file's compiles its deployment once, at start, and reads everything from that:

```js
import { compileDeployment, routes } from "@dusk-network/networks";

const deployment = compileDeployment("testnet", {
  duskEvm: { contracts: { optimism_portal: env.PORTAL }, rpcUrl: env.DUSKEVM_RPC },
  hyperlane: { tokens: ["DUSK", "EURd"] },
  routes: { "dusk-to-bsc": { running: false } },
  urls: { node: env.NODE },
});

deployment.duskEvm.rpcUrl; // the one RPC, which routes(deployment) has too
```

The result is a network, with Hyperlane's routes beside it, so every lookup takes it. It's a new frozen object: the file's network stays as it was. An override left `undefined` is the file's value. One that isn't valid, or that the network has no place for, throws a `Fault` naming each of them, so a mistyped variable stops the app instead of leaving part of it on another contract.

- A chain's ID can't be overridden: it comes from the file, as does everything not in `DeploymentOverrides`.
- URLs are https, or http on this machine, and each is its own override: DuskEVM's adapter and Blockscout API don't follow its RPC and explorer.
- The four DuskEVM contracts the bridge calls and reads can be replaced. Their EVM address is computed, and the label goes along.

## Read at runtime, not from here

The files hold the IDs an app starts from. These change without a release, so the apps read them live:

- Sozu's contracts behind its hub (`hub.contract(name)`): the guardian can name others at any time. The files' Sozu IDs are fallbacks until the hub answers.
- Sozu's fee rates and switches, from its substrate.
- DuskEVM's dispute games, and the portal's delays and respected game type.
- Dusk Domains' contracts, through its lens and its release manifest. The files only point at the manifest, with its sha256.

## Formats

Dusk contract IDs are lower-case hex without 0x. EVM addresses carry their EIP-55 checksum. Lux is a decimal string in the files, and a bigint in `routes`.

## Updating

1. Edit `networks/<name>.json`. `npm run validate` checks it against the schema, and `npm test` runs the rest. Hyperlane's routes are in `hyperlane/<network>-<chain>.json`, copied from the deployment's record in [hyperlane-dusk](https://github.com/dusk-network/hyperlane-dusk).
2. DuskEVM's contracts come from [duskevm-genesis](https://github.com/dusk-network/duskevm-genesis): `node scripts/gen-duskevm.mjs <checkout>` writes them, and their labels. The name, endpoints, predeploys and drivers stay as written.
3. `node scripts/check-chain.mjs` reads each network once, through Multicall for Dusk: the hub must name the Sozu fallbacks, every other contract in the file must exist, and the Dusk Domains manifest must match its sha256. It asks the chain a route pays out on whether its payout address is an account that has sent transactions there. It sends nothing.
4. Release it. The apps then bump their pin.

## Licence

MPL-2.0.
