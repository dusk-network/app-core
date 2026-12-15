import type { MoonlightKey, PhoenixAddress } from "@dusk-network/primitives";
import { readSozuStatus, sozuCall } from "@dusk-network/protocols/sozu";
import { WITHDRAWAL_MIN_GAS_LIMIT, decodeBridgeCall } from "@dusk-network/protocols/duskevm";
import { STAGE, WithdrawalError, createWithdrawals, type PreparedProof, type WithdrawalClaim } from "@dusk-network/protocols/duskevm-withdrawals";
import { depositArrivals } from "@dusk-network/protocols/bridge";
import { depositArrivalsFromExplorer } from "@dusk-network/protocols/bridge-explorer";
import { HyperlaneError, createHyperlane, type DuskRequest, type HyperlaneErrorCode, type HyperlaneNode } from "@dusk-network/protocols/hyperlane";
import {
  createDuskNames,
  createLookupCache,
  normalizeDuskName,
  recordsOf,
  type DuskNameAccounts,
  type DuskNameResult,
  type DuskNamesReader,
  type PrimaryNameResult,
} from "@dusk-network/protocols/domains";
import { LINK_UNREADABLE, readPaymentLink, type LinkRead } from "@dusk-network/protocols/payment-links";
import { matchRequests } from "@dusk-network/protocols/requests";
import { activityRows } from "@dusk-network/protocols/activity";
import { shieldedHistory } from "@dusk-network/protocols/shielded";
import { accountingCsv } from "@dusk-network/protocols/export";
import { profileNameCheck, type DuskNameOwners } from "@dusk-network/protocols/names";
import { duskPrice } from "@dusk-network/protocols/prices";
import { createHistory } from "@dusk-network/protocols/history";
import type { Hyperlane, HyperlaneToken } from "@dusk-network/networks";

declare const reader: DuskNamesReader;
declare const node: HyperlaneNode;
declare const hyperlane: Hyperlane;
declare const token: HyperlaneToken;

const names = createDuskNames({ reader, alone: reader, ttlMs: 30_000 });
const resolved: DuskNameResult = await names.resolveName(" Alice.dusk ");
if (resolved.ok) {
  const account: MoonlightKey | undefined = resolved.account;
  const address: PhoenixAddress | undefined = resolved.address;
  void [account, address];
} else {
  const reason: "invalid_name" | "not_registered" | "expired" | "no_account" | "lookup_failed" = resolved.reason;
  void reason;
}
const primary: PrimaryNameResult = await names.primaryName("account");
const owners: DuskNameOwners = await names.owners(["alice.dusk"]);
const records: DuskNameAccounts = recordsOf({ status: "Active", records: [] });
const canonical: string | null = normalizeDuskName("Alice.dusk");
const cache = createLookupCache<number>({ max: 4, keep: (n) => n > 0 });
const kept: number | undefined = cache.peek("a");
void [primary, owners, records, canonical, kept, profileNameCheck];

const withdrawals = createWithdrawals({ network: "dusk:2", nodeUrl: "https://node", driversUrl: "https://drivers/" });
const claims: Map<string, WithdrawalClaim> = await withdrawals.claims(["0x00"], { submitter: "account" });
const proof: PreparedProof = await withdrawals.prepareProof("0x00", { submitter: "account" });
const stage: "finalized" = STAGE.FINALIZED;
const refused: string = new WithdrawalError("not-ready", "Not yet").code;
void [claims, proof, stage, refused, WITHDRAWAL_MIN_GAS_LIMIT, decodeBridgeCall];

const routes = createHyperlane({ hyperlane, node, evm: async () => null });
const request: DuskRequest & { pending: bigint } = await routes.claimRequest({ token, account: "account", signer: "account", gasPrice: 1n });
const code: HyperlaneErrorCode = new HyperlaneError("not-enough", { needed: 1n }).code;
void [request, code];

const read: LinkRead | null = readPaymentLink("dusk:account");
const call: { contractId: string; deposit: bigint; fnArgs: Uint8Array } = sozuCall("pool", "sozu_stake", 1n);
void [read, call, LINK_UNREADABLE, readSozuStatus, depositArrivals, depositArrivalsFromExplorer, matchRequests, activityRows, shieldedHistory, accountingCsv, duskPrice, createHistory];
