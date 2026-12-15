/**
 * When a DuskEVM withdrawal can be claimed on Dusk, worked out the way the
 * Portal checks a claim:
 * - the proof has matured: `proofMaturityDelaySeconds` after it was made;
 * - its dispute game has resolved for its proposal and is final:
 *   `disputeGameFinalityDelaySeconds` after it resolved.
 * It's exact once the game has resolved. Before that, the game resolves no
 * sooner than its clock runs out (`maxClockDuration` after it was created),
 * which gives the earliest date, an estimate.
 *
 * The times are the contracts' own. The deployed testnet contracts count
 * Dusk block height × 10; the others count block time and compare
 * strictly, so a claim there comes a second later. Pure: each app reads the
 * game, the Portal and Dusk's latest block itself, and passes them in.
 *
 * And what a call to DuskEVM's bridge on Dusk does, read from its arguments
 * with `@dusk-network/contracts`' codecs: a deposit's DuskEVM address and
 * amount, and the withdrawal a proof or a claim is for, on the bridge's
 * route only. Synchronous and pure, for an extension's service worker too.
 *
 * @module
 */

import {
  decodeFinalizeWithdrawalTransaction,
  decodeFinalizeWithdrawalTransactionExternalProof,
  decodeProveWithdrawalTransaction,
  encodeDepositETHToWithValue,
} from "@dusk-network/contracts/codecs";
import type { Network, NetworkRef } from "@dusk-network/networks";
import {
  U32_MAX,
  U64_MAX,
  WEI_PER_LUX,
  aboutTime,
  checksumAddress,
  durationWords,
  fromHex,
  isEvmAddress,
  keccak256,
  parseContractId,
  rawKeyToAccount,
  toHex,
  wholeOf,
  evmAddressOf as primitiveEvmAddressOf,
} from "@dusk-network/primitives";

import { bytesOf, depositArgsOf } from "./internal/deposit-args.ts";
import { networkOf } from "./internal/network.ts";
import { prop } from "./internal/util.ts";

type Account = string;
type ContractId = string;
type EvmAddress = `0x${string}`;

/** Dusk's latest block: its height, and its time in seconds. */
export type DuskTip = { height: bigint | number; timestamp: bigint | number };

/** What a deployment's contracts count: Dusk block height × 10 (testnet), or block time. */
export type ContractClock = "height" | "timestamp";

/** A dispute game as its hub gives it, with the hub's clock limit. */
export type ClaimGame = {
  createdAt: bigint | number;
  resolvedAt: bigint | number;
  status: number;
  maxClockDuration: bigint | number;
};

/** The Portal's two delays, in the contracts' seconds. */
export type PortalDelays = {
  proofMaturityDelaySeconds: bigint | number;
  disputeGameFinalityDelaySeconds: bigint | number;
};

/** What `claimFrom` takes. */
export type ClaimInput = {
  /** The Portal's proof time, in the contracts' time; none for a proof made now. */
  provenAt?: bigint | number | null | undefined;
  /** The proof's dispute game; none when it couldn't be read. */
  game: ClaimGame | null | undefined;
  portal: PortalDelays;
  tip: DuskTip;
  /** The deployment's clock; read from the game's own time when not given. */
  clock?: ContractClock | undefined;
};

/**
 * When a withdrawal can be claimed: `at` in milliseconds, `exact` once the
 * game has resolved (else "about"), `overdue` when the game is more than
 * an hour late to resolve. `at` is null when the challenger won, or the hub
 * doesn't know the game.
 */
export type ClaimDate = { at: number | null; exact: boolean; overdue: boolean };

/**
 * What a claim date means now: `ready` to claim, from when (`readyAt`, in
 * seconds), and `refused` when the date has passed while the Portal still
 * refuses the claim, so the date says nothing more.
 */
export type ClaimReadiness = {
  ready: boolean;
  readyAt: bigint | null;
  readyAtExact: boolean;
  claimOverdue: boolean;
  refused: boolean;
};

/** What decides which games a proof can go against. */
export type GameRules = {
  /** The anchor state registry's `respectedGameTypeUpdatedAt`: games created then or before are retired. */
  respectedGameTypeUpdatedAt: bigint | number;
  /** The L2 block of the withdrawal: a game must cover it. */
  withdrawalBlockNumber: bigint | number;
};

/** A game with its hub's status and the registry's answers; null where one couldn't be read. */
export type GameCheck = {
  createdAt: bigint | number;
  l2BlockNumber: bigint | number;
  status: number | null;
  proper: boolean | null;
  respected: boolean | null;
};

