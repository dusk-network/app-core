import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { countOf, fieldOf, parseJsonExact } from "@dusk-network/dusk-node";
import { U64_MAX, luxOf } from "@dusk-network/primitives";

describe("parseJsonExact", () => {
  it("keeps the integers a JavaScript number rounds, as text", () => {
    assert.equal(JSON.parse("9007199254740993"), 9007199254740992, "what this is for");
    assert.deepEqual(parseJsonExact('{"amount":9007199254740993,"max":18446744073709551615,"low":-9007199254740993}'), {
      amount: "9007199254740993",
      low: "-9007199254740993",
      max: "18446744073709551615",
    });
    assert.equal(luxOf(parseJsonExact(String(U64_MAX))), U64_MAX);
    assert.equal(luxOf(parseJsonExact("9007199254740993")), 9007199254740993n);
  });

  it("switches at 2^53, on both sides of 0", () => {
    assert.deepEqual(parseJsonExact("[9007199254740991,9007199254740992,-9007199254740991,-9007199254740992]"), [
      9007199254740991,
      "9007199254740992",
      -9007199254740991,
      "-9007199254740992",
    ]);
  });

  it("gives no bigint, whatever it reads", () => {
    const seen = new Set();

    JSON.stringify(parseJsonExact('{"a":[1,9007199254740993,1.5,1e30,"9007199254740993",null,true,{"b":18446744073709551616}]}'), (_, value) => {
      seen.add(typeof value);

      return value;
    });
    assert.deepEqual([...seen].sort(), ["boolean", "number", "object", "string"]);
  });

  it("leaves strings, fractions and exponents as JSON.parse reads them", () => {
    const text = String.raw`["9007199254740993","\"9007199254740993\"","\\",9007199254740993,1.5,1e-9,9007199254740992.5,9007199254740992e-2,-7,-0]`;

    assert.deepEqual(parseJsonExact(text), ["9007199254740993", '"9007199254740993"', "\\", "9007199254740993", 1.5, 1e-9, 9007199254740992.5, 9007199254740992e-2, -7, -0]);
  });

  it("makes no JSON of what isn't, with and without a long number in it", () => {
    for (const text of [
      "{9007199254740993:0}",
      "{9007199254740993 :0}",
      "[09007199254740993]",
      "[9007199254740993e]",
      "[9007199254740993.]",
      "[9007199254740993,]",
      "[9007199254740993 9007199254740993]",
      "[+9007199254740993]",
      '"unclosed 9007199254740993',
      "9007199254740993 ",
      "{1:2}",
      "",
      "undefined",
    ]) {
      for (const options of [{}, { strictKeys: true }, { numbersAsText: true }, { numbersAsText: true, strictKeys: true }]) {
        assert.throws(() => parseJsonExact(text, options), SyntaxError, `${text} ${JSON.stringify(options)}`);
      }
    }
  });

  it("reads millions of escapes beside a long number without exhausting the regular expression's stack", () => {
    const memo = "x\n".repeat(5_000_000);

    assert.deepEqual(parseJsonExact(`[${JSON.stringify(memo)},18446744073709551615]`), [memo, "18446744073709551615"]);
  });

  it("keeps every number as it's written with `numbersAsText`, so a u64's check refuses another spelling of it", () => {
    const read = parseJsonExact('{"a":1,"b":1e9,"c":12.5,"d":1.0,"e":-0,"f":18446744073709551616,"g":"7"}', { numbersAsText: true });

    assert.deepEqual(read, { a: "1", b: "1e9", c: "12.5", d: "1.0", e: "-0", f: "18446744073709551616", g: "7" });
    assert.deepEqual(Object.values(read).map(luxOf), [1n, null, null, null, null, null, 7n]);
  });

  it("refuses a field given twice with `strictKeys`, however it's escaped, at every object nesting depth", () => {
    assert.deepEqual(parseJsonExact('{"balance":1,"balance":2}'), { balance: 2 }, "as JSON.parse does, without it");
    for (const text of [
      '{"balance":1,"balance":2}',
      '{"\\u0062alance":1,"balance":2}',
      '{"a":{"b":1},"a" :2}',
      '{"result":{"err":null,"err":"Out of gas"}}',
      '[{"a":1,"\\u0061":2}]',
    ]) {
      assert.throws(() => parseJsonExact(text, { strictKeys: true }), SyntaxError, text);
    }
    assert.deepEqual(parseJsonExact('{"a":{"b":1},"b":[{"b":1},{"b":"b"}],"c":"a"}', { strictKeys: true }), { a: { b: 1 }, b: [{ b: 1 }, { b: "b" }], c: "a" });
  });

  it("refuses a prototype's keys anywhere with `strictKeys` (escaped too), and as values lets them be", () => {
    for (const key of ["__proto__", "\\u005f_proto__", "constructor", "\\u0070rototype"]) {
      assert.throws(() => parseJsonExact(`{"nested":[{"${key}":{}}]}`, { strictKeys: true }), SyntaxError, key);
    }
    assert.deepEqual(parseJsonExact('["__proto__",{"a":"constructor"}]', { strictKeys: true }), ["__proto__", { a: "constructor" }]);
  });

  it("gives no prototype to an object of a `__proto__` key", () => {
    const read = parseJsonExact('{"__proto__":{"admin":true},"n":9007199254740993}');

    assert.equal(read.admin, undefined);
    assert.equal(Object.getPrototypeOf(read), Object.prototype);
    assert.equal({}.admin, undefined);
  });
});

describe("fieldOf", () => {
  it("follows a path of a value's own fields", () => {
    const value = { pair: { json: { last_block: [12, "hash"] } } };

    assert.equal(fieldOf(value, "pair", "json", "last_block", 0), 12);
    assert.equal(fieldOf(value), value);
    for (const path of [["none"], ["pair", "none", "json"], ["pair", "json", "last_block", 2], ["pair", "json", "last_block", 0, "x"]]) assert.equal(fieldOf(value, ...path), undefined, path.join());
    for (const inherited of ["constructor", "toString", "__proto__"]) assert.equal(fieldOf(value, inherited), undefined, inherited);
    for (const nothing of [null, undefined, "text", 7]) assert.equal(fieldOf(nothing, "length"), undefined);
  });
});

describe("countOf", () => {
  it("takes whole numbers a JavaScript number holds, and no text", () => {
    assert.deepEqual([0, 4_915_003, Number.MAX_SAFE_INTEGER].map(countOf), [0, 4_915_003, Number.MAX_SAFE_INTEGER]);
    for (const value of [-1, 1.5, 2 ** 53, NaN, Infinity, "12", null, undefined, 12n]) assert.equal(countOf(value), null, String(value));
  });
});
