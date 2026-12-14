// Types only: `tsc -p test-types` checks that the .d.ts files give an app
// what the code returns. It isn't run.
import {
  DETAILS_BATCH,
  ENTRY_KIND,
  FINALITY_MARGIN,
  FIRST_WINDOW,
  NO_ARCHIVE_RETRY_MS,
  NoArchiveError,
  PAGE,
  RUN_DETAIL_REQUESTS,
  RUN_REQUESTS,
  STAKE_CONTRACT,
  StaleHistoryError,
  TRANSFER_CONTRACT,
  addCoverage,
  createArchive,
  createHistory,
  fetchTxDetails,
  fetchTxNonce,
  historyArchiveUrl,
  historyEntry,
  historyRange,
  parseHistoryEntry,
  shownDownTo,
  topGap,
  type Archive,
  type BridgeFacts,
  type CallFacts,
  type EntryDetails,
  type EntryKind,
  type HistoryEntry,
  type HistoryState,
  type HistoryStore,
  type KeptEntry,
  type ReadEntry,
  type RefusalStore,
  type StoreCheck,
} from "@dusk-network/app-core/history";
import { networks, type Route } from "@dusk-network/networks";
import {
  CLOCK_SLACK_MS,
  CREDIT_WINDOW_MS,
  DEPOSIT_HORIZON_MS,
  ETH_BRIDGE_FINALIZED_TOPIC,
  EXPLORER_PAGES,
  HISTORY_PAGES,
  LOG_WINDOW,
  LOG_WINDOWS,
  SERVICE_HORIZON_MS,
  TRANSFER_TOPIC,
  WAIT_MS,
  arrivalsOf,
  depositArrivals,
  depositOf,
  migrationPayoutOf,
  migrationPayouts,
  serviceArrivals,
  serviceTransferOf,
  type Arrival,
  type BlockTimes,
  type BridgeNetwork,
  type Deposit,
  type FactCache,
  type HistoryScan,
  type MigrationPayout,
  type NetworkSettings,
  type NoPayout,
  type Scan,
  type ServiceTransferFacts,
  type UnknownReason,
  depositArrivalsFromExplorer as fromBridge,
} from "@dusk-network/app-core/bridge";
import { depositArrivalsFromExplorer, type ExplorerDepositOptions } from "@dusk-network/app-core/bridge-explorer";
import {
  DECOYS_PER_HEIGHT,
  HEIGHTS_PER_REQUEST,
  LEAF_BYTES,
  LEAF_HEIGHT_OFFSET,
  LEAF_POS_OFFSET,
  NOTE_BYTES,
  createLeafHeightTap,
  fetchShieldedBlocks,
  leafInfo,
  noteTreeHeights,
  pickHeights,
  readNoteHeights,
  shieldedEntries,
  shieldedHistory,
  type LeafHeightTap,
  type NoteTree,
  type OwnedNote,
  type ShieldedBlock,
  type ShieldedEntry,
  type ShieldedHistory,
  type ShieldedRecord,
  type ShieldedStore,
  type TreeHeights,
  type TreeHeightsStore,
} from "@dusk-network/app-core/shielded";

const url: string = historyArchiveUrl({ archiveUrl: "", chainIdOf: () => 2, nodeUrl: "https://testnet.nodes.dusk.network" });
const refusals: RefusalStore = { get: async () => null, put: async () => {} };
const archive: Archive = createArchive({ fetch, now: Date.now, refusals, timeoutMs: 8_000, url });
const viaCaller: Archive = createArchive({ query: async (text: string) => ({ text }), url });
const answer: Promise<any> = archive.query("query { pair: lastBlockPair { json } }", { timeoutMs: 1_000 });
const checked: Promise<void> = viaCaller.assertArchive();

let state: HistoryState | null = null;
const rows = new Map<string, KeptEntry>();
const store: HistoryStore = {
  clear: async () => {
    state = null;
    rows.clear();
  },
  commit: (entries, update) => {
    state = update(state);
    for (const entry of entries) rows.set(entry.hash, { ...rows.get(entry.hash), ...entry });

    return state;
  },
  getState: () => state,
  list: ({ before, limit }) => [...rows.values()].filter((row) => before === undefined || row.blockHeight < before).slice(0, limit),
  patch: (details) => {
    for (const [hash, found] of details) {
      const row = rows.get(hash);

      if (row) rows.set(hash, { ...row, ...found });
    }
  },
};
const callFacts: CallFacts = {
  read: (call, account) => ({ registeredName: call.args ? account : null }),
  wants: (entry) => entry.fnName === "register" && entry.registeredName === undefined,
};
// A store that checks the state kept in the same transaction as its write.
const check: StoreCheck = (kept) => void kept?.genesis;
const checking: HistoryStore = {
  ...store,
  clear: (forget) => {
    forget?.(state);
    state = null;
  },
  patch: (details, keep) => {
    keep?.(state);
    store.patch(details);
  },
};
const history = createHistory({ account: "x", archive, callFacts, network: networks.testnet, now: () => 1, store });
const byChainId = createHistory({ account: "x", archive, network: 2, store: checking });
const synced: Promise<{ state: HistoryState; requests: number; added: number; detailsError?: Error }> = history.sync({
  maxDetailRequests: RUN_DETAIL_REQUESTS,
  maxRequests: RUN_REQUESTS,
  onStep: (step: HistoryState) => void step.covered,
});
const detailsFailed = synced.then(({ detailsError }) => detailsError?.message);
const binary: boolean | undefined = parseHistoryEntry("x", {})?.memoBinary;
const read = history.read({ before: 10, limit: PAGE, pools: ["ab"] }).then(({ complete, coveredTo, entries, state: kept }) => {
  const first: ReadEntry | undefined = entries[0];
  const value: bigint | undefined = first?.value;
  const fee: bigint | null | undefined = first?.fee;
  const route: Route | null | undefined = first?.route;
  const sozu: boolean | undefined = first?.sozu;
  const bridge: BridgeFacts | null | undefined = first?.bridge;
  const extra: unknown = first?.registeredName;
  const done: boolean = complete;
  const to: number | null = coveredTo;
  const window: number | undefined = kept?.window;

  if (bridge?.kind === "deposit") {
    const evm: `0x${string}` = bridge.to;
    void evm;
  } else if (bridge) {
    const paid: string | null = bridge.recipient;
    const hash: `0x${string}` = bridge.hash;
    void [paid, hash];
  }

  void [value, fee, route, sozu, extra, done, to, window];
});
const needs: boolean = history.needsDetails({ blockHeight: 1, counterparty: null, direction: "in", hash: "ab", kind: "transfer", memo: "", payer: false, value: "1" });
const filled: Promise<void> = history.fillDetails([], { onStep: () => {} });
const parsed: HistoryEntry | null = parseHistoryEntry("x", {});
const kind: EntryKind | undefined = parsed?.kind;
const entry: ReadEntry = historyEntry({ blockHeight: 1, counterparty: null, direction: "out", hash: "ab", kind: "contract_call", memo: "", payer: true, value: "1" }, { network: 2, pools: new Set(["ab"]) });
const details: Promise<Map<string, EntryDetails & Record<string, unknown>>> = fetchTxDetails(archive, ["ab"], { account: "x", args: new Set(["ab"]), callFacts, network: 2, now: Date.now });
const nonce: Promise<string | null> = fetchTxNonce(archive, "ab");
const range: Promise<{ entries: HistoryEntry[]; complete: boolean; requests: number }> = historyRange(archive, { account: "x", direction: "out", from: 0, page: 5, pages: 4, to: 10 });
const covered: number[][] = addCoverage([[1, 2]], 3, 4);
const gap: [number, number] | null = topGap(covered, 10);
const downTo: number | null = shownDownTo(covered, 10);
const refused: NoArchiveError = new NoArchiveError(url);
const refusedAt: string = refused.url;
const overtaken: Error = new StaleHistoryError();
const numbers: number[] = [PAGE, FIRST_WINDOW, FINALITY_MARGIN, DETAILS_BATCH, RUN_REQUESTS, RUN_DETAIL_REQUESTS, NO_ARCHIVE_RETRY_MS];
const contracts: string[] = [TRANSFER_CONTRACT, STAKE_CONTRACT];
const kinds: EntryKind[] = [ENTRY_KIND.TRANSFER, ENTRY_KIND.CONTRACT_CALL, ENTRY_KIND.WITHDRAW_REWARD];
void [answer, checked, check, byChainId, synced, detailsFailed, binary, read, needs, filled, kind, entry, details, nonce, range, gap, downTo, refusedAt, overtaken, numbers, contracts, kinds];
// @ts-expect-error a direction is "in", "out" or "both"
historyRange(archive, { account: "x", direction: "self" });
// @ts-expect-error an archive needs its URL
createArchive({ fetch });
// @ts-expect-error a history needs a store
createHistory({ account: "x", archive });

