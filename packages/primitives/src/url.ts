/**
 * The addresses of the services an app talks to.
 *
 * @module
 */

/** This machine, which a browser trusts over http. A page's own origin has a stricter rule, in provider-wire. */
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

/**
 * A service's base URL without a slash at its end, or null: https, or http
 * on this machine alone, with no credentials, query or fragment, so a path
 * can follow it.
 */
export function parseServiceUrl(value: unknown): string | null {
  if (typeof value !== "string" || /[?#]/.test(value)) return null;

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.test(url.hostname))) return null;
  if (url.username || url.password) return null;

  return url.href.replace(/\/+$/, "");
}
