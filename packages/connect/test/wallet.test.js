import "./dom.js";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { SAMPLE_ACCOUNT_HEX, SAMPLE_CONTRACT_ID, createMockProvider } from "./fixture.js";
import { assertFields, matching } from "./helpers.js";
import {
  DUSK_SELECTED_PROVIDER_STORAGE_KEY,
  DuskError,
  ERROR_CODES,
  announceDuskProvider,
  createDuskWallet,
  hexToAccount,
  isDuskError,
} from "@dusk-network/connect";
import { createWebPopupProviderDetail } from "@dusk-network/connect/popup";

const ACCT_0 = hexToAccount(SAMPLE_ACCOUNT_HEX);
const ACCT_1 = hexToAccount(`0x${"22".repeat(96)}`);
const PROFILE_0 = { profileId: `account:0:${ACCT_0}`, account: ACCT_0, name: "alice.dusk" };
const PROFILE_1 = { profileId: `account:1:${ACCT_1}`, account: ACCT_1 };
const MAINNET = {
  chainId: "dusk:1",
  nodeUrl: "https://nodes.dusk.network",
  networkName: "Mainnet",
};
const TESTNET = {
  chainId: "dusk:2",
  nodeUrl: "https://testnet.nodes.dusk.network",
  networkName: "Testnet",
};
const PIN = { chainId: TESTNET.chainId, account: ACCT_0 };
const TRANSFER = { kind: "transfer", privacy: "public", to: ACCT_1, amount: "1" };
const CALL = { kind: "contract_call", privacy: "public", contractId: SAMPLE_CONTRACT_ID, fnName: "ping" };
const HASH = "ab".repeat(32);
const LOCAL = { chainId: "dusk:0", nodeUrl: "http://127.0.0.1:18181" };
const OLD = { ...LOCAL, nodeUrl: "http://127.0.0.1:8080", networkName: "Localnet" };
const DISCONNECTED = { status: "disconnected" };
const LOCKED = { status: "locked", network: TESTNET };
const connected = (profile = PROFILE_0, network = TESTNET) => ({
  status: "connected",
  profiles: [profile],
  profile,
  network,
});
const webWallet = () => createMockProvider({ uuid: "web", transport: "web" });
const extension = (uuid = "ext") =>
  createMockProvider({
    uuid,
    initialAuthorized: true,
    initialProfiles: [PROFILE_0],
    initialChainId: TESTNET.chainId,
    initialNode: TESTNET,
  });
const reason = (name) => (err) => isDuskError(err, name);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup(ext = extension(), options = {}) {
  const wallet = createDuskWallet({ provider: ext.provider, autoRefresh: false, ...options });
  return { wallet, ext };
}
function reply(ext, responses) {
  ext.setHandler(({ method }) => responses[method] ?? null);
}
function publish(ext, node = TESTNET, profile = PROFILE_0) {
  ext.setState({ isAuthorized: true, chainId: node.chainId, node, profiles: [profile] });
  ext.emit("chainChanged", node.chainId);
  ext.emit("duskNodeChanged", node);
  ext.emit("profilesChanged", [profile]);
}
function changeProfile(ext, profile) {
  ext.setState({ isAuthorized: true, profiles: [profile] });
  ext.emit("profilesChanged", [profile]);
}
function remember(ext) {
  localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ v: 1, rdns: ext.info.rdns }));
}

