/** Convert provider RPC shapes to the shared primitives and back. */
import {
  decodeBase58,
  encodeBase58,
  formatDuskPlain,
  fromHex,
  luxOf,
  parseAmount,
  parseChainId,
  parseContractId,
  parseServiceUrl,
  parseTxHash,
  toHex,
  toWireHex,
  DUSK_ASSET,
  U64_MAX,
  wholeOf,
} from "@dusk-network/primitives";
import { invalidParams, plainRecord } from "./errors.ts";
import type {
  AccountId,
  ByteLike,
  ChainId,
  ContractId,
  DuskNetwork,
  DuskProfile,
  ExpectedContext,
  GasPriceStats,
  LuxString,
  PublicBalanceResult,
  TxHash,
} from "./types.ts";

/** Number of Lux decimal places in one DUSK. */
export const LUX_DECIMALS = 9;

/** Number of Lux units in one DUSK (`10^9`). */
export const LUX_SCALE: bigint = 10n ** BigInt(DUSK_ASSET.decimals);

const PUBLIC_KEY_BYTES = 96;
const MAX_ACCOUNT_CHARS = 132;
// Canonical .dusk spelling: root + up to 3 subname labels, 1..63 lowercase ASCII letters/digits/inner hyphens.
const DUSK_NAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,4}dusk$/;

/** Shared method policy for wallet and popup dispatch. Unknown RPCs pass through unchanged. */
export const RPC = {
  balance: "dusk_getPublicBalance",
  gas: "dusk_estimateGas",
  send: "dusk_sendTransaction",
  message: "dusk_signMessage",
  typedData: "dusk_signTypedData",
  auth: "dusk_signAuth",
  asset: "dusk_watchAsset",
  payment: "dusk_openPaymentLink",
} as const;

/** Trim `value`, or return `""` when it is not a string. */
export function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Strip a leading `0x`/`0X` prefix if present. */
function strip0x(hex: string): string {
  return String(hex ?? "").replace(/^0x/i, "");
}

/** Return true when `value` is an even-length hexadecimal string (without `0x`). */
export function isHexString(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0;
}

function arrayToUint8Array(values: readonly unknown[]): Uint8Array {
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const n = values[i];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255) {
      throw new RangeError("Byte array values must be integers between 0 and 255");
    }
    out[i] = n;
  }
  return out;
}

/** Decode a hex string (with or without `0x`) into bytes. */
export function hexToBytes(hex: string): Uint8Array {
  const s = strip0x(String(hex ?? "").trim());
  if (s === "") return new Uint8Array();
  if (!isHexString(s)) throw new Error("Invalid hex string");
  return fromHex(s);
}

const abByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get;
const sabByteLength =
  typeof SharedArrayBuffer === "function"
    ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")?.get
    : undefined;
const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get;

function isArrayBufferLike(value: unknown): value is ArrayBufferLike {
  for (const get of [abByteLength, sabByteLength]) {
    if (!get) continue;
    try {
      get.call(value);
      return true;
    } catch {
      // not this buffer brand
    }
  }
  return false;
}

function isRealUint8Array(value: unknown): value is Uint8Array {
  try {
    return typedArrayTag?.call(value) === "Uint8Array";
  } catch {
    return false;
  }
}

/** Encode bytes into a lowercase hex string without `0x`. */
export function bytesToHex(bytes: ArrayBuffer | Uint8Array | readonly number[]): string {
  if (bytes == null || typeof bytes === "string") {
    throw new TypeError("bytesToHex requires Uint8Array, ArrayBuffer, or number[]");
  }
  return toHex(toBytes(bytes));
}

