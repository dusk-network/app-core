/**
 * A deployment's Hyperlane routes, read and asked of on both sides: on Dusk
 * by the routes' and the Mailbox's own codecs, through the node; on the EVM
 * chain by their ABI, through the app's RPC. Not an entry point.
 *
 * @module
 */

import {
  decodeBool,
  decodeEnrolledRouter,
  decodeMailboxEventId,
  decodeStateVersion,
  decodeU64,
  decodeWrappedToken,
  duskRecipientHash,
  encodeAllowanceArgs,
  encodeApproveArgs,
  encodeClaimPendingFor,
  encodeEnrolledRouter,
  encodeHyperlaneAccount,
  encodeMailboxRouteId,
  encodeMessageId,
  encodeQuoteTransferRemote,
  encodeRecipientHash,
  encodeTransferRemote,
} from "@dusk-network/contracts/codecs";
import type { Hyperlane, HyperlaneToken } from "@dusk-network/networks";
import { U64_MAX, checksumAddress, fromHex, isMoonlightKey, toHex, type EvmAddress } from "@dusk-network/primitives";
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, numberToHex, toEventSelector } from "viem";

import { listOf, prop } from "../internal/util.ts";
import {
  DELIVERY_HEIGHTS,
  EVM_TRANSFER_GAS_FALLBACK,
  HYPERLANE_EVM_ABI,
  HYPERLANE_GAS,
  HyperlaneError,
  MAILBOX_NEW_PAYER_MEMORY,
  WARP_COLLATERAL_STATE_VERSION,
  WARP_NATIVE_STATE_VERSION,
  carries,
  evmRecipient,
  isNative,
  paddedAddress,
  type Hex,
} from "./core.ts";

/** What of the Dusk node the routes need: a `DuskNode` from `@dusk-network/dusk-node` has it all. */
export type HyperlaneNode = {
  /** A contract's read-only function: bytes in and out. */
  readContract(contractId: string, fnName: string, args?: Uint8Array): Promise<Uint8Array>;
  /** A GraphQL query's data. */
  query(text: string): Promise<unknown>;
  /** An account's public balance, in lux. */
  account(account: string): Promise<{ balance: bigint }>;
};

/** A JSON-RPC request to the EVM chain: the app's wallet while it's on that chain, or its RPC. */
export type EvmRpc = (method: string, params: readonly unknown[]) => Promise<unknown>;

/** Configuration for creating a {@link HyperlaneRoutes} client. */
export type HyperlaneOptions = {
  /** The deployment's routes: `compileDeployment(…).hyperlane`. */
  hyperlane: Hyperlane;
  node: HyperlaneNode;
  evm: EvmRpc;
};

/** What a route holds in escrow for an account, and whether the account is registered there. */
export type Escrow = { token: HyperlaneToken; registered: boolean; pending: bigint };

/** What a transfer to Dusk did on the EVM chain, from its receipt. */
export type EvmTransfer = {
  /** Its block's time, in milliseconds; null where the chain doesn't say. */
  at: number | null;
  blockNumber: bigint | null;
  failed: boolean;
  feeWei: bigint | null;
  from: EvmAddress | null;
  /** The EVM Mailbox's `DispatchId`, lower case; null where it has none. */
  messageId: Hex | null;
  /** The token's `SentTransferRemote`: what it sent, where, and to whom (a Dusk account's recipient hash, lower case). */
  sent: { amount: bigint; destination: number; recipient: Hex } | null;
  to: Hex | null;
};

/** A request for Dusk Wallet, built only once everything it needs was read and checked. */
export type DuskRequest = {
  contractId: string;
  fnName: "transfer_remote" | "approve" | "claim_pending" | "claim_pending_for";
  fnArgs: Uint8Array;
  /** What the call deposits, in lux. */
  deposit: bigint;
  gasLimit: bigint;
  gasPrice: bigint;
};

/** The gas a request is built with: the node's price, and the most the app lets a wallet be asked for. */
export type GasTerms = { gasPrice: bigint; gasLimitUpper?: bigint | null | undefined };

/** The EVM side of a transfer to Dusk for an account; each figure is null where its read failed. */
export type EvmState = {
  balance: bigint | null;
  deliveryFeeWei: bigint | null;
  gasCoinWei: bigint | null;
  gasPriceWei: bigint | null;
};

