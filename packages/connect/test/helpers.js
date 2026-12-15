import assert from "node:assert/strict";
import { afterEach } from "node:test";

// Compare a subset of a response, including Error fields, on Node 20 too.
export function assertFields(actual, expected, message) {
  if (expected === null || typeof expected !== "object" || ArrayBuffer.isView(expected) || Array.isArray(expected)) {
    assert.deepEqual(actual, expected, message);
    return;
  }
  assert.ok(actual && typeof actual === "object", message);
  for (const [key, value] of Object.entries(expected)) {
    assert.ok(key in actual, message ?? `Missing ${key}`);
    assertFields(actual[key], value, message);
  }
}

export const matching = (fields) => (error) => {
  assertFields(error, fields);
  return true;
};

const originals = new Map();

export function stubGlobal(name, value) {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  originals.clear();
});
