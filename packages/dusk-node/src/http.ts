/**
 * One request to a node or an archive: its time limit, its retries, and its
 * failure as a `Fault`.
 *
 * @module
 */

import { Fault, messageOf, toFault } from "@dusk-network/primitives";

import { fieldOf, parseJsonExact } from "./json.ts";

/** Minimal HTTP response needed by GraphQL/text callers (accepts both standard `Response` and lightweight mocks). */
export type TextResponse = { ok: boolean; status: number; headers?: Pick<Headers, "get">; text(): Promise<string> };

/** Fetch adapter returning a `TextResponse`, used by GraphQL and archive clients. */
export type TextFetch = (url: string, init: RequestInit) => Promise<TextResponse>;

/** What a client sends its requests with: the page's `fetch`, or one that batches contract reads (`createMulticallFetch`). */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Per-request abort signal and timeout options for node HTTP calls. */
export type ReadOptions = {
  /** Stops the read, which then throws a `Fault` "aborted" with the reason's message. */
  signal?: AbortSignal | undefined;
  /** How long one attempt may take in milliseconds, its body included. */
  timeoutMs?: number | undefined;
};

/** Answers a read is sent again for, a quarter, then half a second later. */
const BUSY: ReadonlySet<number> = new Set([429, 502, 503, 504]);
const ATTEMPTS = 3;
const RETRY_MS = 250;

/** The longest a timer waits: past it, it fires at once. */
export const LONGEST_MS: number = 2 ** 31 - 1;

/** A time limit as given, or `otherwise`. Throws a Fault for what isn't a time. */
export function limitOf(ms: number | undefined, otherwise: number): number {
  if (ms === undefined) return otherwise;
  if (typeof ms !== "number" || !(ms > 0)) throw new Fault("A time limit is a positive number of milliseconds", { code: "invalid_input", phase: "input" });

  return Math.min(ms, LONGEST_MS);
}

type Exchange<T, R extends TextResponse = Response> = {
  /** Who answers, at the start of a message: "The node". */
  who: string;
  fetch: (url: string, init: RequestInit) => Promise<R>;
  url: string;
  init: RequestInit;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  /** Reads an answer that isn't an error. */
  read: (response: R) => Promise<T>;
};

type Failure = {
  ok: false;
  status: number;
  detail: { status: number; nodeCode?: string; retryable?: boolean; retryAfter?: number };
  json: unknown;
  words: string;
};

/** An answer with its body read. */
export type Answer<T> = { ok: true; status: number; body: T } | Failure;

const abortedBy = (signal: AbortSignal): Fault => new Fault(messageOf(signal.reason) || "Aborted", { cause: signal.reason, code: "aborted", phase: "read" });

/** Settles as `work` does, unless the signal or the time limit comes first, whether or not `work` heeds the signal it's given. */
export async function within<T>(work: (signal: AbortSignal) => Promise<T>, { signal, timeoutMs, who }: Pick<Exchange<T>, "signal" | "timeoutMs" | "who">): Promise<T> {
  if (signal?.aborted) throw abortedBy(signal);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = (): void => {};

  try {
    return await new Promise<T>((resolve, reject) => {
      const stop = (fault: Fault): void => {
        reject(fault);
        controller.abort(fault);
      };

      timer = setTimeout(() => stop(new Fault(`${who} didn't answer within ${Math.round(timeoutMs / 100) / 10} s`, { code: "timeout", phase: "read" })), timeoutMs);
      onAbort = () => {
        if (signal) stop(abortedBy(signal));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      work(controller.signal).then(resolve, (error: unknown) => reject(toFault(error, { code: "unreachable", phase: "read" })));
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Sends a read, again while the other side is busy, each attempt within the time limit. Any other answer is the caller's to judge. */
export async function ask<T, R extends TextResponse = Response>({ fetch, init, read, url, ...limits }: Exchange<T, R>): Promise<Answer<T>> {
  for (let attempt = 1; ; attempt++) {
    const answer = await within<Answer<T>>(async (signal) => {
      const response = await fetch(url, { ...init, signal });

      return response.ok
        ? { body: await read(response), ok: true, status: response.status }
        : failureOf(response, await response.text().catch(() => ""));
    }, limits);

    if (answer.ok || attempt === ATTEMPTS || !BUSY.has(answer.status)) return answer;

    await within(() => new Promise<void>((resolve) => setTimeout(resolve, RETRY_MS * 2 ** (attempt - 1))), { ...limits, timeoutMs: LONGEST_MS });
  }
}

/** Preserve the node's classification separately from the client's stable Fault codes. */
function failureOf({ headers, status }: TextResponse, text: string): Failure {
  let json: unknown;
  try {
    json = parseJsonExact(text);
  } catch {
    // Older nodes answer in plain text and gateways may send HTML.
  }

  const detail: Failure["detail"] = { status };
  const code = headers?.get("Rusk-Error-Code") || fieldOf(json, "code");
  const retryable = fieldOf(json, "retryable");
  const seconds = headers?.get("Retry-After");
  if (typeof code === "string" && code) detail.nodeCode = code;
  if (typeof retryable === "boolean") detail.retryable = retryable;
  if (seconds && /^\d+$/.test(seconds) && Number.isSafeInteger(Number(seconds))) detail.retryAfter = Number(seconds);

  const error = fieldOf(json, "error");
  const words = typeof error === "string" && error ? error : /^\s*</.test(text) ? "" : text.trim();

  return { detail, json, ok: false, status, words };
}

/**
 * An error's answer as a Fault, in the other side's words where it has any:
 * "busy" where it still was after every attempt, "refused" where it says
 * why, else "http". Rusk says "Internal server error" of everything that
 * fails inside it, a contract's panic included, so that's no refusal.
 */
export function faultOf({ detail, status, words }: Failure, otherwise: string): Fault {
  const code = BUSY.has(status) ? "busy" : words && !/^Internal server error$/i.test(words) ? "refused" : "http";

  return new Fault(words || otherwise, { code, detail, phase: "read" });
}
