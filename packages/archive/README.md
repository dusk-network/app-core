# @dusk-network/archive

A Dusk account's public history from the archive: synced into the app's own store by block height, or paged newest first.

```js
import { createArchive, createHistory, historyArchiveUrl } from "@dusk-network/archive";

const archive = createArchive({ url: historyArchiveUrl({ nodeUrl, archiveUrl }) });
const history = createHistory({ account, archive, network: 1, store, protocols });

await history.sync(); // the newest heights first, then older ones, eight requests a run
const { entries, complete } = await history.read({ limit: 50 });
```

- **`createHistory`** keeps each step in the app's store as it lands, so a run that stops anywhere is carried on by the next. A head that names another chain (a reset devnet) starts the history over; a run another one overtook stops with a `StaleHistoryError`. Entries get their details (time, outcome, fee, call) in batches of 50.
- **`createAccountHistory({ query, getTransactionsById }, account)`** pages an account's transactions newest first, as the explorer lists them: `next(size)` gives the next page and whether it was the last. It reads windows under the last block, a day of blocks first, wider while they hold few and narrower where a page fills, and reads a block with more than a page one page at a time.
- **`protocols`** reads the calls that other packages know: app-core's `isBridgeContract`, `decodeBridgeCall` and `isSozuCall`. Without it, no call is read as the bridge's or Sozu's.
- **The archive's GraphQL** goes through `@dusk-network/dusk-node`: integers past 2^53 stay exact, a busy answer is retried twice, and every failure is a `Fault`. A node without the archive's fields throws a `NoArchiveError` (`"unsupported"`), and isn't asked again for an hour.
- **Amounts are bigints** when the app reads an entry and decimal strings in the store, so the store keeps plain JSON.