/** Convert a hex string, `Uint8Array`, `ArrayBuffer`, or `number[]` into a `Uint8Array`. */
export function toBytes(value: unknown): Uint8Array {
  if (value == null) return new Uint8Array();
  if (value instanceof Uint8Array) return value;
  if (isRealUint8Array(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (isArrayBufferLike(value)) return new Uint8Array(value);
  if (Array.isArray(value)) return arrayToUint8Array(value);
  if (typeof value === "string") {
    const s = value.trim();
    if (s === "") return new Uint8Array();
    if (/^0x/i.test(s) || isHexString(s)) return hexToBytes(s);
  }
  throw new Error("Unsupported byte encoding (use hex string, Uint8Array, ArrayBuffer, or number[])");
}

/** Normalize a 32-byte contract ID to canonical `0x` + 64 lowercase hex characters. */
export function normalizeContractId(value: ByteLike): ContractId {
  const hex = typeof value === "string" ? value.trim() : toHex(toBytes(value));
  const id = parseContractId(hex);
  if (!id) throw new TypeError("Contract ID must be 32 bytes (64 hex characters with optional 0x prefix)");
  return toWireHex(id);
}

/** Validate and normalize a 32-byte transaction hash to lowercase 64-character hex. */
export function normalizeTxHash(hash: string): TxHash {
  const id = parseTxHash(trimmed(hash));
  if (!id) throw new TypeError("Transaction hash must be 64 hex characters (optional 0x prefix)");
  return id;
}

/** Normalize a CAIP-2 Dusk chain ID (e.g. `"dusk:1"`), returning `null` for invalid or non-Dusk IDs. */
export function normalizeChainId(value: unknown): ChainId | null {
  const id = trimmed(value).toLowerCase();
  return parseChainId(id)?.family === "dusk" ? id : null;
}

/** Validate and normalize a Dusk node base URL (`https://` or local loopback `http://`), or `null`. */
export const normalizeNodeUrl: typeof parseServiceUrl = parseServiceUrl;

/** Return canonical lowercase `.dusk` name, or `null` for anything else. */
export function normalizeDuskName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return DUSK_NAME_RE.test(name) ? name : null;
}

/** Convert a Base58 Moonlight account into its `0x`-prefixed 96-byte public key hex. */
export function accountToHex(account: AccountId): string {
  if (typeof account !== "string" || account.length > MAX_ACCOUNT_CHARS || account.trim() !== account)
    throw new Error("Invalid Base58 account");
  const bytes = decodeBase58(account);
  if (bytes?.length !== PUBLIC_KEY_BYTES) {
    throw new Error("A Moonlight account must encode 96 bytes");
  }
  return `0x${bytesToHex(bytes)}`;
}

/** Convert a 96-byte Moonlight public key hex string into its canonical Base58 account. */
export function hexToAccount(publicKey: string): AccountId {
  if (typeof publicKey !== "string") throw new Error("Invalid public-key hex");
  const bytes = hexToBytes(publicKey);
  if (bytes.length !== PUBLIC_KEY_BYTES) {
    throw new Error("A Moonlight public key must be 96 bytes");
  }
  return encodeBase58(bytes);
}

/** Parse a decimal DUSK amount string into an atomic Lux string (`1 DUSK = 1e9 Lux`). */
export function parseDuskToLux(duskStr: string): LuxString {
  const parsed = parseAmount(DUSK_ASSET, trimmed(duskStr));
  if (!parsed) throw new Error(`Expected a non-negative amount with at most ${LUX_DECIMALS} decimal places`);
  if (parsed.atoms > U64_MAX) throw new RangeError("Amount exceeds u64 maximum");
  return parsed.atoms.toString();
}

/** Format a non-negative atomic Lux amount into an exact plain decimal DUSK string. */
export function formatLuxToDusk(luxValue: LuxString | bigint | number): string {
  const lux = wholeOf(luxValue, "Lux amount");
  if (lux < 0n) throw new RangeError("Lux amount must be non-negative");
  return formatDuskPlain(lux);
}

/** Format an atomic Lux amount clamped to `maxDecimals` without rounding non-zero values down to `"0"`. */
export function formatLuxShort(luxValue: LuxString | bigint | number, maxDecimals = 6): string {
  const full = formatLuxToDusk(luxValue);
  if (!full.includes(".")) return full;
  const [whole = "0", frac = ""] = full.split(".");
  const clampedFrac = frac.slice(0, Math.max(0, maxDecimals)).replace(/0+$/, "");
  const clamped = clampedFrac ? `${whole}.${clampedFrac}` : whole;
  return BigInt(luxValue) !== 0n && clamped === "0" ? full : clamped;
}

/** Validate and parse an unsigned 64-bit integer string/bigint/safe-number into a canonical Lux string. */
export function normalizeU64String(raw: unknown, label = "value"): LuxString {
  const n = luxOf(raw);
  if (n === null) throw invalidParams(`${label} must be an unsigned 64-bit integer`);
  return n.toString();
}

/** Build a frozen balance from untrusted u64 fields. */
export function normalizeBalance(rawValue: unknown, rawNonce: unknown): PublicBalanceResult {
  const value = normalizeU64String(rawValue, "balance");
  return Object.freeze({
    value,
    ...(rawNonce !== undefined && rawNonce !== null ? { nonce: normalizeU64String(rawNonce, "nonce") } : {}),
  });
}

/** Build frozen gas-price statistics from untrusted u64 fields. */
export function normalizeGasPrice(raw: Record<string, unknown>): GasPriceStats {
  return Object.freeze({
    average: normalizeU64String(raw.average, "gasPrice.average"),
    max: normalizeU64String(raw.max, "gasPrice.max"),
    median: normalizeU64String(raw.median, "gasPrice.median"),
    min: normalizeU64String(raw.min, "gasPrice.min"),
  });
}

/** Normalize a wire profile object, validating canonical `.dusk` names and freezing the result. */
export function normalizeProfile(raw: unknown, index = 0): DuskProfile | null {
  const rec = plainRecord(raw);
  if (!rec) return null;
  const account = trimmed(rec.account);
  if (!account) return null;
  const shieldedAddress = trimmed(rec.shieldedAddress);
  const name = normalizeDuskName(rec.name);
  return Object.freeze({
    profileId: trimmed(rec.profileId) || `profile:${index}`,
    account,
    ...(shieldedAddress ? { shieldedAddress } : {}),
    ...(name ? { name } : {}),
  });
}

/** Normalize a wire profile list into frozen {@link DuskProfile} entries. */
export function normalizeProfiles(raw: unknown): readonly DuskProfile[] {
  const profiles: DuskProfile[] = [];
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const profile = normalizeProfile(raw[i], i);
      if (profile) profiles.push(profile);
    }
  }
  return Object.freeze(profiles);
}