/** A dispute game's status, as its hub gives it. */
export const GAME_STATUS: Readonly<{ IN_PROGRESS: 0; CHALLENGER_WINS: 1; DEFENDER_WINS: 2 }> = Object.freeze({
  CHALLENGER_WINS: 1,
  DEFENDER_WINS: 2,
  IN_PROGRESS: 0,
});

/** A game still unresolved this long past the earliest it could resolve is overdue: an hour. */
export const OVERDUE_SECONDS: bigint = 3_600n;

const NO_DATE: ClaimDate = Object.freeze({ at: null, exact: false, overdue: false });

const distance = (a: bigint, b: bigint): bigint => (a > b ? a - b : b - a);

const later = (a: bigint, b: bigint): bigint => (a > b ? a : b);

/**
 * The clock a deployment's contracts keep, read from one of their times and
 * the tip. At the tip the two clocks are decades apart, so a time is on
 * whichever it's nearer.
 */
export function contractClock(sample: bigint | number, tip: DuskTip): ContractClock {
  const time = BigInt(sample);

  return distance(time, 10n * BigInt(tip.height)) < distance(time, BigInt(tip.timestamp)) ? "height" : "timestamp";
}

/** The contracts' time at the tip. */
export const contractNow = (clock: ContractClock, tip: DuskTip): bigint => (clock === "height" ? 10n * BigInt(tip.height) : BigInt(tip.timestamp));

/**
 * A contract time as wall-clock milliseconds. On the height clock a time is
 * counted from the tip, at Dusk's 10 seconds a block.
 */
export function wallTime(seconds: bigint | number, clock: ContractClock, tip: DuskTip): number {
  const time = BigInt(seconds);
  const wall = clock === "height" ? BigInt(tip.timestamp) + time - 10n * BigInt(tip.height) : time;

  return Number(wall) * 1_000;
}

/**
 * When a withdrawal can be claimed: from max(proof + maturity, game
 * resolved + finality), exact once the game has resolved, the earliest
 * before.
 */
export function claimFrom({ clock, game, portal, provenAt = null, tip }: ClaimInput): ClaimDate {
  if (!game) return NO_DATE;

  const created = BigInt(game.createdAt);
  const status = Number(game.status);

  if (created === 0n || status === GAME_STATUS.CHALLENGER_WINS) return NO_DATE;

  const counted = clock ?? contractClock(created, tip);
  const now = contractNow(counted, tip);
  // A block-time deployment compares strictly: a second after the delay.
  const strict = counted === "height" ? 0n : 1n;
  const resolved = status === GAME_STATUS.DEFENDER_WINS;
  // The earliest the game resolves: once its clock has run out, and not before now.
  const settles = created + BigInt(game.maxClockDuration);
  const resolvedAt = resolved ? BigInt(game.resolvedAt) : later(now, settles);
  const matured = (provenAt ? BigInt(provenAt) : now) + BigInt(portal.proofMaturityDelaySeconds);
  const final = resolvedAt + BigInt(portal.disputeGameFinalityDelaySeconds);

  return {
    at: wallTime(later(matured, final) + strict, counted, tip),
    exact: resolved,
    overdue: !resolved && now > settles + OVERDUE_SECONDS,
  };
}

/**
 * Whether a proven withdrawal can be claimed now: once the Portal's check
 * passes and its date has come, not before. A Portal whose check takes just
 * the proof and its game says yes before it, and refuses the claim itself.
 * A date that has passed while the Portal still refuses the claim says
 * nothing more.
 */
export function claimReadiness({ claim, portalAccepts, tip }: { claim: ClaimDate | null | undefined; portalAccepts: boolean; tip: DuskTip }): ClaimReadiness {
  const at = claim?.at;
  const readyAt = at === null || at === undefined ? null : BigInt(Math.floor(at / 1_000));
  const due = readyAt === null || readyAt <= BigInt(tip.timestamp);

  if (portalAccepts && due) {
    return { claimOverdue: false, ready: true, readyAt, readyAtExact: Boolean(claim?.exact), refused: false };
  }

  const refused = !portalAccepts && readyAt !== null && due;

  return {
    claimOverdue: Boolean(claim?.overdue),
    ready: false,
    readyAt: refused ? null : readyAt,
    readyAtExact: refused ? false : Boolean(claim?.exact),
    refused,
  };
}

