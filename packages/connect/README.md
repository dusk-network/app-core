# `@dusk-network/connect`

Official TypeScript SDK for connecting web dApps to Dusk wallets, discovering browser extension and cross-origin web-wallet popup providers, querying Rusk nodes, and interacting with Dusk smart contracts.

## Entry points

- `@dusk-network/connect` — Wallet discovery, `DuskWallet` / `createDuskWallet` / `connect`, `createDuskNodeClient` / `createNodeClient`, `createDuskContract` / `createDuskApp`, WASM data-driver helpers, errors, and value utilities.
- `@dusk-network/connect/popup` — Cross-origin popup transport (`createWebPopupProvider`) and strict `dusk.connect.popup` v1 envelope codec re-exported from `@dusk-network/provider-wire`.
- `@dusk-network/connect/ui` — Optional zero-dependency modal/button UI helpers (`createDuskAppKit`, connect button, modal).

See [`docs/typed-data-v1.md`](./docs/typed-data-v1.md) for typed-data signing and verification guidance, and [`CHANGELOG.md`](./CHANGELOG.md) for version history and behavior changes.

## Example

```ts
import { createDuskWallet, createWebPopupProviderDetail } from "@dusk-network/connect";

const wallet = createDuskWallet({
  providers: [
    createWebPopupProviderDetail({ connectUrl: "https://wallet.dusk.network/connect.html" }),
  ],
});
const profiles = await wallet.connect();
console.log(profiles[0]?.account);
```

## License

MIT
