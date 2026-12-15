/**
 * Rust `ConvertibleContract` WASM data-driver bindings and self-evicting cache.
 */

import { parseJsonExact, toHex } from "@dusk-network/primitives";
import { addressBytes, encodeU256, vector, view, type Bytes } from "./bytes.js";
import { decodeProveWithdrawalTransaction, type ProveWithdrawalArgs } from "./duskevm.js";

/**
 * Contract data-driver interface for RKYV calls. Built-in WASM decoders and
 * getSchema return unsafe JSON integer literals as exact decimal strings.
 * Safe integers, fractions and exponents remain numbers. Strings stay strings.
 */
export type DuskDataDriver = {
  init?: () => number | void;
  encodeInputFn: (fnName: string, json: string) => Uint8Array;
  encodeOutputFn?: (fnName: string, json: string) => Uint8Array;
  decodeInputFn: (fnName: string, rkyvBytes: Uint8Array) => unknown;
  decodeOutputFn: (fnName: string, rkyvBytes: Uint8Array) => unknown;
  decodeEvent: (eventName: string, rkyvBytes: Uint8Array) => unknown;
  getSchema: () => unknown;
  getVersion: () => string;
};

export type DuskDriverOptions = {
  fetch?: typeof fetch;
  init?: RequestInit;
  /** Trusted SHA-256 digest of the WASM bytes as 64 hex digits. */
  sha256?: string;
};

/** Self-evicting cache for fetched WASM data-drivers (failed fetches are never pinned). */
export type DuskDriverCache = Readonly<{
  get(url: string, opts?: DuskDriverOptions): Promise<DuskDataDriver>;
  clear(): void;
}>;

const OUT_START = 64 * 1024;
const OUT_MAX = 2 * 1024 * 1024;

function looksLikeBufferTooSmall(err: string): boolean {
  const s = err.toLowerCase();
  return (
    (s.includes("buffer") && s.includes("small")) ||
    s.includes("insufficient") ||
    s.includes("out_size")
  );
}

/**
 * Serialize JS input values to JSON for Rust `ConvertibleContract` drivers.
 * `bigint` values serialize as exact bare JSON integers (no `JsonText` workaround needed).
 */
export function encodeDriverJson(value: unknown): string {
  const seen = new Set<object>();
  const serialize = (v: unknown): string => {
    if (v === undefined || v === null) return "null";
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new TypeError("Non-finite number in contract input");
      if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw new TypeError("Unsafe integer in contract input");
      return String(v);
    }
    if (typeof v === "object") {
      if (seen.has(v)) throw new TypeError("Circular reference in contract input");
      seen.add(v);
      try {
        if (Array.isArray(v)) {
          return `[${Array.from(v, serialize).join(",")}]`;
        }
        const entries: string[] = [];
        for (const [k, val] of Object.entries(v)) {
          if (val === undefined) continue;
          entries.push(`${JSON.stringify(k)}:${serialize(val)}`);
        }
        return `{${entries.join(",")}}`;
      } finally {
        seen.delete(v);
      }
    }
    throw new TypeError(`Unsupported contract argument type: ${typeof v}`);
  };
  return serialize(value);
}

function digestPin(pin: unknown): string | undefined {
  if (pin === undefined) return;
  if (typeof pin !== "string" || !/^[a-f0-9]{64}$/i.test(pin)) {
    throw new TypeError("sha256 must be 64 hex digits");
  }
  return pin.toLowerCase();
}

/** Instantiate a data-driver, optionally verifying a private copy before executing any WASM. */
export async function loadWasmDataDriver(
  bytes: Uint8Array | ArrayBuffer,
  { sha256 }: Pick<DuskDriverOptions, "sha256"> = {}
): Promise<DuskDataDriver> {
  return instantiateDriver(bytes, digestPin(sha256));
}

const pinned = new WeakMap<DuskDataDriver, string>();