/** A transfer back to Dusk, simulated, for the EVM wallet to send. */
export type InboundRequest = { from: EvmAddress; to: EvmAddress; data: Hex; value: bigint };

/** Client for reading, quoting, and building Hyperlane warp transfers between Dusk and EVM chains. */
export type HyperlaneRoutes = Readonly<{
  hyperlane: Hyperlane;
  /** Whether the route is the one the deployment names, both ways, before anything is signed. Throws "route-not-as-booked". */
  checkRoute(token: HyperlaneToken): Promise<void>;
  /** The route's fee for a transfer, in lux; before there's one, of 1 to the token itself. */
  dispatchFee(token: HyperlaneToken, transfer?: { amount?: bigint | undefined; recipient?: string | undefined }): Promise<bigint>;
  /** Whether the Mailbox takes the route as a payer of `fee`. Throws "mailbox-full". */
  checkMailbox(token: HyperlaneToken, fee: bigint): Promise<void>;
  tokenBalance(token: HyperlaneToken, account: string): Promise<bigint>;
  allowance(token: HyperlaneToken, account: string): Promise<bigint>;
  paused(token: HyperlaneToken): Promise<boolean>;
  escrow(recipientHash: string, tokens?: readonly HyperlaneToken[]): Promise<Escrow[]>;
  deliveredOnDusk(messageId: string): Promise<boolean>;
  /** The message a Dusk transaction dispatched, from its block's events; null until the archive lists it. */
  dispatchedId(txHash: string, blockHeight: bigint | number): Promise<Hex | null>;
  /** The Dusk transaction that delivered a message, in blocks `from` to `to`, 41 at most; null where none of them has it. */
  processedOnDusk(messageId: string, blocks: { from: bigint | number; to: bigint | number }): Promise<{ hash: string; height: bigint } | null>;
  /** The EVM account's token balance, gas coin, gas price, and quoted delivery fee. */
  evmState(token: HyperlaneToken, owner: string): Promise<EvmState>;
  /** Estimated EVM gas for `transferRemote`, falling back to `EVM_TRANSFER_GAS_FALLBACK` when estimation fails. */
  transferGas(token: HyperlaneToken, transfer: { amount: bigint; owner: string; recipient: string; value: bigint }): Promise<bigint>;
  /** What a transfer back to Dusk charges, as the EVM token quotes it: its coin (`native`) and the token. */
  transferCharge(token: HyperlaneToken, transfer: { amount: bigint; recipient: string }): Promise<{ native: bigint; token: bigint }>;
  deliveredOnEvm(messageId: string): Promise<boolean>;
  evmTransfer(txHash: string, token: HyperlaneToken): Promise<EvmTransfer | null>;
  /** The native coin value carried by an EVM transaction, or null when not found. */
  evmValue(txHash: string): Promise<bigint | null>;
  processedOnEvm(messageId: string, fromBlock: bigint | number): Promise<{ at: number | null; hash: Hex } | null>;
  evmHead(): Promise<bigint>;
  transferRequest(request: GasTerms & { token: HyperlaneToken; amount: bigint; recipient: string; sender: string; reviewedFee?: bigint | null | undefined }): Promise<DuskRequest & { fee: bigint }>;
  approveRequest(request: GasTerms & { token: HyperlaneToken; amount: bigint; recipient: string; sender: string }): Promise<DuskRequest & { fee: bigint }>;
  claimRequest(request: GasTerms & { token: HyperlaneToken; account: string; signer: string }): Promise<DuskRequest & { pending: bigint }>;
  inboundRequest(request: { token: HyperlaneToken; amount: bigint; recipient: string; from: string; reviewedFee?: bigint | null | undefined }): Promise<InboundRequest>;
}>;

const DISPATCH_ID = toEventSelector("DispatchId(bytes32)");
const PROCESS_ID = toEventSelector("ProcessId(bytes32)");
const NONE = new Uint8Array();

const lower = (value: unknown): string => (typeof value === "string" ? value.toLowerCase() : "");
const bare = (value: unknown): string => lower(value).replace(/^0x/, "");
const isHexText = (value: unknown): value is Hex => typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
const lowerHex = (value: Hex): Hex => `0x${value.slice(2).toLowerCase()}`;
/** 32 bytes in hex, lower case: a message ID or a recipient hash. A TypeError for anything else. */
function word(value: unknown, what: string): Hex {
  if (typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)) return lowerHex(`0x${value.slice(2)}`);

  throw new TypeError(`${what} isn't 32 bytes in hex`);
}
/** A quantity the EVM chain gives, as a bigint; null for none. */
const quantity = (value: unknown): bigint | null => (typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value) ? BigInt(value) : null);

