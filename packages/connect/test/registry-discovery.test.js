import "./dom.js";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { ProviderRegistry, chooseProvider, readStoredPreference, writeStoredPreference } from "../dist/registry.js";
import { createMockProvider } from "./fixture.js";
import { assertFields } from "./helpers.js";
import {
  DUSK_ANNOUNCE_PROVIDER_EVENT,
  DUSK_REQUEST_PROVIDER_EVENT,
  announceDuskProvider,
  requestDuskProviders,
  subscribeDuskProviders,
} from "@dusk-network/connect";

describe("discovery & registry trust boundaries", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  it("forces untrusted window announcements to transport='extension' and enforces first-UUID wins", async () => {
    const spoofed = createMockProvider({
      uuid: "u-1",
      name: "Spoofer",
      rdns: "evil.wallet",
      transport: "web",
    });
    const duplicate = createMockProvider({
      uuid: "u-1",
      name: "Impostor",
      rdns: "impostor.wallet",
      transport: "extension",
    });
    const onRequest = () => {
      announceDuskProvider(spoofed.detail);
      announceDuskProvider(duplicate.detail);
    };
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, onRequest);
    try {
      const found = await requestDuskProviders({ timeoutMs: 0 });
      assert.equal(found.length, 1);
      assert.equal(found[0]?.info.transport, "extension");
      assert.equal(found[0]?.info.name, "Spoofer");
      assert.equal(Object.isFrozen(found[0]?.info), true);
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, onRequest);
    }
  });
  it("ignores malformed announcement payloads in subscribeDuskProviders", () => {
    const seen = [];
    const stop = subscribeDuskProviders((d) => seen.push(d), { requestOnStart: false });
    window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, { detail: { bad: true } }));
    assert.deepEqual(seen, []);
    stop();
  });
  it("chooseProvider prioritizes discovered extensions, honors saved RDNS/legacy UUID, and never falls back silently", () => {
    const spoofReg = new ProviderRegistry();
    const spoofedDiscovered = createMockProvider({
      uuid: "spoof-1",
      rdns: "evil.spoof",
      transport: "web",
    });
    const registeredDiscovered = spoofReg.register(spoofedDiscovered.detail, "discovered");
    assert.equal(registeredDiscovered?.info.transport, "extension");
    const reg = new ProviderRegistry();
    const web = createMockProvider({ uuid: "web-1", rdns: "network.dusk.web-wallet", transport: "web" });
    const ext1 = createMockProvider({ uuid: "ext-1", rdns: "network.dusk.extension", transport: "extension" });
    const ext2 = createMockProvider({ uuid: "ext-2", rdns: "io.other.wallet", transport: "extension" });
    // 1. Only configured web wallet -> matched
    reg.register(web.detail, "configured");
    assertFields(chooseProvider(reg.entries(), null), {
      kind: "matched",
      entry: { info: { uuid: "web-1", transport: "web" } },
    });
    // 2. Saved missing extension RDNS -> missing (NEVER silently chooses web wallet!)
    assert.deepEqual(chooseProvider(reg.entries(), { rdns: "network.dusk.extension" }), { kind: "missing" });
    // 3. Extension announces -> takes priority over configured web wallet when no preference saved
    reg.register(ext1.detail, "discovered");
    assertFields(chooseProvider(reg.entries(), null), {
      kind: "matched",
      entry: { info: { uuid: "ext-1", transport: "extension" } },
    });
    assertFields(chooseProvider(reg.entries(), { rdns: "network.dusk.extension" }), {
      kind: "matched",
      entry: { info: { uuid: "ext-1" } },
    });
    assertFields(chooseProvider(reg.entries(), { uuid: "ext-1" }), {
      kind: "matched",
      entry: { info: { uuid: "ext-1" } },
    });
    // 4. Second extension announces -> ambiguous when no preference saved
    reg.register(ext2.detail, "discovered");
    assert.deepEqual(chooseProvider(reg.entries(), null), { kind: "ambiguous" });
  });
  it("reads both v1 RDNS JSON and legacy bare UUID preference formats", () => {
    const key = "dusk.test.pref";
    window.localStorage.setItem(key, "legacy-uuid-123");
    assert.deepEqual(readStoredPreference(key), { uuid: "legacy-uuid-123" });
    writeStoredPreference(key, {
      uuid: "u1",
      name: "Dusk",
      icon: "",
      rdns: "network.dusk.extension",
      transport: "extension",
    });
    assert.deepEqual(readStoredPreference(key), { rdns: "network.dusk.extension" });
    writeStoredPreference(key, null);
    assert.equal(readStoredPreference(key), null);
  });
});
