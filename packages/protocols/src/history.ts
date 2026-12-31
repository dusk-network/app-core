/**
 * A Dusk account's public history from the archive, as `@dusk-network/archive`
 * reads it, with this package's readers of DuskEVM's bridge and Sozu's
 * calls passed in: a call to the bridge reads as one, as does Sozu's.
 *
 * @module
 */

import * as archive from "@dusk-network/archive";
import type { NetworkRef } from "@dusk-network/networks";
import { isUint8Array, parseContractId } from "@dusk-network/primitives";

import { decodeBridgeCall, isBridgeContract } from "./duskevm.ts";
import { isSozuCall } from "./sozu.ts";

export * from "@dusk-network/archive";
export { parseJsonExact } from "@dusk-network/primitives";

/** The `fetch` the archive's requests go through. */
export type FetchLike = NonNullable<archive.ArchiveOptions["fetch"]>;

/** The readers of the network's protocols the archive asks of each call: DuskEVM's bridge and Sozu. */
export const protocols: archive.ProtocolReaders = Object.freeze({ decodeBridgeCall, isBridgeContract, isSozuCall });

/** `createHistory` of `@dusk-network/archive`, with this package's protocol readers. */
export const createHistory = (options: archive.HistoryOptions): archive.History => archive.createHistory({ protocols, ...options });

/** `fetchTxDetails` of `@dusk-network/archive`, with this package's protocol readers. */
export function fetchTxDetails(
  store: archive.Archive,
  hashes: readonly string[],
  options: archive.DetailsOptions = {}
): Promise<Map<string, archive.ReadDetails>> {
  return archive.fetchTxDetails(store, hashes, { protocols, ...options });
}

/** `historyEntry` of `@dusk-network/archive`, with this package's protocol readers. */
export function historyEntry(
  row: archive.KeptEntry,
  options: { network?: NetworkRef | null | undefined; pools?: Iterable<string> | undefined; protocols?: archive.ProtocolReaders | undefined } = {}
): archive.ReadEntry {
  return archive.historyEntry(row, { protocols, ...options });
}

// Answers a request is sent again for, a quarter second, then half a second later.
const RETRY_STATUSES: readonly number[] = [429, 502, 503, 504];
const ATTEMPTS = 3;
const RETRY_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A request, sent again while the node says it's busy. */
async function retryBusy(request: () => Promise<Response>): Promise<Response> {
  let answer = await request();

  for (let attempt = 1; attempt < ATTEMPTS && !answer.ok && RETRY_STATUSES.includes(answer.status); attempt++) {
    await sleep(RETRY_MS * 2 ** (attempt - 1));
    answer = await request();
  }

  return answer;
}

/**
 * A read-only binary query of a contract. Pass a batching fetch to share one
 * call across several reads. Keeps the contract's refusal as the error's
 * message, and retries HTTP 429, 502, 503 and 504 twice. Throws a TypeError
 * for an endpoint that isn't one, or arguments in a view that isn't a
 * `Uint8Array`.
 */
export async function readContract({
  args,
  contractId,
  fetch = globalThis.fetch,
  fnName,
  nodeUrl,
  signal,
}: {
  nodeUrl: string;
  contractId: string;
  fnName: string;
  args: Uint8Array;
  fetch?: typeof globalThis.fetch | undefined;
  signal?: AbortSignal | undefined;
}): Promise<Uint8Array> {
  const base = String(nodeUrl ?? "").trim().replace(/\/+$/, "");
  const id = parseContractId(contractId);

  if (!/^https?:\/\/[^/]/i.test(base) || !id || typeof fnName !== "string" || !/^[a-zA-Z_]\w*$/.test(fnName)) throw new TypeError("Invalid contract read endpoint");

  if (ArrayBuffer.isView(args) && !isUint8Array(args)) throw new TypeError("A contract read's arguments are bytes");

  const body = Uint8Array.from(args);
  const response = await retryBusy(() =>
    fetch(`${base}/on/contracts:${id}/${fnName}`, {
      body,
      headers: { Accept: "application/octet-stream", "Content-Type": "application/octet-stream" },
      method: "POST",
      ...(signal ? { signal } : {}),
    })
  );

  if (response.ok) return new Uint8Array(await response.arrayBuffer());

  const refusal = await response.text().catch(() => "");

  throw new Error(refusal || `The ${fnName} read failed with HTTP ${response.status}`);
}