/**
 * Whether a game is worth checking for a proof, before its status and the
 * registry are read: it covers the withdrawal, and it was created after the
 * respected game type last changed.
 */
export const isCandidateGame = (game: { createdAt: bigint | number; l2BlockNumber: bigint | number }, { respectedGameTypeUpdatedAt, withdrawalBlockNumber }: GameRules): boolean =>
  BigInt(game.l2BlockNumber) >= BigInt(withdrawalBlockNumber) && BigInt(game.createdAt) > BigInt(respectedGameTypeUpdatedAt);

/**
 * Whether a proof can go against a game and be claimed exactly its maturity
 * delay later: a candidate that has resolved for its proposal (the defender
 * won), and that the registry calls proper and respected.
 */
export const isEligibleGame = (game: GameCheck, rules: GameRules): boolean =>
  isCandidateGame(game, rules) &&
  game.status !== null &&
  game.status !== undefined &&
  Number(game.status) === GAME_STATUS.DEFENDER_WINS &&
  game.proper === true &&
  game.respected === true;

// ---- A claim date in words ------------------------------------------------

/** "Claim 7 days after you prove.", from the Portal's proof maturity delay, in seconds. */
export const claimAfterProving = (maturity: bigint | number): string => `Claim ${durationWords(maturity)} after you prove.`;

/** "You can prove about 30 minutes after sending.", from how often outputs come, in seconds. */
export function provingAfterSending(prove: number): string {
  const time = aboutTime(prove).slice(1);
  const words = time === "1 min" ? "1 minute" : time.replace(/ min$/, " minutes");

  return `You can prove about ${words} after sending.`;
}

/**
 * Before the proof: "Claim 7 days after you prove. You can prove about 30
 * minutes after sending.", from what the chain said, the Portal's maturity
 * delay and how often outputs come; "" until it has.
 */
export function beforeProofText(time: { maturity?: number | undefined; prove?: number | undefined } | null | undefined): string {
  if (!time?.maturity) return "";

  return time.prove ? `${claimAfterProving(time.maturity)} ${provingAfterSending(time.prove)}` : claimAfterProving(time.maturity);
}

/**
 * After the proof: "Claim from 2 Nov, 04:24 CET", "Claim from about …"
 * while its game hasn't resolved, or, with its resolution late, "Waiting for
 * DuskEVM to settle this proof. Claim from … at the soonest."; "" without a
 * date. `when` writes the date.
 */
export function claimText(claim: Partial<ClaimDate> | null | undefined, when: (ms: number) => string): string {
  if (!claim?.at) return "";

  if (claim.overdue) return `Waiting for DuskEVM to settle this proof. Claim from ${when(claim.at)} at the soonest.`;

  return `Claim from ${claim.exact ? "" : "about "}${when(claim.at)}`;
}

/**
 * Before proving: "If you prove now, you can claim from 9 Nov, 03:20 CET",
 * or "from about …" while it's an estimate; "" without a date.
 */
export function proveNowText(claim: Partial<ClaimDate> | null | undefined, when: (ms: number) => string): string {
  if (!claim?.at) return "";

  return `If you prove now, you can claim from ${claim.exact ? "" : "about "}${when(claim.at)}`;
}

// ---- DuskEVM's contracts on Dusk -----------------------------------------

/** DuskEVM's contracts on Dusk the apps call and read, by what they do, as contract IDs. */
export type DuskEvmContracts = Readonly<{
  /** Deposits to DuskEVM go to its L1 standard bridge. */
  bridge: ContractId;
  /** Withdrawals are proved and claimed at its Optimism Portal, which pays the DUSK out. */
  portal: ContractId;
  /** The L1 cross-domain messenger a withdrawal is relayed through. */
  messenger: ContractId | null;
  /** The dispute game factory, which lists the games a proof goes against. */
  disputeGameFactory: ContractId | null;
  /** The anchor state registry, which says whether a game is proper and respected. */
  anchorStateRegistry: ContractId | null;
}>;

const contractsCache = new WeakMap<object, DuskEvmContracts | null>();

/**
 * The network's DuskEVM contracts on Dusk, from its file; null on a network
 * without DuskEVM's bridge and Portal. Throws a TypeError for a network
 * there's no file for.
 */
