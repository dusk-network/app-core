import {
  createAccountHistory,
  createArchive,
  createHistory,
  historyEntry,
  NoArchiveError,
  type HistoryStore,
  type KeptEntry,
  type ProtocolReaders,
  type ReadEntry,
} from "@dusk-network/archive";
import { Fault } from "@dusk-network/primitives";

import { decodeBridgeCall, isBridgeContract } from "@dusk-network/protocols/duskevm";
import { isSozuCall } from "@dusk-network/protocols/sozu";

// app-core's own readers are what the package takes.
const protocols: ProtocolReaders = { decodeBridgeCall, isBridgeContract, isSozuCall };

declare const store: HistoryStore;

const archive = createArchive({ url: "https://nodes.dusk.network" });
const history = createHistory({ account: "account", archive, network: 1, protocols, store });

export async function read(row: KeptEntry): Promise<bigint> {
  const entry: ReadEntry = historyEntry(row, { network: 2, protocols });
  const data = await archive.query("query { x }");
  const { entries } = await history.read();
  const first = await createAccountHistory({ getTransactionsById: async (ids) => ids.map((id) => ({ id })), query: archive.query }, "account").next(25);
  const id: string | undefined = first.transactions[0]?.id;

  // @ts-expect-error a value is a bigint, read from the store's text
  const float: number = entry.value;
  // @ts-expect-error what the archive answered is to be checked
  const height: number = data.block.header.height;
  // @ts-expect-error one of the networks, or none
  createHistory({ account: "account", archive, network: { chainId: 1 }, store });

  return entry.value + BigInt(entries.length + (id?.length ?? 0));
}

export const isFault = (error: unknown): boolean => error instanceof NoArchiveError && error instanceof Fault;
