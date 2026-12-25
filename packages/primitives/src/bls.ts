/**
 * The BLS12-381 G2 points Dusk's public keys are: read from an account's 96
 * bytes, written back, and in the 193-byte raw form `G2Affine::to_raw_bytes`
 * gives, not rkyv's 200-byte `BlsPublicKey`, each checked to be a key: on the
 * curve, in its prime-order subgroup, and not the identity, as Dusk's
 * `G2Affine::from_compressed` checks one. Keys are public, so plain BigInt
 * arithmetic does.
 *
 * @module
 */

/** An element c0 + c1·u of the field the curve is over, where u² = −1. */
type Fp2 = readonly [c0: bigint, c1: bigint];

/** An affine point of G2. */
export type Point = { readonly x: Fp2; readonly y: Fp2 };

/** (x / z², y / z³); z = 0 is the identity. */
type Jacobian = Point & { readonly z: Fp2 };

/** The base field's modulus. */
const P = BigInt(
  "0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab"
);

/** The Montgomery radix, 2^384 mod P, in which a raw key keeps its coordinates. */
const R = (1n << 384n) % P;

/** R's inverse mod P. */
const R_INVERSE = BigInt(
  "0x14fec701e8fb0ce9ed5e64273c4f538b1797ab1458a88de9343ea97914956dc87fe11274d898fafbf4d38259380b4820"
);

const HALF = (P - 1n) / 2n;

/** |x|, for BLS12-381's parameter x = −0xd201000000010000. */
const X = 0xd201000000010000n;

const FP_BYTES = 48;

/** A compressed key's bytes: x as c1 then c0, big-endian, with three flags on top. */
export const COMPRESSED_BYTES: number = 2 * FP_BYTES;

/** A raw key's bytes: x.c0, x.c1, y.c0, y.c1, little-endian in Montgomery form, then the identity flag. */
export const RAW_KEY_BYTES: number = 4 * FP_BYTES + 1;

const mod = (a: bigint): bigint => {
  const r = a % P;

  return r < 0n ? r + P : r;
};

const add = ([a0, a1]: Fp2, [b0, b1]: Fp2): Fp2 => [mod(a0 + b0), mod(a1 + b1)];

const sub = ([a0, a1]: Fp2, [b0, b1]: Fp2): Fp2 => [mod(a0 - b0), mod(a1 - b1)];

const mul = ([a0, a1]: Fp2, [b0, b1]: Fp2): Fp2 => [mod(a0 * b0 - a1 * b1), mod(a0 * b1 + a1 * b0)];

const square = ([a0, a1]: Fp2): Fp2 => [mod((a0 + a1) * (a0 - a1)), mod(2n * a0 * a1)];

const times = ([a0, a1]: Fp2, k: bigint): Fp2 => [mod(a0 * k), mod(a1 * k)];

const negate = ([a0, a1]: Fp2): Fp2 => [mod(-a0), mod(-a1)];

/** The Frobenius map on Fp2: u to −u. */
const conjugate = ([a0, a1]: Fp2): Fp2 => [a0, mod(-a1)];

const equal = ([a0, a1]: Fp2, [b0, b1]: Fp2): boolean => a0 === b0 && a1 === b1;

const isZero = ([a0, a1]: Fp2): boolean => a0 === 0n && a1 === 0n;

function pow(base: Fp2, exponent: bigint): Fp2 {
  let result: Fp2 = [1n, 0n];

  for (let bit = exponent, power = base; bit > 0n; bit >>= 1n) {
    if (bit & 1n) result = mul(result, power);
    power = square(power);
  }

  return result;
}

/**
 * 1 / a, for a that isn't 0: (c0 − c1·u) / (c0² + c1²).
 */
function invert([a0, a1]: Fp2): Fp2 {
  const [norm] = pow([mod(a0 * a0 + a1 * a1), 0n], P - 2n);

  return [mod(a0 * norm), mod(-a1 * norm)];
}

/**
 * A square root, or null when there is none: Algorithm 9 of
 * https://eprint.iacr.org/2012/685.pdf, as bls12_381's `Fp2::sqrt`.
 */
function sqrt(a: Fp2): Fp2 | null {
  const a1 = pow(a, (P - 3n) / 4n);
  const alpha = mul(square(a1), a);
  const x0 = mul(a1, a);
  const root = equal(alpha, [P - 1n, 0n]) ? mul(x0, [0n, 1n]) : mul(pow(add(alpha, [1n, 0n]), HALF), x0);

  return equal(square(root), a) ? root : null;
}

/** The curve G2 is on: y² = x³ + 4(u + 1). */
const B: Fp2 = [4n, 4n];

/**
 * Whether y is the larger of its two roots, as the compressed form's sort
 * flag says: c1 past (P − 1) / 2, or c1 zero and c0 past it.
 */
const largest = ([y0, y1]: Fp2): boolean => y1 > HALF || (y1 === 0n && y0 > HALF);

const onCurve = ({ x, y }: Point): boolean => equal(square(y), add(mul(square(x), x), B));

let psiCoefficients: Point | null = null;

/**
 * ψ, untwist-Frobenius-twist: (x̄ / ξ^((P−1)/3), ȳ / ξ^((P−1)/2)), with
 * ξ = u + 1, as bls12_381's `G2Projective::psi`.
 */
function psi({ x, y }: Point): Point {
  if (!psiCoefficients) {
    const xi: Fp2 = [1n, 1n];

    psiCoefficients = { x: invert(pow(xi, (P - 1n) / 3n)), y: invert(pow(xi, (P - 1n) / 2n)) };
  }

  return { x: mul(conjugate(x), psiCoefficients.x), y: mul(conjugate(y), psiCoefficients.y) };
}