/** A deployment's Hyperlane routes, through the app's node and EVM RPC. */
export function createHyperlane({ evm, hyperlane, node }: HyperlaneOptions): HyperlaneRoutes {
  const { dusk } = hyperlane;
  const mailbox = dusk.mailbox;

  const read = (contractId: string, fnName: string, args: Uint8Array = NONE): Promise<Uint8Array> => node.readContract(contractId, fnName, args);
  const u64 = async (contractId: string, fnName: string, args?: Uint8Array): Promise<bigint> => decodeU64(await read(contractId, fnName, args));
  const bool = async (contractId: string, fnName: string, args?: Uint8Array): Promise<boolean> => decodeBool(await read(contractId, fnName, args));

  /** A token issued on Dusk's own contract: DUSK has none. */
  function tokenOf(token: HyperlaneToken): string {
    if (token.token === null) throw new TypeError("DUSK has no token contract on Dusk");

    return token.token;
  }

  /** An account's key, refused as "not-an-account" where it isn't one. */
  function accountOf(account: unknown): string {
    if (!isMoonlightKey(account)) throw new HyperlaneError("not-an-account");

    return account;
  }

  // ---- The EVM chain ---------------------------------------------------------

  async function ethCall(to: string, data: Hex): Promise<Hex> {
    const result = await evm("eth_call", [{ data, to }, "latest"]);

    if (!isHexText(result)) throw new Error("The EVM chain's answer isn't hex");

    return result;
  }

  const routerFor = async (token: HyperlaneToken): Promise<Hex> =>
    decodeFunctionResult({
      abi: HYPERLANE_EVM_ABI,
      data: await ethCall(token.evmToken, encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [dusk.domain], functionName: "routers" })),
      functionName: "routers",
    });

  /** When a block of the EVM chain was made, in milliseconds; null where it doesn't say. */
  async function blockTime(number: unknown): Promise<number | null> {
    const seconds = quantity(prop(await evm("eth_getBlockByNumber", [number, false]), "timestamp"));

    return seconds === null ? null : Number(seconds) * 1_000;
  }

  // ---- Dusk --------------------------------------------------------------------

  async function checkRoute(token: HyperlaneToken): Promise<void> {
    const native = isNative(token);
    const [router, version, wrapped, back] = await Promise.all([
      read(token.route, "enrolled_router", encodeEnrolledRouter(hyperlane.evm.domain)).then(decodeEnrolledRouter),
      read(token.route, "state_version").then(decodeStateVersion),
      native ? null : read(token.route, "wrapped_token").then(decodeWrappedToken),
      routerFor(token),
    ]);
    // It sends to the deployment's token on the EVM chain, that token sends back to it, and it's of its kind.
    const same = router === paddedAddress(token.evmToken) && lower(back) === `0x${token.route}`;
    const kind = native ? version === WARP_NATIVE_STATE_VERSION : version === WARP_COLLATERAL_STATE_VERSION && wrapped === token.token;

    if (!same || !kind) throw new HyperlaneError("route-not-as-booked");
  }

  const dispatchFee = (token: HyperlaneToken, { amount = 1n, recipient = token.evmToken }: { amount?: bigint | undefined; recipient?: string | undefined } = {}): Promise<bigint> =>
    u64(token.route, "quote_transfer_remote", encodeQuoteTransferRemote(evmRecipient(recipient).toLowerCase(), hyperlane.evm.domain, amount));

  /**
   * A route spends its dispatch credit to nothing each transfer, so it's a
   * new payer, which the Mailbox refuses within 13 pages of its 3 GiB.
   */
  async function checkMailbox(token: HyperlaneToken, fee: bigint): Promise<void> {
    if (fee <= 0n) return;
    if ((await u64(mailbox, "fee_credit", encodeMailboxRouteId(token.route))) > 0n) return;
    if ((await u64(mailbox, "memory_bytes")) > MAILBOX_NEW_PAYER_MEMORY) throw new HyperlaneError("mailbox-full");
  }

  const tokenBalance = (token: HyperlaneToken, account: string): Promise<bigint> => u64(tokenOf(token), "balance_of", encodeHyperlaneAccount(accountOf(account)));

  const allowance = (token: HyperlaneToken, account: string): Promise<bigint> => u64(tokenOf(token), "allowance", encodeAllowanceArgs(accountOf(account), token.route));

  const paused = (token: HyperlaneToken): Promise<boolean> => bool(tokenOf(token), "paused");

  const escrow = (recipientHash: string, tokens: readonly HyperlaneToken[] = hyperlane.tokens): Promise<Escrow[]> => {
    const args = encodeRecipientHash(recipientHash);

    return Promise.all(
      tokens.map(async (token) => {
        const [registered, pending] = await Promise.all([bool(token.route, "is_registered", args), u64(token.route, "pending_balance", args)]);

        return { pending, registered, token };
      })
    );
  };

  const deliveredOnDusk = (messageId: string): Promise<boolean> => bool(mailbox, "delivered", encodeMessageId(messageId));

  /** A block's events from the Mailbox of a topic that went through. */
  const mailboxEvents = (data: unknown, topic: string): unknown[] =>
    listOf(prop(data, "json")).filter((event) => bare(prop(event, "source")) === mailbox && prop(event, "topic") === topic && prop(event, "reverted") !== true);

  /** An event's message ID, as 64 lower-case digits; null for data that isn't one. */
  function messageIdOf(event: unknown): string | null {
    try {
      return toHex(decodeMailboxEventId(fromHex(bare(prop(event, "data")))).message_id);
    } catch {
      return null;
    }
  }

  async function dispatchedId(txHash: string, blockHeight: bigint | number): Promise<Hex | null> {
    const data = await node.query(`query { contractEvents(height: ${BigInt(blockHeight)}) { json } }`);
    const event = mailboxEvents(prop(data, "contractEvents"), "dispatch_id").find((each) => bare(prop(each, "origin")) === bare(txHash));
    const id = event === undefined ? null : messageIdOf(event);

    return id === null ? null : `0x${id}`;
  }

  async function processedOnDusk(messageId: string, { from, to }: { from: bigint | number; to: bigint | number }): Promise<{ hash: string; height: bigint } | null> {
    const heights: bigint[] = [];

    for (let height = BigInt(from); height <= BigInt(to) && heights.length < DELIVERY_HEIGHTS; height += 1n) heights.push(height);
    if (!heights.length) return null;

    const data = await node.query(`query { ${heights.map((height) => `h${height}: contractEvents(height: ${height}) { json }`).join(" ")} }`);

    for (const height of heights) {
      const event = mailboxEvents(prop(data, `h${height}`), "process_id").find((each) => messageIdOf(each) === bare(messageId));

      if (event !== undefined) return { hash: bare(prop(event, "origin")), height };
    }

    return null;
  }

  // ---- The EVM side's reads ------------------------------------------------------

  async function evmState(token: HyperlaneToken, owner: string): Promise<EvmState> {
    const account = evmRecipient(owner);
    const settle = <T>(promise: Promise<T>): Promise<T | null> => promise.catch(() => null);
    const [balance, gasCoinWei, gasPriceWei, deliveryFeeWei] = await Promise.all([
      settle(
        ethCall(token.evmToken, encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [account], functionName: "balanceOf" })).then((data) =>
          decodeFunctionResult({ abi: HYPERLANE_EVM_ABI, data, functionName: "balanceOf" })
        )
      ),
      settle(evm("eth_getBalance", [account, "latest"]).then((value) => quantity(value))),
      settle(evm("eth_gasPrice", []).then((value) => quantity(value))),
      settle(
        ethCall(token.evmToken, encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [hyperlane.dusk.domain], functionName: "quoteGasPayment" })).then((data) =>
          decodeFunctionResult({ abi: HYPERLANE_EVM_ABI, data, functionName: "quoteGasPayment" })
        )
      ),
    ]);

    return { balance, deliveryFeeWei, gasCoinWei, gasPriceWei };
  }

  async function transferGas(token: HyperlaneToken, { amount, owner, recipient, value }: { amount: bigint; owner: string; recipient: string; value: bigint }): Promise<bigint> {
    try {
      const from = evmRecipient(owner);
      const hash = word(recipient, "The recipient's hash");
      const data = encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [hyperlane.dusk.domain, hash, amount], functionName: "transferRemote" });
      const gas = quantity(await evm("eth_estimateGas", [{ data, from, to: token.evmToken, value: numberToHex(value) }]));

      return gas ?? EVM_TRANSFER_GAS_FALLBACK;
    } catch {
      return EVM_TRANSFER_GAS_FALLBACK;
    }
  }

  async function evmValue(txHash: string): Promise<bigint | null> {
    const tx = await evm("eth_getTransactionByHash", [txHash]);

    return quantity(prop(tx, "value"));
  }

  async function transferCharge(token: HyperlaneToken, { amount, recipient }: { amount: bigint; recipient: string }): Promise<{ native: bigint; token: bigint }> {
    const hash = word(recipient, "The recipient's hash");
    const quotes = decodeFunctionResult({
      abi: HYPERLANE_EVM_ABI,
      data: await ethCall(token.evmToken, encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [hyperlane.dusk.domain, hash, amount], functionName: "quoteTransferRemote" })),
      functionName: "quoteTransferRemote",
    });
    let native = 0n;
    let own = 0n;

    for (const quote of quotes) {
      if (BigInt(quote.token) === 0n) native += quote.amount;
      else if (lower(quote.token) === lower(token.evmToken)) own += quote.amount;
      else if (quote.amount > 0n) throw new HyperlaneError("other-token-fee");
    }

    if (own > amount) throw new HyperlaneError("token-fee", { fee: own - amount });

    return { native, token: own };
  }

  const deliveredOnEvm = async (messageId: string): Promise<boolean> =>
    decodeFunctionResult({
      abi: HYPERLANE_EVM_ABI,
      data: await ethCall(hyperlane.evm.mailbox, encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [word(messageId, "The message ID")], functionName: "delivered" })),
      functionName: "delivered",
    });

  async function evmTransfer(txHash: string, token: HyperlaneToken): Promise<EvmTransfer | null> {
    const receipt = await evm("eth_getTransactionReceipt", [txHash]);

    if (receipt === null || receipt === undefined) return null;

    const logs = listOf(prop(receipt, "logs"));
    const from = (log: unknown, address: string): boolean => lower(prop(log, "address")) === lower(address);
    const topicsOf = (log: unknown): Hex[] => listOf(prop(log, "topics")).filter(isHexText);
    const dispatched = logs.find((log) => from(log, hyperlane.evm.mailbox) && lower(topicsOf(log)[0]) === DISPATCH_ID);
    const messageId = dispatched === undefined ? undefined : topicsOf(dispatched)[1];
    let sent: EvmTransfer["sent"] = null;

    for (const log of logs) {
      const [signature, ...rest] = topicsOf(log);
      const data = prop(log, "data");

      if (!from(log, token.evmToken) || signature === undefined || !isHexText(data)) continue;

      try {
        const event = decodeEventLog({ abi: HYPERLANE_EVM_ABI, data, topics: [signature, ...rest] });

        if (event.eventName === "SentTransferRemote") sent = { amount: event.args.amount, destination: Number(event.args.destination), recipient: lowerHex(event.args.recipient) };
      } catch {
        // Not one of its events.
      }
    }

    const block = prop(receipt, "blockNumber");
    const gasUsed = quantity(prop(receipt, "gasUsed"));
    const price = quantity(prop(receipt, "effectiveGasPrice"));
    const sender = prop(receipt, "from");
    const to = prop(receipt, "to");

    return {
      at: block ? await blockTime(block) : null,
      blockNumber: quantity(block),
      failed: prop(receipt, "status") === "0x0",
      feeWei: gasUsed !== null && price !== null ? gasUsed * price : null,
      from: typeof sender === "string" && /^0x[0-9a-fA-F]{40}$/.test(sender) ? checksumAddress(sender.toLowerCase()) : null,
      messageId: messageId === undefined ? null : lowerHex(messageId),
      sent,
      to: isHexText(to) ? lowerHex(to) : null,
    };
  }

  async function processedOnEvm(messageId: string, fromBlock: bigint | number): Promise<{ at: number | null; hash: Hex } | null> {
    const logs = await evm("eth_getLogs", [
      { address: hyperlane.evm.mailbox, fromBlock: numberToHex(BigInt(fromBlock)), toBlock: "latest", topics: [PROCESS_ID, word(messageId, "The message ID")] },
    ]);
    const log = listOf(logs).find((each) => prop(each, "removed") !== true);
    const hash = prop(log, "transactionHash");

    if (log === undefined || !isHexText(hash)) return null;

    const block = prop(log, "blockNumber");

    return { at: block ? await blockTime(block) : null, hash: lowerHex(hash) };
  }

  async function evmHead(): Promise<bigint> {
    const head = quantity(await evm("eth_blockNumber", []));

    if (head === null) throw new Error("The EVM chain's latest block can't be read");

    return head;
  }

  // ---- Requests ----------------------------------------------------------------------

  /** A request's gas, refused where the limit is past the most a wallet may be asked for: never sent with less. */
  function gasOf(limit: bigint, { gasLimitUpper, gasPrice }: GasTerms): { gasLimit: bigint; gasPrice: bigint } {
    if (typeof gasPrice !== "bigint" || gasPrice <= 0n) throw new TypeError("The gas price is a positive bigint");
    if (gasLimitUpper !== null && gasLimitUpper !== undefined && limit > gasLimitUpper) throw new HyperlaneError("over-gas-ceiling");

    return { gasLimit: limit, gasPrice };
  }

  /**
   * Whether a transfer to `recipient` could go on `token`'s route now: a
   * nonzero 20-byte EVM recipient, the route as the deployment names it, and
   * the route's quote, read for the transfer itself.
   */
  async function transferCould(token: HyperlaneToken, amount: bigint, recipient: string): Promise<{ fee: bigint; to: EvmAddress }> {
    if (!carries(amount)) throw new HyperlaneError("not-carried");

    const to = evmRecipient(recipient);

    await checkRoute(token);

    return { fee: await dispatchFee(token, { amount, recipient: to }), to };
  }

  const balanceOf = async (account: string): Promise<bigint> => (await node.account(account)).balance;

  async function transferRequest({
    amount,
    recipient,
    reviewedFee = null,
    sender,
    token,
    ...terms
  }: GasTerms & { token: HyperlaneToken; amount: bigint; recipient: string; sender: string; reviewedFee?: bigint | null | undefined }): Promise<DuskRequest & { fee: bigint }> {
    accountOf(sender);

    const { fee, to } = await transferCould(token, amount, recipient);

    if (reviewedFee !== null && fee !== reviewedFee) throw new HyperlaneError("fee-changed", { fee });

    await checkMailbox(token, fee);

    const gas = gasOf(HYPERLANE_GAS.transfer.limit, terms);
    const native = isNative(token);
    // DUSK deposits the amount and the fee; a token issued on Dusk, the fee alone.
    const deposit = native ? amount + fee : fee;

    if (deposit > U64_MAX) throw new HyperlaneError("not-carried");

    const [balance, held, approved, isPaused] = await Promise.all([
      balanceOf(sender),
      native ? null : tokenBalance(token, sender),
      native ? null : allowance(token, sender),
      native ? false : paused(token),
    ]);

    if (isPaused) throw new HyperlaneError("paused");
    if (held !== null && held < amount) throw new HyperlaneError("not-held", { held });
    if (approved !== null && approved < amount) throw new HyperlaneError("not-approved", { held: approved });

    const needed = deposit + gas.gasLimit * gas.gasPrice;

    if (balance < needed) throw new HyperlaneError("not-enough", { held: balance, needed });

    return { contractId: token.route, deposit, fee, fnArgs: encodeTransferRemote(to.toLowerCase(), hyperlane.evm.domain, amount), fnName: "transfer_remote", ...gas };
  }

  /**
   * The approval of exactly `amount` of a token issued on Dusk for its
   * route, once the transfer after it could go and there's DUSK for both
   * steps and the route's fee: the approval isn't paid for a transfer that
   * couldn't follow.
   */
  async function approveRequest({
    amount,
    recipient,
    sender,
    token,
    ...terms
  }: GasTerms & { token: HyperlaneToken; amount: bigint; recipient: string; sender: string }): Promise<DuskRequest & { fee: bigint }> {
    accountOf(sender);

    if (isNative(token)) throw new HyperlaneError("native");

    const { fee } = await transferCould(token, amount, recipient);

    await checkMailbox(token, fee);

    // Both steps within the bound, before the first is paid for.
    const gas = gasOf(HYPERLANE_GAS.approve.limit, terms);

    gasOf(HYPERLANE_GAS.transfer.limit, terms);

    const [balance, held, isPaused] = await Promise.all([balanceOf(sender), tokenBalance(token, sender), paused(token)]);

    if (isPaused) throw new HyperlaneError("paused");
    if (held < amount) throw new HyperlaneError("not-held", { held });

    const needed = (gas.gasLimit + HYPERLANE_GAS.transfer.limit) * gas.gasPrice + fee;

    if (balance < needed) throw new HyperlaneError("not-enough", { held: balance, needed });

    return { contractId: tokenOf(token), deposit: 0n, fee, fnArgs: encodeApproveArgs(token.route, amount), fnName: "approve", ...gas };
  }

  /**
   * A claim of what a route holds in escrow for `account`: `claim_pending`,
   * signed by that account, or `claim_pending_for` its key, signed by
   * another, which pays only the network fee (the route decodes the key on
   * chain, so its limit is far larger).
   */
  async function claimRequest({ account, signer, token, ...terms }: GasTerms & { token: HyperlaneToken; account: string; signer: string }): Promise<DuskRequest & { pending: bigint }> {
    const own = accountOf(account) === accountOf(signer);
    const [[held], isPaused] = await Promise.all([escrow(duskRecipientHash(account), [token]), isNative(token) ? false : paused(token)]);

    if (!held || held.pending <= 0n) throw new HyperlaneError("nothing-to-claim");
    // A token's route pays it out with the token's own transfer.
    if (isPaused) throw new HyperlaneError("paused");

    const gas = gasOf((own ? HYPERLANE_GAS.claim : HYPERLANE_GAS.claimFor).limit, terms);
    const needed = gas.gasLimit * gas.gasPrice;
    const balance = await balanceOf(signer);

    if (balance < needed) throw new HyperlaneError("not-enough", { held: balance, needed });

    return {
      contractId: token.route,
      deposit: 0n,
      fnArgs: own ? new Uint8Array() : encodeClaimPendingFor(account),
      fnName: own ? "claim_pending" : "claim_pending_for",
      pending: held.pending,
      ...gas,
    };
  }

  /**
   * A transfer back to Dusk, `transferRemote` on the EVM token, its value
   * the token's whole charge for delivery, read now: both routers name each
   * other, Dusk's token isn't paused (the route couldn't pay it out), the
   * token takes no fee in itself or another token, and the call, simulated
   * from `from`, goes through.
   */
  async function inboundRequest({
    amount,
    from,
    recipient,
    reviewedFee = null,
    token,
  }: {
    token: HyperlaneToken;
    amount: bigint;
    recipient: string;
    from: string;
    reviewedFee?: bigint | null | undefined;
  }): Promise<InboundRequest> {
    if (!carries(amount)) throw new HyperlaneError("not-carried");

    const sender = evmRecipient(from);
    const hash = duskRecipientHash(accountOf(recipient));
    const [, isPaused, charge] = await Promise.all([checkRoute(token), isNative(token) ? false : paused(token), transferCharge(token, { amount, recipient: hash })]);

    if (isPaused) throw new HyperlaneError("paused");
    if (reviewedFee !== null && charge.native !== reviewedFee) throw new HyperlaneError("fee-changed", { fee: charge.native });

    const data = encodeFunctionData({ abi: HYPERLANE_EVM_ABI, args: [hyperlane.dusk.domain, hash, amount], functionName: "transferRemote" });
    const simulated = await evm("eth_call", [{ data, from: sender, to: token.evmToken, value: numberToHex(charge.native) }, "latest"]);

    if (!isHexText(simulated)) throw new Error("The EVM chain's answer isn't hex");

    decodeFunctionResult({ abi: HYPERLANE_EVM_ABI, data: simulated, functionName: "transferRemote" });

    return { data, from: sender, to: token.evmToken, value: charge.native };
  }

  return Object.freeze({
    allowance,
    approveRequest,
    checkMailbox,
    checkRoute,
    claimRequest,
    deliveredOnDusk,
    deliveredOnEvm,
    dispatchFee,
    dispatchedId,
    escrow,
    evmHead,
    evmState,
    evmTransfer,
    evmValue,
    hyperlane,
    inboundRequest,
    paused,
    processedOnDusk,
    processedOnEvm,
    tokenBalance,
    transferCharge,
    transferGas,
    transferRequest,
  });
}
