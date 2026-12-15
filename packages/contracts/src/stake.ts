import type { ContractId, MoonlightKey } from "@dusk-network/primitives";
import { accountAt, contractAt, contractBytes, prefix, rawKey, rootOf, tag, view, type Bytes } from "./bytes.js";

export function encodeStakeKey(account: string): Bytes {
  const bytes = new Uint8Array(200);
  bytes.set(rawKey(account));
  return bytes;
}

export function decodeStakeKey(bytes: Uint8Array): MoonlightKey {
  view(bytes, 200);
  for (let i = 193; i < 200; i++) {
    if (bytes[i] !== 0) throw new RangeError("Non-zero stake key padding");
  }
  return accountAt(bytes, 0);
}

export type StakeInfo = {
  amount: { value: bigint; locked: bigint; eligibility: bigint } | null;
  reward: bigint;
  faults: number;
  hard_faults: number;
};

export function decodeStakeInfo(bytes: Uint8Array): StakeInfo | null {
  const data = view(bytes, 56);
  if (!tag(bytes[0])) return null;
  return {
    amount: tag(bytes[8]) ? {
      value: data.getBigUint64(16, true), locked: data.getBigUint64(24, true), eligibility: data.getBigUint64(32, true),
    } : null,
    reward: data.getBigUint64(40, true),
    faults: data.getUint8(48),
    hard_faults: data.getUint8(49),
  };
}

export type StakeKeys = { account: MoonlightKey; owner: { Account: MoonlightKey } | { Contract: ContractId } };

export function decodeStakeKeys(bytes: Uint8Array): StakeKeys | null {
  if (!tag(view(bytes, 416).getUint8(0))) return null;
  const owner = tag(bytes[8]) ? { Contract: contractAt(bytes, 9) } : { Account: accountAt(bytes, 16) };
  return { account: accountAt(bytes, 216), owner };
}

export type NativeReward = { account: MoonlightKey; value: bigint; reason: 0 | 1 | 2 | 3 };

export function decodeNativeRewardEvent(bytes: Uint8Array): NativeReward[] {
  const at = rootOf(bytes, 8, 8);
  const length = prefix(bytes, at, at, 8, 216);
  const data = view(bytes);
  return Array.from({ length }, (_, i): NativeReward => {
    const start = i * 216;
    const reason = data.getUint8(start + 208);
    if (reason !== 0 && reason !== 1 && reason !== 2 && reason !== 3) throw new RangeError("Unknown reward reason");
    return { account: accountAt(bytes, start), value: data.getBigUint64(start + 200, true), reason };
  });
}

export { contractBytes as encodeContractBalanceArgs };
