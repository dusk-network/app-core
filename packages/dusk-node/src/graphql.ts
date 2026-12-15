/**
 * GraphQL as Rusk answers it, on a node and on an archive.
 *
 * @module
 */

import { Fault, messageOf } from "@dusk-network/primitives";

import { ask, faultOf, limitOf, ruskWordsOf, type ReadOptions, type TextFetch } from "./http.ts";
import { fieldOf, parseJsonExact } from "./json.ts";

/** An object of parsed JSON, whose fields are to be checked. */
export type JsonObject = Readonly<Record<string, unknown>>;

/** Type guard checking whether `value` is a non-null, non-array JSON object. */
export const isJsonObject = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);

/** Sends a GraphQL document and gives its data. */
export type Query = (text: string, options?: ReadOptions) => Promise<JsonObject>;

/**
 * A GraphQL query to the Rusk at `url`, sent as plain text, so that a
 * browser sends it without asking first. An integer past 2^53 is text in the
 * answer. `who` names the other side in errors.
 */
export function createQuery({ fetch, timeoutMs, url, who }: { url: string; fetch: TextFetch; timeoutMs: number; who: string }): Query {
  return async (text, options = {}) => {
    const answer = await ask({
      fetch,
      init: { body: String(text), headers: { "Content-Type": "text/plain" }, method: "POST" },
      read: (response) => response.text(),
      signal: options.signal,
      timeoutMs: limitOf(options.timeoutMs, timeoutMs),
      url: `${url}/on/graphql/query`,
      who,
    });
    const { status } = answer;
    const failed = answer.ok ? null : faultOf(status, ruskWordsOf(answer.text), `${who} answers with HTTP ${status}`);
    let body: unknown;

    try {
      body = parseJsonExact(answer.ok ? answer.body : answer.text);
    } catch (cause) {
      throw failed ?? new Fault(`${who}'s answer isn't JSON`, { cause, code: "bad_response", phase: "read" });
    }

    // GraphQL's errors first: a node may answer them with an error status.
    const errors = Array.isArray(body) ? body : fieldOf(body, "errors");

    if (Array.isArray(errors) && errors.length) {
      throw new Fault(errors.map((error: unknown) => messageOf(error)).join("; "), { code: "refused", detail: { status }, phase: "read" });
    }
    if (failed) throw failed;

    const data = fieldOf(body, "data");

    if (isJsonObject(data)) return data;
    if (isJsonObject(body)) return body;
    if (body === null) return {};

    throw new Fault(`${who}'s answer has no data`, { code: "bad_response", phase: "read" });
  };
}
