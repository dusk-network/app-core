import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ANNOUNCE_PROVIDER_EVENT, REQUEST_PROVIDER_EVENT, RPC_ERROR_CODES, RPC_METHODS, RPC_TX_KINDS, isPopupMethod, isRpcMethod } from "@dusk-network/provider-wire";

/** The methods whose descriptor passes. @param {(descriptor: import("@dusk-network/provider-wire").RpcMethodDescriptor) => boolean} test */
const methods = (test) => Object.entries(RPC_METHODS).filter(([, descriptor]) => test(descriptor)).map(([method]) => method).sort();

describe("the provider's methods", () => {
  it("are the wallet's fifteen, frozen", () => {
    assert.deepEqual(methods(() => true), [
      "dusk_chainId", "dusk_disconnect", "dusk_estimateGas", "dusk_getCapabilities", "dusk_getPublicBalance", "dusk_openPaymentLink", "dusk_profiles", "dusk_requestProfiles",
      "dusk_requestShieldedAddress", "dusk_sendTransaction", "dusk_signAuth", "dusk_signMessage", "dusk_signTypedData", "dusk_switchNetwork", "dusk_watchAsset",
    ]);
    assert.ok(Object.isFrozen(RPC_METHODS));
    for (const descriptor of Object.values(RPC_METHODS)) assert.ok(Object.isFrozen(descriptor));
  });

  it("are described as the wallet and the popup answer them", () => {
    // PINNABLE_METHODS in the wallet's dappRpc.js and connect's values.ts.
    assert.deepEqual(methods((each) => each.pinnable), ["dusk_sendTransaction", "dusk_signAuth", "dusk_signMessage", "dusk_signTypedData"]);
    // TERMINAL_METHODS in the wallet's connectResponder.js and connect's popup provider.
    assert.deepEqual(methods((each) => each.terminal), ["dusk_disconnect", "dusk_sendTransaction", "dusk_signAuth", "dusk_signMessage", "dusk_signTypedData"]);
    // needsConnection in dappRpc.js; what's left of the window's is connectResponder.js's UNGATED_METHODS.
    assert.deepEqual(methods((each) => each.popup === "window" && !each.needsConnection), ["dusk_disconnect", "dusk_openPaymentLink", "dusk_requestProfiles", "dusk_requestShieldedAddress"]);
    assert.deepEqual(methods((each) => each.needsConnection), [
      "dusk_estimateGas", "dusk_getPublicBalance", "dusk_sendTransaction", "dusk_signAuth", "dusk_signMessage", "dusk_signTypedData", "dusk_switchNetwork", "dusk_watchAsset",
    ]);
    // The popup provider's LOCAL_READ_METHODS and UNSUPPORTED_METHODS.
    assert.deepEqual(methods((each) => each.popup === "page"), ["dusk_chainId", "dusk_getCapabilities", "dusk_profiles"]);
    assert.deepEqual(methods((each) => each.popup === "none"), ["dusk_estimateGas", "dusk_getPublicBalance"]);
    assert.deepEqual(methods((each) => each.pinnable && !each.needsConnection), []);
  });

  it("are known by their own names alone", () => {
    for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty", "dusk_getAddresses", "dusk_custom", "", null, undefined, {}, ["dusk_signAuth"]]) {
      assert.equal(isRpcMethod(name), false, String(name));
      assert.equal(isPopupMethod(name), false, String(name));
    }
    assert.equal(isRpcMethod("dusk_estimateGas"), true);
    assert.equal(isPopupMethod("dusk_estimateGas"), false);
    assert.equal(isPopupMethod("dusk_signAuth"), true);
  });

  it("have the codes, kinds and events both sides write today", () => {
    assert.deepEqual(RPC_ERROR_CODES, {
      CHAIN_DISCONNECTED: 4901, DISCONNECTED: 4900, INTERNAL: -32603, INVALID_PARAMS: -32602, METHOD_NOT_FOUND: -32601, REQUEST_PENDING: -32002, UNAUTHORIZED: 4100, UNSUPPORTED: 4200, USER_REJECTED: 4001,
    });
    assert.deepEqual(RPC_TX_KINDS, ["transfer", "contract_call"]);
    assert.deepEqual([REQUEST_PROVIDER_EVENT, ANNOUNCE_PROVIDER_EVENT], ["dusk:requestProvider", "dusk:announceProvider"]);
  });
});
