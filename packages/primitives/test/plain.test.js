import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { bare, lettersOf, nameSkeleton, plainChar } from "@dusk-network/primitives";
import { CONFUSABLES, CONFUSABLES_VERSION } from "../dist/confusables.js";

describe("look-alike letters", () => {
  it("are Unicode's whole table, as the script that made it wrote it", async () => {
    const made = await import("../../../src/confusables.js");

    assert.equal(CONFUSABLES, made.CONFUSABLES);
    assert.equal(CONFUSABLES_VERSION, "18.0.0");
    assert.equal(CONFUSABLES.split(";").length, 6712);
    // Unicode's notice goes with the table.
    assert.match(readFileSync(new URL("../dist/confusables.js", import.meta.url), "utf8"), /© 2026 Unicode®, Inc\.[\s\S]*unicode\.org\/license\.txt/);
  });

  it("have one skeleton with what they look like", () => {
    for (const [name, other] of [["Bob", "Bօb"], ["Sam", "Ꮪam"], ["Alice", "Аlice"], ["Niva", "Niνa"], ["m", "rn"], ["Ian", "lan"], ["Alice", "Ali​ce"]]) {
      assert.equal(nameSkeleton(name), nameSkeleton(other), `${name} ${other}`);
    }

    assert.notEqual(nameSkeleton("Nina"), nameSkeleton("Niνa"));
    assert.equal(nameSkeleton(null), "");
  });

  it("are read as the plain letters they're styled as, or look like", () => {
    assert.equal(lettersOf("ᴅᴜꜱᴋ"), "DUSK");
    assert.equal(lettersOf("🅓🆄ⓢｋ"), "DUsk");
    assert.equal(bare("É"), "e");
    assert.deepEqual(["D", "ѕ", "օ", "Ｏ", "語"].map(plainChar), ["d", "s", "o", "o", "語"]);
  });
});
