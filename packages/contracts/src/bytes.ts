import {
  accountToRawKey, archivedVec, fromHex, isMoonlightKey, parseContractId, parseEvmAddress, rawKeyToAccount,
  toHex, wholeOf, type ContractId, type EvmAddress, type MoonlightKey,
} from "@dusk-network/primitives";

/** Whole non-negative integer input accepted by contract encoders (number, bigint, or decimal string). */
export type Integer = number | bigint | string;
/** ArrayBuffer-backed byte buffer returned by contract encoders. */
export type Bytes = Uint8Array<ArrayBuffer>;

export function unsigned(value: Integer, bits: 32 | 64 | 256): bigint {
  const n = wholeOf(value, "Contract integer");
  if (n < 0n || n >= (1n << BigInt(bits))) throw new RangeError(`Outside u${bits}`);
  return n;
}

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get;

export function isUint8Array(value: unknown): value is Uint8Array {
  try {
    return typedArrayTag?.call(value) === "Uint8Array";
  } catch {
    return false;
  }
}

export function view(bytes: Uint8Array, size?: number): DataView {
  if (!isUint8Array(bytes)) throw new TypeError("Expected bytes");
  const expected = size ?? bytes.length;
  if (bytes.length !== expected) throw new RangeError(`Expected ${expected} bytes`);
  return new DataView(bytes.buffer, bytes.byteOffset, expected);
}

export function tag(value: number | undefined): boolean {
  if (value !== 0 && value !== 1) throw new RangeError("Invalid binary tag");
  return value === 1;
}

/** Decode a 1-byte rkyv boolean (`0` or `1`). */
export function decodeBool(bytes: Uint8Array): boolean {
  return tag(view(bytes, 1).getUint8(0));
}

/** Encode an unsigned 32-bit integer in little-endian rkyv layout. */
export function encodeU32(value: Integer): Bytes {
  const bytes = new Uint8Array(4);
  view(bytes).setUint32(0, Number(unsigned(value, 32)), true);
  return bytes;
}

/** Decode a 4-byte little-endian unsigned 32-bit integer. */
export function decodeU32(bytes: Uint8Array): number {
  return view(bytes, 4).getUint32(0, true);
}

/** Encode an unsigned 64-bit integer in little-endian rkyv layout. */
export function encodeU64(value: Integer): Bytes {
  const bytes = new Uint8Array(8);
  view(bytes).setBigUint64(0, unsigned(value, 64), true);
  return bytes;
}

/** Decode an 8-byte little-endian unsigned 64-bit integer. */
export function decodeU64(bytes: Uint8Array): bigint {
  return view(bytes, 8).getBigUint64(0, true);
}

export function positiveAmount(value: Integer): Bytes {
  const n = unsigned(value, 64);
  if (!n) throw new RangeError("Expected a positive amount");
  return encodeU64(n);
}

/** Encode an unsigned 256-bit integer in 32-byte big-endian layout. */
export function encodeU256(value: Integer): Bytes {
  return fromHex(unsigned(value, 256).toString(16).padStart(64, "0"));
}

/** Decode a 32-byte big-endian unsigned 256-bit integer. */
export function decodeU256(bytes: Uint8Array): bigint {
  view(bytes, 32);
  return BigInt(`0x${toHex(bytes)}`);
}

/** Encode a 32-byte contract ID or 32-byte hash as raw bytes. */
export function contractBytes(id: string): Bytes {
  const hex = parseContractId(id);
  if (!hex) throw new TypeError("Expected a 32-byte ID");
  return fromHex(hex);
}

export function contractAt(bytes: Uint8Array, at: number): ContractId {
  const id = parseContractId(toHex(bytes.subarray(at, at + 32)));
  if (!id) throw new RangeError("Missing contract ID");
  return id;
}

/** Encode a 20-byte EVM address as raw bytes. */
export function addressBytes(address: string): Bytes {
  const checked = parseEvmAddress(address);
  if (!checked) throw new TypeError("Invalid EVM address");
  return fromHex(checked.slice(2));
}

export function addressAt(bytes: Uint8Array, at: number): EvmAddress {
  const address = parseEvmAddress(`0x${toHex(bytes.subarray(at, at + 20))}`);
  if (!address) throw new RangeError("Missing EVM address");
  return address;
}

export function rawKey(account: string): Bytes {
  const raw = isMoonlightKey(account) && accountToRawKey(account);
  if (!raw) throw new TypeError("Invalid Moonlight account");
  return raw;
}

export function accountAt(bytes: Uint8Array, at: number): MoonlightKey {
  const account = rawKeyToAccount(bytes.subarray(at, at + 193));
  if (!account) throw new TypeError("Invalid raw Moonlight key");
  return account;
}

export function aligned(length: number, alignment: number): number {
  return Math.ceil(length / alignment) * alignment;
}

/** All offsets are relative to the supplied view, including when backed by a larger buffer. */
export function rootOf(bytes: Uint8Array, size: number, alignment: number): number {
  const root = bytes.length - size;
  if (root < 0 || root % alignment !== 0) throw new RangeError("Invalid archive length");
  return root;
}

export function vector(bytes: Uint8Array, at: number, end: number, stride = 1): { start: number; length: number } {
  const items = archivedVec(bytes, at, end, stride);
  if (!items) throw new RangeError("Invalid archived vector");
  return items;
}

/** A single packed vector with at most alignment padding after it. */
export function prefix(bytes: Uint8Array, at: number, end: number, alignment: number, stride = 1): number {
  const { start, length } = vector(bytes, at, end, stride);
  if (start !== 0 || aligned(length * stride, alignment) !== end) throw new RangeError("Invalid vector prefix");
  return length;
}
