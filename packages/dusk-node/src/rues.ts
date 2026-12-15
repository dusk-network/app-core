/**
 * RUES, the node's live events: a WebSocket carries them, and an HTTP request
 * that names its session subscribes it to a topic.
 *
 * @module
 */

import { Fault, messageOf, toFault, type FaultCode, type TxHash } from "@dusk-network/primitives";

import { isJsonObject } from "./graphql.ts";
import { countOf, fieldOf, parseJsonExact } from "./json.ts";

/** An event the node sent. */
export type RuesEvent = Readonly<{
  /** The path of what it's about, in lower case: "/on/transactions:<hash>/executed". "" where the node doesn't say. */
  location: string;
  headers: Headers;
  /** Its JSON, an integer past 2^53 as text; its bytes where it isn't JSON, as a contract's event isn't. */
  payload: unknown;
}>;

/**
 * What became of a transaction that was waited for:
 * - "executed" and "failed": it's in an accepted block, which isn't final yet;
 * - "unrecognized": the node sent its event, and it doesn't say which;
 * - "timeout": nothing came in the time allowed;
 * - "unavailable": the node couldn't be listened to.
 * After the last three it may have gone through: look for it on the chain.
 */
export type TxReceipt = Readonly<
  | { status: "executed"; hash: TxHash; event: RuesEvent }
  | { status: "failed"; hash: TxHash; error: string; event: RuesEvent }
  | { status: "unrecognized"; hash: TxHash; event: RuesEvent }
  | { status: "timeout"; hash: TxHash }
  | { status: "unavailable"; hash: TxHash; reason: string }
>;

/** A block the node accepted. */
export type AcceptedBlock = Readonly<{ hash: string; height: number; timestamp: number; transactions: number }>;

const bad = (message: string, cause?: unknown): Fault => new Fault(message, { cause, code: "bad_response", phase: "read" });

const KEEP_ALIVE_MS = 30_000;

const decoder = new TextDecoder();

/** Headers as Rusk writes them, an object, or as a list of names and values. One `Headers` refuses is left out. */
function headersOf(value: unknown): Headers {
  const pairs: unknown[] = Array.isArray(value) ? value : isJsonObject(value) ? Object.entries(value) : [];
  const headers = new Headers();

  for (const pair of pairs) {
    const name = fieldOf(pair, 0);
    const content = fieldOf(pair, 1);

    try {
      if (typeof name === "string") headers.append(name, typeof content === "string" ? content : JSON.stringify(content));
    } catch {
      // Not a header's name or value.
    }
  }

  return headers;
}

function pathOf(location: string | null): string {
  try {
    return location === null ? "" : new URL(location, "https://node.invalid").pathname.toLowerCase();
  } catch {
    return "";
  }
}

function payloadOf(bytes: Uint8Array, headers: Headers, location: string): unknown {
  const explicitJson = /json/i.test(headers.get("content-type") ?? "");

  // Contract events carry opaque rkyv bytes; never sniff `{`/`[` bytes as JSON unless content-type explicitly says JSON.
  if (location.startsWith("/on/contracts:") && !explicitJson) return bytes;

  // "{" and "[", as Rusk doesn't always set content-type on non-contract JSON events.
  if (!explicitJson && bytes[0] !== 0x7b && bytes[0] !== 0x5b) return bytes;

  try {
    return parseJsonExact(decoder.decode(bytes), { strictKeys: true });
  } catch {
    return bytes;
  }
}

/**
 * The event of a WebSocket frame: the length of its headers as a
 * little-endian u32, the headers as JSON, then its data. Throws a Fault
 * "bad_response" for a frame that isn't one.
 */
export function parseRuesFrame(frame: ArrayBuffer): RuesEvent {
  const length = frame.byteLength < 4 ? Infinity : new DataView(frame).getUint32(0, true);

  if (4 + length > frame.byteLength) throw bad("The node's event is cut short");

  let given: unknown;

  try {
    given = parseJsonExact(decoder.decode(new Uint8Array(frame, 4, length)));
  } catch (cause) {
    throw bad("The node's event has headers that aren't JSON", cause);
  }

  const headers = headersOf(given);
  const location = pathOf(headers.get("content-location"));

  return Object.freeze({ headers, location, payload: payloadOf(new Uint8Array(frame, 4 + length), headers, location) });
}

function failureOf(error: unknown): string {
  const message = typeof error === "string" ? error : fieldOf(error, "message");

  return (typeof message === "string" ? message : error ? JSON.stringify(error) : "") || "The transaction failed";
}

