/**
 * Hyperlane's routes between Dusk and an EVM chain: what their calls carry,
 * their gas, their refusals and the EVM side's ABI. Not an entry point.
 *
 * @module
 */

import { decodeClaimPendingFor } from "@dusk-network/contracts/codecs";
import type { HyperlaneToken } from "@dusk-network/networks";
import { U64_MAX, checksumAddress, fromHex, toHex, type EvmAddress, type MoonlightKey } from "@dusk-network/primitives";

/** A 0x hex value, as the EVM chain writes one. */
export type Hex = `0x${string}`;

/**
 * The `state_version` each kind of route reports: WarpNative 5,
 * WarpDrc20Collateral 7 (a WarpDrc20 reports 8). The contracts can't be
 * upgraded, so another means another deployment.
 */
export const WARP_NATIVE_STATE_VERSION = 5;
export const WARP_COLLATERAL_STATE_VERSION = 7;

/** The memory past which the Mailbox takes no new payer: 3 GiB, less what a new credit entry can allocate (13 pages of 65,536 bytes). */
export const MAILBOX_NEW_PAYER_MEMORY: bigint = 3n * 1024n ** 3n - 13n * 65_536n;

/** The most Dusk blocks one search for a delivery reads, in one query. */
export const DELIVERY_HEIGHTS = 41;

/**
 * Gas for the routes' calls on Dusk. A failed call is charged its whole
 * limit, so each has its own, with room over what it spends: a transfer
 * 2.13M to 2.22M, an approval 1.84M, a claim 1.87M to 1.91M, and a claim for
 * another account about 59M, its key decoded on chain.
 */
export const HYPERLANE_GAS: Readonly<{
  approve: Readonly<{ limit: bigint; typical: bigint }>;
  claim: Readonly<{ limit: bigint; typical: bigint }>;
  claimFor: Readonly<{ limit: bigint; typical: bigint }>;
  transfer: Readonly<{ limit: bigint; typical: bigint }>;
}> = Object.freeze({
  approve: Object.freeze({ limit: 3_000_000n, typical: 1_850_000n }),
  claim: Object.freeze({ limit: 3_000_000n, typical: 1_900_000n }),
  claimFor: Object.freeze({ limit: 80_000_000n, typical: 59_000_000n }),
  transfer: Object.freeze({ limit: 5_000_000n, typical: 2_200_000n }),
});

/** What a `transferRemote` on the EVM chain spends until it can be estimated. */
export const EVM_TRANSFER_GAS_FALLBACK = 300_000n;

