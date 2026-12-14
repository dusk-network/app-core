/**
 * What a wallet's lookup said of a .dusk name: the one rule names and payment
 * links read it by.
 *
 * @module
 */

/** A lookup's answers, by name: a `Map`, or an object. */
export type Owners = { has(name: string): boolean; get(name: string): unknown } | Readonly<Record<string, unknown>>;

const isLookup = (owners: object): owners is { has(name: string): boolean; get(name: string): unknown } =>
  "has" in owners && typeof owners.has === "function" && "get" in owners && typeof owners.get === "function";

/**
 * What `owners` says a .dusk name is registered to: the accounts and
 * addresses it resolves to; null where it isn't registered; undefined where
 * it says nothing, as for one that wasn't looked up, or whose lookup failed.
 */
export function ownerOf(owners: Owners | null | undefined, dusk: string): Set<string> | null | undefined {
  if (!dusk || !owners || typeof owners !== "object") return undefined;

  let owner: unknown;

  if (isLookup(owners)) {
    if (!owners.has(dusk)) return undefined;

    owner = owners.get(dusk);
  } else {
    if (!Object.hasOwn(owners, dusk)) return undefined;

    owner = owners[dusk];
  }

  if (owner === null) return null;

  const ids =
    typeof owner === "string"
      ? [owner]
      : owner && typeof owner === "object"
        ? ["account" in owner ? owner.account : null, "address" in owner ? owner.address : null]
        : [];
  const found = new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean));

  return found.size ? found : undefined;
}
