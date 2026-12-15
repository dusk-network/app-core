# @dusk-network/protocols

Dusk's protocol flows on the shared codecs: Sozu, DuskEVM deposits and withdrawals, bridge arrivals, Hyperlane, Dusk Domains, payment links, requests, activity, history and the accounting export. `@dusk-network/app-core` re-exports the entries it already had from here.

```js
import { createWithdrawals } from "@dusk-network/protocols/duskevm-withdrawals";

const withdrawals = createWithdrawals({ network: "dusk:2", nodeUrl, driversUrl });

const status = await withdrawals.status(txHash, { submitter });
const claims = await withdrawals.claims([txHash], { submitter }); // pure TypeScript, no driver
const proof = await withdrawals.prepareProof(txHash, { submitter }); // loads the Portal's driver, once
```

| Entry | What it holds |
|---|---|
| `./sozu`, `./duskevm` | Sozu status, pool calls and rates; DuskEVM claim timing, call recognition and deposits. Free of viem and WASM. |
| `./duskevm-withdrawals` | Withdrawal receipts, statuses, claims, timing, proofs and searches. Uses viem. |
| `./bridge`, `./bridge-explorer` | Bridge arrival matching, migration evidence and the ledger; `./bridge-explorer` matches deposits from the explorer alone. |
| `./hyperlane` | Hyperlane route, mailbox, escrow and delivery reads, and the Dusk and EVM requests. Uses viem. |
| `./domains` | `.dusk` name rules, records kept only when each is a valid key, and lookups through an injected lens reader. |
| `./payment-links`, `./requests` | Payment links read whole or not at all, and matching of payments to requests. |
| `./activity`, `./shielded`, `./history`, `./export`, `./names`, `./prices` | Activity rows, shielded history, public history, the accounting CSV, name checks and the DUSK price. |

- **WASM only for a proof.** Reads, statuses, claims and timing decode the Portal, the factory and the game hubs in TypeScript, each answer checked to its exact width. Only `prepareProof` loads the Portal's data driver: the `drivers.optimismPortal` given, or else the one the network file pins, fetched from `driversUrl` and checked against its SHA-256. It loads on the first proof and again after a failed load.
- **Hyperlane needs no driver.** Its reads and requests use the codecs in `@dusk-network/contracts`. A request is refused with a `HyperlaneError` when the route isn't as booked, the mailbox is full, the fee changed, the route is paused or the account can't pay.
- **Dusk Domains without the SDK.** The app builds the lens reader from the SDK's pinned release, which checks the lens's driver and its replies, and passes it to `createDuskNames`. A record is kept only when it is a valid account or shielded address. Answers are kept for a minute and failed lookups aren't kept.
- **viem is an optional peer.** Only `./duskevm-withdrawals` and `./hyperlane` import it.

## License

MPL-2.0
