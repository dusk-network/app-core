import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isAllowedOpenerOrigin, isAllowedPopupOrigin, isLoopbackHttpOrigin, popupOriginPolicy, resolveWalletConnectUrl } from "@dusk-network/provider-wire";

const WALLET = "https://wallet.dusk.network";

describe("a popup's origins", () => {
  it("are https, written exactly, without credentials, never the page's own, and on this machine over http only when allowed", () => {
    assert.equal(isAllowedPopupOrigin("https://app.example", { selfOrigin: "https://wallet.example" }), true);
    assert.equal(isAllowedPopupOrigin("https://wallet.example", { selfOrigin: "https://wallet.example" }), false);

    for (const bad of [
      "null", "", undefined, null, 42, {}, ["https://app.example"],
      "http://app.example", "https://app.example/", "https://app.example:443", "https://APP.example", " https://app.example", "https://app.example/connect.html",
      "https://user:pass@app.example", "https://user@app.example", "data:text/html,hi", "file:///etc/passwd", "file://", "javascript:alert(1)", "blob:https://app.example/123", "ws://localhost", "chrome-extension://abc",
      "http://localhost.evil.example", "http://127.0.0.1.evil.example", "http://127.0.0.2", "http://0.0.0.0", "http://[::2]", "http://127.1",
    ]) {
      assert.equal(isAllowedPopupOrigin(bad, { allowLocalHttp: true }), false, String(bad));
    }
    for (const local of ["http://localhost:4102", "http://127.0.0.1:4102", "http://[::1]:4102", "http://localhost"]) {
      assert.equal(isAllowedPopupOrigin(local), false, local);
      assert.equal(isAllowedPopupOrigin(local, { allowLocalHttp: /** @type {any} */ ("yes") }), false, local);
      assert.equal(isAllowedPopupOrigin(local, { allowLocalHttp: true }), true, local);
    }
  });

  it("include this machine's for a wallet that's served from it itself, and for no other", () => {
    for (const local of ["http://127.0.0.1:4173", "http://localhost:4173", "http://[::1]:4173"]) assert.equal(isLoopbackHttpOrigin(local), true, local);
    for (const bad of ["https://127.0.0.1:4173", "http://wallet.example", "http://127.0.0.1:4173/", "http://127.0.0.2", "null", "", null]) {
      assert.equal(isLoopbackHttpOrigin(bad), false, String(bad));
    }

    const dev = popupOriginPolicy("http://127.0.0.1:4173");
    const prod = popupOriginPolicy(WALLET);

    assert.ok(Object.isFrozen(dev));
    assert.equal(isAllowedPopupOrigin("http://localhost:5555", dev), true);
    assert.equal(isAllowedPopupOrigin("http://127.0.0.1:4173", dev), false);
    assert.equal(prod.allowLocalHttp, false);
    assert.equal(isAllowedPopupOrigin("http://localhost:5555", prod), false);
    assert.equal(isAllowedPopupOrigin("https://app.example", prod), true);
  });

  it("let the wallet's window be opened by another origin, and only while its own is one that may take part", () => {
    assert.equal(isAllowedOpenerOrigin("https://app.example", WALLET), true);
    for (const bad of [WALLET, "null", "https://app.example/", "http://localhost", "https://u@a.test"]) assert.equal(isAllowedOpenerOrigin(bad, WALLET), false, bad);
    for (const self of ["", "null", "http://wallet.dusk.network", `${WALLET}/`]) assert.equal(isAllowedOpenerOrigin("https://app.example", self), false, self);
    assert.equal(isAllowedOpenerOrigin("http://localhost", WALLET, true), true);
  });
});

describe("the web wallet's connect page", () => {
  it("is a page of its own on an allowed origin, which its messages come from", () => {
    assert.deepEqual(resolveWalletConnectUrl(`${WALLET}/connect.html`), { connectUrl: `${WALLET}/connect.html`, walletOrigin: WALLET });
    assert.equal(resolveWalletConnectUrl("http://localhost:4173/connect.html", { allowLocalHttp: true }).walletOrigin, "http://localhost:4173");
  });

  it("is refused, with what's wrong, when it's anything else", () => {
    for (const [url, message] of /** @type {[any, RegExp][]} */ ([
      ["", /non-empty URL/],
      [null, /non-empty URL/],
      ["connect.html", /Invalid connectUrl/],
      ["javascript:alert(1)", /scheme: javascript:/],
      ["https://user:pass@wallet.dusk.network/connect.html", /credentials/],
      [`${WALLET}/connect.html?foo=1`, /query parameters or fragments/],
      [`${WALLET}/connect.html#x`, /query parameters or fragments/],
      [`${WALLET}/`, /isolated connect document/],
      [WALLET, /isolated connect document/],
      ["http://wallet.dusk.network/connect.html", /Disallowed web wallet origin/],
      ["http://localhost:4173/connect.html", /Disallowed web wallet origin/],
    ])) {
      assert.throws(() => resolveWalletConnectUrl(url), (error) => error instanceof TypeError && message.test(error.message), String(url));
    }
    assert.throws(() => resolveWalletConnectUrl(`${WALLET}/connect.html`, { selfOrigin: WALLET }), /Disallowed web wallet origin/);
  });
});
