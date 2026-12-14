/**
 * What a text that names someone or something on Dusk or an EVM chain is.
 *
 * @module
 */

import { decodeBase58, parseMoonlightKey, parsePhoenixAddress, parseSchnorrKey } from "./account.js";
import type { ContractId, EvmAddress, MoonlightKey, PhoenixAddress, SchnorrKey } from "./brands.js";
import { parseEvmAddress } from "./evm.js";
import { parseContractId } from "./hex.js";

/**
 * Who an identifier names, checked. An account, a Schnorr key and a contract
 * are what Dusk's contract standards call a principal, who can own and
 * authorise. A shielded address only receives: its holder authorises with a
 * Schnorr key.
 */
export type Principal =
  | Readonly<{ kind: "account"; value: MoonlightKey }>
  | Readonly<{ kind: "address"; value: PhoenixAddress }>
  | Readonly<{ kind: "schnorr"; value: SchnorrKey }>
  | Readonly<{ kind: "contract"; value: ContractId }>
  | Readonly<{ kind: "evm"; value: EvmAddress }>;

export type IdentifierKind = Principal["kind"];

/** The most characters an identifier has: 96 bytes in base58. Longer text isn't decoded. */
const LONGEST = 132;

/** What base58 of each length is. */
const BY_BYTES: ReadonlyMap<number, IdentifierKind> = new Map([
  [96, "account"],
  [64, "address"],
  [32, "schnorr"],
]);

/**
 * What an identifier looks to be, by its alphabet and length alone, or null:
 * quick, for a hint beside a field or to pick an icon. It doesn't say the
 * identifier is valid, so a payment's recipient goes through
 * `parsePrincipal`. Nothing around it is trimmed. 64 hex digits are read as a
 * contract ID, which a transaction's hash can't be told from.
 */
export function classifyIdentifier(text: unknown): IdentifierKind | null {
  if (typeof text !== "string" || text.length > LONGEST || text !== text.trim()) return null;
  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(text)) return "contract";
  if (/^0x[0-9a-fA-F]{40}$/.test(text)) return "evm";

  return BY_BYTES.get(decodeBase58(text)?.length ?? 0) ?? null;
}

/**
 * Who an identifier names, or null: a base58 key is checked to be a point of
 * its prime-order subgroup, as Dusk checks it, and an EVM address's mixed
 * case to be its EIP-55 checksum. It costs curve arithmetic, a few
 * milliseconds for a key not seen before.
 */
export function parsePrincipal(text: unknown): Principal | null {
  const kind = classifyIdentifier(text);

  if (!kind) return null;

  switch (kind) {
    case "account": {
      const value = parseMoonlightKey(text);

      return value && { kind, value };
    }
    case "address": {
      const value = parsePhoenixAddress(text);

      return value && { kind, value };
    }
    case "schnorr": {
      const value = parseSchnorrKey(text);

      return value && { kind, value };
    }
    case "contract": {
      const value = parseContractId(text);

      return value && { kind, value };
    }
    case "evm": {
      const value = parseEvmAddress(text);

      return value && { kind, value };
    }
  }
}
