import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Fault, isFault, toFault } from "@dusk-network/primitives";

describe("a fault", () => {
  it("is an error that says what went wrong, how far the work had come and whether a transaction is out", () => {
    const cause = new TypeError("fetch failed");
    const fault = new Fault("The node can't be reached", { cause, code: "unreachable", detail: { status: null }, phase: "read" });

    assert.ok(fault instanceof Error);
    assert.deepEqual([fault.name, fault.message, fault.code, fault.phase, fault.submission], ["Fault", "The node can't be reached", "unreachable", "read", "not_sent"]);
    assert.equal(fault.cause, cause);
    assert.deepEqual(fault.detail, { status: null });
    assert.ok(Object.isFrozen(fault.detail));
    assert.equal(String(fault), "Fault: The node can't be reached");
    assert.equal("cause" in new Fault("x", { code: "internal", phase: "read" }), false);
  });

  it("left to say itself whether a transaction is out, never says it isn't once one was being sent", () => {
    for (const [phase, submission] of /** @type {const} */ ([["input", "not_sent"], ["read", "not_sent"], ["approve", "not_sent"], ["submit", "unknown"], ["confirm", "unknown"]])) {
      const fault = new Fault("x", { code: "timeout", phase });

      assert.equal(fault.submission, submission, phase);
      assert.equal(fault.mayBeSent, submission !== "not_sent", phase);
    }
  });

  it("says what the code that failed knows: a node's refusal before it took the transaction, a receipt that's in", () => {
    assert.equal(new Fault("Nonce too low", { code: "refused", phase: "submit", submission: "not_sent" }).mayBeSent, false);
    assert.equal(new Fault("No receipt yet", { code: "timeout", phase: "confirm", submission: "sent" }).mayBeSent, true);
  });

  it("is told from other errors, by its code too", () => {
    const fault = new Fault("x", { code: "busy", phase: "read" });

    assert.equal(isFault(fault), true);
    assert.equal(isFault(fault, "busy"), true);
    assert.equal(isFault(fault, "timeout"), false);
    for (const other of [new Error("x"), { code: "busy", name: "Fault", phase: "read", submission: "not_sent" }, null, "busy"]) assert.equal(isFault(other), false);
  });

  it("is made of whatever was thrown, and kept as it is when it's one: the one who threw it knew more", () => {
    const sent = new Fault("No receipt yet", { code: "timeout", phase: "confirm", submission: "sent" });

    assert.equal(toFault(sent, { code: "internal", phase: "read" }), sent);

    for (const [thrown, message] of [[new TypeError("fetch failed"), "fetch failed"], ["plain text", "plain text"], [null, "unreachable"], [undefined, "unreachable"], [{ message: "a wallet's" }, "a wallet's"]]) {
      const fault = toFault(thrown, { code: "unreachable", phase: "submit" });

      assert.deepEqual([fault.message, fault.code, fault.submission], [message, "unreachable", "unknown"]);
      if (thrown !== undefined) assert.equal(fault.cause, thrown);
    }
  });
});
