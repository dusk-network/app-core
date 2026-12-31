/**
 * `.dusk` names for apps that send to them, without the Dusk Domains SDK:
 * the rules for typed names, what a name's records point to, kept only when
 * each is a valid key, and lookups through a lens reader the app injects. The
 * app builds that reader from the SDK's pinned release, which checks the
 * lens's driver and every reply; nothing here fetches or loads WASM.
 *
 * @module
 */

import { decodeBase58, encodeBase58, isAddress, isMoonlightKey, isUint8Array, type MoonlightKey, type PhoenixAddress } from "@dusk-network/primitives";

/**
 * What is wrong with a typed `.dusk` name, the first that applies: nothing
 * typed, no `.dusk` at the end, a label with something other than a–z, 0–9
 * and hyphens, one starting or ending with a hyphen, one empty or over 63
 * characters, or more than three subname labels.
 */
export type NameProblem = "empty" | "suffix" | "characters" | "hyphen" | "length" | "depth";

/** A name's lifecycle as the lens reads it: only an `Active` name points anywhere. */
export type NameLifecycle = "Absent" | "Active" | "Grace" | "Released" | "Expired";

/** What an active name points to: its account and its shielded address, each left out unless it is a valid key. */
export type DuskNameAccounts = { account?: MoonlightKey; address?: PhoenixAddress };

/** Why a name gave nothing to send to. */
export type DuskNameReason = "invalid_name" | "not_registered" | "expired" | "no_account" | "lookup_failed";

/** A name looked up: what it points to, or why it points nowhere (with `rawStatus` when the lens answered a status). */
export type DuskNameResult = ({ ok: true; name: string } & DuskNameAccounts) | { ok: false; name: string; reason: DuskNameReason; rawStatus?: string };

/** A verified primary name looked up: the name, null for none, or a failed lookup. */
export type PrimaryNameResult = { ok: true; name: string | null } | { ok: false };

/** The part of the SDK's lens reader (`@duskdomains/sdk/lens-reader`) lookups use. */
export type DuskNamesReader = {
  resolve(name: string, recordKeys: readonly string[]): Promise<unknown>;
  verifyPrimary(endpoint: Uint8Array): Promise<unknown>;
};

/** Answers kept for a while by key, a lookup running shared while it runs. */
export type LookupCache<T> = {
  /** The answer kept for `key`, or the one `lookup` gives, shared while it runs. */
  get(key: string, lookup: () => Promise<T>): Promise<T>;
  /** The answer kept for `key`, if one is. */
  peek(key: string): T | undefined;
};

/** The records a lookup reads: the account, then the shielded address. */
export const DUSK_NAME_RECORDS: readonly string[] = Object.freeze(["moonlight_address", "phoenix_payment_endpoint"]);

/** How long a lookup's answer is kept by default. */
export const LOOKUP_TTL_MS = 60_000;

/** How many answers a cache keeps by default, the oldest given up first. */
export const LOOKUP_MAX = 256;

/** The longest name `nameToShow` gives by default, `.dusk` included. */
export const NAME_SHOWN_MAX = 24;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const LENS_READS: ReadonlyMap<string, bigint> = new Map([
  ["resolve", 90n],
  ["reverse", 203n],
]);

/** Text trimmed, ASCII capitals in lower case and every other character as it is. */
const lowered = (input: unknown): string =>
  String(input ?? "")
    .trim()
    .replace(/[A-Z]/gu, (c) => c.toLowerCase());

/**
 * Whether typed input is meant as a `.dusk` name rather than an address:
 * trimmed, it ends in `.dusk`, in any case, and isn't a `dusk:` link. It may
 * still be invalid; `nameProblem` says why.
 */
export function isDuskName(input: unknown): boolean {
  const text = String(input ?? "").trim();

  return /\.dusk$/iu.test(text) && !/^dusk:/iu.test(text);
}

/** What is wrong with typed input as a `.dusk` name, or null when it is one. */
export function nameProblem(input: unknown): NameProblem | null {
  const name = lowered(input);

  if (!name) return "empty";
  const labels = name.split(".");

  if (labels.length < 2 || labels.at(-1) !== "dusk") return "suffix";
  const invalid = labels.filter((label) => !LABEL.test(label));

  if (invalid.some((label) => /[^a-z0-9-]/u.test(label))) return "characters";
  if (invalid.some((label) => /^-|-$/u.test(label))) return "hyphen";
  if (invalid.length) return "length";

  return labels.length > 5 ? "depth" : null;
}

/** The name typed input means, in canonical form (`alice.dusk` for ` Alice.DUSK `), or null when it isn't one. */
export function normalizeDuskName(input: unknown): string | null {
  return nameProblem(input) === null ? lowered(input) : null;
}

