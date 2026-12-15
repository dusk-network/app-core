import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
/** The JS entry points, each with its declarations. */
const ENTRIES = ["./amounts", "./text", "./payment-links", "./requests", "./prices", "./gas", "./names", "./recovery-words", "./history", "./shielded", "./activity", "./export", "./sozu", "./bridge", "./bridge-explorer", "./duskevm-withdrawals", "./account", "./format", "./duskevm"];
/** The modules the entry points share, which aren't entry points. */
const SHARED = ["./src/network.js", "./src/values.js", "./src/bls.js", "./src/jubjub.js", "./src/keccak.js", "./src/hex.js", "./src/bridge-common.js", "./src/bridge-evm.js", "./src/bridge-ledger.js", "./src/bridge-status.js", "./src/confusables.js", "./src/moved.js", "./src/owners.js", "./src/plain.js"];
/** The shared modules that need nothing: data, and one rule. */
const DATA = ["./src/bls.js", "./src/jubjub.js", "./src/keccak.js", "./src/hex.js", "./src/values.js", "./src/confusables.js", "./src/moved.js", "./src/owners.js"];
/** The entry points that need nothing from anywhere. */
const SELF_CONTAINED = ["./amounts", "./text", "./gas", "./recovery-words"];
/** The one entry point that may use viem, an optional peer: an app that uses no other installs none. */
const VIEM_ENTRY = "./duskevm-withdrawals";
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
 * The package's own modules an entry point loads, itself among them, by
 * their paths under the package.
 *
 * @param {string} file
 */
function loads(file) {
  const seen = new Set([file]);

  for (const each of seen) {
    for (const from of moduleOf(each).from) if (from.startsWith("./")) seen.add(`./src/${from.slice(2)}`);
  }

  return [...seen].sort();
}

