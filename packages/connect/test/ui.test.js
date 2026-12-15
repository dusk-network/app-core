import "./dom.js";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { createMockProvider } from "./fixture.js";
import { createDuskWallet } from "@dusk-network/connect";
import {
  DUSK_CONNECT_BUTTON_TAG,
  createDuskConnectKit,
  createDuskConnectModal,
  defineDuskConnectButton,
} from "@dusk-network/connect/ui";

describe("side-effect-free UI (modal, connect button, appkit)", () => {
  it("importing @dusk-network/connect/ui does NOT auto-register custom elements", () => {
    assert.equal(customElements.get(DUSK_CONNECT_BUTTON_TAG), undefined);
    assert.equal(defineDuskConnectButton(), true);
    assert.notEqual(customElements.get(DUSK_CONNECT_BUTTON_TAG), undefined);
    // Idempotent second call
    assert.equal(defineDuskConnectButton(), true);
  });
  it("modal renders session states, custom installTargets, and connects on single provider click", async () => {
    const ext = createMockProvider({
      uuid: "ext-1",
      name: "Dusk Extension",
      rdns: "network.dusk.extension",
      handler: (req) => {
        if (req.method === "dusk_requestProfiles") {
          const p = [{ profileId: "p0", account: "acct0", name: "alice.dusk" }];
          ext.setState({
            isAuthorized: true,
            chainId: "dusk:2",
            node: { chainId: "dusk:2", nodeUrl: "https://testnet.nodes.dusk.network", networkName: "Testnet" },
            profiles: p,
          });
          return p;
        }
        return null;
      },
    });
    // Missing wallets -> renders custom installTargets without external icons
    const emptyWallet = createDuskWallet({ autoRefresh: false, storageKey: null });
    const emptyModal = createDuskConnectModal(emptyWallet, {
      installTargets: [{ id: "custom", name: "Custom Wallet", url: "https://example.com" }],
    });
    emptyModal.open();
    const emptyHost = document.querySelector("[data-dusk-connect-modal]");
    assert.ok((emptyHost?.shadowRoot?.textContent).includes("Custom Wallet"));
    emptyModal.destroy();
    emptyWallet.destroy();
    // Provider click connects in 1 gesture and auto-closes modal
    const kit = createDuskConnectKit({
      wallet: { providers: [ext.detail], autoRefresh: false, storageKey: null },
      modal: { appName: "Demo", closeOnConnect: true },
    });
    kit.open();
    assert.equal(kit.modal.isOpen(), true);
    const modalHost = document.querySelector("[data-dusk-connect-modal]");
    const itemBtn = modalHost?.shadowRoot?.querySelector('[data-provider-id="ext-1"]');
    assert.ok(itemBtn);
    itemBtn?.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(kit.wallet.state.session.status, "connected");
    assert.equal(kit.modal.isOpen(), false);
    kit.destroy();
  });
  it("connect button renders connected profile name and network badge cleanly", () => {
    defineDuskConnectButton();
    const ext = createMockProvider({
      uuid: "ext-1",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialNode: {
        chainId: "dusk:2",
        nodeUrl: "https://testnet.nodes.dusk.network",
        networkName: "Testnet",
      },
      initialProfiles: [{ profileId: "p0", account: "acct0", name: "alice.dusk" }],
    });
    const wallet = createDuskWallet({ provider: ext.provider, autoRefresh: false });
    const el = document.createElement(DUSK_CONNECT_BUTTON_TAG);
    el.wallet = wallet;
    document.body.appendChild(el);
    assert.equal(el.shadowRoot?.querySelector(".label")?.textContent, "alice.dusk");
    assert.equal(el.shadowRoot?.querySelector(".net")?.textContent, "Testnet");
    el.remove();
    wallet.destroy();
  });
  it("closes modal when switching from an already-connected wallet A to wallet B", async () => {
    const provA = createMockProvider({
      uuid: "ext-a",
      name: "Wallet A",
      rdns: "wallet.a",
      initialAuthorized: true,
      initialChainId: "dusk:2",
      initialProfiles: [{ profileId: "p0", account: "acct0" }],
    });
    const provB = createMockProvider({
      uuid: "ext-b",
      name: "Wallet B",
      rdns: "wallet.b",
      handler: (req) => {
        if (req.method === "dusk_requestProfiles") {
          const next = [{ profileId: "p1", account: "acct1" }];
          provB.setState({ isAuthorized: true, chainId: "dusk:2", profiles: next });
          return next;
        }
        return null;
      },
    });
    const wallet = createDuskWallet({
      providers: [provA.detail, provB.detail],
      autoRefresh: false,
      storageKey: null,
    });
    wallet.selectProvider("ext-a");
    const modal = createDuskConnectModal(wallet, { closeOnConnect: true });
    modal.open();
    assert.equal(modal.isOpen(), true);
    const root = document.querySelector("[data-dusk-connect-modal]").shadowRoot;
    root.querySelector('[data-provider-id="ext-b"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(wallet.state.selectedProvider?.uuid, "ext-b");
    assert.equal(wallet.state.session.status === "connected" && wallet.state.session.profile.account, "acct1");
    assert.equal(modal.isOpen(), false);
    // If A is connected and clicking B resolves [] unauthorized, A stays selected and the modal stays open.
    wallet.selectProvider("ext-a");
    provB.setHandler((req) => {
      if (req.method === "dusk_requestProfiles") {
        provB.setState({ isAuthorized: false, profiles: [] });
        return [];
      }
      return null;
    });
    modal.open();
    const root2 = document.querySelector("[data-dusk-connect-modal]").shadowRoot;
    root2.querySelector('[data-provider-id="ext-b"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(wallet.state.selectedProvider?.uuid, "ext-a");
    assert.equal(modal.isOpen(), true);
    modal.destroy();
    wallet.destroy();
  });
  it("preserves owned web-popup provider across DOM reparenting and shows 'Connection cancelled.' on popup_blocked_cancelled", async () => {
    defineDuskConnectButton();
    const popupDestroy = mock.fn();
    const fakePopup = {
      closed: false,
      focus: mock.fn(),
      close: mock.fn(),
      postMessage: mock.fn(),
    };
    const hostWin = {
      location: { origin: "https://app.dusk.network" },
      open: mock.fn(() => fakePopup),
      addEventListener: mock.fn(),
      removeEventListener: mock.fn(),
    };
    const { createWebPopupProviderDetail } = await import("@dusk-network/connect/popup");
    const webDetail = createWebPopupProviderDetail({
      connectUrl: "https://wallet.dusk.network/connect.html",
      windowRef: hostWin,
    });
    const origDestroy = webDetail.provider.destroy.bind(webDetail.provider);
    webDetail.provider.destroy = () => {
      popupDestroy();
      origDestroy();
    };
    const parentA = document.createElement("div");
    const parentB = document.createElement("div");
    document.body.appendChild(parentA);
    document.body.appendChild(parentB);
    const el = document.createElement(DUSK_CONNECT_BUTTON_TAG);
    el.walletOptions = { providers: [webDetail], autoRefresh: false, storageKey: null };
    parentA.appendChild(el);
    assert.notEqual(el.wallet, null);
    // Moving the element to another parent fires disconnectedCallback -> connectedCallback synchronously
    // and must NOT destroy the owned wallet or its configured web-popup provider!
    parentB.appendChild(el);
    await Promise.resolve();
    assert.equal(popupDestroy.mock.callCount(), 0);
    assert.equal(el.wallet?.prepareProviderGesture(), true);
    // Permanently removing the element tears down cleanly after a microtask
    el.remove();
    await Promise.resolve();
    assert.equal(popupDestroy.mock.callCount(), 1);
    parentA.remove();
    parentB.remove();
    // Modal maps popup_blocked_cancelled to "Connection cancelled." (both single- and multi-provider clicks)
    const blockedWeb = createMockProvider({
      uuid: "web-blocked",
      name: "Dusk Web Wallet",
      rdns: "network.dusk.web",
      transport: "web",
      handler: (req) => {
        if (req.method === "dusk_requestProfiles") {
          throw {
            code: 4001,
            message: "User cancelled opening the Dusk Web Wallet popup",
            data: { reason: "popup_blocked_cancelled", sent: false },
          };
        }
        return null;
      },
    });
    const otherExt = createMockProvider({
      uuid: "ext-other",
      name: "Other Wallet",
      rdns: "wallet.other",
    });
    // Primary button path (e.g. single provider selected)
    const wSingle = createDuskWallet({ providers: [blockedWeb.detail], autoRefresh: false, storageKey: null });
    const mSingle = createDuskConnectModal(wSingle);
    mSingle.open();
    const sRoot = document.querySelector("[data-dusk-connect-modal]").shadowRoot;
    sRoot.querySelector('[data-action="primary"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sRoot.querySelector(".dconnect-msg")?.textContent, "Connection cancelled.");
    mSingle.destroy();
    wSingle.destroy();
    // Provider row click path
    const wMulti = createDuskWallet({
      providers: [blockedWeb.detail, otherExt.detail],
      autoRefresh: false,
      storageKey: null,
    });
    const mMulti = createDuskConnectModal(wMulti);
    mMulti.open();
    const mRoot = document.querySelector("[data-dusk-connect-modal]").shadowRoot;
    mRoot.querySelector('[data-provider-id="web-blocked"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mRoot.querySelector(".dconnect-msg")?.textContent, "Connection cancelled.");
    mMulti.destroy();
    wMulti.destroy();
  });
});
