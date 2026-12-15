import assert from "node:assert/strict";
import vm from "node:vm";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, it, mock } from "node:test";
import { SAMPLE_ACCOUNT_HEX, SAMPLE_CONTRACT_ID, SAMPLE_TX_HASH, createMockProvider } from "./fixture.js";
import { assertFields, matching, stubGlobal } from "./helpers.js";
import {
  createDriverCache,
  createDuskApp,
  createDuskContract,
  createDuskNodeClient,
  createDuskWallet,
  encodeDriverJson,
  fetchWasmDataDriver,
  hexToAccount,
  loadWasmDataDriver,
} from "@dusk-network/connect";

const driverUrl = new URL("../../../test/fixtures/drivers/optimism_portal_dd_opt.wasm", import.meta.url);
const ACCT_0 = hexToAccount(SAMPLE_ACCOUNT_HEX);
function makeFakeRuesFrame(headers, bodyObj) {
  const enc = new TextEncoder();
  const hBytes = enc.encode(JSON.stringify(headers));
  const bBytes = enc.encode(JSON.stringify(bodyObj));
  const buf = new ArrayBuffer(4 + hBytes.length + bBytes.length);
  new DataView(buf).setUint32(0, hBytes.length, true);
  new Uint8Array(buf, 4, hBytes.length).set(hBytes);
  new Uint8Array(buf, 4 + hBytes.length).set(bBytes);
  return buf;
}