export function duskEvmContracts(net: NetworkRef): DuskEvmContracts | null {
  const network = networkOf(net);

  if (contractsCache.has(network)) return contractsCache.get(network) ?? null;

  const contracts = network.duskEvm?.contracts ?? {};
  const id = (name: string): ContractId | null => (Object.hasOwn(contracts, name) ? (contracts[name]?.contractId ?? null) : null);
  const bridge = id("l1_standard_bridge");
  const portal = id("optimism_portal");
  const found: DuskEvmContracts | null =
    bridge && portal
      ? Object.freeze({
          anchorStateRegistry: id("anchor_state_registry"),
          bridge,
          disputeGameFactory: id("dispute_game_factory"),
          messenger: id("l1_cross_domain_messenger"),
          portal,
        })
      : null;

  contractsCache.set(network, found);

  return found;
}

const contractIdOf = (id: unknown): string | null => parseContractId(typeof id === "string" ? id.trim() : null);

/** Whether a contract, in hex with or without 0x, is the network's DuskEVM bridge or Portal. */
export function isBridgeContract(net: NetworkRef, contractId: unknown): boolean {
  const contracts = duskEvmContracts(net);
  const id = contractIdOf(contractId);

  return Boolean(contracts && id && (id === contracts.bridge || id === contracts.portal));
}

/**
 * The EVM address DuskEVM's contracts give a Dusk contract or account: the
 * last 20 bytes of the keccak-256 of the contract's ID, or of the account's
 * raw key, as the Portal keeps the proofs an account makes. With its
 * EIP-55 checksum. Throws a TypeError for anything else.
 */
export const evmAddressOf = (contractIdOrAccount: string): EvmAddress => primitiveEvmAddressOf(contractIdOrAccount);

// ---- Calls of the bridge and the Portal ----------------------------------

/** The bridge's functions on Dusk: the bridge's deposit, and the Portal's proof and claims. */
export const BRIDGE_FUNCTIONS: Readonly<{
  deposit: "depositETHToWithValue";
  prove: "proveWithdrawalTransaction";
  claim: "finalizeWithdrawalTransaction";
  claimWithProofOf: "finalizeWithdrawalTransactionExternalProof";
}> = Object.freeze({
  claim: "finalizeWithdrawalTransaction",
  claimWithProofOf: "finalizeWithdrawalTransactionExternalProof",
  deposit: "depositETHToWithValue",
  prove: "proveWithdrawalTransaction",
});

/** Whom a withdrawal pays on Dusk: an account, or a contract, which gets the payload after its ID. */
export type DuskRecipient = { kind: "account"; account: Account } | { kind: "contract"; contractId: ContractId };

/** A deposit to DuskEVM, as its call's arguments say. */
export type DepositCall = {
  kind: "deposit";
  /** The DUSK it bridges, in lux; the call must send it as its deposit (`bridgeEnvelopeOk`). */
  amountLux: bigint;
  /** The DuskEVM address it pays. */
  recipient: EvmAddress;
  /** The gas it leaves its call on DuskEVM. */
  minGasLimit: number;
  /** The extra data it passes along, in bytes; the bridge sends none. */
  extraDataBytes: number;
};

/**
 * A DuskEVM withdrawal of DUSK, as DuskEVM recorded it, on the bridge's
 * route: from DuskEVM's messenger to Dusk's, relaying DuskEVM's bridge to
 * Dusk's, its amount the same in the withdrawal, the relay and the bridge's
 * message.
 */
export type WithdrawalFacts = {
  /** What it pays, in DuskEVM's 18 decimals. */
  amountWei: bigint;
  /** Whom it pays on Dusk. */
  recipient: DuskRecipient;
  /** The DuskEVM address that withdrew. */
  from: EvmAddress;
  /** Its target on Dusk: the network's L1 messenger, as DuskEVM names it. */
  target: EvmAddress;
  /** The gas its own call asks for, which a claim adds to its limit. */
  gasLimit: bigint;
  /** Its nonce, with its version on top: the same in its proof and its claim. */
  nonce: bigint;
  /** Its hash, which the Portal keys its proofs and its claim by. */
  hash: `0x${string}`;
};

/** A proof of a withdrawal: the withdrawal, the dispute game it goes against, and its proof's nodes. */
export type ProveCall = WithdrawalFacts & { kind: "prove"; disputeGameIndex: bigint; proofNodes: number };

/** A claim of a withdrawal; one made with another's proof names that proof's submitter. */
export type ClaimCall = WithdrawalFacts & { kind: "claim"; proofSubmitter?: EvmAddress };

/** What a call of DuskEVM's bridge or Portal does. */
export type BridgeCall = DepositCall | ProveCall | ClaimCall;