async function instantiateDriver(bytes: Uint8Array | ArrayBuffer, pin?: string): Promise<DuskDataDriver> {
  // Snapshot before the first await. The compiler sees exactly the bytes that were hashed.
  const copy = new Uint8Array(ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes));
  if (pin) {
    const digest = await crypto.subtle.digest("SHA-256", copy);
    if (toHex(new Uint8Array(digest)) !== pin) throw new Error("Data-driver SHA-256 mismatch");
  }
  const { instance } = await WebAssembly.instantiate(copy, { env: {} });
  const wasm = instance.exports;
  const { memory, alloc, dealloc } = wasm;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof dealloc !== "function") {
    throw new Error("Invalid data-driver WASM: missing required exports (memory/alloc/dealloc)");
  }
  const enc = new TextEncoder();
  const dec = new TextDecoder("utf-8", { fatal: true });

  const invoke = (name: string, ...args: number[]): number => {
    const fn = wasm[name];
    if (typeof fn !== "function") throw new Error(`Missing data-driver export: ${name}`);
    const status: unknown = fn(...args);
    if (typeof status !== "number") throw new TypeError(`Invalid data-driver status: ${name}`);
    return status;
  };

  const allocate = <T>(length: number, use: (ptr: number) => T): T => {
    const ptr: unknown = alloc(length);
    if (typeof ptr !== "number" || !Number.isInteger(ptr)) throw new Error("Invalid WASM allocation");
    try {
      return use(ptr);
    } finally {
      dealloc(ptr, length);
    }
  };

  const input = <T>(data: Uint8Array, use: (ptr: number) => T): T =>
    allocate(data.length, (ptr) => {
      new Uint8Array(memory.buffer, ptr, data.length).set(data);
      return use(ptr);
    });

  // Allocations and calls can grow memory, detaching earlier views.
  const read = (ptr: number, size: number): Bytes => {
    const length = new DataView(memory.buffer, ptr, size).getUint32(0, true);
    if (length > size - 4) throw new Error(`Invalid output size: ${length}`);
    return new Uint8Array(memory.buffer, ptr + 4, length).slice();
  };

  const lastError = (): string => {
    for (let size = 4096; size <= OUT_START; size *= 2) {
      const error = allocate(size, (out) =>
        invoke("get_last_error", out, size) === 0 ? dec.decode(read(out, size)) : null
      );
      if (error !== null) return error;
    }
    return "";
  };

  const output = (fn: string, ...args: number[]): Bytes => {
    for (let size = OUT_START; ; size *= 2) {
      const result = allocate(size, (out) => {
        const code = invoke(fn, ...args, out, size);
        if (code === 0) return read(out, size);
        const error = lastError();
        if (size < OUT_MAX && looksLikeBufferTooSmall(error)) return null;
        throw new Error(`FFI call failed (${code}): ${error || "unknown error"}`);
      });
      if (result !== null) return result;
    }
  };

  const call = (fn: string, name: string, data: Uint8Array): Bytes => {
    const label = enc.encode(name);
    return input(label, (key) => input(data, (ptr) => output(fn, key, label.length, ptr, data.length)));
  };
  const decodeJson = (data: Uint8Array): unknown => parseJsonExact(dec.decode(data), { strictKeys: true });
  const decode = (fn: string) => (name: string, data: Uint8Array) => decodeJson(call(fn, name, data));
  const encode = (fn: string) => (name: string, json: string) => call(fn, name, enc.encode(json));

  const driver: DuskDataDriver = Object.freeze({
    encodeInputFn: encode("encode_input_fn"),
    ...(typeof wasm.encode_output_fn === "function" ? { encodeOutputFn: encode("encode_output_fn") } : {}),
    decodeInputFn: decode("decode_input_fn"),
    decodeOutputFn: decode("decode_output_fn"),
    decodeEvent: decode("decode_event"),
    getSchema: () => decodeJson(output("get_schema")),
    getVersion: () => dec.decode(output("get_version")),
    init: () => {
      if (typeof wasm.init !== "function") return;
      const result: unknown = wasm.init();
      if (result !== undefined && result !== 0) throw new Error(`Driver init failed: ${lastError()}`);
      return result;
    },
  });
  if (pin) pinned.set(driver, pin);
  return driver;
}

/** Fetch, instantiate, and initialize a WASM data-driver from a URL. */
export async function fetchWasmDataDriver(
  url: string,
  opts: DuskDriverOptions = {}
): Promise<DuskDataDriver> {
  return fetchDriver(url, opts, digestPin(opts.sha256));
}

async function fetchDriver(url: string, opts: DuskDriverOptions, pin?: string): Promise<DuskDataDriver> {
  const f = opts.fetch ?? fetch;
  const res = await f(url, opts.init);
  if (!res.ok) throw new Error(`Failed to fetch data-driver wasm (${res.status} ${res.statusText})`);
  const driver = await instantiateDriver(await res.arrayBuffer(), pin);
  driver.init?.();
  return driver;
}