// The shielded history, over an app's own stores and note tree.
let shieldedRecord: ShieldedRecord | null = null;
const shieldedStore: ShieldedStore = {
  get: () => shieldedRecord,
  put: async (next) => {
    shieldedRecord = next;
  },
};
// One that keeps the decoys in one transaction.
const updatingStore: ShieldedStore = {
  ...shieldedStore,
  update: async (change) => {
    shieldedRecord = change(shieldedRecord);

    return shieldedRecord;
  },
};
let keptHeights: TreeHeights | null = null;
const treeHeights: TreeHeightsStore = {
  get: async () => keptHeights,
  put: (next) => {
    keptHeights = next;
  },
};
const tree: NoteTree = { leaves: async (from: bigint) => new Response(new Uint8Array(Number(from))), size: () => 6n };
const owned: OwnedNote = { leaf: new Uint8Array(LEAF_BYTES), nullifier: new Uint8Array(32), spent: false };
const shielded: Promise<ShieldedHistory> = shieldedHistory({
  archive,
  isCurrent: () => true,
  notes: async () => [owned],
  random: () => 1,
  store: updatingStore,
  synced: true,
  tree,
  treeHeights,
  valueOf: async () => 1n,
});
const shown = shielded.then(({ entries, pending }) => {
  const first: ShieldedEntry | undefined = entries[0];
  const moved: string | undefined = first?.value;
  const paid: string | null | undefined = first?.fee;
  const when: number | null | undefined = first?.timestamp;
  const failed: string | undefined = first?.error;
  const did: EntryKind | undefined = first?.kind;
  const ok: boolean | undefined = first?.success;
  const more: boolean = pending;

  void [moved, paid, when, failed, did, ok, more];
});
const tap: LeafHeightTap = createLeafHeightTap({ from: 0n });
const tapped: ReadableStream<Uint8Array> | undefined = new Response(new Uint8Array(LEAF_BYTES)).body?.pipeThrough(tap.stream());
const tapHeights: number[] | null = tap.heights(1n);
const heightsKept: Promise<number[] | null> = noteTreeHeights(tree, treeHeights, { isCurrent: () => true });
const heightsRead: Promise<number[] | null> = readNoteHeights({ leaves: async () => null }, 6n, { from: 0, isCurrent: () => true });
const picked: { decoys: number[]; heights: number[] } = pickHeights([1, 2, 3], [2], { keep: [1], perHeight: DECOYS_PER_HEIGHT, random: () => 1 });
const blocks: Promise<Map<number, ShieldedBlock>> = fetchShieldedBlocks(archive, [1, 2], { isCurrent: () => true });
const position: { height: number; pos: bigint } = leafInfo(owned.leaf);
const made: ShieldedEntry[] = shieldedEntries({ blocks: new Map(), notes: [{ ...owned, value: 1n }] });
const layout: number[] = [LEAF_BYTES, NOTE_BYTES, LEAF_POS_OFFSET, LEAF_HEIGHT_OFFSET, HEIGHTS_PER_REQUEST];
void [shieldedStore, shown, tapped, tapHeights, heightsKept, heightsRead, picked, blocks, position, made, layout];
// @ts-expect-error a shielded history needs to know whether the notes are all found
shieldedHistory({ archive, notes: () => [], store: shieldedStore, tree, treeHeights, valueOf: () => 1n });
// @ts-expect-error an entry's amounts are text, as kept
const lux: bigint = made[0].value;
void lux;

// `/activity`: an account's rows from its histories and the wallet's sends.
import {
  PENDING_MS,
  activityRows,
  settleSends,
  type ActivityBridge,
  type ActivityCategory,
  type ActivityInput,
  type ActivityRow,
  type ActivityStatus,
  type BridgeStep,
  type NameFacts,
  type SentTransaction,
} from "@dusk-network/app-core/activity";

const sends: SentTransaction[] = [
  { hash: "ab", kind: "transfer", amount: "5", to: "x", status: "submitted", submittedAt: 1, toName: "alice.dusk", origin: "https://app.example" },
  { hash: "cd", kind: "contract_call", amount: 0n, deposit: 5n, contractId: "ef", fnName: "pay", bridge: { kind: "deposit", amount: "5", to: "0x00" } },
];
const shieldedRows: ShieldedEntry[] = [{ hash: "ab", blockHeight: 1, kind: "transfer", direction: "out", value: "5", fee: null, success: true, timestamp: null }];
const nameCall: ActivityInput["nameCall"] = (call, kept): NameFacts | null =>
  call.fnName === "register" ? { kind: "registration", name: typeof kept.registeredName === "string" ? kept.registeredName : null } : null;
const activity: ActivityRow[] = activityRows({
  account: "x",
  address: null,
  arrivals: new Map([["ab", { at: 1, hash: "0x29" }]]),
  claims: new Map([["0x8e", { claimed: true, ready: false }]]),
  nameCall,
  names: new Map([["x", "alice.dusk"]]),
  network: networks.testnet,
  now: Date.now(),
  pending: sends,
  pools: new Set(["ab"]),
  profileIndex: 0,
  public: [entry],
  shielded: shieldedRows,
  state: { finalized: 10, headAt: 1 },
});
const first: ActivityRow | undefined = activity[0];
const status: ActivityStatus | undefined = first?.status;
const category: ActivityCategory | undefined = first?.category;
const moved: bigint | undefined = first?.value;
const paid: bigint | null | undefined = first?.fee;
const bridged: ActivityBridge | null | undefined = first?.bridge;
const step: BridgeStep | undefined = bridged?.step;
const arrivedAt: number | null | undefined = bridged?.arrival?.at;
const onRoute: Route | null | undefined = first?.route;
const sozuStep: "stake" | "unstake" | null | undefined = first?.sozu;
const reserved: string | null | undefined = first?.nameCall?.name;
const record: SentTransaction | null | undefined = first?.sent;
const { drop, keep }: { drop: string[]; keep: SentTransaction[] } = settleSends({ keeps: (s) => Boolean(s.toName), pending: sends, public: [entry], shielded: shieldedRows });
const waits: number = PENDING_MS;
void [status, category, moved, paid, step, arrivedAt, onRoute, sozuStep, reserved, record, drop, keep, waits, activityRows()];
// @ts-expect-error a row's status is one of four
const wrong: ActivityStatus = "submitted";
// @ts-expect-error a send needs its hash
const noHash: SentTransaction = { kind: "transfer" };
const tokenSend: SentTransaction = { asset: { decimals: 9, op: "transfer", symbol: "TKN", to: "account", type: "DRC20", valueUnits: "1" }, hash: "" };
void tokenSend;

// A memo from someone who isn't one of the wallet's profiles or contacts is the sender's own words.
import { MEMO_FROM_UNKNOWN, knownCounterparty, sendersMemo } from "@dusk-network/app-core/activity";

const sendersWords: { memo: string; from: string } | null = sendersMemo(first, { contacts: [{ address: "q", name: "Nandini" }], profiles: [{ account: "x", address: "y" }] });
const fromUnknown: "From an address not in your contacts" = MEMO_FROM_UNKNOWN;
const fromKnown: boolean = knownCounterparty(first?.counterparty, { contacts: [{ address: "q" }] });
void [sendersWords, fromUnknown, fromKnown, sendersMemo(null), knownCounterparty("x")];
void [wrong, noHash];

