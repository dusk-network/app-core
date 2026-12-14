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

export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const utf8 = new TextDecoder("utf-8", { fatal: true });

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
    return utf8.decode(fromHex(text));
  } catch {
    return "";
  }
}