describe("provider selection and atomic snapshots", () => {
  beforeEach(() => localStorage.clear());
  it("hydrates an announced provider and publishes each atomic change once without polling", () => {
    const ext = createMockProvider({ uuid: "ext" });
    const wallet = createDuskWallet({ autoRefresh: false });
    announceDuskProvider(ext.detail);
    assert.equal(wallet.state.selectedProvider?.uuid, "ext");
    assert.deepEqual(wallet.state.session, DISCONNECTED);
    const seen = [];
    wallet.subscribe(({ session }) => seen.push(session));
    publish(ext);
    ext.emit("connect", { chainId: TESTNET.chainId });
    assert.deepEqual(wallet.state.session, connected());
    assert.deepEqual(ext.calls, []);
    publish(ext, MAINNET, PROFILE_1);
    assert.deepEqual(seen, [DISCONNECTED, connected(), connected(PROFILE_1, MAINNET)]);
    ext.setState({ isAuthorized: false, profiles: [] });
    ext.emit("profilesChanged", [PROFILE_0]);
    assert.deepEqual(wallet.state.session, DISCONNECTED);
    wallet.destroy();
  });
  it("deep freezes snapshots and skips listeners removed during notification", () => {
    const { ext, wallet } = setup();
    const snap = wallet.state;
    const s = snap.session;
    if (s.status !== "connected") throw Error("expected connected");
    for (const value of [snap, s, s.profile, s.profiles, s.network]) assert.equal(Object.isFrozen(value), true);
    const listener = mock.fn();
    wallet.subscribe(({ session }) => {
      if (session.status === "disconnected") unsubscribe();
    });
    const unsubscribe = wallet.subscribe(listener);
    assert.equal(listener.mock.callCount(), 1);
    ext.setState({ isAuthorized: false, profiles: [], chainId: null, node: null });
    ext.emit("disconnect");
    assert.equal(listener.mock.callCount(), 1);
    wallet.destroy();
  });
  it("prevents a reentrant update from delivering older snapshots", () => {
    const { ext, wallet } = setup(webWallet());
    const seen = [];
    wallet.subscribe(({ session }) => {
      if (session.status === "connected" && session.profile.account === ACCT_0) changeProfile(ext, PROFILE_1);
    });
    wallet.subscribe(({ session }) => seen.push(session));
    changeProfile(ext, PROFILE_0);
    assert.deepEqual(seen, [DISCONNECTED, connected(PROFILE_1, null)]);
    wallet.destroy();
  });
  it("defers discovery until requested and unregisters on destroy", () => {
    const add = mock.method(window, "addEventListener");
    const remove = mock.method(window, "removeEventListener");
    const registrations = () =>
      add.mock.calls.map((call) => call.arguments).filter(([name]) => name === "dusk:announceProvider");
    const wallet = createDuskWallet({ autoDiscover: false, autoRefresh: false });
    assert.equal(registrations().length, 0);
    wallet.discoverProviders();
    assert.equal(registrations().length, 1);
    wallet.destroy();
    assert.ok(
      remove.mock.calls.some(({ arguments: args }) => args[0] === registrations()[0][0] && args[1] === registrations()[0][1])
    );
  });
  it("promotes a late extension, leaves ties unresolved and honors stored preferences", () => {
    const web = webWallet();
    const ext = createMockProvider({ uuid: "ext" });
    const opts = { providers: [web.detail], autoRefresh: false };
    const first = createDuskWallet(opts);
    assert.equal(first.provider, web.provider);
    announceDuskProvider(ext.detail);
    assert.equal(first.provider, ext.provider);
    announceDuskProvider(extension("other").detail);
    assert.equal(first.state.selectedProvider, null);
    first.destroy();
    remember(ext);
    const next = createDuskWallet(opts);
    assertFields(next.state, { selectedProvider: null, preferredProviderMissing: true });
    announceDuskProvider(ext.detail);
    assertFields(next.state, { selectedProvider: ext.info, preferredProviderMissing: false });
    next.destroy();
  });
  for (const mode of ["success", "rejected", "shielded", "preferred", "empty", "revoked"]) {
    it("holds selection until an interactive request settles (%s)".replace(/%[is]/, String(mode)), async () => {
      const ext = extension();
      const web = webWallet();
      const saved = ["preferred", "empty", "revoked"].includes(mode);
      if (saved) remember(ext);
      const wallet = createDuskWallet({ providers: [web.detail], autoRefresh: false });
      const gate = Promise.withResolvers();
      reply(web, { dusk_requestProfiles: gate.promise, dusk_requestShieldedAddress: gate.promise });
      const held = { preferredProviderMissing: saved, selectedProvider: saved ? null : web.info };
      assertFields(wallet.state, held);
      const pending =
        mode === "shielded" ? wallet.requestShieldedAddress() : wallet.connect(saved ? { providerId: "web" } : {});
      announceDuskProvider(ext.detail);
      assertFields(wallet.state, held);
      if (mode === "success") {
        web.setState({ isAuthorized: true, profiles: [PROFILE_0], chainId: TESTNET.chainId });
        gate.resolve([PROFILE_0]);
        assert.deepEqual(await pending, [PROFILE_0]);
      } else if (mode === "empty") {
        gate.resolve([]);
        assert.deepEqual(await pending, []);
      } else if (mode === "revoked") {
        web.emit("disconnect");
        gate.resolve([PROFILE_0]);
        await assert.rejects(pending, reason("session_changed"));
      } else {
        gate.reject({ code: 4001 });
        await assert.rejects(pending, reason("user_rejected"));
      }
      assert.equal(wallet.provider, mode === "success" ? web.provider : ext.provider);
      assert.equal(wallet.state.preferredProviderMissing, false);
      assert.equal(wallet.state.session.status, "connected");
      wallet.destroy();
    });
  }
  for (const active of [true, false]) {
    it("provisional rejection preserves selection and storage (connected %s)".replace(/%[is]/, String(active)), async () => {
      const ext = active ? extension() : createMockProvider({ uuid: "ext" });
      const web = webWallet();
      const wallet = createDuskWallet({ providers: [web.detail], autoRefresh: false });
      announceDuskProvider(ext.detail);
      if (active) wallet.selectProvider("ext");
      const session = active ? connected() : DISCONNECTED;
      assert.equal(wallet.provider, ext.provider);
      assert.deepEqual(wallet.state.session, session);
      web.setHandler(() => {
        throw new DuskError("user_rejected", "cancelled");
      });
      const connect = () => wallet.connect({ providerId: "web" });
      await assert.rejects(connect(), reason("user_rejected"));
      assert.equal(wallet.provider, ext.provider);
      assert.deepEqual(wallet.state.session, session);
      const stored = localStorage.getItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY);
      if (active) assert.ok(stored.includes(ext.info.rdns));
      else assert.equal(stored, null);
      for (const change of ["session_changed", "provider_changed"]) {
        const gate = Promise.withResolvers();
        reply(web, { dusk_requestProfiles: gate.promise });
        const pending = connect();
        if (change === "session_changed") web.emit("disconnect");
        else {
          wallet.selectProvider("web");
          wallet.selectProvider("ext");
        }
        gate.resolve([PROFILE_0]);
        await assert.rejects(pending, reason(change));
        assertFields(wallet.state, { selectedProvider: ext.info, session });
      }
      wallet.destroy();
    });
  }
  it("never persists the synthetic direct provider or unmasks an unauthorized session", async () => {
    const { wallet, ext } = setup(webWallet());
    ext.setHandler(({ method, params }) => {
      if (method === "dusk_requestProfiles") {
        ext.setState({ isAuthorized: true, profiles: [PROFILE_0] });
        return [PROFILE_0];
      }
      if (method === "dusk_getPublicBalance") return { value: params.account === ACCT_1 ? "999" : "111" };
    });
    await wallet.connect();
    assert.equal(wallet.state.session.status, "connected");
    assert.equal(localStorage.getItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY), null);
    for (const arg of [[ACCT_1], ACCT_1, { account: ACCT_1 }]) {
      assert.deepEqual(await wallet.request("dusk_getPublicBalance", arg), { value: "999" });
    }
    ext.setState({ isAuthorized: false, profiles: [] });
    reply(ext, { dusk_requestProfiles: [] });
    assert.deepEqual(await wallet.connect(), []);
    assert.deepEqual(wallet.state.session, DISCONNECTED);
    wallet.destroy();
  });
  it("connect prefers live authorization, lock and profile changes but respects an explicit empty reply", async () => {
    const { wallet, ext } = setup(webWallet());
    reply(ext, { dusk_requestProfiles: [PROFILE_0] });
    assert.deepEqual(await wallet.connect(), []);
    assert.deepEqual(wallet.state.session, DISCONNECTED);
    const lock = wallet.connect();
    ext.setState({ isAuthorized: true, node: TESTNET, chainId: TESTNET.chainId, profiles: [] });
    ext.emit("connect", TESTNET);
    assert.deepEqual(await lock, []);
    assert.deepEqual(wallet.state.session, LOCKED);
    const seen = [];
    wallet.subscribe(({ session }) => seen.push(session));
    const updated = wallet.connect();
    changeProfile(ext, PROFILE_1);
    assert.deepEqual(await updated, [PROFILE_1]);
    assert.deepEqual(seen, [LOCKED, connected(PROFILE_1)]);
    reply(ext, { dusk_requestProfiles: [] });
    assert.deepEqual(await wallet.connect(), []);
    assert.deepEqual(wallet.state.session, LOCKED);
    wallet.destroy();
  });
});

