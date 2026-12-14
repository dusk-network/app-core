/** Public Phoenix keys use two compressed JubJub points (dusk-jubjub 0.16). */
const Q = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const D = 0x2a9318e74bfa2b48f5fd9207e6bd7fd4292d7f6d37579d2601065fd6d6343eb1n;
const R = 0x0e7db4ea6533afa906673b0101343b00a6682093ccc81082d0970e5ed6f72cb7n;

/** @param {bigint} base @param {bigint} exponent */
function pow(base, exponent) {
  let result = 1n;
  for (; exponent; exponent >>= 1n) {
    if (exponent & 1n) result = (result * base) % Q;
    base = (base * base) % Q;
  }
  return result;
}

// Tonelli–Shanks. Q - 1 = odd × 2^32, and 7 is a quadratic non-residue.
const ODD = (Q - 1n) >> 32n;
/** @type {bigint | undefined} */
let rootOfUnity;

/** @param {bigint} n */
function sqrt(n) {
  if (!n) return 0n;
  let x = pow(n, (ODD + 1n) / 2n);
  let t = pow(n, ODD);
  rootOfUnity ??= pow(7n, ODD);
  let root = rootOfUnity;
  let m = 32;
  while (t !== 1n) {
    let i = 0;
    for (let s = t; s !== 1n; s = (s * s) % Q) {
      if (++i === m) return null;
    }
    const b = pow(root, 1n << BigInt(m - i - 1));
    x = (x * b) % Q;
    root = (b * b) % Q;
    t = (t * root) % Q;
    m = i;
  }
  return x;
}

/** @typedef {[bigint, bigint, bigint, bigint]} Point Extended (X:Y:Z:T), XY = ZT. */

/** Complete twisted Edwards addition for a = -1, also used to double.
 * @param {Point} p @param {Point} q @returns {Point}
 */
function add([x, y, z, t], [u, v, w, s]) {
  const a = ((y - x) * (v - u)) % Q;
  const b = ((y + x) * (v + u)) % Q;
  const c = (2n * D * t * s) % Q;
  const d = (2n * z * w) % Q;
  const e = b - a, f = d - c, g = d + c, h = b + a;
  return [(e * f) % Q, (g * h) % Q, (f * g) % Q, (e * h) % Q];
}

/** @param {Uint8Array} bytes A 32-byte compressed point. */
export function isPhoenixPoint(bytes) {
  const sign = BigInt(bytes[31] >> 7);
  let v = BigInt(bytes[31] & 0x7f);
  for (let i = 30; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  if (v >= Q) return false;

  const v2 = (v * v) % Q;
  const inverse = pow((1n + D * v2) % Q, Q - 2n);
  let u = sqrt(((v2 + Q - 1n) * inverse) % Q);
  // ZIP-216 forbids negative zero. Phoenix also excludes the identity.
  if (u === null || (u === 0n && (sign === 1n || v === 1n))) return false;
  if ((u & 1n) !== sign) u = Q - u;

  // [R]P must be the identity. Clearing the cofactor would admit mixed order.
  /** @type {Point} */
  let p = [u, v, 1n, (u * v) % Q];
  /** @type {Point} */
  let sum = [0n, 1n, 1n, 0n];
  for (let k = R; k; k >>= 1n) {
    if (k & 1n) sum = add(sum, p);
    p = add(p, p);
  }
  const [x, y, z] = sum;
  return z !== 0n && x === 0n && (y - z) % Q === 0n;
}