// What happened on the other side of the bridge's routes.
const blockTimes: BlockTimes = new Map<number, number>();
const kept: ReadEntry = historyEntry({ blockHeight: 1, counterparty: null, direction: "out", hash: "ab", kind: "contract_call", memo: "", payer: true, value: "1" });
const found: (Deposit & { amount: bigint }) | null = depositOf(kept, "x");
const keptDeposit: Deposit | null = depositOf({ blockHeight: 1, counterparty: null, direction: "out", hash: "ab", kind: "contract_call", memo: "", payer: true, value: "1" });
const deposits: Promise<{ arrivals: Map<string, Arrival>; requests: number }> = depositArrivals({
  archive,
  blockTimes,
  deposits: found ? [found] : [{ amount: 1n, at: null, hash: "ab", notBefore: 1n, scan: { basis: 1, from: "2", search: "" }, sender: null, to: "0xab" }],
  explorerUrl: "https://explorer.example",
  fetch,
  maxPages: EXPLORER_PAGES,
  maxWindows: LOG_WINDOWS,
  network: 2,
  now: 1,
  rpcUrl: "https://rpc.example",
  taken: new Set(["0xab"]),
  timeoutMs: 8_000,
  via: "rpc",
  waitMs: WAIT_MS,
  windowMs: CREDIT_WINDOW_MS,
  cache: new Map<string, string>(),
});
// A local chain there's no network file for, from the app's settings.
const local: NetworkSettings = { chainId: 0, duskEvm: { blockscoutApiUrl: "http://127.0.0.1:4000/api/v2", predeploys: { l2StandardBridge: "0x4200000000000000000000000000000000000010" }, rpcUrl: "http://127.0.0.1:8545" } };
const anyNetwork: BridgeNetwork[] = [local, 2, networks.testnet, { chainId: 0, duskEvm: null }];
const keptFacts: FactCache = new Map<string, string>();
void [anyNetwork, keptFacts, serviceArrivals({ archive, network: local, transfers: [] }), depositArrivals({ deposits: [], network: local })];
// @ts-expect-error a network's settings name DuskEVM's bridge
const noBridge: NetworkSettings = { chainId: 0, duskEvm: { rpcUrl: "http://127.0.0.1:8545" } };
void noBridge;
// An app that reads only the explorer.
const explorerOnly: ExplorerDepositOptions = { deposits: [], fetch, maxPages: 1, network: local, now: 1, taken: [], waitMs: Infinity };
const onExplorer: Promise<{ arrivals: Map<string, Arrival>; requests: number }> = depositArrivalsFromExplorer(explorerOnly);
const sameFunction: typeof depositArrivalsFromExplorer = fromBridge;
void [onExplorer, sameFunction];
// @ts-expect-error the explorer's reads take no RPC
depositArrivalsFromExplorer({ deposits: [], network: 2, rpcUrl: "https://rpc.example" });
const followed = deposits.then(({ arrivals }) => {
  const one: Arrival | undefined = arrivals.get("ab");
  // `/activity`'s input.
  const forActivity: Map<string, { hash: string; at: number | null }> = arrivalsOf(arrivals);

  if (one?.state === "arrived") {
    const paid: [string, number | null, bigint, number | null] = [one.hash, one.at, one.amount, one.block];
    void paid;
  } else if (one?.state === "unknown") {
    const why: UnknownReason = one.reason;
    const next: Scan | undefined = one.scan;
    const width: [number | undefined, number | undefined] = [next?.size, next?.refused];
    const error: string | undefined = one.error;
    void [why, next, width, error];
  }

  const input: ActivityInput["arrivals"] = forActivity;

  void input;
});
const facts: ServiceTransferFacts | null = serviceTransferOf(kept, networks.mainnet);
const out: Promise<{ arrivals: Map<string, Arrival>; requests: number }> = serviceArrivals({
  archive,
  blockTimes,
  fetch,
  maxWindows: 2,
  network: 1,
  now: 1,
  rpcUrl: "https://bsc.example",
  taken: [],
  transfers: facts?.to && !facts.problem ? [{ fee: facts.fee, hash: facts.hash, notBefore: 1n, route: facts.route, scan: null }] : [],
  waitMs: 1,
});
// A cache a chain, by its chain ID.
const timesByChain = new Map<number, BlockTimes>();
const outByChain: Promise<{ arrivals: Map<string, Arrival>; requests: number }> = serviceArrivals({
  archive,
  blockTimes: (chainId: number) => timesByChain.get(chainId),
  network: 1,
  transfers: [],
});
void outByChain;
const sentOut: [bigint, bigint | null] | null = facts ? [facts.sent, facts.amount] : null;
const out2 = out.then(({ arrivals }) => {
  const one = arrivals.get("ab");
  const why: NoPayout | undefined = one?.state === "unknown" ? one.problem : undefined;
  const seen: ReadonlyArray<{ hash: string; block: string; at: number; sender: string | null }> | undefined = one?.state === "waiting" ? one.scan?.seen : undefined;
  const read: HistoryScan | undefined = one?.state === "waiting" ? one.scan?.history : undefined;
  const page: number | undefined = read?.next?.page;

  void [why, seen, page];
});
const payout: MigrationPayout | null = migrationPayoutOf(kept, 1);
// Where one account pays out both routes, a payout doesn't say which: its payer does.
const payoutRoute: string | null | undefined = payout?.route;
const payoutPayer: string | undefined = payout?.payer;
// A kept entry tells a gas refund apart as text, a read one as a bigint.
const keptRefund: string | undefined = ({ blockHeight: 1, counterparty: null, direction: "in", hash: "ab", kind: "transfer", memo: "", payer: false, refund: "5", value: "6" } satisfies KeptEntry).refund;
const readRefund: bigint | undefined = kept.refund;
const migrations: Promise<{ payouts: Map<string, Arrival>; unlisted: MigrationPayout[]; requests: number }> = migrationPayouts({
  entries: [kept],
  migrations: [{ amount: "1", at: 1, hash: "0xab", route: "bsc-to-dusk" }],
  network: networks.mainnet,
  now: 1,
  taken: [],
  waitMs: 1,
});
const byMemo: Promise<unknown> = migrationPayouts({ account: "x", archive, migrations: [], network: 1 });
const bridgeNumbers: number[] = [CLOCK_SLACK_MS, CREDIT_WINDOW_MS, WAIT_MS, EXPLORER_PAGES, LOG_WINDOW, LOG_WINDOWS, DEPOSIT_HORIZON_MS, SERVICE_HORIZON_MS, HISTORY_PAGES];
const topics: string[] = [TRANSFER_TOPIC, ETH_BRIDGE_FINALIZED_TOPIC];
void [keptDeposit, followed, out, out2, sentOut, payout, payoutRoute, payoutPayer, keptRefund, readRefund, migrations, byMemo, bridgeNumbers, topics];
// @ts-expect-error a deposit is followed on the explorer or the RPC
depositArrivals({ deposits: [], network: 2, via: "adapter" });
// @ts-expect-error a transfer out needs the archive: each transfer is read from the chain
serviceArrivals({ network: 1, transfers: [] });
// @ts-expect-error a migration names its route
migrationPayouts({ entries: [], migrations: [{ amount: 1n, hash: "0xab" }], network: 1 });

// `/duskevm-withdrawals`: a withdrawal's life, signing aside.
import {
  EXPLORER_ITEMS,
  GAME_SEARCH_DEPTH,
  GAS_LIMIT_UPPER,
  MAX_BATCH,
  STAGE,
  WITHDRAWAL_MIN_GAS_LIMIT,
  WithdrawalError,
  createWithdrawals,
  explorerStage,
  explorerWithdrawals,
  parseWithdrawalReceipt,
  syncWithdrawals,
  withdrawalCall,
  withdrawalsByNonce,
  type DataDriver,
  type ExplorerWithdrawal,
  type FoundWithdrawal,
  type PortalCall,
  type PreparedProof,
  type ReceiptWithdrawal,
  type WaitReason,
  type WithdrawalClaim,
  type WithdrawalScan,
  type WithdrawalStage,
  type WithdrawalStatus,
  type WithdrawalTiming,
  type Withdrawals,
} from "@dusk-network/app-core/duskevm-withdrawals";
import { createPublicClient, http } from "viem";

