/**
 * The identifiers Dusk's apps pass around, each its own type over a string.
 * Only a check or a constructor of this package makes one, so a value of one
 * of these types has been validated.
 *
 * @module
 */

declare const brand: unique symbol;

/** A `T` that only its own check gives. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

/** A public account: base58 of a 96-byte compressed BLS12-381 G2 key, checked to be one. */
export type MoonlightKey = Brand<string, "MoonlightKey">;

/** A shielded address: base58 of two compressed JubJub points, 64 bytes, each checked to be a key. */
export type PhoenixAddress = Brand<string, "PhoenixAddress">;

/** The key a shielded holder signs contract calls with: base58 of one compressed JubJub point, 32 bytes. */
export type SchnorrKey = Brand<string, "SchnorrKey">;

/** A Dusk contract ID: 64 lower-case hex digits, without 0x. `toWireHex` writes the 0x form. */
export type ContractId = Brand<string, "ContractId">;

/** A Dusk transaction's hash: 64 lower-case hex digits, without 0x. */
export type TxHash = Brand<string, "TxHash">;

/** An EVM address with its EIP-55 checksum. */
export type EvmAddress = Brand<`0x${string}`, "EvmAddress">;
