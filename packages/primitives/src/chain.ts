/**
 * Chains by their CAIP-2 IDs, "dusk:2" and "eip155:1": the one reading and
 * writing of them, so no two packages disagree on which chain a text names.
 *
 * @module
 */

/**
 * A Dusk network, by the u8 its node gives in `/on/node/info`, or an EVM
 * chain, by its EIP-155 ID, which can be past what a number holds.
 */
export type Chain = Readonly<{ family: "dusk"; id: number }> | Readonly<{ family: "evm"; id: bigint }>;

/** Rusk's `chain_id` is a u8. */
const DUSK_ID_MAX = 255n;

/** A whole number written one way only: no sign, space or leading zero. CAIP-2 bounds a reference to 32 characters. */
const REFERENCE = /^(?:0|[1-9]\d{0,31})$/;

const duskId = (id: bigint): number | null => (id >= 0n && id <= DUSK_ID_MAX ? Number(id) : null);

/**
 * The chain a CAIP-2 ID names, or null. Strict: "dusk:02", " dusk:2" and
 * "DUSK:2" aren't IDs of testnet, as a wallet that compared them as text
 * would take them for other chains. EIP-155 has no chain 0.
 */
export function parseChainId(value: unknown): Chain | null {
  if (typeof value !== "string") return null;

  const at = value.indexOf(":");
  const family = value.slice(0, at);
  const reference = value.slice(at + 1);

  if (at < 0 || !REFERENCE.test(reference)) return null;

  const number = BigInt(reference);

  if (family === "dusk") {
    const id = duskId(number);

    return id === null ? null : { family, id };
  }

  return family === "eip155" && number > 0n ? { family: "evm", id: number } : null;
}

/** A chain's CAIP-2 ID, which `parseChainId` reads back. Throws a RangeError for an ID no such chain has. */
export function formatChainId(chain: Chain): string {
  const id = `${chain.family === "dusk" ? "dusk" : "eip155"}:${chain.id}`;

  if (!parseChainId(id)) throw new RangeError(`Not a chain: ${id}`);

  return id;
}

/**
 * The Dusk network a chain ID names, however it's given: 2, 2n, "2" or
 * "dusk:2"; null for anything else. Text is read as strictly as
 * `parseChainId` reads it.
 */
export function duskChainId(value: unknown): number | null {
  if (typeof value === "bigint") return duskId(value);
  if (typeof value === "number") return Number.isInteger(value) ? duskId(BigInt(value)) : null;
  if (typeof value !== "string") return null;

  const chain = parseChainId(REFERENCE.test(value) ? `dusk:${value}` : value);

  return chain?.family === "dusk" ? chain.id : null;
}
