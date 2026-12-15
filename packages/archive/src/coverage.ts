/**
 * Coverage: disjoint [lo, hi] ranges of heights whose entries are all kept,
 * highest first.
 *
 * @module
 */

/** `covered` with `[lo, hi]` added, touching and overlapping ranges joined, highest first. */
export function addCoverage(covered: readonly (readonly number[])[], lo: number, hi: number): number[][] {
  if (!(hi >= lo)) return covered.map((range) => [...range]);

  const ranges = [...covered.map((range) => [...range]), [lo, hi]].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
  const out: number[][] = [];

  for (const [a = 0, b = 0] of ranges) {
    const last = out.at(-1);

    if (last && a <= (last[1] ?? 0) + 1) last[1] = Math.max(last[1] ?? 0, b);
    else out.push([a, b]);
  }

  return out.reverse();
}

/** The highest range of `[0, target]` that `covered` misses, or null. */
export function topGap(covered: readonly (readonly number[])[], target: number): [number, number] | null {
  let hi = target;

  for (const [a = 0, b = 0] of covered) {
    if (b < hi) return [b + 1, hi];

    hi = Math.min(hi, a - 1);

    if (hi < 0) return null;
  }

  return hi >= 0 ? [0, hi] : null;
}

/**
 * The lowest height a history shows entries down to: the bottom of the
 * range that reaches `target`, or of the highest range while the top is
 * still being filled; null before anything is covered. Below it, newer
 * entries may be missing.
 */
export function shownDownTo(covered: readonly (readonly number[])[], target: number): number | null {
  const top = covered.find(([a = 0, b = 0]) => a <= target && b >= target) ?? covered[0];

  return top ? (top[0] ?? null) : null;
}
