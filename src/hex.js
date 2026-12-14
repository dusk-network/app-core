/**
 * Bytes as hex without 0x, and back.
 *
 * @module
 */

/** @param {string} hex */
export const fromHex = (hex) =>
  Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** @param {ArrayLike<number>} bytes */
export const toHex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const HEX_32 = /^[0-9a-f]{64}$/;

/** Normalize case and prefix only. Callers decide whether to accept surrounding spaces.
 * @param {unknown} id
 */
export function contractIdOf(id) {
  const hex = typeof id === "string" ? id.toLowerCase().replace(/^0x/, "") : "";
  return HEX_32.test(hex) ? hex : null;
}

export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** @param {string} hex */
export const decodeUtf8 = (hex) => utf8.decode(fromHex(hex));

/**
 * An rkyv Vec<T> has a relative pointer and a length. Its items must be
 * before the archive root. The caller supplies the appropriate decode error.
 * @param {Uint8Array} bytes
 * @param {number} at
 * @param {number} end
 * @param {number} [itemSize]
 */
export function archivedVec(bytes, at, end, itemSize = 1) {
  if (at < 0 || at + 8 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = at + view.getInt32(at, true);
  const length = view.getUint32(at + 4, true);
  return start < 0 || start + length * itemSize > end ? null : { length, start };
}

/**
 * A memo's bytes, given as hex, as UTF-8 text; "" for none, and for bytes
 * that aren't UTF-8: an address or a hash is read from text only.
 *
 * @param {unknown} hex
 */
export function memoText(hex) {
  const text = String(hex ?? "").replace(/^0x/i, "");

  if (!/^(?:[0-9a-fA-F]{2})+$/.test(text)) return "";

  try {
    return decodeUtf8(text);
  } catch {
    return "";
  }
}
