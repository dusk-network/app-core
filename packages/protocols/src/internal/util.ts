/**
 * Reading untyped values: what callers, nodes and archives pass in.
 *
 * @module
 */

/** Whether a value is an object, an array included, so its fields can be read. */
export const isObject = (value: unknown): value is object => value !== null && typeof value === "object";

/** A field of a value, or undefined where it has none. */
export function prop(value: unknown, key: PropertyKey): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "object" && typeof value !== "function") return undefined;

  const field: unknown = Reflect.get(value, key);

  return field;
}

/** A field of a value only where it's its own. */
export function ownProp(value: unknown, key: string): unknown {
  return isObject(value) && Object.hasOwn(value, key) ? prop(value, key) : undefined;
}

/** A value as text where it is text, else "". */
export const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** Whether a value is one of a readonly list's. */
export const oneOf = <T extends string | number>(list: readonly T[], value: unknown): value is T => list.some((each) => each === value);

/** A thrown value's `code`, as a Fault or a Node error carries it. */
export const codeOf = (error: unknown): unknown => prop(error, "code");

/** A thrown value's `name`. */
export const nameOf = (error: unknown): unknown => prop(error, "name");

/** A value as a list where it is one, else none: its items still to be read. */
export const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