/** Build a frozen {@link DuskNetwork} from untrusted chain/node fields, or `null` when chainId is absent. */
export function normalizeNetwork(
  input:
    | {
        chainId?: unknown;
        nodeUrl?: unknown;
        networkName?: unknown;
      }
    | null
    | undefined
): DuskNetwork | null {
  if (!input) return null;
  const chainId = normalizeChainId(input.chainId);
  if (!chainId) return null;
  const nodeUrl = normalizeNodeUrl(input.nodeUrl);
  const networkName = trimmed(input.networkName);
  return Object.freeze({
    chainId,
    ...(nodeUrl ? { nodeUrl } : {}),
    ...(networkName ? { networkName } : {}),
  });
}

/** Normalize and validate an optional {@link ExpectedContext}. */
export function normalizeExpectedContext(raw: unknown): ExpectedContext | undefined {
  if (raw === undefined) return undefined;
  const context = plainRecord(raw);
  if (!context) throw invalidParams("expected must be an object with optional chainId and account");
  const out: { chainId?: ChainId; account?: AccountId } = {};
  if (context.chainId !== undefined) {
    const cid = normalizeChainId(context.chainId);
    if (!cid) throw invalidParams("Invalid expected.chainId");
    out.chainId = cid;
  }
  if (context.account !== undefined) {
    const acct = trimmed(context.account);
    if (!acct) throw invalidParams("expected.account must be a non-empty string");
    out.account = acct;
  }
  return out.chainId || out.account ? Object.freeze(out) : undefined;
}

