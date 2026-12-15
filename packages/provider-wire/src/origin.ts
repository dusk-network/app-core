/**
 * Which origins a dApp's page and the web wallet's window accept messages
 * from. Each side checks for itself, and checks `event.source` too.
 *
 * @module
 */

const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Options controlling which origins are allowed to exchange popup wire messages. */
export type PopupOriginPolicyOptions = {
  /** The page's own origin, which never takes part in a cross-origin popup. */
  selfOrigin?: string | undefined;
  /** Accept `http://localhost`, `http://127.0.0.1` and `http://[::1]`, for local development only. Default: false. */
  allowLocalHttp?: boolean | undefined;
};

/** The URL of an origin written exactly as a `MessageEvent` gives it, or null. */
function originUrl(origin: unknown): URL | null {
  if (typeof origin !== "string" || !origin || origin === "null") return null;

  try {
    const url = new URL(origin);

    return url.origin === origin && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Whether an origin is this machine's over http, written exactly: `http://localhost:4173`. */
export function isLoopbackHttpOrigin(origin: unknown): origin is string {
  const url = originUrl(origin);

  return url !== null && url.protocol === "http:" && LOCAL_HTTP_HOSTS.has(url.hostname);
}

/** Whether the other side of a popup can be this origin: https, never the page's own, and http only on this machine when that's allowed. */
export function isAllowedPopupOrigin(origin: unknown, { allowLocalHttp, selfOrigin }: PopupOriginPolicyOptions = {}): origin is string {
  const url = originUrl(origin);

  if (!url || (selfOrigin && origin === selfOrigin)) return false;

  return url.protocol === "https:" || (allowLocalHttp === true && isLoopbackHttpOrigin(origin));
}

/**
 * The wallet's policy for dApps' origins: those on this machine over http
 * only while the wallet itself is served that way, so never in production.
 */
export const popupOriginPolicy = (selfOrigin: string): Readonly<{ selfOrigin: string; allowLocalHttp: boolean }> =>
  Object.freeze({ allowLocalHttp: isLoopbackHttpOrigin(selfOrigin), selfOrigin });

/** Whether the wallet's window accepts the page that opened it, by the message's origin. Check `event.source` against `window.opener` too. */
export const isAllowedOpenerOrigin = (origin: unknown, selfOrigin: string, allowLocalHttp = false): origin is string =>
  isAllowedPopupOrigin(selfOrigin, { allowLocalHttp }) && isAllowedPopupOrigin(origin, { allowLocalHttp, selfOrigin });

/** The web wallet's connect page, checked, with the origin its messages come from. Throws a TypeError that says what's wrong with it. */
export function resolveWalletConnectUrl(connectUrl: string, opts: PopupOriginPolicyOptions = {}): { connectUrl: string; walletOrigin: string } {
  if (typeof connectUrl !== "string" || !connectUrl.trim()) throw new TypeError("connectUrl must be a non-empty URL string");

  let url: URL;

  try {
    url = new URL(connectUrl);
  } catch {
    throw new TypeError(`Invalid connectUrl: ${connectUrl}`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") throw new TypeError(`Disallowed connectUrl scheme: ${url.protocol}`);
  if (url.username || url.password) throw new TypeError("connectUrl must not contain credentials");
  if (url.search || url.hash) throw new TypeError("connectUrl must not include query parameters or fragments");
  if (!url.pathname || url.pathname === "/") throw new TypeError("connectUrl must point to an isolated connect document path (e.g. /connect.html)");
  if (!isAllowedPopupOrigin(url.origin, opts)) throw new TypeError(`Disallowed web wallet origin: ${url.origin}`);

  return { connectUrl: url.href, walletOrigin: url.origin };
}
