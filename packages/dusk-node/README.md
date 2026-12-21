# @dusk-network/dusk-node

One client for a Dusk node, and the one parser of its JSON. It reads; nothing here sends a transaction.

```js
import { createDuskNode } from "@dusk-network/dusk-node";

const node = createDuskNode({ url: "https://testnet.nodes.dusk.network" });

const { balance, nonce } = await node.account(account); // bigints, read exactly
const bytes = await node.readContract(contractId, "balance_of", args, { signal });
const data = await node.query("query { block(height: -1) { header { height } } }");
const receipt = await node.waitForTx(hash); // "executed", "failed", "unrecognized", "timeout" or "unavailable"
```

- **Integers are read exactly.** Rusk writes a u64 as a bare number, which `JSON.parse` rounds past 2^53. `parseJsonExact` gives such an integer as its decimal text, never a rounded number and never a bigint. Answers that are all amounts (`account`, `gasPrices`) keep every number as it's written, so `1e9`, `1.0` and `-0` are refused as amounts, and refuse a field given twice.
- **Every failure is a `Fault`** from `@dusk-network/primitives`: `"invalid_input"` before anything is sent, then `"aborted"`, `"timeout"`, `"unreachable"`, `"busy"`, `"refused"` (in the node's own words), `"http"` or `"bad_response"`. Rusk's errors come as `{"error": "…"}`, and a Rusk before 1.7 sent the words alone; both are read.
- **Structured errors** keep the same `Fault.code`. When available, `Fault.detail` also carries `nodeCode`, `retryable` and `retryAfter` in seconds alongside the HTTP `status`.
- **A read is sent again** while the node answers 429, 502, 503 or 504, a quarter and then half a second later, three times at most. `timeoutMs` (20 s by default) applies to each attempt, its body included. A signal stops a read under way, and nothing is sent once it has stopped.
- **Contract reads** can go through a `fetch` that batches them: pass one from `createMulticallFetch` with the same URL. A feeder's function is sent again with `Rusk-Feeder: true` when the node says it needs it, using the code `missing_feeder_header` when available. Older nodes signal this in the message, as Rusk 1.7.1 and later word it ("rusk-feeder header is missing") and as earlier versions did ("Missing feed"). Since 1.7, Rusk answers a contract's panic with "Internal server error", so the contract's own words reach the caller only from a node that passes them on.
- **GraphQL goes as plain text**, so a browser sends it without asking the node first. `transaction(hash)` calls made in the same task go in one query, 50 at most, and say whether the transaction's block is final.
- **RUES**: `subscribe(topic, …)` opens a WebSocket and subscribes its session; `watchBlocks` hears each accepted block; `waitForTx` waits for one transaction's execution. A transaction that executed before the node took the subscription isn't heard, so read `transaction(hash)` as well.

## Fee estimates

`node.feeSummary()` returns a v1 snapshot or `null` for HTTP 404, 405, 501 or a node error code of `unsupported`. Other failures throw a `Fault`. Unknown versions, noncanonical decimals, unsafe counts and zero block capacities give `bad_response`. New fields are ignored, subject to strict checks for duplicate and prototype keys.

The node reader works with the published `@dusk-network/primitives@0.1.0`. To price the snapshot, use a version of `@dusk-network/primitives` that exports `FeeSummary`, `FeeSummaryLimits` and `FeeSummaryGasPrice`. These types and the pricing helper are also available from `@dusk-network/app-core/gas`.

```js
import { defaultGasPrice } from "@dusk-network/primitives";

const summary = await node.feeSummary();
const quote = summary === null
  ? defaultGasPrice({ mempool: await node.mempool() })
  : defaultGasPrice({ summary });
```

The client minimum is at least 1 lux. The ceiling defaults to five times that minimum and cannot be set below it. A higher node minimum raises the floor without raising the ceiling. If it exceeds the ceiling, the quote keeps the client minimum in `minimum`, sets `price` to the ceiling and reports `busy: true`, even with an empty block.

Otherwise the quote uses the floor while eligible count, gas and bytes are all below their limits. At any limit it clamps the eligible median to the floor and ceiling, using the floor if prices are absent. A median above the ceiling signals `busy` only when used for pricing. Queued transactions do not compete. The legacy mempool estimate checks only count and gas.
