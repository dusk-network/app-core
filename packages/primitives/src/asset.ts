/**
 * Amounts that know what they're of: whole units of an asset, never a
 * fraction or a float, so DUSK's 9 decimals on Dusk and its 18 on an EVM
 * chain can't be added or compared by mistake.
 *
 * @module
 */

/** What an amount is of. Two assets with one `id` are the same asset. */
export type Asset<Id extends string = string> = Readonly<{
  id: Id;
  symbol: string;
  /** How many decimals its smallest unit is. */
  decimals: number;
}>;

/** DUSK as Dusk itself counts it, in lux. */
export const DUSK_ASSET: Asset<"dusk"> = Object.freeze({ decimals: 9, id: "dusk", symbol: "DUSK" });

/** An amount of an asset, in its smallest unit, never negative. */
export type Amount<A extends Asset = Asset> = Readonly<{ asset: A; atoms: bigint }>;

/** An amount of an asset. Throws a TypeError for units that aren't a bigint, a RangeError for negative ones. */
export function amountOf<A extends Asset>(asset: A, atoms: bigint): Amount<A> {
  if (typeof atoms !== "bigint") throw new TypeError("An amount is a bigint of its smallest unit");
  if (atoms < 0n) throw new RangeError("An amount isn't negative");

  return Object.freeze({ asset, atoms });
}

/** The types keep assets apart where each has its own ID type; this does where they don't. */
function sameAsset(a: Amount, b: Amount): void {
  if (a.asset.id !== b.asset.id || a.asset.decimals !== b.asset.decimals) {
    throw new TypeError(`${a.asset.symbol} (${a.asset.id}) and ${b.asset.symbol} (${b.asset.id}) are different assets`);
  }
}

/** Two amounts of one asset together. */
export function addAmounts<A extends Asset>(a: Amount<A>, b: Amount<NoInfer<A>>): Amount<A> {
  sameAsset(a, b);

  return amountOf(a.asset, a.atoms + b.atoms);
}

/** What's left of an amount without another. Throws a RangeError where there's less than that. */
export function subtractAmounts<A extends Asset>(a: Amount<A>, b: Amount<NoInfer<A>>): Amount<A> {
  sameAsset(a, b);

  return amountOf(a.asset, a.atoms - b.atoms);
}

/** Below 0 where `a` is less than `b`, above 0 where it's more, and 0 where they're equal. */
export function compareAmounts<A extends Asset>(a: Amount<A>, b: Amount<NoInfer<A>>): -1 | 0 | 1 {
  sameAsset(a, b);

  return a.atoms < b.atoms ? -1 : a.atoms > b.atoms ? 1 : 0;
}

/**
 * The same quantity as units of another asset, as a bridge gives DUSK's 9
 * decimals for 18. To fewer decimals it throws a RangeError where digits
 * would be lost, unless `round` says which way they go.
 */
export function rescaleAmount<To extends Asset>(amount: Amount, to: To, { round }: { round?: "down" | "up" } = {}): Amount<To> {
  const places = to.decimals - amount.asset.decimals;

  if (places >= 0) return amountOf(to, amount.atoms * 10n ** BigInt(places));

  const per = 10n ** BigInt(-places);
  const lost = amount.atoms % per;

  if (lost && !round) throw new RangeError(`${amount.atoms} of ${amount.asset.symbol}'s smallest unit isn't whole in ${to.decimals} decimals`);

  return amountOf(to, amount.atoms / per + (lost && round === "up" ? 1n : 0n));
}

/**
 * A plain decimal text, "10.5", as an amount of an asset: digits, with no
 * more decimals after a point than the asset has. Null for anything else,
 * a sign, an exponent, a group or a space among them.
 */
export function parseAmount<A extends Asset>(asset: A, plain: string): Amount<A> | null {
  if (typeof plain !== "string" || !Number.isSafeInteger(asset.decimals) || asset.decimals < 0) return null;

  const [, whole, fraction = ""] = /^(\d+)(?:\.(\d+))?$/.exec(plain) ?? [];

  if (whole === undefined || fraction.length > asset.decimals) return null;

  return amountOf(asset, BigInt(`${whole}${fraction.padEnd(asset.decimals, "0")}`));
}
