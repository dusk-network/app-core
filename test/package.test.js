import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
/** The entry points, each built from src/ into dist/ with its declarations. */
const ENTRIES = ["./amounts", "./text", "./payment-links", "./requests", "./prices", "./gas", "./names", "./recovery-words", "./history", "./shielded", "./activity", "./export", "./sozu", "./bridge", "./bridge-explorer", "./duskevm-withdrawals", "./account", "./format", "./duskevm"];
/** The entry points `@dusk-network/primitives` holds, which load nothing else. */
const PRIMITIVE = ["./amounts", "./text", "./gas", "./recovery-words", "./account", "./format"];
/** The one entry point that may use viem, an optional peer: an app that uses no other installs none. */
const VIEM_ENTRY = "./duskevm-withdrawals";
/** The one module that may run a WebAssembly data driver: the SHA-256 pinned loader a withdrawal's proof alone calls. */
const DRIVER_LOADER = "packages/contracts/dist/driver.js";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** @param {string} file */
const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

/**
 * A module's code without its comments, and what it imports and exports
 * from other modules.
 *
 * @param {string} file
 */
function moduleOf(file) {
  const code = source(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const from = [...new Set([...code.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)";/gm)].map((m) => m[1]))];

  return { code, from };
}

/**
 * The workspace's modules an entry point loads, itself among them, by their
 * paths under the repository, and the packages it takes from elsewhere:
 * `@dusk-network/networks`, the manifest peer, is one of those.
 *
 * @param {string} entry
 */
function loads(entry) {
  const seen = new Set([fileURLToPath(import.meta.resolve(`@dusk-network/app-core/${entry.slice(2)}`))]);
  const outside = new Set();

  for (const file of seen) {
    for (const from of moduleOf(relative(root, file)).from) {
      if (from.startsWith(".")) seen.add(fileURLToPath(new URL(from, pathToFileURL(file))));
      else if (from.startsWith("@dusk-network/") && from !== "@dusk-network/networks") seen.add(fileURLToPath(import.meta.resolve(from)));
      else outside.add(from);
    }
  }

  return { files: [...seen].map((file) => relative(root, file)).sort(), outside: [...outside].sort() };
}

describe("the package", () => {
  it("is an ES module under MPL-2.0 on the workspace's packages, with a required manifest peer", () => {
    assert.equal(pkg.name, "@dusk-network/app-core");
    assert.equal(pkg.type, "module");
    assert.equal(pkg.license, "MPL-2.0");
    assert.equal(pkg.sideEffects, false);
    assert.deepEqual(pkg.dependencies, {
      "@dusk-network/primitives": `^${JSON.parse(source("packages/primitives/package.json")).version}`,
      "@dusk-network/protocols": `^${JSON.parse(source("packages/protocols/package.json")).version}`,
    });
    assert.deepEqual(pkg.peerDependencies, { "@dusk-network/networks": `^${JSON.parse(source("packages/networks/package.json")).version}`, viem: "^2.55.2" });
    assert.deepEqual(pkg.peerDependenciesMeta, { viem: { optional: true } });
  });

  it("tests viem at its minimum version and the workspace's networks", () => {
    const { packages } = JSON.parse(source("package-lock.json"));

    assert.deepEqual(pkg.devDependencies, { typescript: "5.9.3", viem: "2.55.2" });
    assert.equal(packages["node_modules/viem"].version, "2.55.2");
    assert.deepEqual(packages["node_modules/@dusk-network/networks"], { link: true, resolved: "packages/networks" });
    // In the peer's range, ^0.6.0.
    assert.match(packages["packages/networks"].version, /^0\.6\.\d+$/);
    for (const name of Object.keys(pkg.dependencies)) {
      assert.deepEqual(packages[`node_modules/${name}`], { link: true, resolved: `packages/${name.split("/")[1]}` });
    }
    const deno = JSON.parse(source("deno.json"));

    assert.equal(deno.name, "@dusk/app-core");
    assert.equal(deno.version, pkg.version);
    assert.deepEqual(Object.keys(deno.exports), ENTRIES);
    for (const member of deno.workspace) {
      assert.ok(existsSync(new URL(`../${member}/jsr.json`, import.meta.url)), `${member}/jsr.json`);
    }
  });

  it("exports each entry point with its types", async () => {
    assert.deepEqual(Object.keys(pkg.exports), [...ENTRIES, "./package.json"]);

    for (const [entry, target] of Object.entries(pkg.exports)) {
      for (const path of typeof target === "string" ? [target] : Object.values(target)) {
        assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${entry}: ${path}`);
      }
    }

    for (const entry of ENTRIES) {
      assert.deepEqual(pkg.exports[entry], { types: `./dist/${entry.slice(2)}.d.ts`, default: `./dist/${entry.slice(2)}.js` });
      assert.ok(existsSync(new URL(`../src/${entry.slice(2)}.ts`, import.meta.url)), entry);
    }

    // The package resolves itself by its own name, as an app would.
    const { createArchive, createHistory, historyArchiveUrl, parseHistoryEntry } = await import("@dusk-network/app-core/history");

    assert.equal(typeof createArchive, "function");
    assert.equal(typeof createHistory, "function");
    assert.equal(historyArchiveUrl({ nodeUrl: "https://testnet.nodes.dusk.network" }), "https://testnet.nodes.dusk.network");
    assert.equal(parseHistoryEntry("x", null), null);

    const { createLeafHeightTap, shieldedEntries, shieldedHistory } = await import("@dusk-network/app-core/shielded");

    assert.equal(typeof shieldedHistory, "function");
    assert.equal(typeof createLeafHeightTap().stream, "function");
    assert.deepEqual(shieldedEntries({ blocks: new Map(), notes: [] }), []);

    const { PENDING_MS, activityRows, settleSends } = await import("@dusk-network/app-core/activity");

    assert.equal(PENDING_MS, 900_000);
    assert.deepEqual(activityRows(), []);
    assert.deepEqual(settleSends(), { drop: [], keep: [] });

    const { arrivalsOf, depositArrivals, depositArrivalsFromExplorer, migrationPayouts, serviceArrivals } = await import("@dusk-network/app-core/bridge");
    const explorer = await import("@dusk-network/app-core/bridge-explorer");

    assert.equal(typeof depositArrivals, "function");
    assert.deepEqual(Object.keys(explorer), ["depositArrivalsFromExplorer"]);
    assert.equal(explorer.depositArrivalsFromExplorer, depositArrivalsFromExplorer);
    assert.equal(typeof migrationPayouts, "function");
    assert.equal(typeof serviceArrivals, "function");
    assert.deepEqual(arrivalsOf(new Map()), new Map());

    const { displayText } = await import("@dusk-network/app-core/text");

    assert.deepEqual(displayText("plain"), { flags: [], neutralized: false, text: "plain" });

    const { makePaymentLink, parsePaymentLink } = await import("@dusk-network/app-core/payment-links");

    assert.equal(parsePaymentLink(""), null);
    assert.equal(makePaymentLink({ to: "" }).ok, false);

    const { looksAlike, nameClash } = await import("@dusk-network/app-core/names");

    assert.equal(looksAlike("Bob", "Bօb"), true);
    assert.equal(nameClash("x"), null);

    const { RECOVERY_WORDS_MISMATCH, isRecoveryWord, recoveryWordsMatch, wordSuggestions } = await import("@dusk-network/app-core/recovery-words");

    assert.equal(recoveryWordsMatch("legal winner", [[2, "Winner"]]), true);
    assert.match(RECOVERY_WORDS_MISMATCH, /doesn't match your recovery words/);
    assert.deepEqual(wordSuggestions("Le", ["legal", "lemon", "winner"]), ["legal", "lemon"]);
    assert.equal(isRecoveryWord("Winner", ["legal", "winner"]), true);

    const { matchRequests, sentAlready } = await import("@dusk-network/app-core/requests");

    assert.deepEqual(matchRequests([], []), new Map());
    assert.equal(sentAlready([], { lux: 1n, memo: "", to: "" }), null);

    const { duskPrice, inCurrency } = await import("@dusk-network/app-core/prices");

    assert.equal(await duskPrice({ currency: "EUR", network: "testnet" }), null);
    assert.equal(inCurrency(1n, null), null);

    const { defaultGasPrice } = await import("@dusk-network/app-core/gas");

    assert.equal(defaultGasPrice({ median: 1n }).price, 1n);

    const { accountingCsv, quarterPeriod } = await import("@dusk-network/app-core/export");

    assert.equal(typeof accountingCsv, "function");
    assert.equal(quarterPeriod(2026, 4, { timeZone: "UTC" }).label, "2026-q4");

    const { sozuPosition, sozuRateLine } = await import("@dusk-network/app-core/sozu");

    assert.equal(sozuPosition().putIn, 0n);
    assert.equal(sozuRateLine({}), null);

    const { bridgeStatus, transferLedger } = await import("@dusk-network/app-core/bridge");

    assert.equal(typeof bridgeStatus, "function");
    assert.equal(transferLedger(), null);

    const { WithdrawalError, createWithdrawals, explorerStage, parseWithdrawalReceipt, withdrawalCall } = await import("@dusk-network/app-core/duskevm-withdrawals");

    assert.equal(typeof createWithdrawals, "function");
    assert.equal(typeof withdrawalCall, "function");
    assert.equal(explorerStage("Relayed"), "finalized");
    assert.throws(() => parseWithdrawalReceipt(2, null), WithdrawalError);
  });

  it("builds each entry point from a module that only re-exports a workspace package's", () => {
    for (const entry of ENTRIES) {
      const { code, from } = moduleOf(`src/${entry.slice(2)}.ts`);

      assert.deepEqual(from, [PRIMITIVE.includes(entry) ? "@dusk-network/primitives" : `@dusk-network/protocols/${entry.slice(2)}`], entry);
      assert.doesNotMatch(code.replace(/^export\b[^;]*?\bfrom\s+"[^"]+";/gm, ""), /\S/, entry);
    }
  });

  it("uses only the manifest root, including type imports and scripts", () => {
    for (const dir of ["src", "scripts", "test", "test-types"]) {
      for (const file of readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true })) {
        if (/\.[cm]?[jt]s$/.test(file)) assert.doesNotMatch(source(`${dir}/${file}`), /@dusk-network\/networks\//, file);
      }
    }
  });

  it("runs in an extension's service worker and older browsers: no page, no browser storage, no code loaded at runtime", () => {
    for (const entry of ENTRIES) {
      const { files, outside } = loads(entry);

      // Its imports are the workspace's packages, the networks' rules, and
      // for DuskEVM's withdrawals viem, which no other entry point takes.
      const allowed = entry === VIEM_ENTRY ? ["@dusk-network/networks", "viem"] : ["@dusk-network/networks"];

      assert.deepEqual(outside.filter((each) => !allowed.includes(each)), [], entry);
      assert.equal(outside.includes("viem"), entry === VIEM_ENTRY, entry);
      for (const file of files) {
        // The code, without its comments.
        const { code } = moduleOf(file);

        if (entry === VIEM_ENTRY && file === DRIVER_LOADER) {
          // Only /duskevm-withdrawals may reference the pinned Portal WASM loader.
        } else {
          assert.notEqual(file, DRIVER_LOADER, `${entry} must not statically import ${DRIVER_LOADER}`);
          assert.doesNotMatch(code, /\bWebAssembly\b|\.wasm["']/i, `${entry}: ${file}`);
        }
        // The page's globals (a sync's `window` is its span of blocks), and browser storage.
        assert.doesNotMatch(code, /(?<![\w$.])(?:window|document|chrome|browser)\s*[.[]/, file);
        assert.doesNotMatch(code, /\b(?:localStorage|sessionStorage|indexedDB)\b/, file);
        assert.doesNotMatch(code, /\bimport\s*\(/, file);
        assert.doesNotMatch(code, /^await\b/m, file);
        // Nor a lookbehind, which older Safari can't parse.
        assert.doesNotMatch(code, /\(\?<[=!]/, file);
        assert.equal([...code.matchAll(/^import\b/gm)].length, [...code.matchAll(/^import\b[^;]*?\bfrom\s+"[^"]+";/gm)].length, `${file}: every import is read`);
      }
    }
  });

  it("keeps the primitives' entry points, /sozu and /duskevm light, and lets /bridge-explorer load neither the RPC path nor /history", () => {
    for (const entry of PRIMITIVE) {
      assert.deepEqual(loads(entry).files.filter((file) => !file.startsWith("packages/primitives/dist/")), [`dist/${entry.slice(2)}.js`], entry);
    }
    for (const entry of ["./sozu", "./duskevm"]) {
      assert.deepEqual(loads(entry).files.filter((file) => /packages\/(archive|dusk-node)\//.test(file)), [], entry);
    }
    assert.deepEqual(loads("./bridge-explorer").files.filter((file) => !file.startsWith("packages/primitives/dist/")), [
      "dist/bridge-explorer.js",
      "packages/protocols/dist/bridge-explorer.js",
      "packages/protocols/dist/bridge/common.js",
      "packages/protocols/dist/bridge/explorer.js",
      "packages/protocols/dist/internal/util.js",
    ]);
    assert.ok(loads("./bridge").files.includes("packages/protocols/dist/history.js"));
  });

  it("packs only the code, the types and the docs", () => {
    // npm 11 prints an array of packages, newer npm an object keyed by name.
    // It counts this folder as a directory package, which .npmrc refuses elsewhere.
    const report = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--allow-directory=all"], { cwd: root, encoding: "utf8" }));
    const packed = Array.isArray(report) ? report[0] : report[pkg.name];

    const expected = [
      "CHANGELOG.md", "LICENSE", "README.md", "package.json",
      ...ENTRIES.flatMap((entry) => [`dist/${entry.slice(2)}.js`, `dist/${entry.slice(2)}.d.ts`]),
    ];
    assert.deepEqual(packed.files.map((/** @type {{ path: string }} */ f) => f.path).sort(), expected.sort());
  });
});
