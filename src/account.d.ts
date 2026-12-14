/**
 * Base58, BLS12-381 public keys, Phoenix addresses and EIP-55 validation.
 * @module
 */

/** Bytes as base58, in Dusk's alphabet (Bitcoin's), a "1" for each leading zero byte. Throws a TypeError for anything but bytes. */
export declare function encodeBase58(bytes: Uint8Array | ArrayLike<number>): string;

/** The bytes a base58 string stands for, trimmed first; null when it's empty or not base58. */
export declare function decodeBase58(text: string): Uint8Array | null;

/** Trim the input and validate a nonidentity, prime-order BLS12-381 G2 key. */
export declare function isAccount(account: unknown): boolean;

/**
 * An account's key in the raw form contracts take: x.c0, x.c1, y.c0 and
 * y.c1 in Montgomery form, each as six little-endian u64 limbs, then the
 * identity flag, 0. 193 bytes; null when `account` isn't an account.
 */
export declare function accountToRawKey(account: string): Uint8Array | null;

/** The account a raw key is, in base58; null when the bytes aren't a key's raw form. */
export declare function rawKeyToAccount(raw: Uint8Array): string | null;

/** Require two canonical, nonidentity prime-order JubJub points and reject surrounding whitespace. */
export declare function isAddress(value: unknown): boolean;
export declare function identifierKind(value: unknown): "account" | "address" | null;
/** A 20-byte 0x address. Mixed case requires the EIP-55 checksum. */
export declare function isEvmAddress(value: unknown): value is `0x${string}`;