/** Byte offset of the archived proof vector relative to the prove call root: the output root proof (128), the game's index (32), the withdrawal (144). */
export const PROOF_NODES_AT: number = 128 + 32 + 144;
/** Byte length of the prove call root. */
export const PROVE_ROOT: number = PROOF_NODES_AT + 8;

// What DuskEVM's bridge relays: L1CrossDomainMessenger.relayMessage, with
// L1StandardBridge.finalizeBridgeETH as its message.
const RELAY_MESSAGE = "d764ad0b";
const FINALIZE_BRIDGE_ETH = "1635f5fd";

const U256 = 1n << 256n;

function fail(): never {
  throw new Error("Not the bridge's call");
}

const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array;

function uintBe(bytes: Uint8Array, at: number, length: number): bigint {
  let out = 0n;

  for (let i = 0; i < length; i++) out = (out << 8n) | BigInt(bytes[at + i] ?? 0);

  return out;
}

const checksummed = (bytes20: Uint8Array): EvmAddress => checksumAddress(`0x${toHex(bytes20)}`);

type AbiType = "address" | "bytes" | "uint";

/**
 * A call's ABI arguments by type: "uint" (a word), "address" (a word whose
 * top 12 bytes are zero) and "bytes" (a word pointing at a length and the
 * bytes).
 */
function abiCall(data: Uint8Array, selector: string, types: readonly AbiType[]): (bigint | Uint8Array)[] {
  if (data.length < 4 + 32 * types.length || toHex(data.subarray(0, 4)) !== selector) fail();

  const body = data.subarray(4);

  return types.map((type, i) => {
    const word = body.subarray(32 * i, 32 * i + 32);

    if (type === "uint") return uintBe(word, 0, 32);

    if (type === "address") {
      if (word.subarray(0, 12).some((b) => b !== 0)) fail();

      return word.subarray(12);
    }

    const offset = uintBe(word, 0, 32);

    if (offset < BigInt(32 * types.length) || offset + 32n > BigInt(body.length)) fail();

    const at = Number(offset);
    const length = uintBe(body, at, 32);

    if (BigInt(at) + 32n + length > BigInt(body.length)) fail();

    return body.subarray(at + 32, at + 32 + Number(length));
  });
}

const wordBytes = (value: bigint | Uint8Array | undefined): Uint8Array => (isBytes(value) ? value : fail());
const wordUint = (value: bigint | Uint8Array | undefined): bigint => (typeof value === "bigint" ? value : fail());

function recipientOf(b: Uint8Array): DuskRecipient | null {
  if (b.length === 3 + 193 && b[0] === 2 && b[1] === 1 && b[2] === 0) {
    const account = rawKeyToAccount(b.subarray(3));

    return account ? { account, kind: "account" } : null;
  }

  if (b.length >= 34 && b[0] === 32 && b[1] === 1) {
    const contractId = toHex(b.subarray(2, 34));

    return /^0+$/.test(contractId) ? null : { contractId, kind: "contract" };
  }

  return null;
}

/**
 * Whom a withdrawal's `extraData`, as `bridgeETHTo` and `finalizeBridgeETH`
 * carry it, pays on Dusk: an account (tag 2, version 1, kind 0, its raw
 * key) or a contract (tag 32, version 1, its ID, then a payload for it).
 * Null for anything else, a key that isn't one or a zero ID included.
 */
export function duskRecipientOf(extraData: unknown): DuskRecipient | null {
  const bytes = bytesOf(extraData);

  return bytes ? recipientOf(bytes) : null;
}

/** As lower-case hex without 0x. */
type WithdrawalRoute = { l1Bridge: string; l1Messenger: string; l2Bridge: string; l2Messenger: string };

/**
 * The route a DUSK withdrawal takes, from the network's file: DuskEVM's
 * messenger sends it to Dusk's, relaying DuskEVM's bridge to Dusk's. The
 * DuskEVM side are OP-stack predeploys; the Dusk side are the EVM addresses
 * DuskEVM gives Dusk's contracts (L2CrossDomainMessenger.otherMessenger,
 * L2StandardBridge.otherBridge). Null without all four.
 */