describe("session and network races", () => {
  for (const count of [1, 2]) {
    it("holds profile updates until all %i disconnects are declined".replace(/%[is]/, String(count)), async () => {
      const { ext, wallet } = setup();
      assert.deepEqual(wallet.state.session, connected());
      reply(ext, { dusk_disconnect: false });
      assert.equal(await wallet.disconnect(), false);
      assert.deepEqual(wallet.state.session, connected());
      const first = Promise.withResolvers();
      const last = Promise.withResolvers();
      reply(ext, { dusk_disconnect: first.promise });
      const pending = wallet.disconnect();
      changeProfile(ext, PROFILE_1);
      assert.deepEqual(wallet.state.session, connected());
      reply(ext, { dusk_disconnect: last.promise });
      const overlap = count === 2 ? wallet.disconnect() : null;
      first.resolve(false);
      assert.equal(await pending, false);
      if (overlap) {
        assert.deepEqual(wallet.state.session, connected());
        last.resolve(false);
        assert.equal(await overlap, false);
      }
      assert.deepEqual(wallet.state.session, connected(PROFILE_1));
      wallet.destroy();
    });
  }
  for (const mode of ["event", "confirmed", "revoked"]) {
    it("blocks stale shielded disclosure after %s".replace(/%[is]/, String(mode)), async () => {
      const ext = webWallet();
      const { on, off, request } = ext.provider;
      const minimal = { isDusk: true, request, on, off };
      const { wallet } = setup(ext, { provider: mode === "confirmed" ? minimal : ext.provider });
      const disclosed = { address: "3vShielded", account: ACCT_0, profileId: PROFILE_0.profileId };
      if (mode === "confirmed") {
        reply(ext, { dusk_requestProfiles: [PROFILE_0] });
        await wallet.connect();
      } else {
        // v0.4.1 allows first-time disclosure before the provider reports authorization.
        reply(ext, { dusk_requestShieldedAddress: disclosed });
        assertFields(await wallet.requestShieldedAddress(), disclosed);
        assert.equal(wallet.state.session.status, "connected");
        ext.setState({ isAuthorized: true, profiles: [PROFILE_0] });
      }
      const gate = Promise.withResolvers();
      reply(ext, { dusk_requestShieldedAddress: gate.promise, dusk_disconnect: true });
      const pending = wallet.requestShieldedAddress();
      if (mode === "confirmed") assert.equal(await wallet.disconnect(), true);
      else {
        ext.setState({ isAuthorized: false, profiles: [] });
        if (mode === "event") ext.emit("disconnect");
      }
      gate.resolve(disclosed);
      await assert.rejects(pending, reason("session_changed"));
      if (mode !== "revoked") assert.deepEqual(wallet.state.session, DISCONNECTED);
      wallet.destroy();
    });
  }
  it("discards queued events after a real disconnect without a synchronous auth property", async () => {
    const ext = webWallet();
    const { on, off, request } = ext.provider;
    const { wallet } = setup(ext, { provider: { isDusk: true, request, on, off } });
    reply(ext, { dusk_requestProfiles: [PROFILE_0], dusk_disconnect: false });
    await wallet.connect();
    const pending = wallet.disconnect();
    ext.emit("profilesChanged", [PROFILE_1]);
    ext.emit("disconnect");
    assert.equal(await pending, false);
    assert.deepEqual(wallet.state.session, DISCONNECTED);
    await assert.rejects(
      wallet.sendTransaction({ ...TRANSFER, expected: PIN }),
      matching({
        reason: "context_changed",
        submission: "not_sent",
      })
    );
    wallet.destroy();
  });
  for (const both of [false, true]) {
    it("protects fresh profiles during a stale refresh (network changed %s)".replace(/%[is]/, String(both)), async () => {
      const { ext, wallet } = setup();
      const gate = Promise.withResolvers();
      reply(ext, {
        dusk_profiles: gate.promise,
        dusk_chainId: TESTNET.chainId,
        dusk_getCapabilities: { provider: "dusk", ...TESTNET },
      });
      const pending = wallet.refresh();
      if (both) publish(ext, MAINNET, PROFILE_1);
      else changeProfile(ext, PROFILE_1);
      const network = both ? MAINNET : TESTNET;
      assert.deepEqual(wallet.state.session, connected(PROFILE_1, network));
      gate.resolve([PROFILE_0]);
      assert.deepEqual((await pending).session, connected(PROFILE_1, network));
      assert.deepEqual(wallet.state.session, connected(PROFILE_1, network));
      assertFields(wallet.state.capabilities, network);
      wallet.destroy();
    });
  }
  it("keeps an eventless network switch over a delayed startup refresh", async () => {
    const ext = extension();
    ext.setState({ node: null });
    const gate = Promise.withResolvers();
    ext.setHandler(({ method }) => {
      if (method === "dusk_chainId") return gate.promise;
      if (method === "dusk_profiles") return [PROFILE_0];
      if (method === "dusk_switchNetwork") {
        ext.setState({ chainId: MAINNET.chainId });
        return MAINNET;
      }
    });
    const { wallet } = setup(ext, { autoRefresh: true });
    await wallet.ensureChain({ chainId: MAINNET.chainId });
    gate.resolve(TESTNET.chainId);
    await tick();
    assert.deepEqual(wallet.state.session, connected(PROFILE_0, MAINNET));
    wallet.destroy();
  });
  for (const action of ["refresh", "getCapabilities", "connect"]) {
    it("reconciles delayed %s capabilities".replace(/%[is]/, String(action)), async () => {
      const { ext, wallet } = setup(action === "connect" ? webWallet() : extension());
      if (action !== "connect") {
        await wallet.refresh();
        assertFields(wallet.state.capabilities, TESTNET);
      }
      const gate = Promise.withResolvers();
      reply(ext, {
        dusk_getCapabilities: gate.promise,
        dusk_profiles: [PROFILE_0],
        dusk_chainId: TESTNET.chainId,
        dusk_requestProfiles: [PROFILE_0],
      });
      const pending = wallet[action]();
      if (action === "connect") {
        ext.setState({ isAuthorized: true, chainId: TESTNET.chainId, node: TESTNET, profiles: [PROFILE_0] });
        await pending;
      }
      publish(ext, MAINNET);
      if (action !== "connect") assertFields(wallet.state.capabilities, MAINNET);
      gate.resolve({ provider: "dusk", ...TESTNET });
      const result = await pending;
      if (action === "getCapabilities") assertFields(result, MAINNET);
      if (action === "connect") await tick();
      assertFields(wallet.state.capabilities, MAINNET);
      wallet.destroy();
    });
  }
  it("rejects unconfirmed and stale switches, accepts verified changes and updates node/profile atomically", async () => {
    const { ext, wallet } = setup();
    const switchChain = () => wallet.ensureChain({ chainId: MAINNET.chainId });
    reply(ext, { dusk_switchNetwork: true, dusk_chainId: TESTNET.chainId });
    await assert.rejects(switchChain(), reason("network_changed"));
    const truthful = switchChain();
    ext.setState({ chainId: MAINNET.chainId, node: MAINNET });
    assert.deepEqual(await truthful, MAINNET);
    publish(ext);
    const gate = Promise.withResolvers();
    reply(ext, { dusk_switchNetwork: gate.promise, dusk_chainId: TESTNET.chainId });
    const stale = switchChain();
    publish(ext, MAINNET);
    publish(ext);
    gate.resolve(MAINNET);
    await assert.rejects(stale, reason("network_changed"));
    assert.deepEqual(wallet.state.session, connected());
    const node = { ...TESTNET, nodeUrl: LOCAL.nodeUrl };
    const seen = [];
    wallet.subscribe(({ session }) => seen.push(session));
    ext.setState({ node, profiles: [PROFILE_1] });
    ext.emit("duskNodeChanged", node);
    ext.emit("profilesChanged", [PROFILE_1]);
    assert.deepEqual(seen, [connected(), connected(PROFILE_1, node)]);
    wallet.destroy();
  });
  for (const mode of ["legacy", "live", "switch", "missing"]) {
    it("retains a same-chain node across reads (%s)".replace(/%[is]/, String(mode)), async () => {
      const ext = extension();
      ext.setState({ chainId: LOCAL.chainId, node: ["live", "switch"].includes(mode) ? OLD : null });
      const { wallet } = setup(ext);
      ext.setHandler(({ method }) => {
        if (method === "dusk_switchNetwork") {
          if (mode === "legacy") return true;
          ext.emit("duskNodeChanged", LOCAL);
        }
        if (method === "dusk_getCapabilities" && mode === "legacy") return { provider: "dusk", ...LOCAL };
        if (method === "dusk_profiles") return [PROFILE_1];
        if (method === "dusk_chainId") return LOCAL.chainId;
        return null;
      });
      if (mode === "legacy" || mode === "switch") {
        assert.deepEqual(await wallet.ensureChain({ nodeUrl: LOCAL.nodeUrl + "/" }), LOCAL);
        ext.emit("profilesChanged", [PROFILE_1]);
        assertFields(wallet.state.session, { network: LOCAL });
      } else ext.emit("duskNodeChanged", { ...LOCAL, nodeUrl: LOCAL.nodeUrl + "/" });
      await wallet.refresh();
      assert.deepEqual(wallet.state.session, connected(PROFILE_1, LOCAL));
      reply(ext, { dusk_profiles: [], dusk_chainId: LOCAL.chainId });
      await wallet.refresh();
      assert.deepEqual(wallet.state.session, { status: "locked", network: LOCAL });
      wallet.destroy();
    });
  }
});

