import assert from "node:assert/strict";
import { it } from "node:test";

import {
  connect,
  createContract,
  createDuskContract,
  createDuskWallet,
  createNodeClient,
  createWalletClient,
  discoverWallets,
  fetchWasmDataDriver,
  loadDriver,
  normalizeChainId,
  requestDuskProviders,
} from "@dusk-network/connect";
import { encodePopupEnvelope, parsePopupEnvelope } from "@dusk-network/connect/popup";
import { networks } from "@dusk-network/networks";
import { createMockProvider, SAMPLE_CONTRACT_ID } from "./fixture.js";

it("keeps the short entry points wired to the same registries, driver and wallet session", async () => {
  assert.equal(createWalletClient, createDuskWallet);
  assert.equal(createContract, createDuskContract);
  assert.equal(discoverWallets, requestDuskProviders);
  assert.equal(loadDriver, fetchWasmDataDriver);
  const profiles = [{ account: "account", profileId: "profile" }];
  const mock = createMockProvider({
    uuid: "example",
    initialChainId: "dusk:2",
    initialAuthorized: true,
    initialProfiles: profiles,
    handler: ({ method }) => (method === "dusk_requestProfiles" ? profiles : null),
  });
  const wallet = createWalletClient({ provider: mock.provider, autoRefresh: false });
  assert.equal(await connect(wallet), wallet);
  assert.equal(wallet.state.session.profile.account, "account");
  wallet.destroy();
  assert.equal(createNodeClient({ chainId: "dusk:2" }).baseUrl, networks.testnet.urls.node.replace(/\/+$/, ""));
  assert.throws(() => createNodeClient({ chainId: 255 }));
  assert.equal(normalizeChainId("dusk:02"), null);
  assert.equal(normalizeChainId("dusk:256"), null);
});

it("passes exact bare u64 through contract preparation and reads without converting to Number", async () => {
  const value = 18446744073709551615n;
  const args = Uint8Array.of(42);
  const driver = {
    encodeInputFn(name, json) {
      assert.equal(name, "supply");
      assert.equal(json, '{"amount":18446744073709551615}');
      return args;
    },
    decodeOutputFn(name, bytes) {
      assert.equal(name, "supply");
      assert.deepEqual(bytes, Uint8Array.of(1));
      return String(value);
    },
  };
  const fetch = async (url, init) => {
    assert.equal(url, "https://example.test/on/contracts:" + SAMPLE_CONTRACT_ID.slice(2) + "/supply");
    assert.deepEqual(init.body, args);
    return new Response(Uint8Array.of(1));
  };
  const node = createNodeClient({ baseUrl: "https://example.test", fetch });
  const contract = createContract({ contractId: SAMPLE_CONTRACT_ID, node, driver });
  assert.equal(await contract.read("supply", { amount: value }), String(value));
  const prepared = await contract.prepare("supply", { amount: value }, { deposit: value });
  assert.equal(prepared.fnArgs, "0x2a");
  assert.equal(prepared.deposit, value);
  await assert.rejects(contract.prepare("supply", { amount: Number(value) }), /Unsafe integer/);
});

it("checks dynamic method names and validates public popup state hints", () => {
  const base = { protocol: "dusk.connect.popup", v: 1, boot: "01".repeat(16), sessionId: "02".repeat(16), requestId: "r1" };
  assert.throws(() => encodePopupEnvelope({ ...base, type: "REQ", method: "unknown" }));
  const read = (state) => parsePopupEnvelope(JSON.stringify({ ...base, type: "RES", ok: true, result: [], state }));
  assert.equal(read({ authorized: true, profiles: [{ account: "a", profileId: "p" }] }).ok, true);
  assert.equal(read({ authorized: "true" }).ok, false);
  assert.equal(read({ profiles: [{ account: 42, profileId: "p" }] }).ok, false);
});
