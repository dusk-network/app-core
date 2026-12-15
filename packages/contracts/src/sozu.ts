import { fromHex, type ContractId, type MoonlightKey } from "@dusk-network/primitives";
import { accountAt, contractAt, positiveAmount, prefix, rawKey, rootOf, tag, view, type Bytes, type Integer } from "./bytes.ts";

const names = {
  pool: "706f6f6c00000004",
  relayer: "72656c6179657207",
  "staked-dusk": "7374616b65642d6475736b000b000000f4ffffff",
  substrate: "73756273747261746500000009000000f4ffffff",
  vault: "7661756c74000005",
} as const;

/** Pre-encoded rkyv argument hex strings for Sozu hub contract lookups. */
export const HUB_NAME_ARGS: Readonly<typeof names> = Object.freeze(names);

/** Encode a Sozu hub lookup argument for the named protocol contract. */
export function encodeHubContract(name: keyof typeof names): Bytes {
  return fromHex(HUB_NAME_ARGS[name]);
}

/** Decode an optional 32-byte contract ID returned by a Sozu hub lookup (`None` -> `null`). */
export function decodeHubContractId(bytes: Uint8Array): ContractId | null {
  return tag(view(bytes, 33).getUint8(0)) ? contractAt(bytes, 1) : null;
}

/** Encode a Moonlight account as a 194-byte Sozu `Account` principal (`0x01 || rawKey`). */
export function encodeSozuAccount(account: string): Bytes {
  return Uint8Array.of(1, ...rawKey(account));
}

/** Decode a 194-byte Sozu `Account` principal into a Moonlight account key. */
export function decodeSozuAccount(bytes: Uint8Array): MoonlightKey {
  if (view(bytes, 194).getUint8(0) !== 1) throw new TypeError("Expected a Sozu account");
  return accountAt(bytes, 1);
}

/** Pool stake and stDUSK supply totals defining the Sozu exchange rate, in lux. */
export type ExchangeRate = { stake: bigint; supply: bigint };

/** Decode a 16-byte Sozu pool exchange rate (`stake`, `supply`). */
export function decodeExchangeRate(bytes: Uint8Array): ExchangeRate {
  const data = view(bytes, 16);
  return { stake: data.getBigUint64(0, true), supply: data.getBigUint64(8, true) };
}

/** Encode a strictly positive Sozu stake/unstake amount in lux. */
export function encodeSozuAmount(amount: Integer): Bytes {
  return positiveAmount(amount);
}

/** Encode a Sozu fee-kind discriminant (`"deposit"` or `"reward"`). */
export function encodeFeeKind(kind: "deposit" | "reward"): Bytes {
  if (kind !== "deposit" && kind !== "reward") throw new TypeError("Unknown fee kind");
  return Uint8Array.of(kind === "deposit" ? 0 : 1);
}

/** Decode a 16-byte rational Sozu fee rate (`numerator / denominator`). */
export function decodeFeeRate(bytes: Uint8Array): { numerator: bigint; denominator: bigint } {
  const data = view(bytes, 16);
  return { numerator: data.getBigUint64(0, true), denominator: data.getBigUint64(8, true) };
}

/** Encode a Sozu feature-flag discriminant (`"maintenance"` or `"synchronization"`). */
export function encodeFeature(feature: "maintenance" | "synchronization"): Bytes {
  if (feature !== "maintenance" && feature !== "synchronization") throw new TypeError("Unknown feature");
  return Uint8Array.of(feature === "maintenance" ? 0 : 1);
}

/** Common fields shared by Sozu deposit and unstake pool events. */
export type PoolEvent = ExchangeRate & { amount: bigint; account: MoonlightKey };

function poolFields(bytes: Uint8Array, root: number): Omit<PoolEvent, "amount"> {
  return {
    ...decodeExchangeRate(bytes.subarray(root + 16, root + 32)),
    account: decodeSozuAccount(bytes.subarray(root + 32, root + 226)),
  };
}

/** Decode a 232-byte Sozu pool deposit event. */
export function decodeSozuDepositEvent(bytes: Uint8Array): PoolEvent & { fee: bigint } {
  const data = view(bytes, 232);
  return { amount: data.getBigUint64(0, true), fee: data.getBigUint64(8, true), ...poolFields(bytes, 0) };
}

/** Decode a Sozu pool unstake event including affected provisioner keys. */
export function decodeSozuUnstakeEvent(bytes: Uint8Array): PoolEvent & { provisioners: MoonlightKey[] } {
  const root = rootOf(bytes, 232, 8);
  const length = prefix(bytes, root, root, 8, 193);
  const fields = poolFields(bytes, root);
  const provisioners = Array.from({ length }, (_, i) => accountAt(bytes, i * 193));
  return { amount: view(bytes).getBigUint64(root + 8, true), provisioners, ...fields };
}

/** Growth only needs the two totals in the tail. The map and vector are opaque here. */
export function decodeSozuRewardEvent(bytes: Uint8Array): ExchangeRate {
  const at = rootOf(bytes, 24, 8);
  return decodeExchangeRate(bytes.subarray(at, at + 16));
}

/** Principal tagged as either a Moonlight account or a Dusk contract ID. */
export type SozuPrincipal = { Account: MoonlightKey } | { Contract: ContractId };

function principal(bytes: Uint8Array, at: number): SozuPrincipal {
  return tag(bytes[at]) ? { Account: accountAt(bytes, at + 1) } : { Contract: contractAt(bytes, at + 1) };
}

/** Decode a 400-byte stDUSK transfer event. */
export function decodeStDuskTransferEvent(bytes: Uint8Array): { value: bigint; from: SozuPrincipal; to: SozuPrincipal } {
  const value = view(bytes, 400).getBigUint64(0, true);
  return { value, from: principal(bytes, 8), to: principal(bytes, 202) };
}
