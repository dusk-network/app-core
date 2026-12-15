/** Single controllable provider fixture used across all Connect tests. */
export function createMockProvider(opts) {
  const listeners = new Map();
  const calls = [];
  let isAuthorized = opts.initialAuthorized ?? false;
  let chainId = opts.initialChainId ?? null;
  let node = opts.initialNode ?? null;
  let profiles = opts.initialProfiles ?? [];
  let handler =
    opts.handler ??
    ((req) => {
      if (req.method === "dusk_getCapabilities") {
        return {
          provider: opts.rdns ?? "mock-wallet",
          methods: [
            "dusk_getCapabilities",
            "dusk_profiles",
            "dusk_requestProfiles",
            "dusk_chainId",
            "dusk_switchNetwork",
            "dusk_getPublicBalance",
            "dusk_estimateGas",
            "dusk_sendTransaction",
            "dusk_signMessage",
            "dusk_signTypedData",
            "dusk_signAuth",
            "dusk_disconnect",
          ],
          ...(isAuthorized && chainId ? { chainId } : {}),
          ...(isAuthorized && node ? { nodeUrl: node.nodeUrl, networkName: node.networkName } : {}),
        };
      }
      if (req.method === "dusk_profiles") return isAuthorized ? [...profiles] : [];
      if (req.method === "dusk_chainId") return isAuthorized ? chainId : null;
      if (req.method === "dusk_disconnect") {
        isAuthorized = false;
        profiles = [];
        chainId = null;
        node = null;
        return true;
      }
      return null;
    });
  const info = Object.freeze({
    uuid: opts.uuid,
    name: opts.name ?? `Wallet ${opts.uuid}`,
    icon: opts.icon ?? "",
    rdns: (opts.rdns ?? `test.${opts.uuid}`).toLowerCase(),
    transport: opts.transport ?? "extension",
  });
  const provider = {
    isDusk: true,
    get isAuthorized() {
      return isAuthorized;
    },
    get chainId() {
      return chainId;
    },
    get node() {
      return node;
    },
    get profiles() {
      return profiles;
    },
    async request(req) {
      calls.push(req);
      return await handler(req);
    },
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
  };
  const emit = (event, payload) => {
    for (const fn of [...(listeners.get(event) ?? [])]) fn(payload);
  };
  return {
    detail: Object.freeze({ info, provider }),
    provider,
    info,
    calls,
    setState(next) {
      if (next.isAuthorized !== undefined) isAuthorized = next.isAuthorized;
      if (next.chainId !== undefined) chainId = next.chainId;
      if (next.node !== undefined) node = next.node;
      if (next.profiles !== undefined) profiles = next.profiles;
    },
    emit,
    setHandler(fn) {
      handler = fn;
    },
  };
}
/** Valid 96-byte Base58 Moonlight test account (`0x11` repeated 96 times). */
export const SAMPLE_ACCOUNT_HEX = `0x${"11".repeat(96)}`;
export const SAMPLE_CONTRACT_ID = `0x${"ab".repeat(32)}`;
export const SAMPLE_TX_HASH = "cd".repeat(32);