describe("wallet RPCs", () => {
  for (const ok of [true, false]) {
    it("normalizes node fallbacks through both APIs (HTTP success %s)".replace(/%[is]/, String(ok)), async () => {
      const fetch = mock.fn(async (input) => {
        const url = String(input);
        if (!ok) return new Response("boom", { status: 500 });
        if (url.endsWith("/status")) return new Response('{"balance":18446744073709551615,"nonce":7}');
        if (url.endsWith("/on/blocks/gas-price")) return Response.json({ average: 1, max: 5, median: 2, min: 1 });
        throw Error("unexpected request");
      });
      const { ext, wallet } = setup(extension(), {
        nodeUrl: TESTNET.nodeUrl,
        expectedChainId: TESTNET.chainId,
        fetch,
      });
      ext.setHandler(() => {
        throw new DuskError("unsupported", "unsupported", { code: ERROR_CODES.UNSUPPORTED });
      });
      for (const raw of [false, true]) {
        const balance = raw ? wallet.request("dusk_getPublicBalance") : wallet.getPublicBalance();
        const gas = raw ? wallet.request("dusk_estimateGas") : wallet.estimateGas();
        if (ok) {
          assert.deepEqual(await balance, { value: "18446744073709551615", nonce: "7" });
          assert.deepEqual(await gas, { average: "1", max: "5", median: "2", min: "1" });
        } else {
          await assert.rejects(balance, reason("internal"));
          await assert.rejects(gas, reason("internal"));
        }
      }
      publish(ext, MAINNET);
      await assert.rejects(wallet.getPublicBalance(), reason("disconnected"));
      assert.equal(fetch.mock.callCount(), 4);
      wallet.destroy();
    });
  }
  it("filters and freezes advertised methods, limits and features", async () => {
    const { ext, wallet } = setup();
    reply(ext, {
      dusk_getCapabilities: {
        provider: "test",
        walletVersion: " 1 ",
        methods: [123, "dusk_signAuth"],
        txKinds: ["transfer", "unknown", "contract_call"],
        limits: { maxMemoBytes: 512, maxFnNameChars: "64" },
        features: { signMessage: false, signAuth: 1, signTypedDataVersions: [1, "2"] },
      },
    });
    const caps = await wallet.getCapabilities();
    assert.deepEqual(caps, {
      provider: "test",
      walletVersion: "1",
      methods: ["dusk_signAuth"],
      txKinds: ["transfer", "contract_call"],
      limits: { maxMemoBytes: 512 },
      features: { signMessage: false, signTypedDataVersions: [1] },
    });
    assert.equal(wallet.state.capabilities, caps);
    for (const value of [
      caps,
      caps.methods,
      caps.txKinds,
      caps.limits,
      caps.features,
      caps.features?.signTypedDataVersions,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
    wallet.destroy();
  });
  it("fails closed on unreadable balance and gas fields", async () => {
    const { ext, wallet } = setup();
    for (const value of [null, {}, { value: undefined }, { value: "bad" }, { value: "-1" }, { value: "1.5" }]) {
      reply(ext, { dusk_getPublicBalance: value });
      await assert.rejects(wallet.getPublicBalance(), reason("internal"));
    }
    for (const gas of [null, {}, { average: "1", max: "bad", median: "1", min: "1" }, { average: -1 }]) {
      reply(ext, { dusk_estimateGas: gas });
      await assert.rejects(wallet.estimateGas(), reason("internal"));
    }
    wallet.destroy();
  });
  it("coalesces reads, discloses shielded addresses, and normalizes typed parameters", async () => {
    const { ext, wallet } = setup(extension(), { providerReadTimeoutMs: 30 });
    const signature = (signature) => ({ signature, account: ACCT_0 });
    const address = "shielded-addr-0";
    reply(ext, {
      dusk_profiles: [PROFILE_0],
      dusk_chainId: TESTNET.chainId,
      dusk_getCapabilities: { provider: "dusk" },
      dusk_requestShieldedAddress: { address, ...PIN, profileId: PROFILE_0.profileId },
      dusk_signMessage: signature("0xsig"),
      dusk_signTypedData: signature("0xtdsig"),
      dusk_signAuth: signature("0xauthsig"),
      dusk_watchAsset: true,
      dusk_openPaymentLink: true,
    });
    await Promise.all([wallet.refresh(), wallet.refresh()]);
    assert.equal(ext.calls.filter((c) => c.method === "dusk_profiles").length, 1);
    assert.equal((await wallet.requestShieldedAddress()).address, address);
    assertFields(wallet.state.session, { profile: { shieldedAddress: address } });
    const mail = {
      domain: { name: "Demo" },
      primaryType: "Mail",
      message: { body: "hi" },
      types: { Mail: [{ name: "body", type: "string" }] },
    };
    for (const pin of [{ expected: PIN }, {}]) {
      const message = new Uint8Array([0x68, 0x69]);
      assert.deepEqual(await wallet.signMessage({ message, ...pin }), signature("0xsig"));
      assert.deepEqual(await wallet.signTypedData({ ...mail, ...pin }), signature("0xtdsig"));
      assert.deepEqual(await wallet.signAuth({ nonce: "n1", ...pin }), signature("0xauthsig"));
      assert.deepEqual(ext.calls.slice(-3), [
        { method: "dusk_signMessage", params: { message: "0x6869" }, expected: PIN },
        { method: "dusk_signTypedData", params: mail, expected: PIN },
        { method: "dusk_signAuth", params: { nonce: "n1" }, expected: PIN },
      ]);
    }
    const asset = { contractId: "AB".repeat(32), symbol: "TKN", tokenId: 7n };
    assert.equal(await wallet.watchAsset({ type: "DRC20", options: asset }), true);
    assertFields(ext.calls.at(-1)?.params, {
      type: "DRC20",
      options: { contractId: SAMPLE_CONTRACT_ID, tokenId: "7" },
    });
    assert.equal(await wallet.openPaymentLink({ link: "https://wallet.dusk.network/send" }), true);
    ext.setHandler(() => {
      throw new Error("wrapped", { cause: new DuskError("user_rejected", "denied") });
    });
    await assert.rejects(wallet.signAuth({ nonce: "n1" }), reason("user_rejected"));
    ext.setHandler(() => new Promise(() => {}));
    await assert.rejects(wallet.getCapabilities(), reason("timeout"));
    await assert.rejects(wallet.disconnect(), reason("timeout"));
    wallet.destroy();
  });
  for (const method of ["dusk_signMessage", "dusk_signAuth", "dusk_signTypedData"]) {
    it("enforces and strips nested wire pins on %s".replace(/%[is]/, String(method)), async () => {
      const { ext, wallet } = setup();
      const params = { payload: "opaque" };
      for (const expected of [false, null, 0, ""]) {
        await assert.rejects(wallet.request(method, { ...params, expected }), reason("invalid_params"));
      }
      await assert.rejects(
        wallet.request(method, { ...params, expected: { account: ACCT_1 } }, PIN),
        reason("invalid_params")
      );
      assert.deepEqual(ext.calls, []);
      await wallet.request(method, { ...params, expected: { account: ACCT_0 } }, { chainId: PIN.chainId });
      assert.deepEqual(ext.calls, [{ method, params, expected: PIN }]);
      wallet.destroy();
    });
  }
  it("allows only matching chain-only pins while locked and rejects all pins while disconnected", async () => {
    const { ext, wallet } = setup(webWallet());
    reply(ext, { dusk_signMessage: { signature: "0xaa", account: ACCT_0 } });
    const sign = (expected) => wallet.signMessage({ message: "hi", expected });
    for (const chainId of [TESTNET.chainId, MAINNET.chainId]) {
      await assert.rejects(sign({ chainId }), reason("context_changed"));
      await assert.rejects(sign({ account: ACCT_0 }), reason("context_changed"));
      assert.equal(ext.calls.length, 0);
      ext.setState({ isAuthorized: true, node: TESTNET, chainId: TESTNET.chainId });
      ext.emit("connect", TESTNET);
      assert.deepEqual(wallet.state.session, LOCKED);
    }
    assertFields(await sign({ chainId: TESTNET.chainId }), { signature: "0xaa" });
    wallet.destroy();
  });
});

describe("send safety", () => {
  for (const api of ["typed", "request"]) {
    it("exhaustive pre/post-dispatch send errors (%s)".replace(/%[is]/, String(api)), async () => {
      const { ext, wallet } = setup();
      const proven = new Set([
        "user_rejected",
        "unauthorized",
        "unsupported",
        "invalid_params",
        "request_pending",
        "context_changed",
        "popup_blocked",
        "popup_blocked_cancelled",
        "not_installed",
      ]);
      const reasons = [
        ...proven,
        "internal",
        "timeout",
        "session_changed",
        "provider_changed",
        "network_changed",
        "disconnected",
        "outcome_unknown",
      ];
      const safeCodes = [4001, 4100, 4200, -32601, -32602, -32002];
      const codes = [...safeCodes, 4900, 4901, -32603, undefined];
      const sentValues = [false, true, undefined, "unknown"];
      const markers = {
        none: {},
        notSent: { submission: "not_sent" },
        unknown: { submission: "unknown" },
        nested: { cause: { reason: "outcome_unknown" } },
        wire: { cause: { data: { reason: "outcome_unknown" } } },
        engine: { cause: { data: { sent: "unknown", hash: HASH } } },
        wrapped: { cause: { submission: "unknown" } },
      };
      let failure;
      ext.setHandler(() => {
        throw failure;
      });
      for (const dispatched of [false, true]) {
        // A throwing input accessor exercises the public pre-dispatch path with the same error.
        const params = dispatched
          ? TRANSFER
          : {
              ...TRANSFER,
              get expected() {
                throw failure;
              },
            };
        for (const reason of reasons) {
          for (const code of codes) {
            for (const sent of sentValues) {
              for (const [marker, options] of Object.entries(markers)) {
                failure = new DuskError(reason, "failure", { ...options, data: { sent }, ...(code && { code }) });
                const uncertain =
                  reason === "outcome_unknown" || sent === "unknown" || (marker !== "none" && marker !== "notSent");
                const safe =
                  !uncertain &&
                  (!dispatched ||
                    marker === "notSent" ||
                    sent === false ||
                    proven.has(reason) ||
                    (code !== undefined && safeCodes.includes(code)));
                const pending =
                  api === "typed" ? wallet.sendTransaction(params) : wallet.request("dusk_sendTransaction", params);
                const error = await pending.catch((err) => err);
                const label = JSON.stringify({ dispatched, reason, code, sent, marker });
                assert.equal(isDuskError(error, safe ? reason : "outcome_unknown"), true, label);
                assert.equal(error.submission, safe ? "not_sent" : "unknown", label);
                assert.equal(error.code, safe ? code : 4900, label);
                if (marker === "engine") assertFields(error.data, { hash: HASH }, label);
              }
            }
          }
        }
        assert.equal(
          ext.calls.length,
          dispatched ? reasons.length * codes.length * sentValues.length * Object.keys(markers).length : 0
        );
      }
      wallet.destroy();
    });
  }
  for (const api of ["typed", "request"]) {
    it("preserves wire errors and hashes only from uncertain hops (%s)".replace(/%[is]/, String(api)), async () => {
      const { ext, wallet } = setup();
      const send = () =>
        api === "typed" ? wallet.sendTransaction(TRANSFER) : wallet.request("dusk_sendTransaction", TRANSFER);
      for (const [err, expected] of [
        [{ code: 4001 }, "user_rejected"],
        [{ code: 4100 }, "unauthorized"],
        [{ code: -32603, data: { sent: false } }, "internal"],
        [new Error("wrapper", { cause: new DuskError("context_changed", "shifted", { code: 4900 }) }), "context_changed"],
      ]) {
        ext.setHandler(() => {
          throw err;
        });
        await assert.rejects(send(), (e) => isDuskError(e, expected) && e.submission === "not_sent");
      }
      const outer = { code: 4100, data: { hash: "ee".repeat(32) } };
      const engine = { code: -32603, data: { sent: "unknown", hash: HASH } };
      for (const [err, hash] of [
        [{ code: 4900 }, undefined],
        [engine, HASH],
        [{ ...outer, cause: engine }, HASH],
        [{ ...outer, cause: { data: { sent: "unknown" } } }, undefined],
        [{ name: "DuskError", code: 4100, reason: "unauthorized", submission: "unknown" }, undefined],
        [
          {
            code: 4900,
            data: { reason: "outcome_unknown", sent: "unknown", hash: HASH },
            cause: new DuskError("user_rejected", "denied", { code: 4001 }),
          },
          HASH,
        ],
      ]) {
        ext.setHandler(() => {
          throw err;
        });
        await assert.rejects(
          send(),
          (e) => isDuskError(e, "outcome_unknown") && e.submission === "unknown" && e.data.hash === hash
        );
      }
      assert.equal(
        ext.calls.every((call) => call.expected?.chainId === PIN.chainId && call.expected.account === PIN.account),
        true
      );
      for (const hash of ["invalid", "", undefined]) {
        ext.setHandler(() => ({ hash }));
        await assert.rejects(send(), (e) => isDuskError(e, "outcome_unknown") && e.submission === "unknown");
      }
      ext.setHandler(() => ({ hash: HASH, nonce: { toString: null }, nullifiers: ["ok", { toString: null }] }));
      assert.deepEqual(await send(), { hash: HASH });
      ext.setHandler(() => ({
        hash: HASH,
        get nonce() {
          throw Error("unavailable");
        },
      }));
      assert.deepEqual(await send(), { hash: HASH });
      wallet.destroy();
    });
  }
  it("merges context pins and rejects malformed, mismatched and conflicting pins with zero sends", async () => {
    const { ext, wallet } = setup();
    reply(ext, { dusk_sendTransaction: { hash: HASH } });
    const raw = (expected, arg) => wallet.request("dusk_sendTransaction", { ...TRANSFER, expected }, arg);
    const invalid = { reason: "invalid_params", submission: "not_sent" };
    const changed = { reason: "context_changed", submission: "not_sent" };
    await assert.rejects(wallet.sendTransaction({ ...CALL, expected: { ...PIN, chainId: "dusk:1" } }), matching(changed));
    await assert.rejects(raw({ chainId: "dusk:1" }), matching(changed));
    await assert.rejects(raw({ account: ACCT_1 }), matching(changed));
    await assert.rejects(raw({ account: ACCT_1 }, PIN), matching(invalid));
    await assert.rejects(raw({ chainId: "dusk:1" }, PIN), matching(invalid));
    for (const value of [{ chainId: "bad" }, { account: "" }, [], null, false, 0, ""]) {
      const expected = value;
      await assert.rejects(wallet.sendTransaction({ ...TRANSFER, expected }), matching(invalid));
      await assert.rejects(raw(expected), matching(invalid));
      await assert.rejects(wallet.request("dusk_sendTransaction", TRANSFER, expected), matching(invalid));
    }
    await assert.rejects(wallet.sendTransaction({ ...TRANSFER, amount: "-1" }), matching(invalid));
    assert.equal(ext.calls.length, 0);
    assert.deepEqual(await wallet.sendTransaction({ ...CALL, expected: PIN }), { hash: HASH });
    await raw(PIN);
    await raw({ chainId: "DUSK:2" }, { account: ACCT_0 });
    assert.deepEqual(
      ext.calls,
      [CALL, TRANSFER, TRANSFER].map((params) => ({
        method: "dusk_sendTransaction",
        expected: PIN,
        params,
      }))
    );
    wallet.destroy();
  });
  it("checks transaction fields before dispatch and preserves the raw extension wire format", async () => {
    const { wallet, ext } = setup();
    reply(ext, { dusk_sendTransaction: { hash: HASH } });
    for (const input of [
      null,
      { ...TRANSFER, kind: "unknown" },
      { ...TRANSFER, to: " " },
      { ...TRANSFER, gas: { price: -1 } },
      { ...CALL, contractId: "bad" },
      { ...CALL, fnName: "" },
      { ...CALL, fnArgs: [256] },
    ]) {
      await assert.rejects(
        wallet.sendTransaction(input),
        matching({
          reason: "invalid_params",
          submission: "not_sent",
        })
      );
    }
    assert.deepEqual(ext.calls, []);
    const custom = { ...TRANSFER, tag: "extension" };
    await wallet.request("dusk_sendTransaction", custom);
    await wallet.sendTransaction({ ...TRANSFER, gas: { price: 2n, limit: 3 }, memo: "memo" });
    await wallet.sendTransaction({ ...CALL, deposit: 4n, gas: {} });
    assert.deepEqual(
      ext.calls.map((call) => call.params),
      [custom, { ...TRANSFER, gas: { price: "2", limit: "3" }, memo: "memo" }, { ...CALL, deposit: "4" }]
    );
    // Non-pinnable calls never get auto-pinned, and null params reject with DuskError("invalid_params").
    ext.calls.length = 0;
    reply(ext, { dusk_watchAsset: true, dusk_openPaymentLink: true, dusk_custom: "ok" });
    await assert.rejects(wallet.signMessage(null), reason("invalid_params"));
    await assert.rejects(wallet.watchAsset(null), reason("invalid_params"));
    await assert.rejects(wallet.openPaymentLink(null), reason("invalid_params"));
    await wallet.watchAsset({ type: "DRC-20", options: { contractId: SAMPLE_CONTRACT_ID } });
    await wallet.openPaymentLink({ link: "dusk:pay?to=alice.dusk" });
    await wallet.request("dusk_custom", { ok: true });
    for (const call of ext.calls) assert.equal(call.expected, undefined);
    // Hostile throwing error accessors (data/cause) after dispatch fail closed as outcome_unknown.
    for (const key of ["data", "cause"]) {
      const hostile = Object.defineProperty(new Error("boom"), key, {
        get() {
          throw new Error("trap");
        },
      });
      ext.setHandler(() => Promise.reject(hostile));
      await assert.rejects(
        wallet.sendTransaction(TRANSFER),
        matching({
          reason: "outcome_unknown",
          submission: "unknown",
        })
      );
    }
    wallet.destroy();
  });
  it("keeps a completed hash after reselection and destruction", async () => {
    const ext = extension();
    const gate = Promise.withResolvers();
    reply(ext, { dusk_sendTransaction: gate.promise });
    const wallet = createDuskWallet({ providers: [ext.detail, webWallet().detail], storageKey: null, autoRefresh: false });
    wallet.selectProvider("ext");
    const pending = wallet.sendTransaction(CALL);
    wallet.selectProvider("web");
    wallet.destroy();
    const result = { hash: HASH, nonce: "9" };
    gate.resolve(result);
    assert.deepEqual(await pending, result);
  });
});

describe("terminal destroy", () => {
  it("closes configured popups and stops connect and ensureChain", async () => {
    const fakePopup = {
      closed: false,
      focus: mock.fn(),
      close: mock.fn(() => {
        fakePopup.closed = true;
      }),
      postMessage: mock.fn(),
    };
    const fakeHost = {
      location: { origin: "https://bridge.dusk.network" },
      open: mock.fn(() => fakePopup),
      addEventListener: mock.fn(),
      removeEventListener: mock.fn(),
    };
    const popupDetail = createWebPopupProviderDetail({
      connectUrl: "https://wallet.dusk.network/connect.html",
      windowRef: fakeHost,
    });
    const wOwn = createDuskWallet({ providers: [popupDetail], autoRefresh: false, storageKey: null });
    assert.equal(wOwn.prepareProviderGesture(), true);
    assert.equal(fakePopup.closed, false);
    wOwn.destroy();
    // Popup opened by configured provider was closed when wallet.destroy() ran!
    assert.equal(fakePopup.close.mock.callCount(), 1);
    await assert.rejects(wOwn.connect({ providerId: popupDetail.info.uuid }), (e) => isDuskError(e, "disconnected"));
    await assert.rejects(wOwn.ensureChain({ chainId: "dusk:2" }), (e) => isDuskError(e, "disconnected"));
    assert.equal(fakeHost.open.mock.callCount(), 1);
  });
  it("halts connect continuations and pending node fallbacks", async () => {
    const { ext, wallet } = setup(webWallet());
    reply(ext, { dusk_requestProfiles: [PROFILE_0] });
    wallet.subscribe(({ session }) => {
      if (session.status === "connected") wallet.destroy();
    });
    const pending = wallet.connect();
    ext.setState({ isAuthorized: true, chainId: TESTNET.chainId, node: TESTNET, profiles: [PROFILE_0] });
    await pending;
    await tick();
    assert.deepEqual(
      ext.calls.map((c) => c.method),
      ["dusk_requestProfiles"]
    );
    const fetch = mock.fn();
    const next = setup(extension(), { nodeUrl: TESTNET.nodeUrl, fetch });
    const gate = Promise.withResolvers();
    next.ext.setHandler(() => gate.promise);
    const reads = [next.wallet.getPublicBalance(), next.wallet.estimateGas()];
    next.wallet.destroy();
    gate.reject({ code: 4200 });
    for (const read of reads) await assert.rejects(read, reason("disconnected"));
    assert.equal(fetch.mock.callCount(), 0);
  });
});

afterEach(() => mock.restoreAll());
