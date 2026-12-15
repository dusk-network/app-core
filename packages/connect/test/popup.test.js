import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { SAMPLE_CONTRACT_ID } from "./fixture.js";
import { assertFields } from "./helpers.js";
import { isDuskError } from "@dusk-network/connect";
import {
  POPUP_PROTOCOL_ID,
  POPUP_PROTOCOL_VERSION,
  createWebPopupProvider,
  encodePopupEnvelope,
  isAllowedOpenerOrigin,
  isAllowedPopupOrigin,
  isWebPopupProvider,
  parsePopupEnvelope,
  resolveWalletConnectUrl,
} from "@dusk-network/connect/popup";

const BOOT = "0123456789abcdef0123456789abcdef";
const WALLET_ORIGIN = "https://wallet.dusk.network";
const CONNECT_URL = `${WALLET_ORIGIN}/connect.html`;
function makeFakePopupWindow() {
  const posted = [];
  const win = {
    closed: false,
    focus: mock.fn(),
    close: mock.fn(() => {
      win.closed = true;
    }),
    postMessage: mock.fn((data, origin) => {
      posted.push({ data, origin });
    }),
  };
  return { win: win, raw: win, posted };
}
function makeFakeHostWindow(openImpl) {
  const messageListeners = new Set();
  const host = {
    location: { origin: "https://bridge.dusk.network" },
    open: mock.fn(openImpl),
    addEventListener: mock.fn((type, fn) => {
      if (type === "message" && typeof fn === "function") {
        messageListeners.add(fn);
      }
    }),
    removeEventListener: mock.fn((type, fn) => {
      if (type === "message" && typeof fn === "function") {
        messageListeners.delete(fn);
      }
    }),
  };
  const deliver = (origin, source, data) => {
    for (const fn of [...messageListeners]) {
      fn({ origin, source, data, ports: [] });
    }
  };
  return { host: host, raw: host, messageListeners, deliver };
}
const HEADER = { protocol: POPUP_PROTOCOL_ID, v: POPUP_PROTOCOL_VERSION, boot: BOOT };
const READY = encodePopupEnvelope({ ...HEADER, type: "READY" });
/** The REQ envelope the provider posted as message `index`. */
function postedReq(popup, index = 0) {
  const parsed = parsePopupEnvelope(popup.posted[index]?.data);
  if (!parsed.ok || parsed.msg.type !== "REQ") throw new Error("expected REQ");
  return parsed.msg;
}
/** Encode a wallet message that echoes the session and request ids of `req`. */
function replyTo({ sessionId, requestId }, fields) {
  return encodePopupEnvelope({ ...HEADER, sessionId, requestId, ...fields });
}