const driver: DataDriver = { decodeOutputFn: (_fn, bytes) => bytes.length, encodeInputFn: (_fn, json) => new TextEncoder().encode(json) };
// DuskEVM's RPC as a viem client, or a URL and fetch.
const client = createPublicClient({ transport: http("https://rpc.testnet.evm.dusk.network") });
const withdrawals: Withdrawals = createWithdrawals({
  cache: new Map<string, string>(),
  drivers: { disputeGameFactory: async () => driver, optimismPortal: Promise.resolve(driver) },
  duskEvm: client,
  fetch,
  gameSearchDepth: 64,
  latestBlock: async () => ({ height: 1n, timestamp: 2n }),
  maxBatch: 64,
  network: 2,
  nodeUrl: "https://testnet.nodes.dusk.network",
});
const byUrl: Withdrawals = createWithdrawals({ drivers: { disputeGameFactory: driver, optimismPortal: driver }, duskEvm: { fetch, url: "https://rpc.example" }, network: networks.testnet, nodeUrl: "https://x" });
const statusRead: Promise<WithdrawalStatus> = withdrawals.status("0x00", { proofGame: null, submitter: "0x2c" });
const prepared: Promise<PreparedProof> = withdrawals.prepareProof("0x00", { gasLimitUpper: GAS_LIMIT_UPPER, submitter: "0x2c" });
const claimed: Promise<PortalCall> = withdrawals.claimCall("0x00", { submitter: "0x2c" });
const claimsRead: Promise<Map<string, WithdrawalClaim>> = withdrawals.claims(["0x8e"], { submitter: "0x2c" });
const timed: Promise<WithdrawalTiming> = byUrl.timing();
const received: Promise<ReceiptWithdrawal> = byUrl.receipt("0x00");
void (async () => {
  const s = await statusRead;
  const stage: WithdrawalStage = s.stage;
  const reason: WaitReason | null = s.reason;
  const readyAt: bigint | null | undefined = s.readyAt;
  const pays: string = s.facts.recipient.kind === "account" ? s.facts.recipient.account : s.facts.recipient.contractId;
  const { call, claim, proof } = await prepared;
  const fnArgs: Uint8Array = call.fnArgs;
  const deposit: 0n = call.deposit;
  const index: bigint = proof.disputeGameIndex;
  const at: number | null | undefined = claim?.at;
  const decodedHash: `0x${string}` = (await claimed).decoded.hash;
  // As `/activity` takes `claims`.
  const forActivity: ActivityInput["claims"] = await claimsRead;
  void [stage, reason, readyAt, pays, fnArgs, deposit, index, at, decodedHash, forActivity, timed, received];
})();
try {
  parseWithdrawalReceipt(2, null);
} catch (error) {
  if (error instanceof WithdrawalError) {
    const why: "not-found" | string = error.code;
    const was: WithdrawalStatus | null = error.status;
    void [why, was];
  }
}
const start: { to: `0x${string}`; data: `0x${string}`; value: bigint } = withdrawalCall(2, { amountWei: 10n ** 18n, minGasLimit: WITHDRAWAL_MIN_GAS_LIMIT, sender: "0x00", to: "x" });
const scan: Promise<{ found: FoundWithdrawal[]; requests: number; state: WithdrawalScan }> = syncWithdrawals({ address: "0x00", duskEvm: client, network: 2 });
// Its passes over the final blocks again: where the one under way is, and when the next begins.
const passes = scan.then(({ state }) => [state.recheck?.from, state.recheck?.at] satisfies [number | null | undefined, number | undefined]);
// The blocks to read again, where the RPC has no finalized block.
const reread = scan.then(({ state }) => state.open satisfies number[][] | undefined);
const listed: Promise<ExplorerWithdrawal[]> = explorerWithdrawals({ address: "0x00", maxItems: EXPLORER_ITEMS, network: 2 });
const byNonce: Promise<Map<string, ExplorerWithdrawal>> = withdrawalsByNonce({ network: 2, nonces: [1n] });
const stageOf: WithdrawalStage | null = explorerStage("Relayed");
const named: "finalized" = STAGE.FINALIZED;
void [start, scan, passes, reread, listed, byNonce, stageOf, named, GAME_SEARCH_DEPTH, MAX_BATCH];
// @ts-expect-error a claim sends no DUSK along
const sendsDusk: PortalCall["deposit"] = 1n;
// @ts-expect-error a proof is for one account
void withdrawals.prepareProof("0x00", {});
void sendsDusk;

import { amountExample, amountForField, amountLocale, decimalSeparator, formatAmount, formatDusk, formatDuskPlain, groupDigits, normalizeAmount, parseDusk, readAmount, unclearAmount } from "@dusk-network/app-core/amounts";

const shownAmount: { text: string; exact: string } = formatDusk(1n, { mode: "short", round: "up", locale: amountLocale("nl-NL") });
const plainAmount: string = amountForField(formatDuskPlain(1n), decimalSeparator());
const readLux: bigint | null = parseDusk(normalizeAmount(groupDigits(1n), ","));
const eitherAmount: { grouped: string; decimal: string } | null = unclearAmount("1.001", ",");
void [shownAmount, plainAmount, readLux, eitherAmount];

const weiShown: { text: string; exact: string } = formatAmount(10n ** 18n, { decimals: 18, locale: "en", mode: "exact", round: "down" });
const hint: string = amountExample("10.5", "fr-FR");
const readTyped: { lux: bigint | null; problem: string | null } = readAmount("1 000,5", "fr-FR");
// Where it could be two, the question and the two, for a button each.
import type { AmountChoice, AmountRead } from "@dusk-network/app-core/amounts";

const readAsked: AmountRead = readAmount("2.125", "en-SG");
const readChoices: [AmountChoice, AmountChoice] | undefined = readAsked.choices;
const readQuestion: string | undefined = readAsked.question;
const choiceFacts: [bigint | undefined, string | undefined] = [readAsked.choices?.[0].lux, readAsked.choices?.[1].field];
void [readChoices, readQuestion, choiceFacts];
const readFrench: string = normalizeAmount("1 000", ",", "fr-FR");
void [weiShown, hint, readTyped, readFrench];

import { PRICE_CURRENCIES, amountsMeant, defaultCurrency, type PriceCurrency } from "@dusk-network/app-core/amounts";

const startsOn: PriceCurrency = defaultCurrency("en-SG");
const offered: ReadonlyArray<PriceCurrency> = PRICE_CURRENCIES;
const meant: { from: bigint; to: bigint }[] = amountsMeant("0.2", "de-DE");
void [startsOn, offered, defaultCurrency(), meant];
// @ts-expect-error a currency the price source doesn't give
const notOffered: PriceCurrency = "VEF";
void notOffered;

// /text
import { displayText, numbersNote, searchKey, type TextFlag } from "@dusk-network/app-core/text";

const safe: { text: string; neutralized: boolean; flags: TextFlag[] } = displayText("memo", { lineBreaks: true, maxChars: 10 });
const lookalike: TextFlag = "lookalike_digits";
const searched: string = searchKey("Ilustración");
const digitsNote: string = numbersNote(safe.flags);
void [safe, lookalike, searched, digitsNote, numbersNote(["mixed_digits"]), numbersNote(null)];

// /payment-links
import { MAX_MEMO_BYTES, chainLabel, makePaymentLink, networkMismatch, parsePaymentLink, recipientKind, type MadePaymentLink, type PaymentLink, type PaymentRequest } from "@dusk-network/app-core/payment-links";