describe("the package", () => {
  it("is an ES module under MPL-2.0 with a required manifest peer", () => {
    assert.equal(pkg.name, "@dusk-network/app-core");
    assert.equal(pkg.type, "module");
    assert.equal(pkg.license, "MPL-2.0");
    assert.equal(pkg.sideEffects, false);
    assert.deepEqual(pkg.dependencies ?? {}, {});
    assert.deepEqual(pkg.peerDependencies, { "@dusk-network/networks": ">=0.4.0 <0.7.0", viem: "^2.55.2" });
    assert.deepEqual(pkg.peerDependenciesMeta, { viem: { optional: true } });
  });

  it("tests viem at its minimum version and the workspace's networks, and checks the JSR import map", () => {
    const { packages } = JSON.parse(source("package-lock.json"));

    assert.deepEqual(pkg.devDependencies, { typescript: "5.9.3", viem: "2.55.2" });
    assert.equal(packages["node_modules/viem"].version, "2.55.2");
    assert.deepEqual(packages["node_modules/@dusk-network/networks"], { link: true, resolved: "packages/networks" });
    // In the peer's range, >=0.4.0 <0.7.0.
    assert.match(packages["packages/networks"].version, /^0\.[456]\.\d+$/);
    assert.deepEqual(JSON.parse(source("jsr.json")).imports, {
      "@dusk-network/networks": "jsr:@dusk/networks@^0.5.0",
      viem: `npm:viem@${pkg.peerDependencies.viem}`,
    });
  });

  it("exports each entry point with its types", async () => {
    assert.deepEqual(Object.keys(pkg.exports), [...ENTRIES, "./package.json"]);

    for (const [entry, target] of Object.entries(pkg.exports)) {
      for (const path of typeof target === "string" ? [target] : Object.values(target)) {
        assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${entry}: ${path}`);
      }
    }

    for (const entry of ENTRIES) assert.match(pkg.exports[entry].types, /\.d\.ts$/);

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

  it("is the same package on JSR, as @dusk/app-core, with the same entry points", () => {
    const jsr = JSON.parse(source("jsr.json"));
    /** @type {Record<string, string>} */
    const npmExports = {};

    for (const [entry, target] of Object.entries(pkg.exports)) {
      if (entry !== "./package.json") npmExports[entry] = typeof target === "string" ? target : target.default;
    }

    assert.equal(jsr.name, "@dusk/app-core");
    assert.equal(jsr.version, pkg.version);
    assert.equal(jsr.license, pkg.license);
    assert.deepEqual(jsr.exports, npmExports);
    assert.deepEqual(
      [...jsr.publish.include].sort(),
      [...pkg.files.map((/** @type {string} */ f) => f.replace(/\/$/, "")), "LICENSE", "README.md"].sort()
    );
  });

  it("gives JSR the declarations npm uses, for each JS entry point", () => {
    for (const entry of ENTRIES) {
      const { default: file, types } = pkg.exports[entry];

      assert.equal(source(file).split("\n")[0], `/* @ts-self-types="./${types.split("/").pop()}" */`, entry);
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
    const own = new Set([...Object.values(pkg.exports).map((target) => (typeof target === "string" ? target : target.default)), ...SHARED]);

    for (const file of [...ENTRIES.map((entry) => pkg.exports[entry].default), ...SHARED]) {
      const entry = ENTRIES.find((each) => pkg.exports[each].default === file);
      // The code, without its comments.
      const { code, from } = moduleOf(file);

      assert.doesNotMatch(code, /\bWebAssembly\b|\.wasm["']/i, file);
      // The page's globals (a sync's `window` is its span of blocks), and browser storage.
      assert.doesNotMatch(code, /(?<![\w$.])(?:window|document|chrome|browser)\s*[.[]/, file);
      assert.doesNotMatch(code, /\b(?:localStorage|sessionStorage|indexedDB)\b/, file);
      assert.doesNotMatch(code, /\bimport\s*\(/, file);
      assert.doesNotMatch(code, /^await\b/m, file);
      // Nor a lookbehind, which older Safari can't parse.
      assert.doesNotMatch(code, /\(\?<[=!]/, file);
      // Its imports are the networks' rules and the package's own modules,
      // and for DuskEVM's withdrawals viem, which no other entry point takes.
      assert.ok(from.length > 0 || SELF_CONTAINED.includes(/** @type {string} */ (entry)) || DATA.includes(file), file);
      assert.equal([...code.matchAll(/^import\b/gm)].length, [...code.matchAll(/^import\b[^;]*?\bfrom\s+"[^"]+";/gm)].length, `${file}: every import is read`);
      for (const each of from) {
        assert.ok(
          each === "@dusk-network/networks" || (each.startsWith("./") && own.has(`./src/${each.slice(2)}`)) || (each === "viem" && entry === VIEM_ENTRY),
          `${file}: ${each}`
        );
      }
    }
  });

  it("lets an app that follows deposits on the explorer alone load just that: /bridge-explorer loads neither the RPC path nor /history", () => {
    assert.deepEqual(loads(pkg.exports["./bridge-explorer"].default), ["./src/account.js", "./src/bls.js", "./src/bridge-common.js", "./src/bridge-explorer.js", "./src/format.js", "./src/hex.js", "./src/jubjub.js", "./src/keccak.js", "./src/values.js"]);
    assert.ok(loads(pkg.exports["./bridge"].default).includes("./src/history.js"));
  });

  it("keeps viem to DuskEVM's withdrawals, and the entries they import free of it", () => {
    for (const entry of ENTRIES.filter((each) => each !== VIEM_ENTRY)) {
      assert.doesNotMatch(source(pkg.exports[entry].default), /from\s+"viem"|import\s*\(\s*"viem"/, entry);
    }

    assert.match(source(pkg.exports[VIEM_ENTRY].default), /from "viem";/);
  });

  it("packs only the code, the types and the docs", () => {
    // npm 11 prints an array of packages, newer npm an object keyed by name.
    // It counts this folder as a directory package, which .npmrc refuses elsewhere.
    const report = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--allow-directory=all"], { cwd: root, encoding: "utf8" }));
    const packed = Array.isArray(report) ? report[0] : report[pkg.name];

    const expected = [
      "CHANGELOG.md", "LICENSE", "README.md", "package.json",
      ...ENTRIES.flatMap((entry) => [`src/${entry.slice(2)}.js`, `src/${entry.slice(2)}.d.ts`]),
      ...SHARED.map((path) => path.slice(2)),
    ];
    assert.deepEqual(packed.files.map((/** @type {{ path: string }} */ f) => f.path).sort(), expected.sort());
  });
});