describe("popup protocol security & lifecycle", () => {
  it("enforces strict envelope validation, origin rules, and prototype-pollution rejection", () => {
    assert.equal(isAllowedPopupOrigin("https://wallet.dusk.network"), true);
    assert.equal(isAllowedPopupOrigin("http://wallet.dusk.network"), false);
    assert.equal(isAllowedPopupOrigin("http://127.0.0.1:4311", { allowLocalHttp: true }), true);
    assert.equal(isAllowedPopupOrigin("https://app.dusk.network", { selfOrigin: "https://app.dusk.network" }), false);
    assert.equal(isAllowedOpenerOrigin("https://app.example", WALLET_ORIGIN), true);
    for (const bad of [WALLET_ORIGIN, "null", "https://app.example/", "http://localhost", "https://u@a.test"]) {
      assert.equal(isAllowedOpenerOrigin(bad, WALLET_ORIGIN), false);
    }
    for (const badSelf of ["", "null", "http://wallet.dusk.network", `${WALLET_ORIGIN}/`]) {
      assert.equal(isAllowedOpenerOrigin("https://app.example", badSelf), false);
    }
    assert.equal(isAllowedOpenerOrigin("http://localhost", WALLET_ORIGIN, true), true);
    assert.equal(resolveWalletConnectUrl(CONNECT_URL).walletOrigin, WALLET_ORIGIN);
    assert.throws(() => resolveWalletConnectUrl(`${WALLET_ORIGIN}/`), TypeError);
    assert.throws(() => resolveWalletConnectUrl(`${CONNECT_URL}?foo=1`), TypeError);
    const ready = encodePopupEnvelope({
      protocol: POPUP_PROTOCOL_ID,
      v: POPUP_PROTOCOL_VERSION,
      type: "READY",
      boot: BOOT,
    });
    assertFields(parsePopupEnvelope(ready), { ok: true, msg: { type: "READY", boot: BOOT } });
    // Prototype pollution and unknown fields rejected
    assert.equal(
      parsePopupEnvelope(`{"protocol":"${POPUP_PROTOCOL_ID}","v":1,"type":"READY","boot":"${BOOT}","__proto__":{}}`).ok,
      false
    );
    assert.equal(
      parsePopupEnvelope(`{"protocol":"${POPUP_PROTOCOL_ID}","v":1,"type":"READY","boot":"${BOOT}","extra":1}`).ok,
      false
    );
  });
  it("accepts each wire limit exactly and rejects the next increment", () => {
    const req = { ...HEADER, type: "REQ", sessionId: BOOT, requestId: "id", method: "dusk_signAuth" };
    const encode = (params) => JSON.stringify({ ...req, params });
    const room = 256 * 1024 - encode("").length;
    const keys = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, null]));
    const nested = (n) =>
      Array(n)
        .fill(null)
        .reduce((value) => [value], null);
    for (const [at, beyond] of [
      ["é".repeat(room >> 1) + "x".repeat(room % 2), "é".repeat((room >> 1) + 1)],
      [keys(256), keys(257)],
      [Array(1024), Array(1025)],
      [nested(15), nested(16)],
    ]) {
      assert.equal(parsePopupEnvelope(encode(at)).ok, true);
      assertFields(parsePopupEnvelope(encode(beyond)), { ok: false, reasonCode: "invalid_envelope" });
    }
  });
  it("returns { ok: false } instead of throwing when an envelope field has the wrong JSON type", () => {
    const base = { protocol: POPUP_PROTOCOL_ID, v: POPUP_PROTOCOL_VERSION, boot: BOOT };
    const req = { ...base, type: "REQ", sessionId: BOOT, requestId: "req-1", method: "dusk_signAuth" };
    const res = { ...base, type: "RES", sessionId: BOOT, requestId: "req-1", ok: false };
    assert.equal(parsePopupEnvelope(JSON.stringify(req)).ok, true);
    // Objects are rebuilt without a prototype, so String(value) on any of these would throw.
    for (const bad of [{}, { toString: null }, [{}], null, 7]) {
      for (const envelope of [
        { ...base, type: bad },
        { ...base, type: "READY", boot: bad },
        { ...req, sessionId: bad },
        { ...req, requestId: bad },
        { ...req, method: bad },
        { ...req, expected: { chainId: bad } },
        { ...base, type: "PING", sessionId: BOOT, requestId: "req-1", nonce: bad },
        { ...base, type: "CLOSE", sessionId: BOOT, reason: bad },
        { ...res, ok: bad },
        { ...res, error: { code: 4001, message: bad } },
      ]) {
        const result = parsePopupEnvelope(JSON.stringify(envelope));
        assert.equal(typeof result.reason, "string");
        assert.deepEqual(result, {
          ok: false,
          reasonCode: "method" in envelope && envelope.method === bad ? "invalid_method_type" : "invalid_envelope",
          reason: result.reason,
        });
      }
    }
    assert.deepEqual(parsePopupEnvelope(JSON.stringify({ ...req, method: {} })), {
      ok: false,
      reasonCode: "invalid_method_type",
      reason: "Disallowed or unknown REQ.method: object",
    });
    assert.deepEqual(parsePopupEnvelope(JSON.stringify({ ...req, method: "eth_sign" })), {
      ok: false,
      reasonCode: "unsupported_method",
      reason: "Disallowed or unknown REQ.method: eth_sign",
    });
  });
  it("registers ZERO window message listeners at creation (StrictMode safe) and detaches on teardown", async () => {
    const popup = makeFakePopupWindow();
    const { host, messageListeners, deliver } = makeFakeHostWindow(() => popup.win);
    const provider = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
    assert.equal(isWebPopupProvider(provider), true);
    const events = [];
    for (const name of ["chainChanged", "duskNodeChanged", "profilesChanged", "connect", "disconnect"]) {
      provider.on(name, () => events.push(name));
    }
    // Zero listener leak before user ever interacts!
    assert.equal(messageListeners.size, 0);
    const reqPromise = provider.request({ method: "dusk_requestProfiles" });
    assert.equal(messageListeners.size, 1);
    deliver(WALLET_ORIGIN, popup.win, READY);
    await Promise.resolve();
    const reqEnv = postedReq(popup);
    // Mismatched boot token on RES must be ignored so spoofed frames cannot settle requests.
    deliver(
      WALLET_ORIGIN,
      popup.win,
      encodePopupEnvelope({
        protocol: POPUP_PROTOCOL_ID,
        v: POPUP_PROTOCOL_VERSION,
        boot: "ff".repeat(16),
        sessionId: reqEnv.sessionId,
        requestId: reqEnv.requestId,
        type: "RES",
        ok: false,
        error: { code: 4001, message: "spoofed" },
      })
    );
    deliver(
      WALLET_ORIGIN,
      popup.win,
      replyTo(reqEnv, {
        type: "RES",
        ok: true,
        result: [{ profileId: "p0", account: "acct0", name: "InvalidUpper.dusk" }],
        state: {
          authorized: true,
          chainId: "dusk:2",
          nodeUrl: "https://testnet.nodes.dusk.network",
          networkName: "Testnet",
          profiles: [{ profileId: "p0", account: "acct0", name: "InvalidUpper.dusk" }],
        },
      })
    );
    await reqPromise;
    assert.deepEqual(events, ["chainChanged", "duskNodeChanged", "profilesChanged", "connect"]);
    // Detached cleanly after terminal/non-keepAlive response!
    assert.equal(messageListeners.size, 0);
    // The profile normalizer strips a mixed-case name.
    assert.equal(provider.profiles?.[0]?.name, undefined);
    assert.deepEqual(provider.node, {
      chainId: "dusk:2",
      nodeUrl: "https://testnet.nodes.dusk.network",
      networkName: "Testnet",
    });
    events.length = 0;
    popup.raw.closed = false;
    const disconnect = provider.request({ method: "dusk_disconnect" });
    deliver(WALLET_ORIGIN, popup.win, READY);
    await Promise.resolve();
    const request = postedReq(popup, popup.posted.length - 1);
    deliver(WALLET_ORIGIN, popup.win, replyTo(request, { type: "RES", ok: true, result: true }));
    await disconnect;
    assert.deepEqual(events, ["profilesChanged", "disconnect"]);
    // Authoritative msg.state (authorized: false or newer profiles) must win over conflicting msg.result!
    for (const scenario of [
      {
        state: { authorized: false, chainId: null, nodeUrl: "", networkName: "", profiles: [] },
        expectedAuth: false,
        expectedProfiles: [],
      },
      {
        state: {
          authorized: true,
          chainId: "dusk:2",
          nodeUrl: "https://testnet.nodes.dusk.network",
          networkName: "Testnet",
          profiles: [{ profileId: "p1", account: "acct1" }],
        },
        expectedAuth: true,
        expectedProfiles: [{ profileId: "p1", account: "acct1" }],
      },
    ]) {
      const popup2 = makeFakePopupWindow();
      const { host: host2, deliver: deliver2 } = makeFakeHostWindow(() => popup2.win);
      const prov2 = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host2 });
      const reqP = prov2.request({ method: "dusk_requestProfiles" });
      deliver2(WALLET_ORIGIN, popup2.win, READY);
      await Promise.resolve();
      const env = postedReq(popup2);
      deliver2(
        WALLET_ORIGIN,
        popup2.win,
        replyTo(env, {
          type: "RES",
          ok: true,
          result: [{ profileId: "p0", account: "acct0" }],
          state: scenario.state,
        })
      );
      await reqP;
      assert.equal(prov2.isAuthorized, scenario.expectedAuth);
      assert.deepEqual(prov2.profiles, scenario.expectedProfiles);
      prov2.destroy();
    }
    provider.destroy();
  });
  it("distinguishes pre-PING close (user_rejected) from post-PING close (outcome_unknown) and forwards expected", async () => {
    const popup = makeFakePopupWindow();
    const { host, deliver } = makeFakeHostWindow(() => popup.win);
    const provider = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
    // Send tx with explicit expected context
    const txPromise = provider.request({
      method: "dusk_sendTransaction",
      params: {
        kind: "contract_call",
        privacy: "public",
        contractId: SAMPLE_CONTRACT_ID,
        fnName: "deposit",
        fnArgs: new Uint8Array([1, 2]),
      },
      expected: { chainId: "dusk:2", account: "acct0" },
    });
    deliver(WALLET_ORIGIN, popup.win, READY);
    await Promise.resolve();
    const reqEnv = postedReq(popup);
    assert.deepEqual({ ...reqEnv.expected }, { chainId: "dusk:2", account: "acct0" });
    // Wallet sends PING right before signing -> provider replies PONG and marks signingStarted = true
    deliver(WALLET_ORIGIN, popup.win, replyTo(reqEnv, { type: "PING", nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }));
    assert.equal(popup.posted.length, 2);
    // Popup closes unexpectedly AFTER signing started -> must reject with outcome_unknown!
    const settled = txPromise.then(
      () => null,
      (err) => err
    );
    popup.raw.closed = true;
    const err = await settled;
    assert.equal(isDuskError(err, "outcome_unknown"), true);
    provider.destroy();
  });
  it("reports how far a send got for every way of losing the popup", async () => {
    const coop = { reason: "disconnected", code: 4900, data: { reason: "coop_or_popup_closed", sent: false } };
    const reloaded = { reason: "disconnected", code: 4900, data: { reason: "popup_reloaded", sent: false } };
    const rejected = (reason) => ({ reason: "user_rejected", code: 4001, data: { reason, sent: false } });
    const unknown = { reason: "outcome_unknown", code: 4900, submission: "unknown", data: { sent: "unknown" } };
    for (const [loss, stage, expected] of [
      ["popup_closed", "opened", coop],
      ["popup_closed", "dispatched", rejected("popup_closed")],
      ["popup_closed", "signing", unknown],
      ["wallet_closed", "dispatched", rejected("wallet_closed")],
      ["wallet_closed", "signing", unknown],
      ["popup_reloaded", "dispatched", reloaded],
      ["popup_reloaded", "signing", unknown],
    ]) {
      const popup = makeFakePopupWindow();
      const { host, deliver } = makeFakeHostWindow(() => popup.win);
      const provider = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
      const settled = provider
        .request({
          method: "dusk_sendTransaction",
          params: { kind: "transfer", privacy: "public", to: "dest", amount: "1" },
        })
        .catch((err) => err);
      if (stage !== "opened") {
        deliver(WALLET_ORIGIN, popup.win, READY);
        await Promise.resolve();
        const req = postedReq(popup);
        if (stage === "signing") deliver(WALLET_ORIGIN, popup.win, replyTo(req, { type: "PING", nonce: BOOT }));
        if (loss === "wallet_closed") {
          const close = { ...HEADER, type: "CLOSE", sessionId: req.sessionId };
          deliver(WALLET_ORIGIN, popup.win, encodePopupEnvelope(close));
        } else if (loss === "popup_reloaded") {
          const rebooted = { ...HEADER, type: "READY", boot: "f".repeat(32) };
          deliver(WALLET_ORIGIN, popup.win, encodePopupEnvelope(rebooted));
        }
      }
      if (loss === "popup_closed") popup.raw.closed = true;
      assertFields(await settled, expected, `${loss} while ${stage}`);
    }
  });
  it("handles onPopupBlocked recovery and leaves popup open on wallet-reported outcome_unknown", async () => {
    const popup = makeFakePopupWindow();
    let allowOpen = false;
    const { host, deliver } = makeFakeHostWindow(() => (allowOpen ? popup.win : null));
    let aborted = false;
    const provider = createWebPopupProvider({
      connectUrl: CONNECT_URL,
      windowRef: host,
      onPopupBlocked: (ctx) => {
        ctx.signal.addEventListener("abort", () => {
          aborted = true;
        });
        allowOpen = true;
        assert.equal(ctx.retry(), true);
      },
    });
    const reqPromise = provider.request({
      method: "dusk_sendTransaction",
      params: { kind: "transfer", privacy: "public", to: "dest", amount: "100" },
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(aborted, true);
    deliver(WALLET_ORIGIN, popup.win, READY);
    await new Promise((r) => setTimeout(r, 0));
    const reqEnv = postedReq(popup);
    deliver(
      WALLET_ORIGIN,
      popup.win,
      replyTo(reqEnv, {
        type: "RES",
        ok: false,
        error: { code: 4900, message: "Check Activity", data: { reason: "outcome_unknown" } },
      })
    );
    await assert.rejects(reqPromise, (e) => isDuskError(e, "outcome_unknown"));
    // Popup stays open so wallet's own guidance screen remains visible!
    assert.equal(popup.raw.close.mock.callCount(), 0);
    provider.destroy();
  });
  it("supports keepOpenForFlow across requests, rejects boot reload, rejects custom nodeUrl, and rejects destroy mid-sign as outcome_unknown", async () => {
    const popup = makeFakePopupWindow();
    const { host, messageListeners, deliver } = makeFakeHostWindow(() => popup.win);
    const provider = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
    // Unsupported read methods & custom nodeUrl fail cleanly
    await assert.rejects(provider.request({ method: "dusk_getPublicBalance" }), (e) => isDuskError(e, "unsupported"));
    await assert.rejects(
      provider.request({ method: "dusk_switchNetwork", params: { nodeUrl: "https://custom.node" } }),
      (e) => isDuskError(e, "invalid_params")
    );
    // keepOpenForFlow keeps popup + message listener alive across non-terminal connect -> terminal send
    assert.equal(provider.prepareFromGesture({ keepOpenForFlow: true }), true);
    assert.equal(messageListeners.size, 1);
    deliver(WALLET_ORIGIN, popup.win, READY);
    const connectP = provider.request({ method: "dusk_requestProfiles" });
    await new Promise((r) => setTimeout(r, 0));
    const req1 = postedReq(popup);
    deliver(
      WALLET_ORIGIN,
      popup.win,
      replyTo(req1, {
        type: "RES",
        ok: true,
        result: [{ profileId: "p0", account: "acct0" }],
        state: { authorized: true, chainId: "dusk:2", profiles: [{ profileId: "p0", account: "acct0" }] },
      })
    );
    await connectP;
    assert.equal(popup.raw.close.mock.callCount(), 0);
    assert.equal(messageListeners.size, 1);
    // Next terminal request reuses the SAME popup without calling window.open again!
    const sendP = provider.request({
      method: "dusk_sendTransaction",
      params: { kind: "transfer", privacy: "public", to: "dest", amount: "10" },
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(host.open.mock.callCount(), 1);
    const req2 = postedReq(popup, 1);
    // PING starts signing -> destroy() must reject with outcome_unknown and detach message listener!
    deliver(WALLET_ORIGIN, popup.win, replyTo(req2, { type: "PING", nonce: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }));
    const settled = sendP.then(
      () => null,
      (e) => e
    );
    provider.destroy();
    assert.equal(isDuskError(await settled, "outcome_unknown"), true);
    assert.equal(messageListeners.size, 0);
  });
  it("handles onPopupBlocked cancel vs failed-retry, avoids duplicate window.open, closes idle prepared popups, and clears sticky keepOpenForFlow", async () => {
    // 1. Cancel without retry -> popup_blocked_cancelled (sent: false); failed retry then cancel -> popup_blocked (sent: false)
    for (const tryRetryFirst of [false, true]) {
      let aborted = false;
      const { host } = makeFakeHostWindow(() => null);
      const p = createWebPopupProvider({
        connectUrl: CONNECT_URL,
        windowRef: host,
        onPopupBlocked: (ctx) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
          });
          if (tryRetryFirst) assert.equal(ctx.retry(), false);
          ctx.cancel();
        },
      });
      // prepareFromGesture blocked in same turn must NOT trigger a second window.open inside request()!
      assert.equal(p.prepareFromGesture(), false);
      await assert.rejects(p.request({ method: "dusk_requestProfiles" }), (e) => {
        if (!isDuskError(e, tryRetryFirst ? "popup_blocked" : "popup_blocked_cancelled")) return false;
        return e.data?.sent === false;
      });
      assert.equal(aborted, true);
      assert.equal(host.open.mock.callCount(), tryRetryFirst ? 2 : 1);
      p.destroy();
    }
    // 2. closePreparedPopup closes idle prepared popup, clears keepOpenForFlow, and never kills an active request
    const popups = [makeFakePopupWindow(), makeFakePopupWindow()];
    let openIdx = 0;
    const { host, messageListeners, deliver } = makeFakeHostWindow(() => popups[openIdx++]?.win ?? null);
    const p2 = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
    assert.equal(p2.prepareFromGesture({ keepOpenForFlow: true }), true);
    assert.equal(messageListeners.size, 1);
    p2.closePreparedPopup();
    assert.equal(popups[0].raw.close.mock.callCount(), 1);
    assert.equal(messageListeners.size, 0);
    // Next request opens fresh popup and does NOT inherit stale keepOpenForFlow=true
    const reqP = p2.request({ method: "dusk_requestProfiles" });
    deliver(WALLET_ORIGIN, popups[1].win, READY);
    await new Promise((r) => setTimeout(r, 0));
    // closePreparedPopup while request is active must be a no-op!
    p2.closePreparedPopup();
    assert.equal(popups[1].raw.close.mock.callCount(), 0);
    const env = postedReq(popups[1]);
    deliver(
      WALLET_ORIGIN,
      popups[1].win,
      replyTo(env, {
        type: "RES",
        ok: true,
        result: [{ profileId: "p0", account: "acct0" }],
        state: { authorized: true, chainId: "dusk:2", profiles: [{ profileId: "p0", account: "acct0" }] },
      })
    );
    await reqP;
    // Closed automatically because keepOpenForFlow was cleared!
    assert.equal(popups[1].raw.close.mock.callCount(), 1);
    assert.equal(messageListeners.size, 0);
    p2.destroy();
  });
  it("ignores messages from untrusted origins or foreign Window sources", async () => {
    const popup = makeFakePopupWindow();
    const foreignPopup = makeFakePopupWindow();
    const { host, deliver } = makeFakeHostWindow(() => popup.win);
    const provider = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
    const reqPromise = provider.request({ method: "dusk_requestProfiles" });
    await new Promise((r) => setTimeout(r, 0));
    // Spoofed origin with real popup source must be ignored (no REQ sent yet)
    deliver("https://evil.example", popup.win, READY);
    // Real origin with foreign popup source must also be ignored
    deliver(WALLET_ORIGIN, foreignPopup.win, READY);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(popup.posted.length, 0);
    // Genuine origin + genuine popup source completes READY -> REQ
    deliver(WALLET_ORIGIN, popup.win, READY);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(popup.posted.length, 1);
    const req = postedReq(popup);
    // Spoofed RES from wrong origin or wrong source must NOT settle the pending request
    const spoofedRes = replyTo(req, {
      type: "RES",
      ok: true,
      result: [{ profileId: "p-evil", account: "evil" }],
      state: { authorized: true, chainId: "dusk:2", profiles: [{ profileId: "p-evil", account: "evil" }] },
    });
    deliver("https://evil.example", popup.win, spoofedRes);
    deliver(WALLET_ORIGIN, foreignPopup.win, spoofedRes);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(provider.isAuthorized, false);
    // Genuine RES resolves cleanly
    deliver(
      WALLET_ORIGIN,
      popup.win,
      replyTo(req, {
        type: "RES",
        ok: true,
        result: [{ profileId: "p0", account: "acct0" }],
        state: { authorized: true, chainId: "dusk:2", profiles: [{ profileId: "p0", account: "acct0" }] },
      })
    );
    assert.deepEqual(await reqPromise, [{ profileId: "p0", account: "acct0" }]);
    provider.destroy();
  });
  it("tags pre-dispatch send errors as not_sent, closes retried popups on destroy/throw, and clears stale keepOpenForFlow", async () => {
    // 1. Pre-dispatch dusk_sendTransaction errors always carry sent: false & submission: "not_sent"
    const pDestroyed = createWebPopupProvider({
      connectUrl: CONNECT_URL,
      windowRef: makeFakeHostWindow(() => null).host,
    });
    pDestroyed.destroy();
    const validTransfer = { kind: "transfer", privacy: "public", to: "acct1", amount: "1" };
    await assert.rejects(
      pDestroyed.request({ method: "dusk_sendTransaction", params: validTransfer }),
      (e) => isDuskError(e, "disconnected") && e.data?.sent === false
    );
    const pThrow = createWebPopupProvider({
      connectUrl: CONNECT_URL,
      windowRef: makeFakeHostWindow(() => null).host,
      onPopupBlocked: () => {
        throw new Error("ui prompt crashed");
      },
    });
    await assert.rejects(
      pThrow.request({ method: "dusk_sendTransaction", params: validTransfer }),
      (e) => isDuskError(e) && e.submission === "not_sent" && e.data?.sent === false && /ui prompt crashed/.test(e.message)
    );
    pThrow.destroy();
    // Oversized envelope AND BigInt in display both fail before postMessage with submission: "not_sent"
    for (const badParams of [
      {
        kind: "contract_call",
        privacy: "public",
        contractId: "0x" + "11".repeat(32),
        fnName: "ping",
        fnArgs: "0x" + "aa".repeat(200_000),
      },
      {
        kind: "contract_call",
        privacy: "public",
        contractId: "0x" + "11".repeat(32),
        fnName: "ping",
        display: { bad: 1n },
      },
    ]) {
      const popup = makeFakePopupWindow();
      const { host, deliver } = makeFakeHostWindow(() => popup.win);
      const pEncode = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
      const reqP = pEncode.request({ method: "dusk_sendTransaction", params: badParams });
      deliver(WALLET_ORIGIN, popup.win, READY);
      await assert.rejects(reqP, (e) => isDuskError(e) && e.submission === "not_sent" && e.data?.sent === false);
      assert.equal(
        popup.posted.filter((entry) => {
          const parsed = parsePopupEnvelope(entry.data);
          return parsed.ok && parsed.msg.type === "REQ";
        }).length,
        0
      );
      pEncode.destroy();
    }
    // 2. retry() followed immediately by destroy() OR callback throw closes the opened window
    for (const mode of ["destroy", "throw"]) {
      const retryPopup = makeFakePopupWindow();
      let calls = 0;
      const { host } = makeFakeHostWindow(() => (++calls === 1 ? null : retryPopup.win));
      let provider;
      provider = createWebPopupProvider({
        connectUrl: CONNECT_URL,
        windowRef: host,
        onPopupBlocked: (ctx) => {
          assert.equal(ctx.retry(), true);
          if (mode === "destroy") {
            provider.destroy();
          } else {
            throw new Error("post-retry crash");
          }
        },
      });
      await assert.rejects(provider.request({ method: "dusk_requestProfiles" }));
      assert.ok(retryPopup.raw.close.mock.callCount() > 0);
      provider.destroy();
    }
    // 3. Stale keepOpenForFlow is cleared after (a) blocked prepare with no request,
    // (b) manually closed prepared popup before poll, and (c) closePreparedPopup() during in-flight request
    for (const mode of ["blocked_prepare", "dead_prepared", "close_mid_flight"]) {
      const popups = [makeFakePopupWindow(), makeFakePopupWindow()];
      let idx = 0;
      const { host, deliver } = makeFakeHostWindow(() => {
        if (mode === "blocked_prepare" && idx === 0) {
          idx++;
          return null;
        }
        return popups[idx++]?.win ?? null;
      });
      const pFlow = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
      if (mode === "blocked_prepare") {
        assert.equal(pFlow.prepareFromGesture({ keepOpenForFlow: true }), false);
        await Promise.resolve(); // microtask clears orphaned keepOpenForFlow
      } else if (mode === "dead_prepared") {
        assert.equal(pFlow.prepareFromGesture({ keepOpenForFlow: true }), true);
        popups[0].raw.closed = true; // closed manually before 250ms poll runs
      } else {
        assert.equal(pFlow.prepareFromGesture({ keepOpenForFlow: true }), true);
      }
      const activePopup = mode === "close_mid_flight" ? popups[0] : popups[1];
      const reqP = pFlow.request({ method: "dusk_requestProfiles" });
      deliver(WALLET_ORIGIN, activePopup.win, READY);
      await new Promise((r) => setTimeout(r, 0));
      if (mode === "close_mid_flight") {
        // Calling closePreparedPopup while in-flight keeps the active popup alive until RES,
        // but clears keepOpenForFlow so RES closes it cleanly!
        pFlow.closePreparedPopup();
        assert.equal(activePopup.raw.close.mock.callCount(), 0);
      }
      const req = postedReq(activePopup);
      deliver(
        WALLET_ORIGIN,
        activePopup.win,
        replyTo(req, {
          type: "RES",
          ok: true,
          result: [{ profileId: "p0", account: "acct0" }],
          state: { authorized: true, chainId: "dusk:2", profiles: [{ profileId: "p0", account: "acct0" }] },
        })
      );
      await reqP;
      assert.equal(activePopup.raw.close.mock.callCount(), 1);
      pFlow.destroy();
    }
    // 4. Popup RES with 4001/4100 + data.sent:"unknown" sanitizes misleading wording, preserves hash, and leaves popup open!
    const TX_HASH = "dd".repeat(32);
    for (const [code, message] of [
      [4001, "User rejected the request"],
      [4100, "Not authorized"],
    ]) {
      const popup = makeFakePopupWindow();
      const { host, deliver } = makeFakeHostWindow(() => popup.win);
      const prov = createWebPopupProvider({ connectUrl: CONNECT_URL, windowRef: host });
      const reqP = prov.request({ method: "dusk_sendTransaction", params: validTransfer });
      deliver(WALLET_ORIGIN, popup.win, READY);
      await new Promise((r) => setTimeout(r, 0));
      const req = postedReq(popup);
      deliver(
        WALLET_ORIGIN,
        popup.win,
        replyTo(req, {
          type: "RES",
          ok: false,
          error: { code, message, data: { sent: "unknown", hash: TX_HASH } },
        })
      );
      await assert.rejects(
        reqP,
        (e) =>
          isDuskError(e, "outcome_unknown") &&
          e.submission === "unknown" &&
          e.code === 4900 &&
          e.data?.hash === TX_HASH &&
          !/rejected|not authorized/i.test(e.message)
      );
      // Guidance window stays open on uncertain RES!
      assert.equal(popup.raw.close.mock.callCount(), 0);
      prov.destroy();
    }
    // 5. Destroy scheduled right after retry() resolves still closes the opened popup window via post-await guard
    {
      const retryPopup = makeFakePopupWindow();
      let openCount = 0;
      const { host } = makeFakeHostWindow(() => (++openCount === 1 ? null : retryPopup.win));
      let prov;
      prov = createWebPopupProvider({
        connectUrl: CONNECT_URL,
        windowRef: host,
        onPopupBlocked: (ctx) => {
          queueMicrotask(() => {
            assert.equal(ctx.retry(), true);
            queueMicrotask(() => prov.destroy());
          });
        },
      });
      await assert.rejects(prov.request({ method: "dusk_requestProfiles" }));
      assert.ok(retryPopup.raw.close.mock.callCount() > 0);
    }
    // 6. onPopupBlocked throwing null-prototype or hostile-getter objects normalizes cleanly and does not wedge inFlight
    for (const hostile of [
      Object.create(null),
      {
        get data() {
          throw new TypeError("data unavailable");
        },
      },
    ]) {
      const popup = makeFakePopupWindow();
      let blockedOnce = true;
      const { host, deliver } = makeFakeHostWindow(() => (blockedOnce ? ((blockedOnce = false), null) : popup.win));
      const prov = createWebPopupProvider({
        connectUrl: CONNECT_URL,
        windowRef: host,
        onPopupBlocked: () => {
          throw hostile;
        },
      });
      await assert.rejects(
        prov.request({ method: "dusk_sendTransaction", params: validTransfer }),
        (e) => isDuskError(e, "internal") && e.submission === "not_sent"
      );
      assert.equal(prov.isBusy, false);
      // Provider is not stuck busy: a subsequent request opens and succeeds normally.
      const nextP = prov.request({ method: "dusk_requestProfiles" });
      deliver(WALLET_ORIGIN, popup.win, READY);
      await new Promise((r) => setTimeout(r, 0));
      const req = postedReq(popup);
      deliver(WALLET_ORIGIN, popup.win, replyTo(req, { type: "RES", ok: true, result: [{ account: "acct-1" }] }));
      assert.deepEqual(await nextP, [{ account: "acct-1" }]);
      prov.destroy();
    }
  });
});