const request: PaymentRequest = { amount: "0,15", label: "Estudio", language: "es-ES", memo: "Factura 33", network: networks.mainnet, to: "account", walletUrl: "https://wallet.example" };
const madeLinks: MadePaymentLink = makePaymentLink(request);
const madeProblem: string | undefined = madeLinks.problems.amount ?? madeLinks.problems.memo ?? madeLinks.problems.to;
const madeLink: string | null = madeLinks.https;
const readLink: PaymentLink | null = parsePaymentLink(madeLinks.dusk, { walletUrl: "https://wallet.example" });
const linkForm: "dusk" | "https" | "raw" | undefined = readLink?.form;
const linkLux: bigint | null | undefined = readLink?.lux;
const memoLimit: 512 = MAX_MEMO_BYTES;
const linkTexts: string[] = [chainLabel("dusk:1"), networkMismatch("dusk:1", 2), recipientKind("x")];
void [madeProblem, madeLink, linkForm, linkLux, memoLimit, linkTexts];
// @ts-expect-error a request needs its recipient
void makePaymentLink({ amount: "1" });

import { LINK_BAD_ADDRESS, LINK_BAD_AMOUNT, LINK_MEMO_LINE_BREAK, LINK_TWO_AMOUNTS, LINK_UNREADABLE, linkAmount, readPaymentLink, type LinkRead } from "@dusk-network/app-core/payment-links";

const sendRead: LinkRead | null = readPaymentLink("dusk:public-x@dusk:1", { network: 2, walletUrl: "https://wallet.example" });
const sendReason: "" | "unreadable" | "two-amounts" | "other-network" | undefined = sendRead?.reason;
const sendFills: PaymentLink | null | undefined = sendRead?.link;
const sendWords: string[] = [LINK_UNREADABLE, LINK_TWO_AMOUNTS, sendRead?.problem ?? "", sendRead?.network ?? "", sendRead?.chainId ?? ""];
const badAddress: "This link's address isn't valid. Ask for a new one." = LINK_BAD_ADDRESS;
const badAmount: "This link's amount can't be read. Ask for a new one." = LINK_BAD_AMOUNT;
const memoBreak: "This link's memo has a line break. Ask for a new one." = LINK_MEMO_LINE_BREAK;
void [sendReason, sendFills, sendWords, badAddress, badAmount, memoBreak];
const asSendReads: { field: string; lux: bigint | null; problem: string | null } = linkAmount(sendRead?.link, "pl-PL");
const linkChoices: AmountRead["choices"] = linkAmount(sendRead?.link, "pl-PL").choices;
void [asSendReads, linkChoices, linkAmount(null), linkAmount(readLink)];

// What's pasted in Send's To: a link alone, or a request as both wallets share it.
import { LINK_DISAGREES, LINK_SEVERAL, LINK_UNCLEAR, pastedDuskNames, readPastedLink, type Disagreement, type PastedLinkRead } from "@dusk-network/app-core/payment-links";

const pastedRead: PastedLinkRead | null = readPastedLink("x asks you to pay 1 DUSK\nPay here: dusk:public-x", { network: 2, walletUrl: "https://wallet.example" });
const pastedReason: "" | "unreadable" | "two-amounts" | "other-network" | "several-links" | "words-after" | "disagrees" | undefined = pastedRead?.reason;
const pastedLinkText: string | undefined = pastedRead?.text;
const pastedFills: PaymentLink | null | undefined = pastedRead?.link;
const severalWords: "That has more than one payment link. Paste just the one to pay." = LINK_SEVERAL;
const unclearWords: "The words after that link may be part of it. Paste the link alone." = LINK_UNCLEAR;
const disagreeWords: "The message and its link don't agree." = LINK_DISAGREES;
const pastedAsRead: Omit<LinkRead, "reason"> | null = pastedRead;
void [pastedReason, pastedLinkText, pastedFills, severalWords, unclearWords, disagreeWords, pastedAsRead, readPastedLink(null)];
// What disagrees, where it's refused for that: which part, and what the message and the link say of it.
const disagreement: Disagreement | undefined = pastedRead?.disagrees;
const disagreePart: "amount" | "network" | "memo" | "name" | "address" | "other" | undefined = disagreement?.part;
const disagreeSays: [string, string] | undefined = disagreement && [disagreement.message, disagreement.link];
void [disagreePart, disagreeSays];
// @ts-expect-error a part it names, no other
void ((part: Disagreement["part"]) => part)("label");
// Its line's .dusk names, looked up as a profile's name's are.
const pastedNames: string[] = pastedDuskNames("sofiadesign.dusk asks you to pay 1 DUSK\nPay here: dusk:public-x", { network: 2, walletUrl: "https://wallet.example" });
const pastedOwners = new Map<string, { account?: string; address?: string } | null>(pastedNames.map((name) => [name, null]));
void [readPastedLink("x", { network: 2, owners: pastedOwners }), readPastedLink("x", { owners: { "sofiadesign.dusk": "account" } }), pastedDuskNames(null)];
// @ts-expect-error what the name service says is by name
void readPastedLink("x", { owners: ["sofiadesign.dusk"] });
// @ts-expect-error a link read alone is never refused for words after it
void ((reason: LinkRead["reason"]) => reason)("words-after");

// A request shared as a message, the same from both wallets.
import { requestMessage } from "@dusk-network/app-core/payment-links";

const shareText: string = requestMessage({ language: "es-ES", link: madeLink ?? "", lux: madeLinks.lux, memo: "Factura 33", name: "sofiadesign.dusk", network: null });
void [shareText, requestMessage({ link: "x" }), requestMessage({ link: "x", lux: "20000000", network: "Testnet" })];
// @ts-expect-error a message ends with its link
void requestMessage({ name: "Chen" });

// /names
import { NAME_HIDES, NAME_SAVE_YES, contactNameCheck, lookAlikes, looksAlike, nameClash, nameHides, nameSkeleton, nameStarts, profileNameCheck, profileNameClash, sameName, type ContactNameCheck, type ProfileNameCheck } from "@dusk-network/app-core/names";

const contactsHere = [{ address: "q", id: "c1", name: "Estudio Marta" }];
const profilesHere = [{ account: "p", name: "Profile 2" }];
const clash = nameClash("Profile 2", { contacts: contactsHere, except: "c1", profiles: profilesHere });
const clashKind: "profile" | "contact" | undefined = clash?.kind;
const clashAccount: string | undefined = clash?.kind === "profile" ? clash.entry.account : clash?.entry.address;
const alikeHere: Set<{ address: string; id: string; name: string }> = lookAlikes(contactsHere);
const nameChecks: [boolean, boolean, string] = [looksAlike("Bob", "Bօb"), sameName("a", "A"), nameSkeleton("rn")];
const hiddenName: boolean = nameHides("\u202eecilA");
const hiddenWords: "This name has hidden characters. Type it again without them." = NAME_HIDES;
const profileClash = profileNameClash("Alice", { contacts: contactsHere, profiles: profilesHere, self: "p" });
const profileClashName: unknown = profileClash?.kind === "contact" ? profileClash.entry.id : profileClash?.entry.account;
const clashTaken: string | undefined = clash?.name;
const ownNames = [{ account: "p", duskName: "sofiadesign.dusk", name: "Profile 1" }];
const ownNameClash = profileNameClash("sofiadesign.dusk", { profiles: ownNames, self: "q" });
const ownNameTaken: string | undefined = ownNameClash?.kind === "profile" ? `${ownNameClash.entry.duskName} ${ownNameClash.name}` : undefined;
const starts = nameStarts("Lucas (petit-fils)", { contacts: contactsHere, profiles: ownNames, self: "q" });
const atSave: ProfileNameCheck<{ account: string; name: string; duskName?: string }, { name: string; duskName?: string; address: string }> | null = profileNameCheck("alice.dusk", { contacts: [{ address: "w", duskName: "alice.dusk", name: "Wendy" }], profiles: [{ account: "p", name: "Profile 1", duskName: "sofiadesign.dusk" }], self: "q" });
const saveWords: string | undefined = atSave?.words;
const saveRefused: boolean | undefined = atSave?.refused;
const saveDusk: boolean | undefined = atSave?.dusk;
const saveEntry: string | undefined = atSave?.kind === "contact" ? atSave.entry.address : atSave?.kind === "profile" ? atSave.entry.account : undefined;
void [saveWords, saveRefused, saveDusk, saveEntry];
// Any .dusk name asks, of no one the wallet knows: its entry is null.
const askedDusk: string | undefined = atSave?.kind === "dusk" ? `${atSave.name} ${atSave.entry === null}` : undefined;
const saveAnswer: "Yes, save it" = NAME_SAVE_YES;
const contactAtSave: ContactNameCheck<{ account: string; name: string; duskName?: string }, { id: string; name: string; address: string }> | null = contactNameCheck("Lucas", {
  address: "q",
  contacts: [{ address: "w", id: "c1", name: "Lucas (petit-fils)" }],
  except: "c2",
  profiles: [{ account: "p", name: "Profile 1" }],
});
const contactAsked: string | undefined = contactAtSave?.kind === "contact" ? `${contactAtSave.entry.id} ${contactAtSave.words}` : contactAtSave?.kind === "profile" ? contactAtSave.entry.account : undefined;
// @ts-expect-error a contact's name asks nothing of a .dusk name: that's each wallet's own refusal
void (contactAtSave?.kind === "dusk");
void [askedDusk, saveAnswer, contactAsked, contactNameCheck("x")];
const startsName: string | undefined = starts?.name;
const startsAccount: string | undefined = starts?.kind === "profile" ? starts.entry.account : starts?.entry.address;
// @ts-expect-error a name that starts as another is asked about, never said to be the same
void starts?.same;
void [clashKind, clashAccount, alikeHere, nameChecks, hiddenName, hiddenWords, profileClashName, clashTaken, ownNameTaken, startsName, startsAccount];
// The .dusk names a profile's name holds, looked up, and what the lookup said of each.
import { nameDuskNames, type DuskNameOwner, type DuskNameOwners } from "@dusk-network/app-core/names";