/** Normalize a transaction request into wire-ready JSON params (stripping `expected`). */
export function normalizeTransactionParams(value: unknown): Record<string, unknown> {
  const params = plainRecord(value);
  if (!params) {
    throw invalidParams("Transaction params must be an object");
  }
  if (params.kind !== "transfer" && params.kind !== "contract_call") {
    throw invalidParams('Transaction kind must be "transfer" or "contract_call"');
  }
  if (params.privacy !== "public" && params.privacy !== "shielded") {
    throw invalidParams('Transaction privacy must be "public" or "shielded"');
  }

  const out: Record<string, unknown> = { kind: params.kind, privacy: params.privacy };
  if (params.gas !== undefined) {
    const fields = plainRecord(params.gas);
    if (!fields) throw invalidParams("Invalid gas options");
    const gas: Record<string, string> = {};
    for (const key of ["limit", "price"] as const) {
      const value = fields[key];
      if (value !== undefined) gas[key] = normalizeU64String(value, `gas.${key}`);
    }
    if (Object.keys(gas).length) out.gas = gas;
  }

  if (params.kind === "transfer") {
    if (params.memo !== undefined) out.memo = String(params.memo);
    const to = trimmed(params.to);
    if (!to) throw invalidParams("Transfer requires a recipient address (`to`)");
    out.to = to;
    out.amount = normalizeU64String(params.amount, "amount");
    return out;
  }

  const rawMemo = params.memo;
  if (rawMemo !== undefined && rawMemo !== null && String(rawMemo) !== "") {
    throw invalidParams("memo is not allowed for contract_call");
  }

  out.contractId = validatedContractId(params.contractId);
  const fnName = trimmed(params.fnName);
  if (!fnName) throw invalidParams("contract_call requires a non-empty fnName");
  out.fnName = fnName;
  if (params.fnArgs !== undefined) out.fnArgs = wireBytes(params.fnArgs);
  for (const key of ["amount", "deposit"] as const) {
    if (params[key] !== undefined) out[key] = normalizeU64String(params[key], key);
  }
  if (params.display !== undefined) out.display = params.display;
  return out;
}

function validatedContractId(value: unknown): ContractId {
  try {
    return normalizeContractId(typeof value === "string" ? value : toBytes(value));
  } catch (err) {
    throw invalidParams(err instanceof Error ? err.message : "Invalid contractId", err);
  }
}

function wireBytes(value: unknown): string {
  try {
    return `0x${bytesToHex(toBytes(value))}`;
  } catch (err) {
    throw invalidParams(err instanceof Error ? err.message : "Invalid bytes", err);
  }
}

/** Canonical JSON encoding shared by typed wallet calls and the popup transport. */
export function normalizeWalletParams(method: string, params: unknown): unknown {
  if (method === RPC.send) return normalizeTransactionParams(params);
  const raw = plainRecord(params);
  if (method === RPC.message && raw && raw.message !== undefined && typeof raw.message !== "string") {
    return { ...raw, message: wireBytes(raw.message) };
  }
  if (method === RPC.asset) {
    const options = plainRecord(raw?.options);
    if (!raw || !options) throw invalidParams("dusk_watchAsset requires { type, options }");
    const contractId = validatedContractId(options.contractId);
    const next: Record<string, unknown> = { ...options, contractId };
    if (typeof next.tokenId === "bigint") next.tokenId = next.tokenId.toString();
    return { type: raw.type, options: next };
  }
  if (method === RPC.payment) {
    if (!raw) throw invalidParams("dusk_openPaymentLink requires { link }");
    return { link: raw.link };
  }
  return params;
}