/** Create a URL and digest keyed WASM data-driver cache that evicts rejected loads so retries succeed cleanly. */
export function createDriverCache(): DuskDriverCache {
  const cache = new Map<string, Promise<DuskDataDriver>>();
  return Object.freeze<DuskDriverCache>({
    get(url, opts = {}) {
      let sha256;
      try {
        sha256 = digestPin(opts.sha256);
      } catch (err) {
        return Promise.reject(err);
      }
      const href = String(url);
      const key = JSON.stringify([href, sha256]);
      const existing = cache.get(key);
      if (existing) return existing;
      const pending = fetchDriver(href, opts, sha256).catch((err) => {
        if (cache.get(key) === pending) cache.delete(key);
        throw err;
      });
      cache.set(key, pending);
      return pending;
    },
    clear() {
      cache.clear();
    },
  });
}

/** Bridge loads always require a pin. Connect's general cache also accepts unpinned drivers. */
export function createDriverLoader({ fetch = globalThis.fetch }: Pick<DuskDriverOptions, "fetch"> = {}): (url: string, sha256: string) => Promise<DuskDataDriver> {
  const cache = createDriverCache();
  return (url, sha256) => cache.get(url, { fetch, sha256: sha256 ?? "" });
}

/** Some contracts take quoted decimals instead of bare JSON integers. */
export function driverJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_, field: unknown) => {
    if (typeof field === "number" && (!Number.isFinite(field) || (Number.isInteger(field) && !Number.isSafeInteger(field)))) {
      throw new TypeError("Invalid contract number");
    }
    return typeof field === "bigint" ? field.toString() : field;
  });
}

function proofInput({ withdrawal, disputeGameIndex, outputRootProof: proof, withdrawalProof }: ProveWithdrawalArgs): string {
  const array = (data: Uint8Array, width = data.length): number[] => {
    view(data, width);
    return [...data];
  };
  return encodeDriverJson([
    {
      nonce: [...encodeU256(withdrawal.nonce)], value: [...encodeU256(withdrawal.value)], gas_limit: [...encodeU256(withdrawal.gasLimit)],
      sender: [...addressBytes(withdrawal.sender)], target: [...addressBytes(withdrawal.target)], data: array(withdrawal.data),
    },
    [...encodeU256(disputeGameIndex)],
    {
      version: array(proof.version, 32), state_root: array(proof.stateRoot, 32),
      message_passer_storage_root: array(proof.messagePasserStorageRoot, 32), latest_blockhash: array(proof.latestBlockhash, 32),
    },
    withdrawalProof.map((node) => array(node)),
  ]);
}

function isZeroRange(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (bytes[i] !== 0) return false;
  return true;
}

function hasZeroProofPadding(bytes: Uint8Array, decoded: ProveWithdrawalArgs): boolean {
  const root = bytes.length - 312;
  const { start, length } = vector(bytes, root + 304, root, 8);
  const nodeBytesEnd = decoded.withdrawalProof.reduce((sum, node) => sum + node.length, 0);
  const withdrawalDataEnd = start + length * 8 + decoded.withdrawal.data.length;
  return isZeroRange(bytes, nodeBytesEnd, start) && isZeroRange(bytes, withdrawalDataEnd, root);
}

/**
 * Only proof construction needs a SHA-256 pinned Portal driver.
 * Verifies every decoded field and zero-filled alignment padding before handing bytes to the caller.
 */
export function encodeProveWithdrawalTransactionWithDriver(
  driver: DuskDataDriver,
  args: ProveWithdrawalArgs,
  options?: { sha256?: string | undefined }
): Uint8Array {
  const driverPin = pinned.get(driver);
  if (!driverPin) throw new TypeError("A SHA-256 pinned Portal driver is required");
  const expectedPin = digestPin(options?.sha256);
  if (expectedPin && driverPin !== expectedPin) throw new Error("Portal driver SHA-256 does not match expected pin");
  const input = proofInput(args);
  const bytes = driver.encodeInputFn("proveWithdrawalTransaction", input);
  const decoded = decodeProveWithdrawalTransaction(bytes);
  if (proofInput(decoded) !== input || !hasZeroProofPadding(bytes, decoded)) {
    throw new Error("Portal proof readback mismatch");
  }
  return bytes;
}
