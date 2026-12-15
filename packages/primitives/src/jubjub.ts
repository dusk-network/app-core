/** Public Phoenix keys use two compressed JubJub points (dusk-jubjub 0.16). */
const Q = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const D = 0x2a9318e74bfa2b48f5fd9207e6bd7fd4292d7f6d37579d2601065fd6d6343eb1n;
const R = 0x0e7db4ea6533afa906673b0101343b00a6682093ccc81082d0970e5ed6f72cb7n;

function pow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  for (; exponent; exponent >>= 1n) {
    if (exponent & 1n) result = (result * base) % Q;
    base = (base * base) % Q;
  }
  return result;
}

// Tonelli–Shanks. Q - 1 = odd × 2^32, and 7 is a quadratic non-residue.
const ODD = (Q - 1n) >> 32n;

let rootOfUnity: bigint | undefined;

function sqrt(n: bigint): bigint | null {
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

/** Extended (X:Y:Z:T), XY = ZT. */
type Point = readonly [x: bigint, y: bigint, z: bigint, t: bigint];

/** Complete twisted Edwards addition for a = -1, also used to double. */
function add([x, y, z, t]: Point, [u, v, w, s]: Point): Point {
  const a = ((y - x) * (v - u)) % Q;
  const b = ((y + x) * (v + u)) % Q;
  const c = (2n * D * t * s) % Q;
  const d = (2n * z * w) % Q;
  const e = b - a, f = d - c, g = d + c, h = b + a;
  return [(e * f) % Q, (g * h) % Q, (f * g) % Q, (e * h) % Q];
}

/** Whether 32 bytes are a key Phoenix takes: a canonical, nonidentity point of the prime-order subgroup. */
export function isPhoenixPoint(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;

  const last = bytes[31] ?? 0;
  const sign = BigInt(last >> 7);
  let v = BigInt(last & 0x7f);
  for (let i = 30; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i] ?? 0);
  if (v >= Q) return false;

  const v2 = (v * v) % Q;
  const inverse = pow((1n + D * v2) % Q, Q - 2n);
  let u = sqrt(((v2 + Q - 1n) * inverse) % Q);
  // ZIP-216 forbids negative zero. Phoenix also excludes the identity.
  if (u === null || (u === 0n && (sign === 1n || v === 1n))) return false;
  if ((u & 1n) !== sign) u = Q - u;

  // [R]P must be the identity. Clearing the cofactor would admit mixed order.
  let p: Point = [u, v, 1n, (u * v) % Q];
  let sum: Point = [0n, 1n, 1n, 0n];
  for (let k = R; k; k >>= 1n) {
    if (k & 1n) sum = add(sum, p);
    p = add(p, p);
  }
  const [x, y, z] = sum;
  return z !== 0n && x === 0n && (y - z) % Q === 0n;
}
