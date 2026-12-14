export const U64_MAX = (1n << 64n) - 1n;
export const U32_MAX = (1n << 32n) - 1n;
export const WEI_PER_LUX = 1_000_000_000n;

/** Amounts from callers must be exact. @param {unknown} value */
export function luxOf(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) value = BigInt(value);
  return typeof value === "bigint" && value >= 0n && value <= U64_MAX ? value : null;
}

/** Archive fields historically accept decimal coercion and default to zero.
 * @param {unknown} value
 */
export const u64 = (value) => luxOf(typeof value === "bigint" ? value : String(value ?? "")) ?? 0n;

/** @param {unknown} value @param {string} what */
export function wholeOf(value, what) {
  if (typeof value === "bigint") return value;
  if ((typeof value === "number" && Number.isSafeInteger(value)) || (typeof value === "string" && /^\s*\d+\s*$/.test(value))) {
    return BigInt(value);
  }
  throw new TypeError(`${what} is a whole number`);
}

/** A positive count or pool balance, with zero for missing or invalid values.
 * @param {unknown} value
 */
export function positiveBigInt(value) {
  try {
    const n = BigInt(/** @type {bigint | string | number} */ (value ?? 0));
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

/** @param {unknown} err A transaction error from the archive. */
export const errorText = (err) => (err == null ? "" : typeof err === "string" ? err : JSON.stringify(err));

/** @param {unknown} error */
export const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error ?? "");

/** @param {unknown} value */
export const msOf = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