/** A label that reads as key material: `0x` and hex, or 16 or more letters and digits with both among them. */
const keyLike = (label: string): boolean =>
  /^0x[0-9a-f]*$/u.test(label) || (label.length >= 16 && /^[a-z0-9]+$/u.test(label) && /[0-9]/u.test(label) && /[a-z]/u.test(label));

/**
 * A verified name as it may be shown beside an account: the name when it is
 * canonical, at most `maxLength` characters and none of its labels reads as
 * an account, address or contract ID; null otherwise. A longer name is left
 * out rather than cut short, as the part cut off could tell it apart.
 */
export function nameToShow(name: unknown, maxLength: number = NAME_SHOWN_MAX): string | null {
  if (typeof name !== "string" || name.length > maxLength || normalizeDuskName(name) !== name) return null;

  return name.split(".").some(keyLike) ? null : name;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const bytesOf = (value: unknown): Uint8Array | null =>
  isUint8Array(value)
    ? value
    : Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
      ? Uint8Array.from(value)
      : null;

const textOf = (bytes: Uint8Array): string | null => {
  try {
    // A byte order mark is kept, so a record holding one holds no address.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

/** What `account` and `address` hold that is a valid key: the rest is left out. */
export function validAccounts(answer: unknown): DuskNameAccounts {
  const account = isObject(answer) ? answer["account"] : undefined;
  const address = isObject(answer) ? answer["address"] : undefined;

  return { ...(isMoonlightKey(account) ? { account } : {}), ...(isAddress(address) ? { address } : {}) };
}

/**
 * What a name's lens resolution points to: for an active name, the account
 * its `moonlight_address` record holds as a 96-byte key, and the shielded
 * address its `phoenix_payment_endpoint` record holds as text, each only
 * when it is a valid key. Nothing for a name that isn't active.
 */
export function recordsOf(resolution: unknown): DuskNameAccounts {
  if (!isObject(resolution) || resolution["status"] !== "Active" || !Array.isArray(resolution["records"])) return {};
  const records: unknown[] = resolution["records"];
  const value = (key: string): Uint8Array | null => {
    const record = records.find((each) => isObject(each) && each["key"] === key);

    return isObject(record) ? bytesOf(record["value"]) : null;
  };
  const key = value("moonlight_address");
  const text = value("phoenix_payment_endpoint");

  return validAccounts({ account: key?.length === 96 ? encodeBase58(key) : undefined, address: text ? textOf(text) : undefined });
}

/** The gas a lens read takes inside a Multicall for Dusk query, as the SDK's client plans it; 0n for any other read. */
export const lensReadGas = (fnName: string): bigint => {
  const reads = LENS_READS.get(fnName);

  return reads === undefined ? 0n : reads * 4_000_000n + 30_000_000n;
};

/** Whether the lens refused a read for want of gas in a batch, which the same read alone does not run into. */
export function shortOfGas(error: unknown): boolean {
  const refusal = isObject(error) ? error["refusal"] : undefined;

  return (
    isObject(error) &&
    error["reason"] === "refused" &&
    isObject(refusal) &&
    (refusal["code"] === "GasBudget" || refusal["code"] === "ReadFailed" || refusal["cause"] === "GasBudget")
  );
}

/**
 * A cache of lookups by key: an answer is kept for `ttlMs` and a lookup is
 * shared while it runs. A lookup that fails, or whose answer `keep` refuses,
 * isn't kept, so the next call looks up again. At most `max` answers are
 * kept, the oldest given up first.
 */
export function createLookupCache<T>(
  options: { ttlMs?: number | undefined; max?: number | undefined; now?: (() => number) | undefined; keep?: ((answer: T) => boolean) | undefined } = {},
): LookupCache<T> {
  const { ttlMs = LOOKUP_TTL_MS, max = LOOKUP_MAX, now = Date.now, keep = () => true } = options;
  const kept = new Map<string, { at: number; answer: T }>();
  const running = new Map<string, Promise<T>>();
  const fresh = (key: string): { at: number; answer: T } | undefined => {
    const entry = kept.get(key);

    if (entry && now() - entry.at < ttlMs) return entry;
    kept.delete(key);

    return undefined;
  };

  return Object.freeze({
    get(key: string, lookup: () => Promise<T>): Promise<T> {
      const entry = fresh(key);

      if (entry) return Promise.resolve(entry.answer);
      const shared = running.get(key);

      if (shared) return shared;
      const promise = lookup().then(
        (answer) => {
          if (running.get(key) === promise) running.delete(key);
          if (keep(answer)) {
            kept.delete(key);
            kept.set(key, { at: now(), answer });
            for (const oldest of kept.keys()) {
              if (kept.size <= max) break;
              kept.delete(oldest);
            }
          }

          return answer;
        },
        (error: unknown) => {
          if (running.get(key) === promise) running.delete(key);
          throw error;
        },
      );

      running.set(key, promise);

      return promise;
    },
    peek(key: string): T | undefined {
      return fresh(key)?.answer;
    },
  });
}

/** Lookups of `.dusk` names through an app's lens readers. */
export type DuskNames = {
  /** What a typed name points to, kept for a while unless the lookup failed. Never throws. */
  resolveName(input: unknown): Promise<DuskNameResult>;
  /** An account's verified primary name, null for none or for anything but an account. Never throws. */
  primaryName(account: unknown): Promise<PrimaryNameResult>;
  /** What each name points to, null where it isn't registered or expired; one whose lookup failed is left out. Never throws. */
  owners(names: Iterable<string>): Promise<Map<string, DuskNameAccounts | null>>;
};

/**
 * Lookups through `reader`, the SDK's lens reader for one network, and
 * `alone`, one that sends each read as its own query, for a read the lens
 * refused for want of gas in a batch. Answers are kept as `createLookupCache`
 * keeps them.
 */
export function createDuskNames(options: {
  reader: DuskNamesReader;
  alone?: DuskNamesReader | undefined;
  ttlMs?: number | undefined;
  now?: (() => number) | undefined;
}): DuskNames {
  const { reader, alone, ttlMs, now } = options;
  const read = <T>(lens: (reader: DuskNamesReader) => Promise<T>): Promise<T> =>
    lens(reader).catch((error: unknown) => (alone && shortOfGas(error) ? lens(alone) : Promise.reject(error)));
  const names = createLookupCache<DuskNameResult>({ ttlMs, now, keep: (result) => result.ok || result.reason !== "lookup_failed" });
  const primaries = createLookupCache<PrimaryNameResult>({ ttlMs, now, keep: (result) => result.ok });

  const lookUpName = async (name: string): Promise<DuskNameResult> => {
    const fail = (reason: DuskNameReason, rawStatus?: string): DuskNameResult => ({ ok: false, name, reason, ...(rawStatus !== undefined ? { rawStatus } : {}) });

    try {
      const resolution = await read((lens) => lens.resolve(name, DUSK_NAME_RECORDS));
      const status = isObject(resolution) && typeof resolution["status"] === "string" ? resolution["status"] : undefined;

      if (status === "Absent" || status === "Released") return fail("not_registered", status);
      if (status === "Grace" || status === "Expired") return fail("expired", status);
      if (status !== "Active") return fail("lookup_failed", status);
      const accounts = recordsOf(resolution);

      return accounts.account || accounts.address ? { ok: true, name, ...accounts } : fail("no_account", status);
    } catch {
      return fail("lookup_failed");
    }
  };

  const lookUpPrimary = async (account: MoonlightKey): Promise<PrimaryNameResult> => {
    try {
      const endpoint = decodeBase58(account);

      if (endpoint === null) return { ok: false };
      const verified = await read((lens) => lens.verifyPrimary(endpoint));

      if (verified === null) return { ok: true, name: null };
      const primary = isObject(verified) ? verified["primary"] : undefined;
      const spelling = isObject(primary) ? primary["spelling"] : undefined;

      // Only a canonical name is one: anything else is a reply not to trust.
      return typeof spelling === "string" && normalizeDuskName(spelling) === spelling ? { ok: true, name: spelling } : { ok: false };
    } catch {
      return { ok: false };
    }
  };

  const resolveName = (input: unknown): Promise<DuskNameResult> => {
    const name = normalizeDuskName(input);

    if (name === null) return Promise.resolve({ ok: false, name: String(input ?? "").trim(), reason: "invalid_name" });

    return names.get(name, () => lookUpName(name));
  };

  return Object.freeze({
    resolveName,
    primaryName(account: unknown): Promise<PrimaryNameResult> {
      const key = typeof account === "string" ? account.trim() : "";

      if (!key) return Promise.resolve({ ok: true, name: null });

      // Only an account, a Moonlight key, can have a primary name; the answer is kept, so the key is checked once.
      return primaries.get(key, () => (isMoonlightKey(key) ? lookUpPrimary(key) : Promise.resolve({ ok: true, name: null })));
    },
    async owners(list: Iterable<string>): Promise<Map<string, DuskNameAccounts | null>> {
      const found = await Promise.all([...new Set(list)].map(async (name) => [name, await resolveName(name)] as const));
      const owners = new Map<string, DuskNameAccounts | null>();

      for (const [name, result] of found) {
        if (result.ok) owners.set(name, { ...(result.account ? { account: result.account } : {}), ...(result.address ? { address: result.address } : {}) });
        else if (result.reason === "not_registered" || result.reason === "expired") owners.set(name, null);
      }

      return owners;
    },
  });
}
