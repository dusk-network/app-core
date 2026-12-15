/**
 * The archive's GraphQL, and which archive a network's history is read from.
 *
 * @module
 */

import { createQuery, isJsonObject, limitOf, type JsonObject, type TextFetch } from "@dusk-network/dusk-node";
import { networks } from "@dusk-network/networks";
import { Fault, messageOf, parseServiceUrl } from "@dusk-network/primitives";

/** How long a node that answered without the archive is asked nothing: an hour, in milliseconds. */
export const NO_ARCHIVE_RETRY_MS = 3_600_000;

const TIMEOUT_MS = 8_000;

/** What a node without the archive answers: its GraphQL has no history fields. */
const NO_ARCHIVE = /Unknown field\W+(?:moonlightHistory|contractEvents)\b/i;

/** A node that answered without the archive, or that is left alone for having done so. */
export class NoArchiveError extends Fault {
  override readonly name: string = "NoArchiveError";
  /** The node's URL. */
  readonly url: string;

  constructor(url: string, message: string = `${url} has no archive`, cause?: unknown) {
    super(message, { cause, code: "unsupported", phase: "read" });
    this.url = url;
  }
}

/**
 * A sync run another one overtook: it started the history over on another
 * chain, or the history was cleared, since the run began. Nothing more of
 * the run is kept; the history is the other run's.
 */
export class StaleHistoryError extends Fault {
  override readonly name: string = "StaleHistoryError";

  constructor() {
    super("Another run started this history over, or it was cleared, since this run began", { code: "context_changed", phase: "read" });
  }
}

/** When nodes last answered without the archive: the app's storage, by URL. */
export type RefusalStore = {
  /** When `url` last answered without the archive, in milliseconds, or null. */
  get(url: string): Promise<unknown> | unknown;
  /** Note that `url` answered without the archive at `at`. */
  put(url: string, at: number): Promise<void> | void;
};

/**
 * The app's own GraphQL caller: it sends `text` (`query { … }`, as the
 * node's `/on/graphql/query` takes it), gives the answer's `data`, and
 * throws with the node's message when the answer has errors.
 */
export type GraphqlCaller = (text: string) => Promise<unknown>;

/** Configuration options for creating a Dusk archive GraphQL client. */
export type ArchiveOptions = {
  /** The archive's base URL, a path under it kept: https, or http on this machine. With `query`, only the name refusals are kept under. */
  url: string;
  /** The `fetch` to send requests with; the page's when it's left out. */
  fetch?: TextFetch | undefined;
  /** The app's GraphQL caller, in place of `fetch`. */
  query?: GraphqlCaller | undefined;
  /** Where refusals are kept; this archive alone remembers them when not given. */
  refusals?: RefusalStore | undefined;
  /** How long one attempt of a request may take, in milliseconds: 8,000 by default. */
  timeoutMs?: number | undefined;
  /** The clock, in milliseconds. */
  now?: (() => number) | undefined;
};

/** The archive's GraphQL. */
export type Archive = Readonly<{
  url: string;
  /**
   * One request: the answer's data, its integers past 2^53 as text. A node
   * without the archive's fields throws a NoArchiveError, and its refusal
   * is kept; any other error in the answer throws a Fault in its words.
   */
  query(text: string, options?: { timeoutMs?: number | undefined }): Promise<JsonObject>;
  /** Throws a NoArchiveError, without a request, while the node's refusal is under an hour old. */
  assertArchive(): Promise<void>;
}>;

/**
 * The archive's GraphQL at `url`, by `fetch` or the app's own caller. A
 * request answered 429, 502, 503 or 504 is sent again, twice at most: a
 * quarter second, then half a second later. Throws a Fault "invalid_input"
 * for a URL that isn't https, or http on this machine, when there's no
 * caller.
 */
export function createArchive({ fetch, now = Date.now, query: caller, refusals, timeoutMs, url }: ArchiveOptions): Archive {
  const name = String(url ?? "").trim();
  const base = caller ? name : parseServiceUrl(name);

  if (base === null) throw new Fault("The archive's URL is https, or http on this machine, without a login, a query or a fragment", { code: "invalid_input", phase: "input" });

  const limit = limitOf(timeoutMs, TIMEOUT_MS);
  const post = createQuery({ fetch: fetch ?? ((input, init) => globalThis.fetch(input, init)), timeoutMs: limit, url: base, who: "The archive" });
  const remembered = new Map<string, number>();
  const kept: RefusalStore = refusals ?? {
    get: (key) => remembered.get(key) ?? null,
    put: (key, at) => {
      remembered.set(key, at);
    },
  };

  async function ask(text: string, ms: number | undefined): Promise<JsonObject> {
    if (!caller) return post(text, { timeoutMs: ms ?? limit });

    const data = await caller(text);

    if (data === null || data === undefined) return {};
    if (isJsonObject(data)) return data;

    throw new Fault("The archive's answer has no data", { code: "bad_response", phase: "read" });
  }

  return Object.freeze({
    async assertArchive() {
      let at: unknown = null;

      try {
        at = await kept.get(name);
      } catch {
        at = null;
      }

      const since = now() - Number(at);

      if (typeof at === "number" && Number.isFinite(at) && since >= 0 && since < NO_ARCHIVE_RETRY_MS) throw new NoArchiveError(name);
    },

    async query(text: string, { timeoutMs: ms }: { timeoutMs?: number | undefined } = {}) {
      try {
        return await ask(String(text), ms);
      } catch (error) {
        const message = messageOf(error);

        if (!(error instanceof NoArchiveError) && !NO_ARCHIVE.test(message)) throw error;

        try {
          await kept.put(name, now());
        } catch {
          // Not kept: the next run asks again.
        }

        throw error instanceof NoArchiveError ? error : new NoArchiveError(name, message, error);
      }
    },

    url: name,
  });
}

function originOf(url: unknown): string {
  try {
    return new URL(String(url ?? "").trim()).origin;
  } catch {
    return "";
  }
}

/** The chain ID of the network whose file lists `url` as its node or its archive, by origin, or null. */
function listedChainId(url: string): number | null {
  const origin = originOf(url);
  const net = origin ? Object.values(networks).find((n) => [n.urls.node, n.urls.archive].some((u) => originOf(u) === origin)) : undefined;

  return net ? net.chainId : null;
}

/**
 * The archive to read a network's history from: `archiveUrl`, or the node
 * when that's another chain's, by their chain IDs (settings that kept one
 * network's archive beside another's node). `chainIdOf` is the app's
 * knowledge of a URL's chain; by default, the network whose file lists it.
 * A chain that isn't known isn't another.
 */
export function historyArchiveUrl({
  archiveUrl,
  chainIdOf = listedChainId,
  nodeUrl,
}: { nodeUrl?: string | undefined; archiveUrl?: string | undefined; chainIdOf?: ((url: string) => number | null | undefined) | undefined } = {}): string {
  const node = String(nodeUrl ?? "").trim();
  const archive = String(archiveUrl ?? "").trim();

  if (!archive) return node;

  const chain = (url: string): number | null => {
    const id = chainIdOf(url);

    return typeof id === "number" && Number.isInteger(id) ? id : null;
  };
  const nodeChain = chain(node);
  const archiveChain = chain(archive);

  return nodeChain !== null && archiveChain !== null && nodeChain !== archiveChain ? node : archive;
}