const toLookUp: string[] = nameDuskNames("sofiadesign.dusk");
const sofiasName: DuskNameOwner = { account: "sofia", address: null };
const lookedUp: DuskNameOwners = new Map<string, DuskNameOwner>([["sofiadesign.dusk", sofiasName], ["bob.dusk", null], ["x.dusk", "account"]]);
const takenName = profileNameCheck("sofiadesign.dusk", { owners: lookedUp, profiles: ownNames, self: "q" });
const takenWords: string | undefined = takenName?.refused ? takenName.words : undefined;
void [toLookUp, takenWords, profileNameCheck("x", { owners: { "x.dusk": null } })];
// A contact's name that passes for a .dusk name it isn't saved from, as both wallets refuse it.
import { passesForDuskName } from "@dusk-network/app-core/names";

const passesForDusk: [boolean, boolean] = [passesForDuskName("sofiadesign.dusk"), passesForDuskName("Sofía", null)];
void passesForDusk;
// What Send's To says of a recipient that looks like a .dusk name it isn't.
import { duskNameLookAlike } from "@dusk-network/app-core/names";

const lookAlikeOf = duskNameLookAlike("sofiadesign·dusk");
const lookAlikeName: string | undefined = lookAlikeOf?.name;
const lookAlikeWords: string | undefined = lookAlikeOf?.words;
void [lookAlikeName, lookAlikeWords, duskNameLookAlike(null)];

// What Send's To offers for a name typed: the person's own first, and whether a .dusk name may be guessed.
import { toSuggestions } from "@dusk-network/app-core/names";

const toOffers = toSuggestions("Profile", { contacts: [{ address: "q", id: "c1", name: "Estudio Marta" }], limit: 3, profiles: [{ account: "p", name: "Profile 2" }], self: "p1" });
const offeredProfile: string | undefined = toOffers.profiles[0]?.account;
const offeredContact: string | undefined = toOffers.contacts[0]?.id;
const mayGuess: boolean = toOffers.guessDusk;
void [offeredProfile, offeredContact, mayGuess, toSuggestions(null)];
// @ts-expect-error a profile is offered as it's given
void (toOffers.profiles[0]?.id satisfies string | undefined);

// /recovery-words
import { RECOVERY_WORDS_MISMATCH, RECOVERY_WORDS_SHOW, isRecoveryWord, recoveryWordsMatch, wordSuggestions } from "@dusk-network/app-core/recovery-words";

const typedWords: [number, string][] = [[3, " Thank"], [1, "legal"]];
const wordsChecked: boolean = recoveryWordsMatch("legal winner thank", typedWords);
const wordsCheckedByMap: boolean = recoveryWordsMatch(["legal", "winner"], new Map([[2, "winner"]]));
const wordsMismatch: "That doesn't match your recovery words. Check the words you wrote down." = RECOVERY_WORDS_MISMATCH;
const wordsShown: "Show my recovery words" = RECOVERY_WORDS_SHOW;
void [wordsChecked, wordsCheckedByMap, wordsMismatch, wordsShown];
// @ts-expect-error a check says yes or no, and gives back nothing of the phrase
void recoveryWordsMatch("legal", [[1, "legal"]]).length;
// @ts-expect-error a word's place is its number on the screen
void recoveryWordsMatch("legal", [["1", "legal"]]);
// Suggestions and the mark for a word typed, from the list the app passes in, as @scure/bip39 gives it.
declare const englishList: string[];
const suggested: string[] = wordSuggestions("ab", englishList);
const suggestedTwo: string[] = wordSuggestions("ab", englishList, 2);
const suggestedFromFrozen: string[] = wordSuggestions("ab", Object.freeze(["abandon", "ability"]));
const isWord: boolean = isRecoveryWord("abandon", englishList);
void [suggested, suggestedTwo, suggestedFromFrozen, isWord];
// @ts-expect-error the list is the app's, as an array: never a Set
void wordSuggestions("ab", new Set(englishList));
// @ts-expect-error a word is checked against a list
void isRecoveryWord("abandon");
// @ts-expect-error a count of suggestions is a number
void wordSuggestions("ab", englishList, "4");

// /prices
import { PRICE_MAX_AGE_MS, PRICE_URL, duskPrice, inCurrency, type DuskPrice, type FetchLike as PriceFetch } from "@dusk-network/app-core/prices";

declare const priceFetch: PriceFetch;
const quoteNow: Promise<DuskPrice | null> = duskPrice({ cache: new Map(), currency: "EUR", fetch: priceFetch, network: networks.mainnet });
const quoteKept: DuskPrice = { at: 1, currency: "EUR", price: 0.06 };
const shownIn: { value: string; text: string } | null = inCurrency(30_000_000_000n, quoteKept, { language: "es-ES", now: 2, timeZone: "Europe/Madrid" });
const priceFacts: [string, number] = [PRICE_URL, PRICE_MAX_AGE_MS];
void [quoteNow, shownIn, priceFacts, duskPrice({ currency: "USD", network: "dusk:1", now: 1, timeoutMs: 1 }), inCurrency("1", null), inCurrency(null, quoteKept)];
// @ts-expect-error the price is for a network
void duskPrice({ currency: "EUR" });

// /gas
import { GAS_PRICE_BUSY, GAS_PRICE_CEILING_TIMES, GAS_PRICE_MINIMUM, defaultGasPrice, type DefaultGasPrice } from "@dusk-network/app-core/gas";

const gasNow: DefaultGasPrice = defaultGasPrice({ ceiling: null, median: "2", minimum: 1n });
const gasPrice: bigint = gasNow.price;
const gasBusy: boolean = gasNow.busy;
const gasMedian: bigint | null = gasNow.median;
const gasWords: "The network is busy. You can raise the gas price for it to go out sooner." = GAS_PRICE_BUSY;
const gasBounds: [1n, 5n] = [GAS_PRICE_MINIMUM, GAS_PRICE_CEILING_TIMES];
void [gasPrice, gasBusy, gasMedian, gasWords, gasBounds, defaultGasPrice(), defaultGasPrice({ median: 2 })];
// From what waits in the mempool, as the node's GraphQL lists it.
import { BLOCK_GAS, BLOCK_TRANSACTIONS } from "@dusk-network/app-core/gas";

const fromMempool: DefaultGasPrice = defaultGasPrice({ mempool: [{ gasLimit: 6000000, gasPrice: 2 }, { gasLimit: "1", gasPrice: 1n }], minimum: 1n });
const blockBounds: [1000, 3000000000n] = [BLOCK_TRANSACTIONS, BLOCK_GAS];
void [fromMempool, blockBounds, defaultGasPrice({ mempool: null })];
// @ts-expect-error what waits is a list of transactions, not the node's whole answer
void defaultGasPrice({ mempool: { mempoolTxs: [] } });
// @ts-expect-error a median is a whole number of lux, not a node's whole answer
void defaultGasPrice({ median: { median: 2n } });