describe("node, driver cache, and contract/app architecture", () => {
  it("node client validates immutable baseUrl, retries feeder, and parses lossless u64 balances & gas", async () => {
    assert.throws(() => createDuskNodeClient({ baseUrl: "http://evil.com" }), TypeError);
    let callCount = 0;
    const fetchMock = mock.fn(async (input, init) => {
      const url = String(input);
      if (url.includes("/on/contracts:")) {
        callCount++;
        const headers = new Headers(init?.headers);
        if (callCount === 1) return new Response("missing feed", { status: 500 });
        assert.equal(headers.get("Rusk-feeder"), "true");
        return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
      }
      if (url.endsWith("/status")) {
        return new Response('{"balance":18446744073709551615,"nonce":99}', { status: 200 });
      }
      if (url.endsWith("/on/blocks/gas-price")) {
        return new Response('{"average":1,"max":10,"median":2,"min":1}', { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    const node = createDuskNodeClient({
      baseUrl: "https://testnet.nodes.dusk.network/",
      fetch: fetchMock,
    });
    assert.equal(node.baseUrl, "https://testnet.nodes.dusk.network");
    const out = await node.contractCall(SAMPLE_CONTRACT_ID, "balance", new Uint8Array([1]));
    assert.deepEqual([...out], [9, 8, 7]);
    const bal = await node.getPublicBalance(ACCT_0);
    assert.deepEqual(bal, { value: "18446744073709551615", nonce: "99" });
    const gas = await node.getGasPrice({ maxTransactions: 50 });
    assert.deepEqual(gas, { average: "1", max: "10", median: "2", min: "1" });
    for (const malformed of [
      '{"balance":1e9,"nonce":1}',
      '{"balance":12.5,"nonce":1}',
      '{"balance":1,"balance":2}',
      '{"balance":18446744073709551616}',
    ]) {
      const badNode = createDuskNodeClient({
        baseUrl: "https://testnet.nodes.dusk.network",
        fetch: mock.fn(async () => new Response(malformed, { status: 200 })),
      });
      await assert.rejects(badNode.getPublicBalance(ACCT_0));
    }
  });
  it("node.waitForTx returns discriminated receipts (executed, failed, timeout, unavailable) and respects AbortSignal", async () => {
    const node = createDuskNodeClient({
      baseUrl: "https://testnet.nodes.dusk.network",
      fetch: mock.fn(async () => new Response("", { status: 200 })),
    });
    // Unavailable when WebSocket missing
    stubGlobal("WebSocket", undefined);
    assertFields(await node.waitForTx(SAMPLE_TX_HASH), {
      status: "unavailable",
      hash: SAMPLE_TX_HASH,
    });
    // AbortSignal rejects immediately
    const ac = new AbortController();
    ac.abort(new Error("user-cancel"));
    await assert.rejects(node.waitForTx(SAMPLE_TX_HASH, { signal: ac.signal }), /user-cancel/);
    // Mock WebSocket for executed & failed events
    class FakeWebSocket {
      url;
      static OPEN = 1;
      readyState = 1;
      binaryType = "arraybuffer";
      listeners = new Map();
      constructor(url) {
        this.url = url;
        queueMicrotask(() => this.emit("message", { data: "session-123" }));
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      emit(type, ev) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
      }
      send() {}
      close() {}
    }
    let lastWs = null;
    stubGlobal(
      "WebSocket",
      class extends FakeWebSocket {
        constructor(url) {
          super(url);
          lastWs = this;
        }
      }
    );
    const pExec = node.waitForTx(SAMPLE_TX_HASH, { timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 10));
    lastWs.emit("message", {
      data: makeFakeRuesFrame(
        [
          ["content-location", `/on/transactions:${SAMPLE_TX_HASH}/Executed`],
          ["content-type", "application/json"],
        ],
        { err: null }
      ),
    });
    assertFields(await pExec, { status: "executed", hash: SAMPLE_TX_HASH });
    const pFail = node.waitForTx(SAMPLE_TX_HASH, { timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 10));
    lastWs.emit("message", {
      data: makeFakeRuesFrame(
        [
          ["content-location", `/on/transactions:${SAMPLE_TX_HASH}/Executed`],
          ["content-type", "application/json"],
        ],
        { err: "Out of gas" }
      ),
    });
    assertFields(await pFail, {
      status: "failed",
      hash: SAMPLE_TX_HASH,
      error: "Out of gas",
    });
  });
  it(
    "verifies the actual driver before instantiation and isolates cache entries by pin",
    { skip: !process.env.CI && !existsSync(driverUrl) },
    async () => {
      const url = "driver.wasm";
      const bytes = Uint8Array.from(readFileSync(driverUrl)).buffer;
      const sha256 = "9220bf0e96f8d1d20ae8c56459c75d402045bb0fa63851b9413c7db57749b360";
      const fetch = mock.fn(async () => new Response(bytes));
      const cache = createDriverCache();
      const instantiate = mock.method(WebAssembly, "instantiate");
      const unpinned = await cache.get(url, { fetch });
      const correct = cache.get(url, { fetch, sha256 });
      assert.equal(cache.get(url, { fetch, sha256: sha256.toUpperCase() }), correct);
      const pinned = await correct;
      assert.notEqual(pinned, unpinned);
      assert.equal(pinned.getVersion(), unpinned.getVersion());
      assert.equal(pinned.encodeOutputFn, undefined);
      assert.ok(pinned.getSchema() instanceof Object);
      const addr = Array.from({ length: 20 }, (_, i) => 0xa0 + i);
      const input = pinned.encodeInputFn("disputeGameBlacklist", encodeDriverJson(addr));
      assert.deepEqual([...input], addr);
      assert.deepEqual(pinned.decodeInputFn("disputeGameBlacklist", input), addr);
      for (const n of [42n, 9007199254740993n, 18446744073709551615n]) {
        const out = new Uint8Array(32);
        out.set(addr, 0);
        new DataView(out.buffer).setBigUint64(24, n, true);
        const decoded = pinned.decodeOutputFn("provenWithdrawals", out);
        assert.equal(String(decoded[1]), String(n));
        if (n > 9007199254740991n) assert.equal(typeof decoded[1], "string");
      }
      assert.throws(() => pinned.encodeInputFn("no_fn", "null"), /unknown fn/);
      for (const bad of [null, "", false, "f".repeat(63)]) {
        await assert.rejects(cache.get(url, { fetch, sha256: bad }), TypeError);
      }
      assert.equal(fetch.mock.callCount(), 2);
      for (let retry = 0; retry < 2; retry++) {
        await assert.rejects(cache.get(url, { fetch, sha256: "0".repeat(64) }), /SHA-256 mismatch/);
      }
      assert.equal(fetch.mock.callCount(), 4);
      const invalid = { sha256: "f".repeat(64) };
      await assert.rejects(loadWasmDataDriver(bytes, invalid), /SHA-256 mismatch/);
      await assert.rejects(fetchWasmDataDriver(url, { ...invalid, fetch }), /SHA-256 mismatch/);
      // Verify private copy TOCTOU safety and cross-realm ArrayBuffer digest handling (e.g. jsdom).
      const mutable = new Uint8Array(bytes.slice(0));
      const realDigest = crypto.subtle.digest.bind(crypto.subtle);
      const digestSpy = mock.method(crypto.subtle, "digest", async (alg, data) => {
        mutable.fill(0);
        const raw = new Uint8Array(await realDigest(alg, data));
        return vm.runInNewContext(`new Uint8Array([${[...raw].join(",")}]).buffer`);
      });
      const isolated = await loadWasmDataDriver(mutable, { sha256 });
      isolated.init?.();
      assert.equal(isolated.getVersion(), pinned.getVersion());
      digestSpy.mock.restore();
      assert.throws(
        () => createDuskContract({ contractId: SAMPLE_CONTRACT_ID, driver: pinned, driverSha256: sha256 }),
        TypeError
      );
      // Verify createDuskContract and createDuskApp.preloadDrivers enforce and reuse driverSha256.
      const app = createDuskApp({
        nodeUrl: "https://testnet.nodes.dusk.network",
        fetch,
        contracts: {
          pinned: { contractId: SAMPLE_CONTRACT_ID, driverUrl: url, driverSha256: sha256 },
        },
      });
      await app.preloadDrivers();
      assert.equal(fetch.mock.callCount(), 6);
      assert.equal(await app.contract("pinned").version(), pinned.getVersion());
      assert.notEqual(await app.drivers.get(url, { fetch, sha256 }), undefined);
      assert.equal(fetch.mock.callCount(), 6);
      await assert.rejects(
        createDuskContract({
          contractId: SAMPLE_CONTRACT_ID,
          driverUrl: url,
          driverSha256: "0".repeat(64),
          fetch,
        }).version(),
        /SHA-256 mismatch/
      );
      app.destroy();
      stubGlobal("crypto", undefined);
      await assert.rejects(cache.get("other.wasm", { fetch, sha256 }));
      assert.equal(instantiate.mock.callCount(), 4);
      assert.equal(await cache.get(url, { fetch }), unpinned);
      assert.equal(await cache.get(url, { fetch, sha256 }), pinned);
    }
  );
  it("driver cache evicts transient 503 failures and encodeDriverJson writes bare bigints", async () => {
    assert.equal(
      encodeDriverJson({ amount: 18446744073709551615n, label: "123", items: [1n, 2] }),
      '{"amount":18446744073709551615,"label":"123","items":[1,2]}'
    );
    let attempts = 0;
    const fetchMock = mock.fn(async () => {
      attempts++;
      return new Response("gateway unavailable", { status: 503 });
    });
    const cache = createDriverCache();
    await assert.rejects(cache.get("https://example.com/d.wasm", { fetch: fetchMock }), /503/);
    // Retry MUST re-fetch (never pinned in cache after 503)!
    await assert.rejects(cache.get("https://example.com/d.wasm", { fetch: fetchMock }), /503/);
    assert.equal(attempts, 2);
  });
  it("createDuskApp keeps read node immutable across wallet switches and pins expected context on write", async () => {
    const fakeDriver = {
      encodeInputFn: (_fn, json) => new TextEncoder().encode(json),
      decodeInputFn: () => null,
      decodeOutputFn: (_fn, bytes) => JSON.parse(new TextDecoder().decode(bytes)),
      decodeEvent: () => null,
      getSchema: () => ({ ok: true }),
      getVersion: () => "1.0.0",
    };
    const readUrls = [];
    const fetchMock = mock.fn(async (input) => {
      readUrls.push(String(input));
      return new Response(new TextEncoder().encode('{"ok":true}'), { status: 200 });
    });
    const ext = createMockProvider({
      uuid: "ext-1",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialNode: { chainId: "dusk:2", nodeUrl: "https://testnet.nodes.dusk.network" },
      initialProfiles: [{ profileId: `account:0:${ACCT_0}`, account: ACCT_0 }],
      handler: (req) => {
        if (req.method === "dusk_sendTransaction") return { hash: SAMPLE_TX_HASH, nonce: "3" };
        return null;
      },
    });
    const wallet = createDuskWallet({ provider: ext.provider, autoRefresh: false });
    const app = createDuskApp({
      nodeUrl: "https://app-pinned.nodes.dusk.network",
      wallet,
      fetch: fetchMock,
      contracts: {
        demo: {
          contractId: "AB".repeat(32), // Uppercase hex works!
          driver: fakeDriver,
        },
      },
    });
    // Wallet switches to Mainnet, but app.node MUST remain pinned to app-pinned.nodes.dusk.network!
    ext.setState({
      chainId: "dusk:1",
      node: { chainId: "dusk:1", nodeUrl: "https://nodes.dusk.network" },
    });
    ext.emit("chainChanged", "dusk:1");
    const demo = app.contract("demo");
    assert.equal(demo.contractId, SAMPLE_CONTRACT_ID);
    assert.deepEqual(await demo.read("status", { amount: 5n }), { ok: true });
    assert.ok(readUrls[0].includes("https://app-pinned.nodes.dusk.network/on/contracts:"));
    const handle = await demo.write("ping", { n: 1n });
    assert.equal(handle.hash, SAMPLE_TX_HASH);
    assert.deepEqual(ext.calls.at(-1)?.expected, { chainId: "dusk:1", account: ACCT_0 });
    // Partial or empty explicit expected merges with captured defaults (never wipes chainId or account!)
    await demo.write("ping", { n: 2n }, { expected: { account: ACCT_0 } });
    assert.deepEqual(ext.calls.at(-1)?.expected, { chainId: "dusk:1", account: ACCT_0 });
    await demo.write("ping", { n: 3n }, { expected: {} });
    assert.deepEqual(ext.calls.at(-1)?.expected, { chainId: "dusk:1", account: ACCT_0 });
    // Direct createDuskContract works standalone too
    const standalone = createDuskContract({ contractId: SAMPLE_CONTRACT_ID, driver: fakeDriver });
    assert.equal(await standalone.version(), "1.0.0");
    app.destroy();
    wallet.destroy();
  });
  it("blocks contract.write() dispatch if provider switches, disconnects, or autoConnect fails during prepare()", async () => {
    const ACCT_1 = hexToAccount(`0x${"22".repeat(96)}`);
    const profileA = { profileId: `account:0:${ACCT_0}`, account: ACCT_0 };
    const profileB = { profileId: `account:1:${ACCT_1}`, account: ACCT_1 };
    const net = { chainId: "dusk:2", nodeUrl: "https://testnet.nodes.dusk.network", networkName: "Testnet" };
    // Controlled async driver loader so we can mutate wallet state mid-prepare().
    let releaseDriver;
    const baseDriver = {
      encodeInputFn: (_fn, json) => new TextEncoder().encode(json),
      decodeInputFn: () => null,
      decodeOutputFn: () => null,
      decodeEvent: () => null,
      getSchema: () => ({}),
      getVersion: () => "1.0.0",
    };
    const driverCache = {
      get: () =>
        new Promise((resolve) => {
          releaseDriver = resolve;
        }),
      clear: () => {},
    };
    // 1. Provider switches A -> B during prepare(), even when BOTH expose identical account & chain.
    const provA = createMockProvider({
      uuid: "prov-a",
      rdns: "wallet.a",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialNode: net,
      initialProfiles: [profileA],
      handler: (req) => (req.method === "dusk_sendTransaction" ? { hash: SAMPLE_TX_HASH } : null),
    });
    const provB = createMockProvider({
      uuid: "prov-b",
      rdns: "wallet.b",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialNode: net,
      initialProfiles: [profileA],
      handler: (req) => (req.method === "dusk_sendTransaction" ? { hash: SAMPLE_TX_HASH } : null),
    });
    const w1 = createDuskWallet({ providers: [provA.detail, provB.detail], autoRefresh: false, storageKey: null });
    w1.selectProvider("prov-a");
    const c1 = createDuskContract({
      contractId: SAMPLE_CONTRACT_ID,
      driverUrl: "https://example.com/driver.wasm",
      driverCache,
      wallet: w1,
    });
    const pSwitch = c1.write("ping");
    await Promise.resolve();
    w1.selectProvider("prov-b");
    releaseDriver(baseDriver);
    await assert.rejects(pSwitch, matching({ reason: "provider_changed", submission: "not_sent" }));
    assert.equal(provA.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    assert.equal(provB.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    // 2. Wallet disconnects during prepare() -> never dispatches.
    const pDisc = c1.write("ping");
    await Promise.resolve();
    provB.setState({ isAuthorized: false, profiles: [] });
    provB.emit("disconnect");
    releaseDriver(baseDriver);
    await assert.rejects(pDisc, matching({ reason: "session_changed", submission: "not_sent" }));
    assert.equal(provB.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    // 3. Account or chain changes during prepare() -> never dispatches.
    provB.setState({ isAuthorized: true, chainId: "dusk:2", node: net, profiles: [profileA] });
    provB.emit("profilesChanged", [profileA]);
    const pAcct = c1.write("ping");
    await Promise.resolve();
    provB.setState({ isAuthorized: true, chainId: "dusk:2", node: net, profiles: [profileB] });
    provB.emit("profilesChanged", [profileB]);
    releaseDriver(baseDriver);
    await assert.rejects(pAcct, matching({ reason: "context_changed", submission: "not_sent" }));
    assert.equal(provB.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    const pChain = c1.write("ping");
    await Promise.resolve();
    provB.setState({
      isAuthorized: true,
      chainId: "dusk:1",
      node: { chainId: "dusk:1", nodeUrl: "https://nodes.dusk.network", networkName: "Mainnet" },
      profiles: [profileB],
    });
    provB.emit("chainChanged", "dusk:1");
    releaseDriver(baseDriver);
    await assert.rejects(pChain, matching({ reason: "context_changed", submission: "not_sent" }));
    assert.equal(provB.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    // 3b. Continuity checks after ensureChain() catch provider switch, disconnect, and account switch!
    const mainnet = { chainId: "dusk:1", nodeUrl: "https://nodes.dusk.network", networkName: "Mainnet" };
    for (const mode of ["provider", "disconnect", "account"]) {
      const p1 = createMockProvider({
        uuid: "ens-a",
        rdns: "wallet.ensa",
        initialAuthorized: true,
        initialChainId: "dusk:2",
        initialNode: net,
        initialProfiles: [profileA],
        handler: (req) => {
          if (req.method === "dusk_switchNetwork") {
            if (mode === "account") {
              p1.setState({ isAuthorized: true, chainId: "dusk:1", node: mainnet, profiles: [profileB] });
              p1.emit("profilesChanged", [profileB]);
            }
            return mainnet;
          }
          if (req.method === "dusk_sendTransaction") return { hash: SAMPLE_TX_HASH };
          return null;
        },
      });
      const p2 = createMockProvider({
        uuid: "ens-b",
        rdns: "wallet.ensb",
        initialAuthorized: true,
        initialChainId: "dusk:1",
        initialNode: mainnet,
        initialProfiles: [profileA],
        handler: (req) => (req.method === "dusk_sendTransaction" ? { hash: SAMPLE_TX_HASH } : null),
      });
      const wEns = createDuskWallet({ providers: [p1.detail, p2.detail], autoRefresh: false, storageKey: null });
      wEns.selectProvider("ens-a");
      const cEns = createDuskContract({
        contractId: SAMPLE_CONTRACT_ID,
        driver: baseDriver,
        wallet: wEns,
        chain: { chainId: "dusk:1" },
      });
      if (mode === "provider") {
        const origEnsure = wEns.ensureChain.bind(wEns);
        const spy = mock.method(wEns, "ensureChain", async (target) => {
          const res = await origEnsure(target);
          wEns.selectProvider("ens-b");
          return res;
        });
        await assert.rejects(
          cEns.write("ping"),
          matching({
            reason: "provider_changed",
            message: "Wallet provider changed while switching network",
          })
        );
        spy.mock.restore();
      } else if (mode === "disconnect") {
        const origEnsure = wEns.ensureChain.bind(wEns);
        const spy = mock.method(wEns, "ensureChain", async (target) => {
          const res = await origEnsure(target);
          p1.setState({ isAuthorized: false, profiles: [] });
          p1.emit("disconnect");
          return res;
        });
        await assert.rejects(
          cEns.write("ping"),
          matching({
            reason: "session_changed",
            message: "Wallet disconnected or locked while switching network",
          })
        );
        spy.mock.restore();
      } else {
        await assert.rejects(
          cEns.write("ping"),
          matching({
            reason: "context_changed",
            message: "Connected wallet account changed while switching network",
          })
        );
      }
      assert.equal(p1.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
      assert.equal(p2.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
      wEns.destroy();
    }
    // 4. autoConnect: true followed by unauthorized empty connect() -> rejects unauthorized, never dispatches.
    const unauth = createMockProvider({
      uuid: "prov-unauth",
      rdns: "wallet.unauth",
      handler: (req) => {
        if (req.method === "dusk_requestProfiles") return [];
        if (req.method === "dusk_sendTransaction") return { hash: SAMPLE_TX_HASH };
        return null;
      },
    });
    const w2 = createDuskWallet({ provider: unauth.provider, autoRefresh: false, storageKey: null });
    const c2 = createDuskContract({ contractId: SAMPLE_CONTRACT_ID, driver: baseDriver, wallet: w2 });
    await assert.rejects(
      c2.write("ping", undefined, { autoConnect: true }),
      matching({
        reason: "unauthorized",
        submission: "not_sent",
      })
    );
    assert.equal(unauth.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    // 4b. Rejected ensureChain, invalid expected, and driver encoding failures ALL carry submission: "not_sent"
    const pSwitchReject = createMockProvider({
      uuid: "prov-sw-rej",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialNode: net,
      initialProfiles: [profileA],
      handler: (req) => {
        if (req.method === "dusk_switchNetwork") throw { code: 4001, message: "User rejected switch" };
        if (req.method === "dusk_sendTransaction") return { hash: SAMPLE_TX_HASH };
        return null;
      },
    });
    const wPre = createDuskWallet({ provider: pSwitchReject.provider, autoRefresh: false, storageKey: null });
    const cSwitchFail = createDuskContract({
      contractId: SAMPLE_CONTRACT_ID,
      driver: {
        ...baseDriver,
        encodeInputFn: () => {
          throw new Error("bad driver encoding");
        },
      },
      wallet: wPre,
    });
    await assert.rejects(
      cSwitchFail.write("ping", undefined, { chain: { chainId: "dusk:1" } }),
      matching({
        reason: "user_rejected",
        submission: "not_sent",
      })
    );
    for (const badExpected of [{ chainId: "invalid" }, null, false, 0, ""]) {
      await assert.rejects(
        cSwitchFail.write("ping", undefined, { expected: badExpected }),
        matching({
          reason: "invalid_params",
          submission: "not_sent",
        })
      );
    }
    await assert.rejects(
      cSwitchFail.write("ping"),
      matching({
        reason: "internal",
        submission: "not_sent",
      })
    );
    assert.equal(pSwitchReject.calls.filter((c) => c.method === "dusk_sendTransaction").length, 0);
    wPre.destroy();
    // 5. Post-dispatch H1 continuity still preserves completed hash if provider switches after dispatch!
    let finishSend;
    provA.setHandler((req) =>
      req.method === "dusk_sendTransaction"
        ? new Promise((r) => {
            finishSend = r;
          })
        : null
    );
    w1.selectProvider("prov-a");
    const cFast = createDuskContract({ contractId: SAMPLE_CONTRACT_ID, driver: baseDriver, wallet: w1 });
    const pSent = cFast.write("ping");
    await new Promise((r) => setTimeout(r, 0));
    w1.selectProvider("prov-b");
    finishSend({ hash: SAMPLE_TX_HASH, nonce: "7" });
    assertFields(await pSent, { hash: SAMPLE_TX_HASH, nonce: "7" });
    w1.destroy();
    w2.destroy();
  });
});

afterEach(() => mock.restoreAll());
