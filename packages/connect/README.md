# `@dusk-network/connect`

Official TypeScript SDK for connecting web dApps to Dusk wallets, discovering browser extension and cross-origin web-wallet popup providers, querying Rusk nodes, and interacting with Dusk smart contracts.

## Entry points

- `@dusk-network/connect` — Wallet discovery, `DuskWallet` / `createDuskWallet` / `connect`, `createDuskNodeClient` / `createNodeClient`, `createDuskContract` / `createDuskApp`, WASM data-driver helpers, errors, and value utilities.
- `@dusk-network/connect/popup` — Cross-origin popup transport (`createWebPopupProvider`) and strict `dusk.connect.popup` v1 envelope codec re-exported from `@dusk-network/provider-wire`.
- `@dusk-network/connect/ui` — Optional zero-dependency modal/button UI helpers (`createDuskAppKit`, connect button, modal).

See [`docs/typed-data-v1.md`](./docs/typed-data-v1.md) for typed-data signing and verification guidance, and [`CHANGELOG.md`](./CHANGELOG.md) for version history and behavior changes.

## Install

Install from npm.

```sh
npm install @dusk-network/connect
```

For Deno, install from JSR.

```sh
deno add jsr:@dusk/connect
```

The examples use the npm name. In Deno, import from `@dusk/connect`.

## Browser extension

`createDuskWallet()` starts discovery. Call `connectWallet()` from a click handler. If several wallets are available, let the user choose from `wallet.state.providers` and pass the chosen provider's `uuid` to `connectWallet`.

```js
import { createDuskWallet } from "@dusk-network/connect";

const wallet = createDuskWallet();
const unsubscribe = wallet.subscribe(({ session }) => {
  if (session.status === "connected") console.log(session.profile.account);
});

async function connectWallet(providerId = wallet.state.selectedProvider?.uuid) {
  if (!wallet.state.providers.length) throw new Error("No Dusk wallet found");
  if (!providerId) throw new Error("Select a wallet first");
  return wallet.connect({ providerId });
}
```

`subscribe` delivers the current state immediately and again on each change. Call `unsubscribe()` when the view unmounts.

## Web wallet popup

Call `connectPopup()` from a click handler so the browser can open the cross-origin popup. Passing the popup's provider ID selects it even when an extension is installed.

```ts
import { createDuskWallet, createWebPopupProviderDetail } from "@dusk-network/connect";

const popup = createWebPopupProviderDetail({
  connectUrl: "https://wallet.dusk.network/connect.html",
});
const wallet = createDuskWallet({ providers: [popup] });

async function connectPopup() {
  const profiles = await wallet.connect({ providerId: popup.info.uuid });
  console.log(profiles[0]?.account);
}
```

## Examples

The [testnet tip page](../../examples/tip-page) uses Vite and TypeScript to connect with `<dusk-connect-button>`, switch to testnet with `ensureChain({ chainId: "dusk:2" })`, send a public transfer with a memo, and poll for finality up to 45 times.

## License

MIT
