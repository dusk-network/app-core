import { fromHex, type ContractId, type MoonlightKey } from "@dusk-network/primitives";
import { accountAt, contractAt, positiveAmount, prefix, rawKey, rootOf, tag, view, type Bytes, type Integer } from "./bytes.js";

const names = {
  pool: "706f6f6c00000004",
  relayer: "72656c6179657207",
  "staked-dusk": "7374616b65642d6475736b000b000000f4ffffff",
  substrate: "73756273747261746500000009000000f4ffffff",
  vault: "7661756c74000005",
} as const;

export const HUB_NAME_ARGS: Readonly<typeof names> = Object.freeze(names);

export function encodeHubContract(name: keyof typeof names): Bytes {
  return fromHex(HUB_NAME_ARGS[name]);
}

export function decodeHubContractId(bytes: Uint8Array): ContractId | null {
  return tag(view(bytes, 33).getUint8(0)) ? contractAt(bytes, 1) : null;
}

export function encodeSozuAccount(account: string): Bytes {
  return Uint8Array.of(1, ...rawKey(account));
}

export function decodeSozuAccount(bytes: Uint8Array): MoonlightKey {
  if (view(bytes, 194).getUint8(0) !== 1) throw new TypeError("Expected a Sozu account");
  return accountAt(bytes, 1);
}

export type ExchangeRate = { stake: bigint; supply: bigint };

export function decodeExchangeRate(bytes: Uint8Array): ExchangeRate {
  const data = view(bytes, 16);
  return { stake: data.getBigUint64(0, true), supply: data.getBigUint64(8, true) };
}

export function encodeSozuAmount(amount: Integer): Bytes {
  return positiveAmount(amount);
}

export function encodeFeeKind(kind: "deposit" | "reward"): Bytes {
  if (kind !== "deposit" && kind !== "reward") throw new TypeError("Unknown fee kind");
  return Uint8Array.of(kind === "deposit" ? 0 : 1);
}

export function decodeFeeRate(bytes: Uint8Array): { numerator: bigint; denominator: bigint } {
  const data = view(bytes, 16);
  return { numerator: data.getBigUint64(0, true), denominator: data.getBigUint64(8, true) };
}

export function encodeFeature(feature: "maintenance" | "synchronization"): Bytes {
  if (feature !== "maintenance" && feature !== "synchronization") throw new TypeError("Unknown feature");
  return Uint8Array.of(feature === "maintenance" ? 0 : 1);
}

type PoolEvent = ExchangeRate & { amount: bigint; account: MoonlightKey };

function poolFields(bytes: Uint8Array, root: number): Omit<PoolEvent, "amount"> {
  return {
    ...decodeExchangeRate(bytes.subarray(root + 16, root + 32)),
    account: decodeSozuAccount(bytes.subarray(root + 32, root + 226)),
  };
}

export function decodeSozuDepositEvent(bytes: Uint8Array): PoolEvent & { fee: bigint } {
  const data = view(bytes, 232);
  return { amount: data.getBigUint64(0, true), fee: data.getBigUint64(8, true), ...poolFields(bytes, 0) };
}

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

export type SozuPrincipal = { Account: MoonlightKey } | { Contract: ContractId };

function principal(bytes: Uint8Array, at: number): SozuPrincipal {
  return tag(bytes[at]) ? { Account: accountAt(bytes, at + 1) } : { Contract: contractAt(bytes, at + 1) };
}

export function decodeStDuskTransferEvent(bytes: Uint8Array): { value: bigint; from: SozuPrincipal; to: SozuPrincipal } {
  const value = view(bytes, 400).getBigUint64(0, true);
  return { value, from: principal(bytes, 8), to: principal(bytes, 202) };
}
