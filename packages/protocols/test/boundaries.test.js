// What each entry loads: viem only where the spec allows it, no WebAssembly
// but in the Portal's SHA-256 pinned loader, and /domains on the primitives alone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const ENTRIES = Object.keys(pkg.exports).filter((entry) => entry !== "./package.json");
const VIEM = ["./duskevm-withdrawals", "./hyperlane"];
const DRIVER_ENTRY = "./duskevm-withdrawals";
const DRIVER_LOADER = "packages/contracts/dist/driver.js";

/** A module's code without its comments. @param {string} file */
const codeOf = (file) =>
  readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

/** The workspace's modules an entry loads, by path under the repository, and what it takes from elsewhere. @param {string} entry */
function loads(entry) {
  const seen = new Set([fileURLToPath(import.meta.resolve(`@dusk-network/protocols/${entry.slice(2)}`))]);
  const outside = new Set();

  for (const file of seen) {
    for (const [, from] of codeOf(file).matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)) {
      if (from.startsWith(".")) seen.add(fileURLToPath(new URL(from, pathToFileURL(file))));
      else if (from.startsWith("@dusk-network/") && from !== "@dusk-network/networks") seen.add(fileURLToPath(import.meta.resolve(from)));
      else outside.add(from);
    }
  }

  return { files: [...seen].map((file) => relative(root, file)).sort(), outside: [...outside].sort() };
}

describe("the entries' boundaries", () => {
  it("keep viem to withdrawals and Hyperlane", () => {
    for (const entry of ENTRIES) {
      const allowed = VIEM.includes(entry) ? ["@dusk-network/networks", "viem"] : ["@dusk-network/networks"];

      assert.deepEqual(loads(entry).outside.filter((each) => !allowed.includes(each)), [], entry);
    }
  });

  it("load no WebAssembly except in /duskevm-withdrawals via the Portal's pinned loader", () => {
    for (const entry of ENTRIES) {
      for (const file of loads(entry).files) {
        if (entry === DRIVER_ENTRY && file === DRIVER_LOADER) continue;
        assert.notEqual(file, DRIVER_LOADER, `${entry} must not statically import ${DRIVER_LOADER}`);
        assert.doesNotMatch(codeOf(file), /\bWebAssembly\b|\.wasm["']/i, `${entry}: ${file}`);
      }
    }
  });

  it("keep /domains on the primitives alone", () => {
    const { files, outside } = loads("./domains");

    assert.deepEqual(outside, []);
    assert.deepEqual(files.filter((file) => !file.startsWith("packages/primitives/dist/")), ["packages/protocols/dist/domains.js"]);
  });
});