function withdrawalRoute(network: Network): WithdrawalRoute | null {
  const evm = network.duskEvm;

  if (!evm) return null;

  const hex = (address: unknown): string => (typeof address === "string" ? address.toLowerCase().replace(/^0x/, "") : "");
  const ours = (name: string): string | null => (Object.hasOwn(evm.contracts, name) ? (evm.contracts[name]?.evmAddress ?? null) : null);
  const route: WithdrawalRoute = {
    l1Bridge: hex(ours("l1_standard_bridge")),
    l1Messenger: hex(ours("l1_cross_domain_messenger")),
    l2Bridge: hex(evm.predeploys.l2StandardBridge),
    l2Messenger: hex(evm.predeploys.l2CrossDomainMessenger),
  };

  return Object.values(route).every((address) => /^[0-9a-f]{40}$/.test(address)) ? route : null;
}

/** As DuskEVM recorded it; `sender` and `target` lower-case hex without 0x. */
type L2Withdrawal = { data: Uint8Array; gasLimit: bigint; nonce: bigint; sender: string; target: string; value: bigint };

/**
 * The withdrawal's hash, which the Portal keys its proofs and its claim by:
 * keccak-256 of the ABI encoding of (nonce, sender, target, value, gas
 * limit, data).
 */
function withdrawalHash({ data, gasLimit, nonce, sender, target, value }: L2Withdrawal): `0x${string}` {
  const out = new Uint8Array(32 * 7 + 32 * Math.ceil(data.length / 32));
  const word = (at: number, n: bigint): void => {
    let rest = n;

    for (let i = 31; i >= 0; i--) {
      out[at + i] = Number(rest & 0xffn);
      rest >>= 8n;
    }
  };

  word(0, nonce);
  out.set(fromHex(sender), 44);
  out.set(fromHex(target), 76);
  word(96, value);
  word(128, gasLimit);
  word(160, 192n);
  word(192, BigInt(data.length));
  out.set(data, 224);

  return `0x${toHex(keccak256(out))}`;
}

/**
 * A withdrawal on the bridge's route, from messenger to messenger relaying
 * bridge to bridge, whose amount is the same in the withdrawal, the relay
 * and the bridge's message, and whose recipient is a Dusk account or
 * contract, paid as Dusk's L1 bridge pays it out: at most a u64 of lux, and
 * a contract only whole lux, at the address DuskEVM gives it (`to`).
 * Anything else fails.
 */
function withdrawalFacts(withdrawal: L2Withdrawal, route: WithdrawalRoute | null): WithdrawalFacts {
  if (!route || withdrawal.sender !== route.l2Messenger || withdrawal.target !== route.l1Messenger) fail();

  const [, relaySender, relayTarget, relayValue, , message] = abiCall(withdrawal.data, RELAY_MESSAGE, ["uint", "address", "address", "uint", "uint", "bytes"]);

  if (toHex(wordBytes(relaySender)) !== route.l2Bridge || toHex(wordBytes(relayTarget)) !== route.l1Bridge) fail();

  const [from, to, amountWei, extraData] = abiCall(wordBytes(message), FINALIZE_BRIDGE_ETH, ["address", "address", "uint", "bytes"]);

  if (withdrawal.value !== wordUint(relayValue) || wordUint(relayValue) !== wordUint(amountWei)) fail();

  const recipient = recipientOf(wordBytes(extraData)) ?? fail();

  // Dusk's L1 bridge refuses a payout past a u64 of lux, an account's
  // (it keeps the dust past whole lux) and a contract's (it takes only whole
  // lux, sent to the address DuskEVM gives the contract).
  if (withdrawal.value / WEI_PER_LUX > U64_MAX) fail();

  if (
    recipient.kind === "contract" &&
    (withdrawal.value % WEI_PER_LUX !== 0n || toHex(wordBytes(to)) !== toHex(keccak256(fromHex(recipient.contractId)).subarray(12)))
  ) {
    fail();
  }

  return {
    amountWei: withdrawal.value,
    from: checksummed(wordBytes(from)),
    gasLimit: withdrawal.gasLimit,
    hash: withdrawalHash(withdrawal),
    nonce: withdrawal.nonce,
    recipient,
    target: checksumAddress(`0x${withdrawal.target}`),
  };
}

/** A withdrawal as the Portal's codec reads it, its parties as lower-case hex without 0x. */
const l2Withdrawal = ({ data, gasLimit, nonce, sender, target, value }: { data: Uint8Array; gasLimit: bigint; nonce: bigint; sender: string; target: string; value: bigint }): L2Withdrawal => ({
  data,
  gasLimit,
  nonce,
  sender: sender.slice(2).toLowerCase(),
  target: target.slice(2).toLowerCase(),
  value,
});

