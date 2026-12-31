import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";

import { decodeBase58 } from "@dusk-network/primitives";

import {
  DUSK_NAME_RECORDS,
  createDuskNames,
  createLookupCache,
  isDuskName,
  lensReadGas,
  nameProblem,
  nameToShow,
  normalizeDuskName,
  recordsOf,
  shortOfGas,
  validAccounts,
} from "@dusk-network/protocols/domains";

const ACCOUNT = "21n5ncyuJkRr9JRoxvWRLMcqcWxmVSSLdefDMTwQeNyZZikU5dcXuawf9kNuG1CxFvz32oBM965PQ2PCcWrwX8YX9a7fqaaQ6fabDhxW5mveEyAt4LgdY3KLH9iKtSfMMLNz";
const ADDRESS = "3rTbMbu2ffd3kuUiq766HJBh3eYHpKbwZFZtXLFtadRMFw6dLqxAUr1n5PtAXfb3xnBhGssELCC64cxd4dSYyjEj";
const KEY = Array.from(decodeBase58(ACCOUNT) ?? []);
const TEXT = (text) => Array.from(new TextEncoder().encode(text));

const active = (records) => ({ status: "Active", records, height: 7n });
const both = active([
  { key: "moonlight_address", value: KEY },
  { key: "phoenix_payment_endpoint", value: TEXT(ADDRESS) },
]);