const IDENTITY: Jacobian = Object.freeze({ x: [0n, 0n], y: [1n, 0n], z: [0n, 0n] });

/** 2·p ("dbl-2009-l", for a = 0). */
function double(p: Jacobian): Jacobian {
  if (isZero(p.z)) return IDENTITY;

  const a = square(p.x);
  const b = square(p.y);
  const c = square(b);
  const d = times(sub(sub(square(add(p.x, b)), a), c), 2n);
  const e = times(a, 3n);
  const x = sub(square(e), times(d, 2n));

  return { x, y: sub(mul(e, sub(d, x)), times(c, 8n)), z: times(mul(p.y, p.z), 2n) };
}

/** p + q, for an affine q ("madd-2007-bl"), the cases it leaves out apart. */
function addPoint(p: Jacobian, q: Point): Jacobian {
  if (isZero(p.z)) return { x: q.x, y: q.y, z: [1n, 0n] };

  const z1z1 = square(p.z);
  const h = sub(mul(q.x, z1z1), p.x);
  const r = times(sub(mul(mul(q.y, p.z), z1z1), p.y), 2n);

  if (isZero(h)) return isZero(r) ? double(p) : IDENTITY;

  const hh = square(h);
  const i = times(hh, 4n);
  const j = mul(h, i);
  const v = mul(p.x, i);
  const x = sub(sub(square(r), j), times(v, 2n));

  return {
    x,
    y: sub(mul(r, sub(v, x)), times(mul(p.y, j), 2n)),
    z: sub(sub(square(add(p.z, h)), z1z1), hh),
  };
}

/**
 * Whether a point of the curve is in G2, the subgroup of prime order:
 * ψ(p) = [x]p, Scott's test (https://eprint.iacr.org/2021/1130), as
 * bls12_381's `is_torsion_free`. [x]p is −[|x|]p.
 */
function inSubgroup(point: Point): boolean {
  let q = IDENTITY;

  for (let bit = 63n; bit >= 0n; bit--) {
    q = double(q);
    if ((X >> bit) & 1n) q = addPoint(q, point);
  }

  if (isZero(q.z)) return false;

  const image = psi(point);
  const z2 = square(q.z);

  return equal(q.x, mul(image.x, z2)) && equal(negate(q.y), mul(image.y, mul(z2, q.z)));
}

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get;

/** By its intrinsic TypedArray brand, so another realm's Uint8Array matches without trusting Symbol.toStringTag. */
const isBytes = (value: unknown): value is Uint8Array => {
  try {
    return typedArrayTag?.call(value) === "Uint8Array";
  } catch {
    return false;
  }
};

const bigEndian = (bytes: Uint8Array): bigint => bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);

function littleEndian(bytes: Uint8Array, at: number): bigint {
  let value = 0n;

  for (let i = FP_BYTES - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[at + i] ?? 0);

  return value;
}

function write(out: Uint8Array, at: number, value: bigint, little: boolean): void {
  let rest = value;

  for (let i = 0; i < FP_BYTES; i++) {
    out[at + (little ? i : FP_BYTES - 1 - i)] = Number(rest & 0xffn);
    rest >>= 8n;
  }
}

/**
 * The key a compressed key's bytes are, or null when they're no key: not
 * marked compressed, the identity, a coordinate past the modulus, an x no
 * point has, or a point outside G2.
 */
export function decompress(bytes: unknown): Point | null {
  if (!isBytes(bytes) || bytes.length !== COMPRESSED_BYTES) return null;

  const flags = bytes[0] ?? 0;

  if (!(flags & 0x80) || flags & 0x40) return null;

  const high = Uint8Array.from(bytes.subarray(0, FP_BYTES));

  high[0] = flags & 0x1f;

  const x: Fp2 = [bigEndian(bytes.subarray(FP_BYTES)), bigEndian(high)];

  if (x[0] >= P || x[1] >= P) return null;

  const root = sqrt(add(mul(square(x), x), B));

  if (!root) return null;

  const point = { x, y: largest(root) === Boolean(flags & 0x20) ? root : negate(root) };

  return inSubgroup(point) ? point : null;
}

/** A key's 96 bytes, as an account carries them. */
export function compress({ x, y }: Point): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(COMPRESSED_BYTES);

  write(out, 0, x[1], false);
  write(out, FP_BYTES, x[0], false);
  out[0] = (out[0] ?? 0) | 0x80 | (largest(y) ? 0x20 : 0);

  return out;
}

/**
 * The key a raw key's bytes are, or null when they're no key: another
 * length, the identity flag set, a coordinate past the modulus, or a point
 * off the curve or outside G2.
 */
export function fromRaw(raw: unknown): Point | null {
  if (!isBytes(raw) || raw.length !== RAW_KEY_BYTES || raw[RAW_KEY_BYTES - 1] !== 0) return null;

  /** The coordinate at `i`, out of Montgomery form; past the modulus it isn't one. */
  const coordinate = (i: number): bigint | null => {
    const value = littleEndian(raw, i * FP_BYTES);

    return value >= P ? null : (value * R_INVERSE) % P;
  };
  const [x0, x1, y0, y1] = [coordinate(0), coordinate(1), coordinate(2), coordinate(3)];

  if (x0 === null || x1 === null || y0 === null || y1 === null) return null;

  const point: Point = { x: [x0, x1], y: [y0, y1] };

  return onCurve(point) && inSubgroup(point) ? point : null;
}

/** A key's raw form, as `PublicKey::to_raw_bytes` gives it. */
export function toRaw({ x, y }: Point): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(RAW_KEY_BYTES);

  [x[0], x[1], y[0], y[1]].forEach((value, i) => write(out, i * FP_BYTES, (value * R) % P, true));

  return out;
}