/** What a transaction's event says became of it: Rusk's `err`, null or the error, or a `success`, in the event or its `result`. */
export function receiptOf(hash: TxHash, event: RuesEvent): TxReceipt {
  const said = [event.payload, fieldOf(event.payload, "result")].filter(isJsonObject);
  const error = said.flatMap((part) => [fieldOf(part, "err"), fieldOf(part, "error")]).find((value) => value !== undefined && value !== null);
  const success = said.map((part) => fieldOf(part, "success"));

  if (error !== undefined || success.includes(false)) return Object.freeze({ error: failureOf(error), event, hash, status: "failed" });
  if (success.includes(true) || fieldOf(event.payload, "err") === null) return Object.freeze({ event, hash, status: "executed" });

  return Object.freeze({ event, hash, status: "unrecognized" });
}

/** The block of an event of "/on/blocks/accepted", or null for any other event. */
export function acceptedBlockOf({ location, payload }: RuesEvent): AcceptedBlock | null {
  const hash = fieldOf(payload, "header", "hash");
  const height = countOf(fieldOf(payload, "header", "height"));
  const timestamp = countOf(fieldOf(payload, "header", "timestamp"));
  const transactions = fieldOf(payload, "transactions");

  if (!/^\/on\/blocks:[0-9a-f]+\/accepted$/.test(location)) return null;
  if (typeof hash !== "string" || height === null || timestamp === null) return null;

  return Object.freeze({ hash, height, timestamp, transactions: Array.isArray(transactions) ? transactions.length : 0 });
}

/** Callbacks and abort signal for receiving live RUES subscription events. */
export type Listener = {
  onEvent: (event: RuesEvent) => void;
  /** Hears once that no more events come: the node refused the topic, the socket closed, or `signal` stopped it. Not after `close()`. */
  onClose?: ((fault: Fault) => void) | undefined;
  signal?: AbortSignal | undefined;
};

/** Handle for cancelling an active RUES event subscription. */
export type Subscription = Readonly<{ close: () => void }>;

/** Opens a socket, subscribes its session with `subscribe`, and hears its events until it closes. Never throws: what fails goes to `onClose`, after this returns. */
export function listen({
  onClose,
  onEvent,
  signal,
  subscribe,
  url,
  WebSocket,
}: Listener & {
  url: string;
  WebSocket: (new (url: string) => WebSocket) | undefined;
  subscribe: (session: string, signal: AbortSignal) => Promise<void>;
}): Subscription {
  const subscribing = new AbortController();
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let socket: WebSocket | undefined;
  let subscribed = false;
  let done = false;

  const close = (): void => {
    if (done) return;

    done = true;
    clearInterval(keepAlive);
    signal?.removeEventListener("abort", onAbort);
    subscribing.abort();
    try {
      socket?.close();
    } catch {
      // Closed already.
    }
  };
  const fail = (error: unknown, code: FaultCode = "unreachable"): void => {
    if (done) return;

    close();
    onClose?.(toFault(error, { code, phase: "read" }));
  };
  const onAbort = (): void => fail(new Fault(messageOf(signal?.reason) || "Aborted", { cause: signal?.reason, code: "aborted", phase: "read" }));

  const hear = (data: unknown): void => {
    if (done) return;

    if (data instanceof ArrayBuffer) {
      let event: RuesEvent;

      try {
        event = parseRuesFrame(data);
      } catch (error) {
        return fail(error, "bad_response");
      }

      onEvent(event);
    } else if (!subscribed && typeof data === "string") {
      // The first frame names the session.
      subscribed = true;
      keepAlive = setInterval(() => {
        if (socket?.readyState === 1) socket.send("");
      }, KEEP_ALIVE_MS);
      subscribe(data, subscribing.signal).catch(fail);
    }
  };

  const open = (): void => {
    if (signal?.aborted) return queueMicrotask(onAbort);
    if (!WebSocket) return queueMicrotask(() => fail("WebSocket is unavailable in this environment", "unsupported"));

    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      socket = new WebSocket(url);
    } catch (error) {
      return queueMicrotask(() => fail(error));
    }

    socket.binaryType = "arraybuffer";
    socket.addEventListener("close", () => fail("The node closed the connection"));
    socket.addEventListener("error", () => fail("The connection to the node failed"));
    socket.addEventListener("message", (message: MessageEvent<unknown>) => hear(message.data));
  };

  open();

  return Object.freeze({ close });
}
