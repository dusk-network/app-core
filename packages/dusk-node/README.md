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
- **Fee estimates** can pass `await node.feeSummary()` to `defaultGasPrice({ summary })` from `@dusk-network/primitives`. An unsupported endpoint returns `null`, so callers can fall back to `defaultGasPrice({ mempool: await node.mempool() })`. Malformed or unknown summary versions throw `bad_response`.
- **A read is sent again** while the node answers 429, 502, 503 or 504, a quarter and then half a second later, three times at most. `timeoutMs` (20 s by default) applies to each attempt, its body included. A signal stops a read under way, and nothing is sent once it has stopped.
- **Contract reads** can go through a `fetch` that batches them: pass one from `createMulticallFetch` with the same URL. A feeder's function is sent again with `Rusk-Feeder: true` when the node says it needs it, using the code `missing_feeder_header` when available. Older nodes signal this in the message, as Rusk 1.7.1 and later word it ("rusk-feeder header is missing") and as earlier versions did ("Missing feed"). Since 1.7, Rusk answers a contract's panic with "Internal server error", so the contract's own words reach the caller only from a node that passes them on.
- **GraphQL goes as plain text**, so a browser sends it without asking the node first. `transaction(hash)` calls made in the same task go in one query, 50 at most, and say whether the transaction's block is final.
- **RUES**: `subscribe(topic, …)` opens a WebSocket and subscribes its session; `watchBlocks` hears each accepted block; `waitForTx` waits for one transaction's execution. A transaction that executed before the node took the subscription isn't heard, so read `transaction(hash)` as well.
