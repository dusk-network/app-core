/**
 * What counts as bytes, for every reader that takes them.
 *
 * @module
 */

// The accessor every typed array inherits. It reads the type the value was made with, not a tag set on the value.
const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get;

/**
 * Whether a value is a `Uint8Array`, a subclass such as `Buffer` included,
 * from this realm or another (an iframe, a `node:vm` context). False for any
 * other type, whatever its `Symbol.toStringTag` says.
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  return typedArrayName?.call(value) === "Uint8Array";
}