/** The synthetic tokens' calls and the Mailbox's, on the EVM chain (HypERC20 12.3.0). */
export const HYPERLANE_EVM_ABI = [
  { inputs: [{ name: "account", type: "address" }], name: "balanceOf", outputs: [{ type: "uint256" }], stateMutability: "view", type: "function" },
  { inputs: [{ name: "messageId", type: "bytes32" }], name: "delivered", outputs: [{ type: "bool" }], stateMutability: "view", type: "function" },
  { inputs: [{ name: "destinationDomain", type: "uint32" }], name: "quoteGasPayment", outputs: [{ type: "uint256" }], stateMutability: "view", type: "function" },
  // What a transfer charges, in each token: the zero address for the chain's coin.
  {
    inputs: [
      { name: "destination", type: "uint32" },
      { name: "recipient", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    name: "quoteTransferRemote",
    outputs: [
      {
        components: [
          { name: "token", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        name: "quotes",
        type: "tuple[]",
      },
    ],
    stateMutability: "view",
    type: "function",
  },
  // The router the token sends to on a domain: Dusk's route, as 32 bytes.
  { inputs: [{ name: "domain", type: "uint32" }], name: "routers", outputs: [{ type: "bytes32" }], stateMutability: "view", type: "function" },
  {
    inputs: [
      { name: "destination", type: "uint32" },
      { name: "recipient", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    name: "transferRemote",
    outputs: [{ name: "messageId", type: "bytes32" }],
    stateMutability: "payable",
    type: "function",
  },
  { inputs: [{ indexed: true, name: "messageId", type: "bytes32" }], name: "DispatchId", type: "event" },
  { inputs: [{ indexed: true, name: "messageId", type: "bytes32" }], name: "ProcessId", type: "event" },
  {
    inputs: [
      { indexed: true, name: "origin", type: "uint32" },
      { indexed: true, name: "recipient", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    name: "ReceivedTransferRemote",
    type: "event",
  },
  {
    inputs: [
      { indexed: true, name: "destination", type: "uint32" },
      { indexed: true, name: "recipient", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    name: "SentTransferRemote",
    type: "event",
  },
] as const;

/** Why a request isn't built. */
export type HyperlaneErrorCode =
  | "not-carried"
  | "not-evm-recipient"
  | "not-an-account"
  | "route-not-as-booked"
  | "mailbox-full"
  | "fee-changed"
  | "paused"
  | "not-held"
  | "not-approved"
  | "not-enough"
  | "nothing-to-claim"
  | "over-gas-ceiling"
  | "native"
  | "token-fee"
  | "other-token-fee";

const REFUSALS: Readonly<Record<HyperlaneErrorCode, string>> = {
  "fee-changed": "The route's fee is no longer the one reviewed",
  "mailbox-full": "The Mailbox on Dusk takes no new transfers right now",
  native: "DUSK needs no approval",
  "not-an-account": "Not a Dusk account",
  "not-approved": "The route may take less of the token than the transfer",
  "not-carried": "The amount is above 0 and within a u64",
  "not-enough": "The account can't pay for it, with its fees",
  "not-evm-recipient": "Only a nonzero 20-byte EVM address can receive on the EVM side",
  "not-held": "The account holds less of the token than the transfer",
  "nothing-to-claim": "Nothing waits for the account on this route",
  "other-token-fee": "The EVM token would also charge another token",
  "over-gas-ceiling": "It needs more gas than the bound allows",
  paused: "The token is paused on Dusk",
  "route-not-as-booked": "The route on Dusk doesn't send where the deployment says",
  "token-fee": "The EVM token would also take a fee in the token",
};

/** A request refused before it's built: nothing the chain would refuse goes to a wallet. */
export class HyperlaneError extends Error {
  readonly code: HyperlaneErrorCode;
  /** The route's fee now, for "fee-changed"; the token fee, for "token-fee". */
  readonly fee: bigint | null;
  /** What it needs, for "not-enough". */
  readonly needed: bigint | null;
  /** What the account has: its DUSK for "not-enough", the token for "not-held", the allowance for "not-approved". */
  readonly held: bigint | null;

  constructor(code: HyperlaneErrorCode, { fee = null, held = null, needed = null }: { fee?: bigint | null; held?: bigint | null; needed?: bigint | null } = {}) {
    super(REFUSALS[code]);
    this.name = "HyperlaneError";
    this.code = code;
    this.fee = fee;
    this.held = held;
    this.needed = needed;
  }
}

/** Whether a route can carry `units`: above 0, and within a u64. */
export const carries = (units: unknown): units is bigint => typeof units === "bigint" && units > 0n && units <= U64_MAX;

/** Whether a token is DUSK itself, which the native route moves: no token contract on Dusk. */
export const isNative = (token: HyperlaneToken): boolean => token.token === null;

/** A recipient on the EVM chain: a nonzero 20-byte address, checksummed. Throws "not-evm-recipient" for anything else: no EVM route delivers to it. */
export function evmRecipient(address: unknown): EvmAddress {
  const text = typeof address === "string" ? address.trim().toLowerCase() : "";

  if (!/^0x[0-9a-f]{40}$/.test(text) || /^0x0{40}$/.test(text)) throw new HyperlaneError("not-evm-recipient");

  return checksumAddress(text);
}

/** A 20-byte address as Hyperlane carries one: 12 zero bytes, then the address, lower case. */
export const paddedAddress = (address: string): Hex => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;

const readLe = (bytes: Uint8Array, at: number, length: number): bigint => bytes.subarray(at, at + length).reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);

/** What a `transfer_remote` call's bytes carry. */
export type TransferRemoteArgs = {
  amount: bigint;
  destination: number;
  /** The recipient where its 32 bytes are an EVM address's, checksummed; null otherwise. */
  recipient: EvmAddress | null;
  recipient32: Hex;
};

/**
 * What a `transfer_remote` call's 48 bytes carry: the recipient's 32 bytes,
 * the destination domain as a little-endian u32, four bytes of padding, the
 * amount as a little-endian u64. Null for bytes, or hex, of another size.
 */
export function readTransferRemote(args: Uint8Array | string): TransferRemoteArgs | null {
  let data: Uint8Array;

  try {
    data = typeof args === "string" ? fromHex(args.replace(/^0x/i, "")) : args;
  } catch {
    return null;
  }

  if (data.length !== 48) return null;

  const tail = toHex(data.subarray(12, 32));
  const padded = data.subarray(0, 12).every((byte) => byte === 0);

  return {
    amount: readLe(data, 40, 8),
    destination: Number(readLe(data, 32, 4)),
    recipient: padded && /[^0]/.test(tail) ? checksumAddress(`0x${tail}`) : null,
    recipient32: `0x${toHex(data.subarray(0, 32))}`,
  };
}

/**
 * The Moonlight account a `claim_pending_for` call's 200 bytes carry, decoded
 * purely from the rkyv key layout without a data driver; null for anything else.
 */
export function readClaimPendingFor(args: Uint8Array | string): MoonlightKey | null {
  try {
    const data = typeof args === "string" ? fromHex(args.replace(/^0x/i, "")) : args;

    return decodeClaimPendingFor(data);
  } catch {
    return null;
  }
}
