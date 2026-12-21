import { createDuskNode, fieldOf, parseJsonExact, type AccountStatus, type DuskNode, type Fetch, type TxReceipt } from "@dusk-network/dusk-node";
import { defaultGasPrice, type FeeSummary, type TxHash } from "@dusk-network/primitives";

// A page's fetch, and one that batches reads.
const batching: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = globalThis.fetch;
const asFetch: Fetch = batching;
const node: DuskNode = createDuskNode({ fetch: asFetch, url: "https://nodes.dusk.network", WebSocket: globalThis.WebSocket });

export async function reads(signal: AbortSignal | undefined): Promise<bigint> {
  const status: AccountStatus = await node.account("account", { signal });
  const summary: FeeSummary | null = await node.feeSummary({ signal });
  defaultGasPrice({ summary });
  const transaction = await node.transaction("ab");
  const bytes: Uint8Array = await node.readContract("ab", "root", new Uint8Array(), { feeder: true, signal, timeoutMs: 5 });
  const hash: TxHash | undefined = transaction?.hash;

  // @ts-expect-error an amount is a bigint, so no float comes of it
  const float: number = status.balance;
  // @ts-expect-error null from an older node
  const next: bigint = status.nextNonce;
  // @ts-expect-error null where there's none
  const height: number = transaction.blockHeight;
  // @ts-expect-error what a node said is to be checked
  const version: string = (await node.json("/on/node/info")).version;
  // @ts-expect-error bytes, not hex
  await node.readContract("ab", "root", "00");
  // @ts-expect-error the URL is needed
  createDuskNode({});

  return status.balance + status.nonce + (transaction?.gasSpent ?? 0n) + BigInt(bytes.length + (hash?.length ?? 0));
}

export function said(receipt: TxReceipt): string {
  switch (receipt.status) {
    case "executed":
    case "unrecognized":
      return receipt.event.location;
    case "failed":
      return receipt.error;
    case "timeout":
      // @ts-expect-error nothing came
      return receipt.event;
    case "unavailable":
      return receipt.reason;
  }
}

const parsed: unknown = parseJsonExact("[1]", { strictKeys: true });

// @ts-expect-error parsed JSON is unknown until it's checked
export const amount: number = parseJsonExact("1");
export const first: unknown = fieldOf(parsed, 0);