/** A deposit as history reads it (`depositArgsOf`). */
function decodeDeposit(args: Uint8Array): DepositCall {
  return { kind: "deposit", ...(depositArgsOf(args) ?? fail()) };
}

function decodeProve(args: Uint8Array, route: WithdrawalRoute | null): ProveCall {
  const { disputeGameIndex, withdrawal, withdrawalProof } = decodeProveWithdrawalTransaction(args);

  return { kind: "prove", ...withdrawalFacts(l2Withdrawal(withdrawal), route), disputeGameIndex, proofNodes: withdrawalProof.length };
}

/** A claim; one made with someone else's proof has its submitter last. */
function decodeClaim(args: Uint8Array, withProofOf: boolean, route: WithdrawalRoute | null): ClaimCall {
  if (!withProofOf) return { kind: "claim", ...withdrawalFacts(l2Withdrawal(decodeFinalizeWithdrawalTransaction(args)), route) };

  const { proofSubmitter, ...withdrawal } = decodeFinalizeWithdrawalTransactionExternalProof(args);

  return { kind: "claim", ...withdrawalFacts(l2Withdrawal(withdrawal), route), proofSubmitter };
}

/**
 * What a call to the network's DuskEVM bridge or Portal does, from its
 * arguments (bytes, or hex with or without 0x); null for any other call, on
 * a network without DuskEVM, and for arguments that don't decode exactly as
 * the bridge and the Portal's data driver write them: every pointer in
 * bounds, and a withdrawal on the bridge's route, paying a Dusk account or
 * contract as Dusk's L1 bridge pays it out (a contract only whole lux, at
 * the address DuskEVM gives it; no one past a u64 of lux). `fnName` is
 * taken as given, as Dusk dispatches it. Throws a TypeError for a network
 * there's no file for.
 */
export function decodeBridgeCall(net: NetworkRef, call: { contractId?: unknown; fnName?: unknown; args?: unknown }): BridgeCall | null {
  const network = networkOf(net);
  const contracts = duskEvmContracts(network);
  const id = contractIdOf(prop(call, "contractId"));
  const args = bytesOf(prop(call, "args"));
  // Dusk calls a function by its exact name: " depositETHToWithValue " is another.
  const fn = prop(call, "fnName");

  if (!contracts || !id || !args) return null;

  try {
    if (id === contracts.bridge) return fn === BRIDGE_FUNCTIONS.deposit ? decodeDeposit(args) : null;

    if (id === contracts.portal) {
      const route = withdrawalRoute(network);

      if (fn === BRIDGE_FUNCTIONS.prove) return decodeProve(args, route);
      if (fn === BRIDGE_FUNCTIONS.claim) return decodeClaim(args, false, route);
      if (fn === BRIDGE_FUNCTIONS.claimWithProofOf) return decodeClaim(args, true, route);
    }
  } catch {
    return null;
  }

  return null;
}

function u256(value: unknown): bigint {
  const n =
    typeof value === "bigint"
      ? value
      : typeof value === "number" && Number.isSafeInteger(value)
        ? BigInt(value)
        : typeof value === "string" && /^\s*(?:\d+|0x[0-9a-fA-F]+)\s*$/.test(value)
          ? BigInt(value.trim())
          : -1n;

  return n >= 0n && n < U256 ? n : fail();
}

const addressOf = (address: unknown): string => (typeof address === "string" && /^0x[0-9a-fA-F]{40}$/.test(address.trim()) ? address.trim().slice(2).toLowerCase() : fail());

/**
 * A withdrawal as DuskEVM's `MessagePassed` event gives it, read as the
 * bridge's, by the same rules: null for any other message, one Dusk's L1
 * bridge wouldn't pay out, or on a network without DuskEVM. Its numbers as
 * bigints, numbers or strings, its data as bytes or hex.
 */
export function decodeWithdrawal(
  net: NetworkRef,
  withdrawal: { nonce?: unknown; sender?: unknown; target?: unknown; value?: unknown; gasLimit?: unknown; data?: unknown }
): WithdrawalFacts | null {
  const route = withdrawalRoute(networkOf(net));

  try {
    return withdrawalFacts(
      {
        data: bytesOf(prop(withdrawal, "data")) ?? fail(),
        gasLimit: u256(prop(withdrawal, "gasLimit")),
        nonce: u256(prop(withdrawal, "nonce")),
        sender: addressOf(prop(withdrawal, "sender")),
        target: addressOf(prop(withdrawal, "target")),
        value: u256(prop(withdrawal, "value")),
      },
      route
    );
  } catch {
    return null;
  }
}