// /requests
import { AGAIN_MS, CLOCK_SKEW_MS, matchRequests, refundOf, sentAlready, type KeptRequest, type RequestMatch, type RequestMatched, type RequestPayment } from "@dusk-network/app-core/requests";

declare const readRowsForRequests: import("@dusk-network/app-core/activity").ActivityRow[];
const keptRequests: KeptRequest[] = [
  { at: 1, id: "a", lux: null, memo: "Factura 33", network: "testnet", to: "account" },
  { at: 1, id: "b", lux: null, memo: "Factura 34", network: "testnet", paid: { at: 2, hash: "h", lux: "1" }, to: "account" },
];
const requestMatches: Map<string, RequestMatch> = matchRequests(keptRequests, readRowsForRequests);
const requestState: "check" | "paid" | "waiting" | undefined = requestMatches.get("a")?.state;
const cameIn: bigint | undefined = requestMatches.get("b")?.lux;
const payerChose: true | undefined = requestMatches.get("b")?.anyAmount;
declare const paidAgainOnce: RequestPayment;
const sendBack: { to: string; lux: bigint; memo: string } | null = refundOf(keptRequests[1], paidAgainOnce, readRowsForRequests);
const paidAgain: RequestMatched[] | undefined = requestMatches.get("a")?.more?.map((each) => each.matched);
const repeat: import("@dusk-network/app-core/activity").ActivityRow | null = sentAlready(readRowsForRequests, { lux: 1n, memo: "", to: "account" });
const requestWindows: [300000, 600000] = [CLOCK_SKEW_MS, AGAIN_MS];
void [requestState, cameIn, payerChose, sendBack, paidAgain, repeat, requestWindows];
// @ts-expect-error a request's amount is lux as text, or null
void matchRequests([{ at: 1, id: "a", lux: 1n, memo: "", to: "account" }], []);

// /sozu
import { stDuskWorth, sozuFacts, sozuPosition, sozuRate, sozuRateLine, sozuYear, type SozuFact, type SozuPosition, type SozuStatusLike, type SozuYear } from "@dusk-network/app-core/sozu";
import type { ActivityRow as ReadRow } from "@dusk-network/app-core/activity";

declare const readRows: ReadRow[];
declare const sozuStatus: import("@dusk-network/app-core/sozu").SozuStatus;
const sozuRead: Promise<Map<string, SozuFact>> = sozuFacts({ account: "a", archive, cache: new Map(), rows: readRows });
const positionFromStatus: SozuPosition = sozuPosition({ complete: true, rows: readRows, status: sozuStatus });
const earnedSoFar: bigint | null = positionFromStatus.earned;
const extensionStatus: SozuStatusLike = { fees: { deposit: { denominator: "400", numerator: "1" }, reward: null }, pool: { tokenTotalSupply: "1", totalStakeLux: "1" }, position: { poolBalanceLux: "1", stDuskBalanceLux: "1" } };
const year: SozuYear = sozuYear({ amount: 1n, nativeRate: 0.2, status: extensionStatus });
const yearRate: number | null = sozuRate(0.2, sozuStatus);
const rateLine: string | null = sozuRateLine({ locale: "de-DE", nativeRate: 0.2, provisioners: [{ amount: 1, eligibility: 1 }], status: sozuStatus, tipHeight: 1 });
const worthThen: Promise<bigint | null> = sozuRead.then((facts) => stDuskWorth(facts.get("h")?.pool));
void [sozuRead, earnedSoFar, year, yearRate, rateLine, worthThen];
// The card's words, its rewards before deposit fees, which it shows on their own.
import { POSITION_WORDS } from "@dusk-network/app-core/sozu";

const cardWords: [string, string, string, string, "Deposit fees", "Deposit fees, about", "Rewards so far, before deposit fees"] = [POSITION_WORDS.putIn, POSITION_WORDS.takenOut, POSITION_WORDS.worthNow, POSITION_WORDS.stDusk, POSITION_WORDS.depositFees, POSITION_WORDS.depositFeesAbout, POSITION_WORDS.earned];
void cardWords;

import { GROWTH_MAX_AGE_MS, nativeRewards, sozuGrowth, type NativeRewards, type SozuGrowth, type SozuPoint } from "@dusk-network/app-core/sozu";

const nativeRead: Promise<NativeRewards | null> = nativeRewards({ archive, cache: new Map(), days: 30, maxAgeMs: GROWTH_MAX_AGE_MS, network: "testnet", now: 1, provisioners: [{ amount: 1, eligibility: 1 }], tipHeight: 1n });
const nativeShown = nativeRead.then((native): [number | undefined, number | undefined, bigint | undefined, string | null] => [native?.rate, native?.days, native?.perBlock, sozuRateLine({ native, status: sozuStatus })]);
void nativeShown;

const growthRead: Promise<SozuGrowth | null> = sozuGrowth({ archive, cache: new Map(), days: 30, maxAgeMs: GROWTH_MAX_AGE_MS, now: 1, pool: "a", status: sozuStatus, tipHeight: 1n });
const growthLine = growthRead.then((growth) => [sozuRateLine({ growth, locale: "en" }), sozuRate(0.2, extensionStatus, growth), sozuYear({ amount: 1n, growth, status: sozuStatus }).rewards]);
const growthEnd = growthRead.then((growth): SozuPoint | undefined => growth?.to);
void [growthLine, growthEnd];

import { sozuPointAt } from "@dusk-network/app-core/sozu";

const newYearPoint: Promise<SozuPoint | null> = sozuPointAt({ anchors: [{ at: 1, height: 1 }], archive, at: Date.UTC(2025, 11, 31, 23), cache: new Map(), pool: "a" });
void newYearPoint.then((point) => stDuskWorth(point));

// /export
import { CSV_COLUMNS, FACTS_WAIT_MS, REWARDS_COUNTED, REWARD_WORDS, accountingCsv, datesPeriod, quarterPeriod, rewardWorth, rewardsByYear, type ExportOptions, type ExportPeriod, type ExportResult, type RewardsSum, type YearRewards } from "@dusk-network/app-core/export";

const quarter: ExportPeriod = quarterPeriod(2026, 4, { timeZone: "Europe/Madrid" });
const dates: ExportPeriod = datesPeriod("2026-10-01", "2026-12-31");
const exportFile: Promise<ExportResult> = accountingCsv({
  bom: true,
  contactName: () => "A contact",
  currency: "EUR",
  evm: new Map(),
  evmAddresses: new Set(["0x4e4b4d3404691af1cba34a9ad7a8ee8139f6ff46"]),
  facts: new Map<string, SozuFact>(),
  network: "testnet",
  period: quarter,
  price: async ({ at, coin }) => (coin === "DUSK" && at > 0 ? "0.12" : null),
  profile: { account: "a", address: "b", name: "Estudio" },
  profiles: [{ account: "c", name: "Personal" }],
  rows: readRows,
} satisfies ExportOptions);
const exportText = exportFile.then(({ csv, fileName, left, unpriced }) => [csv, fileName, left.pending, left.notRead, left.outOfPeriod, unpriced]);
void [dates, exportText, CSV_COLUMNS];