/** A lens reader answering from `answers` by name, and from `primaries` by account, counting what it's asked. */
function readerOf({ answers = {}, primaries = {} } = {}) {
  const asked = [];

  return {
    asked,
    async resolve(name, keys) {
      asked.push(["resolve", name, keys]);
      const answer = answers[name];
      if (answer instanceof Error) throw answer;
      return answer ?? { status: "Absent", records: [] };
    },
    async verifyPrimary(endpoint) {
      asked.push(["reverse", endpoint]);
      const key = Object.keys(primaries).find((account) => String(Array.from(decodeBase58(account))) === String(Array.from(endpoint)));
      const answer = key === undefined ? null : primaries[key];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

describe("Dusk Domains", () => {
  it("read typed names by the name service's rules", () => {
    assert.equal(isDuskName(" Alice.DUSK "), true);
    assert.equal(isDuskName("dusk:alice.dusk"), false);
    assert.equal(isDuskName(ACCOUNT), false);

    assert.equal(nameProblem(""), "empty");
    assert.equal(nameProblem("alice"), "suffix");
    assert.equal(nameProblem(".dusk"), "length");
    assert.equal(nameProblem("bad_name.dusk"), "characters");
    assert.equal(nameProblem("\u00e5lice.dusk"), "characters");
    assert.equal(nameProblem("-alice.dusk"), "hyphen");
    assert.equal(nameProblem(`${"a".repeat(64)}.dusk`), "length");
    assert.equal(nameProblem("a.b.c.d.alice.dusk"), "depth");
    assert.equal(nameProblem("a.b.c.alice.dusk"), null);

    assert.equal(normalizeDuskName(" Alice.DUSK "), "alice.dusk");
    assert.equal(normalizeDuskName(`${"a".repeat(63)}.dusk`), `${"a".repeat(63)}.dusk`);
    assert.equal(normalizeDuskName("bad_name.dusk"), null);
    assert.equal(normalizeDuskName(null), null);
  });

  it("show a verified name only when it is canonical, short and reads as no key", () => {
    assert.equal(nameToShow("alice.dusk"), "alice.dusk");
    assert.equal(nameToShow("Alice.dusk"), null);
    assert.equal(nameToShow(`${"a".repeat(20)}.dusk`), null);
    assert.equal(nameToShow(`${"a".repeat(20)}.dusk`, 25), `${"a".repeat(20)}.dusk`);
    assert.equal(nameToShow("0xabc.dusk"), null);
    assert.equal(nameToShow("21n5ncyujkrr9jro.dusk"), null);
    assert.equal(nameToShow("abcdefghijklmnop.dusk"), "abcdefghijklmnop.dusk");
    assert.equal(nameToShow(7), null);
  });

  it("keep a record only when it is a valid key", () => {
    assert.deepEqual(recordsOf(both), { account: ACCOUNT, address: ADDRESS });
    assert.deepEqual(recordsOf({ ...both, status: "Grace" }), {});
    assert.deepEqual(recordsOf(active([null, { key: "phoenix_payment_endpoint", value: TEXT(ADDRESS) }])), { address: ADDRESS });

    // 96 bytes that aren't a key, a key cut short, bytes out of range, and an address as anything but itself.
    const zeros = Array(96).fill(0);
    for (const value of [zeros, KEY.slice(1), [...KEY.slice(0, 95), 256]]) {
      assert.deepEqual(recordsOf(active([{ key: "moonlight_address", value }])), {});
    }
    for (const text of [`${ADDRESS} `, `\uFEFF${ADDRESS}`, ACCOUNT]) {
      assert.deepEqual(recordsOf(active([{ key: "phoenix_payment_endpoint", value: TEXT(text) }])), {});
    }
    assert.deepEqual(recordsOf(active([{ key: "phoenix_payment_endpoint", value: [0xff, 0xfe] }])), {});

    assert.deepEqual(validAccounts({ account: ACCOUNT, address: ADDRESS }), { account: ACCOUNT, address: ADDRESS });
    assert.deepEqual(validAccounts({ account: ` ${ACCOUNT}`, address: ACCOUNT }), {});
    assert.deepEqual(validAccounts({ account: ADDRESS, address: `${ADDRESS}\n` }), {});
    assert.deepEqual(validAccounts(null), {});
  });

  it("take a record's bytes from another realm, and no other type", () => {
    const foreign = (bytes) => vm.runInNewContext(`Uint8Array.of(${bytes})`);
    const forged = (value) => Object.defineProperty(value, Symbol.toStringTag, { value: "Uint8Array" });
    const records = (of) => recordsOf(active([
      { key: "moonlight_address", value: of(KEY) },
      { key: "phoenix_payment_endpoint", value: of(TEXT(ADDRESS)) },
    ]));

    assert.deepEqual(records((bytes) => Uint8Array.from(bytes)), { account: ACCOUNT, address: ADDRESS });
    assert.deepEqual(records(foreign), { account: ACCOUNT, address: ADDRESS });
    assert.deepEqual(records((bytes) => forged(Uint16Array.from(bytes))), {});
    assert.deepEqual(records((bytes) => forged(Uint8ClampedArray.from(bytes))), {});
  });

  it("say what a name points to, or why it points nowhere", async () => {
    const reader = readerOf({
      answers: {
        "alice.dusk": both,
        "bob.dusk": { status: "Released", records: [] },
        "carol.dusk": { status: "Grace", records: [] },
        "dave.dusk": { status: "Expired", records: [] },
        "erin.dusk": active([{ key: "moonlight_address", value: Array(96).fill(0) }]),
        "frank.dusk": { status: "Paused", records: [] },
        "grace.dusk": new Error("node down"),
      },
    });
    const names = createDuskNames({ reader });

    assert.deepEqual(await names.resolveName(" Alice.DUSK "), { ok: true, name: "alice.dusk", account: ACCOUNT, address: ADDRESS });
    assert.deepEqual(reader.asked[0], ["resolve", "alice.dusk", DUSK_NAME_RECORDS]);
    assert.deepEqual(DUSK_NAME_RECORDS, ["moonlight_address", "phoenix_payment_endpoint"]);
    const outcomes = {};
    for (const name of ["nobody.dusk", "bob.dusk", "carol.dusk", "dave.dusk", "erin.dusk", "frank.dusk", "grace.dusk"]) {
      outcomes[name] = (await names.resolveName(name)).reason;
    }
    assert.deepEqual(outcomes, {
      "nobody.dusk": "not_registered",
      "bob.dusk": "not_registered",
      "carol.dusk": "expired",
      "dave.dusk": "expired",
      "erin.dusk": "no_account",
      "frank.dusk": "lookup_failed",
      "grace.dusk": "lookup_failed",
    });

    const before = reader.asked.length;
    assert.deepEqual(await names.resolveName("bad_name.dusk"), { ok: false, name: "bad_name.dusk", reason: "invalid_name" });
    assert.equal(reader.asked.length, before);
  });

  it("keep an answer for a minute, share a lookup while it runs and look up again after a failure", async () => {
    let at = 0;
    const answers = { "alice.dusk": new Error("node down") };
    const reader = readerOf({ answers });
    const names = createDuskNames({ reader, now: () => at });
    const asked = () => reader.asked.filter(([, name]) => name === "alice.dusk").length;

    assert.equal((await names.resolveName("alice.dusk")).reason, "lookup_failed");
    answers["alice.dusk"] = both;
    const [first, second] = await Promise.all([names.resolveName("alice.dusk"), names.resolveName("ALICE.dusk")]);
    assert.equal(first, second);
    assert.equal(asked(), 2);

    at = 59_999;
    assert.equal((await names.resolveName("alice.dusk")).ok, true);
    assert.equal(asked(), 2);
    at = 60_000;
    await names.resolveName("alice.dusk");
    assert.equal(asked(), 3);
  });

  it("read again alone only what the lens refused for want of gas in a batch", async () => {
    const short = Object.assign(new Error("short"), { reason: "refused", refusal: { code: "GasBudget" } });
    const batched = readerOf({ answers: { "alice.dusk": short, "bob.dusk": new Error("node down") } });
    const alone = readerOf({ answers: { "alice.dusk": both, "bob.dusk": both } });
    const names = createDuskNames({ reader: batched, alone });

    assert.equal((await names.resolveName("alice.dusk")).ok, true);
    assert.equal((await names.resolveName("bob.dusk")).reason, "lookup_failed");
    assert.deepEqual(alone.asked.map(([, name]) => name), ["alice.dusk"]);

    assert.equal(shortOfGas({ reason: "refused", refusal: { code: "ReadFailed" } }), true);
    assert.equal(shortOfGas({ reason: "refused", refusal: { code: "Other", cause: "GasBudget" } }), true);
    assert.equal(shortOfGas({ reason: "decode", refusal: { code: "GasBudget" } }), false);
    assert.equal(shortOfGas(null), false);
    assert.equal(lensReadGas("resolve"), 390_000_000n);
    assert.equal(lensReadGas("reverse"), 842_000_000n);
    assert.equal(lensReadGas("binding"), 0n);
  });

  it("give an account's verified primary name, asking only for an account and trusting only a canonical name", async () => {
    const other = "24jFms4JqYdWb19jFn3CUjNUQz1AeRozYnwsHuUkLbXAj2gRBq598aLAJmqmsaPcsCNJTgTaJTaUZCXpT3s9UeWBsHTmd5hQx95JymZSUsmtwoibiB8AMp4bZjAiLMjmAH3x";
    const primaries = { [ACCOUNT]: { primary: { spelling: "alice.dusk" } }, [other]: { primary: { spelling: "Alice.dusk" } } };
    const reader = readerOf({ primaries });
    const names = createDuskNames({ reader });

    assert.deepEqual(await names.primaryName(` ${ACCOUNT} `), { ok: true, name: "alice.dusk" });
    assert.deepEqual(Array.from(reader.asked[0][1]), KEY);
    assert.deepEqual(await names.primaryName(other), { ok: false });
    assert.deepEqual(await names.primaryName(ADDRESS), { ok: true, name: null });
    assert.deepEqual(await names.primaryName("alice.dusk"), { ok: true, name: null });
    assert.equal(reader.asked.length, 2);

    // A failed lookup isn't kept; an account with no primary name is.
    primaries[other] = null;
    assert.deepEqual(await names.primaryName(other), { ok: true, name: null });
    primaries[other] = { primary: { spelling: "bob.dusk" } };
    assert.deepEqual(await names.primaryName(other), { ok: true, name: null });
    assert.equal(reader.asked.length, 3);
  });

  it("say whose each name is, leaving out the ones it couldn't say", async () => {
    const reader = readerOf({ answers: { "alice.dusk": both, "dave.dusk": { status: "Expired", records: [] }, "grace.dusk": new Error("down") } });
    const owners = await createDuskNames({ reader }).owners(["alice.dusk", "alice.dusk", "nobody.dusk", "dave.dusk", "grace.dusk", "bad_name.dusk"]);

    assert.deepEqual(
      owners,
      new Map([
        ["alice.dusk", { account: ACCOUNT, address: ADDRESS }],
        ["nobody.dusk", null],
        ["dave.dusk", null],
      ]),
    );
    assert.equal(reader.asked.filter(([, name]) => name === "alice.dusk").length, 1);
  });

  it("keep at most so many answers, the oldest given up first", async () => {
    const cache = createLookupCache({ max: 2 });
    let looked = 0;
    const lookup = async () => (looked += 1);

    for (const key of ["a", "b", "c"]) await cache.get(key, lookup);
    assert.equal(cache.peek("a"), undefined);
    assert.equal(cache.peek("c"), 3);
    await cache.get("b", lookup);
    assert.equal(looked, 3);

    await assert.rejects(cache.get("d", () => Promise.reject(new Error("no"))), /no/);
    assert.equal(await cache.get("d", lookup), 4);
  });
});