/**
 * Lux as the envelope gives them: none is 0, and anything but a whole
 * number reads as -1, which matches nothing.
 */
function envelopeLux(value: unknown): bigint {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return -1n;

  try {
    return BigInt(String(value ?? "").trim() || "0");
  } catch {
    return -1n;
  }
}

/**
 * Whether the transfer a bridge call rides on is the one the bridge's route
 * expects: no `amount`; a deposit sends its bridged amount as the
 * `deposit`, a proof or a claim none; and it pays no account but the
 * payer's own (no `to`, or one of `own`).
 */
export function bridgeEnvelopeOk(
  call: BridgeCall | null | undefined,
  { amount, deposit, own = [], to }: { amount?: unknown; deposit?: unknown; to?: unknown; own?: ReadonlyArray<string> | undefined } = {}
): boolean {
  if (!call || envelopeLux(amount) !== 0n) return false;

  const sent = envelopeLux(deposit);

  if (call.kind === "deposit" ? sent !== call.amountLux : sent !== 0n) return false;

  const recipient = String(to ?? "").trim();

  return !recipient || own.includes(recipient);
}

// ---- A deposit's arguments ------------------------------------------------

/** Default relay gas for a deposit to DuskEVM: the DuskEVM SDK's default, 200,000, as OP Stack bridges use. */
export const DEPOSIT_MIN_GAS_LIMIT: number = 200_000;
/** Default relay gas for a withdrawal to Dusk. */
export const WITHDRAWAL_MIN_GAS_LIMIT = 200_000;

/** A deposit's amount, its DuskEVM recipient, and what it passes along. */
export type DepositInput = {
  /** The DUSK to bridge, in lux: more than 0, at most a u64. */
  amountLux: bigint | number | string;
  /** The DuskEVM address to pay; a mixed-case one must carry its EIP-55 checksum. */
  to: string;
  /** The gas it leaves its call on DuskEVM; `DEPOSIT_MIN_GAS_LIMIT` by default. */
  minGasLimit?: bigint | number | undefined;
  /** None by default. */
  extraData?: Uint8Array | ArrayLike<number> | undefined;
};

/**
 * `depositETHToWithValue(u64, [u8; 20], u32, Vec<u8>)`'s arguments, rkyv as
 * the bridge's data driver writes them. Throws a RangeError for an amount
 * or a gas limit out of range, a TypeError for a recipient that isn't an
 * EVM address.
 */
export function encodeDepositArgs({ amountLux, extraData = new Uint8Array(0), minGasLimit = DEPOSIT_MIN_GAS_LIMIT, to }: DepositInput): Uint8Array {
  const amount = wholeOf(amountLux, "The amount");
  const gas = wholeOf(minGasLimit, "The minimum gas limit");
  const address = typeof to === "string" ? to.trim() : "";

  if (amount <= 0n || amount > U64_MAX) throw new RangeError("The amount is more than 0 and fits in a u64");

  if (gas < 0n || gas > U32_MAX) throw new RangeError("The minimum gas limit fits in a u32");

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new TypeError("The recipient isn't an EVM address");

  if (!isEvmAddress(address)) throw new TypeError("The recipient's checksum is wrong");

  const extra: unknown[] = Array.from(extraData ?? []);
  const bytes = new Uint8Array(extra.length);

  extra.forEach((byte, i) => {
    if (typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 255) throw new TypeError("The extra data is bytes");

    bytes[i] = byte;
  });

  return encodeDepositETHToWithValue({ amountLux: amount, extraData: bytes, minGasLimit: gas, to: address });
}

/**
 * A deposit to DuskEVM as a transaction carries it: the network's bridge,
 * the function, the arguments, and the amount sent along as its deposit.
 * Null on a network without DuskEVM.
 */
export function depositCall(
  net: NetworkRef,
  deposit: DepositInput
): { contractId: ContractId; deposit: bigint; fnArgs: Uint8Array; fnName: "depositETHToWithValue" } | null {
  const contracts = duskEvmContracts(net);

  if (!contracts) return null;

  const fnArgs = encodeDepositArgs(deposit);

  // A deposit sends the DUSK it bridges along as the call's deposit.
  return { contractId: contracts.bridge, deposit: BigInt(deposit.amountLux), fnArgs, fnName: BRIDGE_FUNCTIONS.deposit };
}