const yearly: Promise<YearRewards[]> = rewardsByYear({ complete: true, facts: new Map<string, SozuFact>(), price: () => "0.06", rows: readRows, timeZone: "Europe/Berlin" });
const taxYear = yearly.then(([first]): [number | undefined, RewardsSum | undefined, bigint | undefined, string | null | undefined] => [first?.year, first?.claimed, first?.sozu?.lux, first?.sozu?.worth]);
// With what Sozu's stDUSK grew while held: the status read now, and the archive for each new year's rate.
const grownYearly: Promise<YearRewards[]> = rewardsByYear({ archive, cache: new Map(), now: 1, rows: readRows, status: { ...extensionStatus, contracts: { pool: "a" } } });
const grownYear = grownYearly.then(([first]): [bigint | undefined, string | null | undefined, number | undefined] => [first?.sozuGrown?.lux, first?.sozuGrown?.worth, first?.sozuGrown?.unpriced]);
void [taxYear, grownYear, rewardsByYear({ rows: readRows, status: sozuStatus })];
const yearReading: Promise<number[]> = yearly.then((years) => years.map((year) => year.reading));
const yearWords: [string, string, string, string, number] = [REWARD_WORDS.claimed, REWARD_WORDS.sozuGrown, REWARD_WORDS.sozu, REWARDS_COUNTED, FACTS_WAIT_MS];
const yearWorth: string = rewardWorth("-0.00003000", { currency: "EUR", language: "es-ES" });
void [yearWorth, rewardWorth(null, { currency: "EUR" })];
// @ts-expect-error a worth is in a currency
void rewardWorth("1");
void [yearReading, yearWords];
// Grown while held, after deposit fees, as the card's rewards so far are before them.
const grownWords: "Sozu, grown while held, after deposit fees" = REWARD_WORDS.sozuGrown;
void grownWords;

// /bridge's ledger
import { transferLedger, type LedgerInput, type LedgerLine, type TransferLedger } from "@dusk-network/app-core/bridge";

const ledgerInput: LedgerInput = { arrival: null, bridgeFee: 1n, gasWei: "1", locale: "en", network: 1, networkFee: [1n, null, "2"], received: 1, route: "dusk-to-bsc", sent: 2n };
const ledger: TransferLedger | null = transferLedger(ledgerInput);
const ledgerLines: LedgerLine[] | undefined = ledger?.lines;
const ledgerExact: string | undefined = ledger?.received?.exact;
const ledgerFromRow: TransferLedger | null = transferLedger({ row: readRows[0] });
void [ledgerLines, ledgerExact, ledgerFromRow];

import { APPROVAL_TOPIC, migrationFacts, migrationsOf, type MigrationEvm } from "@dusk-network/app-core/bridge";

const wayBack: Promise<Map<string, MigrationEvm>> = migrationFacts({ cache: new Map(), fetch, migrations: [...migrationsOf(readRows), { approval: "0x", hash: "0x", route: "bsc-to-dusk" }], network: 1, rpcUrl: "https://rpc", timeoutMs: 1 });
const wayBackGas = wayBack.then((facts) => {
  const fact = facts.get("0x");
  const parts: ReadonlyArray<"approval" | "migration"> | undefined = transferLedger({ evm: fact, row: readRows[0] })?.gas?.parts;
  const states: [MigrationEvm["state"] | undefined, MigrationEvm["approvalState"] | undefined, bigint | null | undefined] = [fact?.state, fact?.approvalState, fact?.totalWei];

  return [parts, states, fact?.approval?.gasWei, APPROVAL_TOPIC];
});
const wayBackFile: Promise<ExportResult> = wayBack.then((evm) => accountingCsv({ evm, profile: { account: "a", name: "Lena" }, rows: readRows }));
void [wayBackGas, wayBackFile];

import { bridgeSenders, bridgedTo, migrationApprovals, type ApprovalsRead, type MigrationApproval } from "@dusk-network/app-core/bridge";

const approvalsRead: Promise<{ approvals: MigrationApproval[]; reads: ApprovalsRead[] }> = migrationApprovals({ cache: new Map(), fetch, network: 2, owners: ["0x"], rpcUrl: "https://rpc", timeoutMs: 1 });
const approvalsFile: Promise<ExportResult> = approvalsRead.then(({ approvals }) => accountingCsv({ approvals, evmAddresses: ["0x"], profile: { name: "Nandini" }, rows: readRows }));
const approvalGoesWith: Promise<(string | null)[]> = approvalsRead.then(({ approvals }) => approvals.map((approval) => approval.migration));
// Both wallets' file: the migrations' side and the approvals read here, from the addresses the rows say were bridged to.
const bothWallets: Promise<ExportResult> = accountingCsv({ bridge: { approvalOf: () => null, cache: new Map(), fetch, network: 2, rpcUrl: "https://rpc" }, evmAddresses: ["0x"], profile: { name: "Nandini" }, rows: readRows });
const fileGas: Promise<[string[], string[]]> = bothWallets.then(({ evm }) => [evm.booked, evm.unread.map(({ chain, hash }) => `${chain} ${hash}`)]);
const approvalsShort: Promise<string[]> = bothWallets.then(({ evm }) => evm.approvalsUnread.map(({ chain, from, owner, state }) => `${chain} ${owner} ${state} ${from ?? ""}`));
const bridgedHere: string[] = bridgedTo(readRows);
const sentThere: Promise<Map<string, { sender: string; block: number; hash: string }[]>> = bridgeSenders({ addresses: ["0x"], archive, network: 2 });
const withArchive: Promise<ExportResult> = accountingCsv({ bridge: { archive, network: 2 }, profile: { account: "a", name: "Nandini" }, profiles: [{ account: "b", name: "Profile 2" }], rows: readRows });
void [approvalsShort, sentThere, withArchive];
// @ts-expect-error the bridge's network is where its sides are read
void accountingCsv({ bridge: { cache: new Map() }, profile: { name: "Nandini" }, rows: readRows });
void [approvalGoesWith, fileGas, bridgedHere];
const approvalStates = approvalsRead.then(({ approvals, reads }): [MigrationApproval["state"] | undefined, bigint | null | undefined, ApprovalsRead["state"] | undefined] => [approvals[0]?.state, approvals[0]?.gasWei, reads[0]?.state]);
void [approvalsFile, approvalStates];

// /bridge's status
import { STATUS_MAX_AGE_MS, bridgeStatus, type BridgeStatus } from "@dusk-network/app-core/bridge";

const routeStatus: Promise<BridgeStatus> = bridgeStatus({ archive, cache: new Map(), fetch, maxAgeMs: STATUS_MAX_AGE_MS, network: 1, nodeUrl: "https://node", now: 1, route: "dusk-to-bsc", rpcUrl: "https://rpc", timeoutMs: 1 });
const statusWords = routeStatus.then(({ canPay, gas, lastPayout, limit, paying, readAt, readSince, requests, running, waitingSince }) => [canPay, gas?.wei, lastPayout?.amount, limit, paying, readAt, readSince, requests, running, waitingSince]);
void statusWords;

import { isAddress, isAccount, identifierKind, isEvmAddress, accountToRawKey } from "@dusk-network/app-core/account";
import { formatTime, formatEvmAddress } from "@dusk-network/app-core/format";
import { depositCall, decodeBridgeCall, proveNowText, type BridgeCall } from "@dusk-network/app-core/duskevm";
import { parseJsonExact, readContract } from "@dusk-network/app-core/history";
import { readSozuStatus, nativeRateEstimate, type SozuRead, type SozuStatus } from "@dusk-network/app-core/sozu";
import { TRANSFER_GAS, SOZU_GAS, withdrawalGasLimit } from "@dusk-network/app-core/gas";

declare const identifier: unknown;
const idKind: "address" | "account" | null = identifierKind(identifier);
const evmId: `0x${string}` | null = isEvmAddress(identifier) ? formatEvmAddress(identifier) : null;
const binaryRead: SozuRead = (contractId, fnName, args) => readContract({ nodeUrl: networks.testnet.urls.node, contractId, fnName, args });
const poolStatus: Promise<SozuStatus> = readSozuStatus({ read: binaryRead, contracts: networks.testnet.sozu! });
const decodedCall: BridgeCall | null = decodeBridgeCall(2, { contractId: "", fnName: "", args: "" });
const gasLimits: bigint[] = [TRANSFER_GAS.limit, SOZU_GAS.sozu_stake.limit, withdrawalGasLimit()];
void [idKind, evmId, isAccount(identifier), isAddress(identifier), accountToRawKey("a"), parseJsonExact("0"), formatTime(0),
  poolStatus, decodedCall, depositCall(2, { amountLux: 1n, to: "0x0" }), proveNowText(null, (ms) => String(ms)), gasLimits, nativeRateEstimate({ provisioners: [], tipHeight: 0 })];
