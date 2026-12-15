/**
 * Whole numbers and errors as nodes, archives and callers give them.
 *
 * @module
 */

/** Maximum unsigned 64-bit integer (`2^64 - 1`). */
export const U64_MAX: bigint = (1n << 64n) - 1n;
/** Maximum unsigned 32-bit integer (`2^32 - 1`). */
export const U32_MAX: bigint = (1n << 32n) - 1n;

/** DUSK has 9 decimals on Dusk and 18 on EVM chains. */
export const WEI_PER_LUX = 1_000_000_000n;

/** A u64 exactly as given, as a bigint, a safe integer or decimal text; null for anything else. */
export function luxOf(value: unknown): bigint | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;

  const whole = typeof value === "string" && /^\s*\d+\s*$/.test(value) ? BigInt(value) : value;

  return typeof whole === "bigint" && whole >= 0n && whole <= U64_MAX ? whole : null;
}

/** A field of an archive's answer as a u64, 0 where it isn't one, from any writing of it: for display, never for what's signed. */
export const u64 = (value: unknown): bigint => luxOf(typeof value === "bigint" ? value : String(value ?? "")) ?? 0n;

/** A whole number as a bigint. Throws a TypeError that says `what` is one for anything else. */
export function wholeOf(value: unknown, what: string): bigint {
  if (typeof value === "bigint") return value;
  if ((typeof value === "number" && Number.isSafeInteger(value)) || (typeof value === "string" && /^\s*\d+\s*$/.test(value))) return BigInt(value);

  throw new TypeError(`${what} is a whole number`);
}

/** A positive count or pool balance, with zero for missing or invalid values. */
export function positiveBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value > 0n ? value : 0n;
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? BigInt(value) : 0n;
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) {
    const n = BigInt(value);

    return n > 0n ? n : 0n;
  }

  return 0n;
}

/** A transaction's error as the archive gives it, as text; "" for none. */
export const errorText = (err: unknown): string => (err == null ? "" : typeof err === "string" ? err : JSON.stringify(err));

/** What a thrown value says, whatever was thrown. */
export function messageOf(error: unknown): string {
  let value = error;

  try {
    if (error !== null && typeof error === "object" && "message" in error) value = error.message;

    return String(value ?? "");
  } catch {
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return "";
    }
  }
}

/** A time in milliseconds, or null for what isn't one. */
export const msOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
