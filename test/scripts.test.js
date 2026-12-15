import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { networks } from "@dusk-network/networks";
import ts from "typescript";

import { versionProblem } from "../scripts/check-versions.js";
import { SOURCE, confusablesModule, parseConfusables } from "../scripts/generate-confusables.js";
import { DRIVERS_URL, DriverMismatchError, fetchDrivers } from "../scripts/fetch-drivers.js";
import { countingFetch, readWhole } from "../scripts/measure-reads.js";
import { releaseNotes } from "../scripts/release-notes.js";

describe("the release scripts", () => {
  it("validate workspace internal dependency ranges, JSR parity, and the release tag", () => {
    const root = {
      name: "@dusk-network/app-core",
      version: "0.22.0",
      license: "MPL-2.0",
      exports: { "./amounts": { types: "./dist/amounts.d.ts", default: "./dist/amounts.js" }, "./package.json": "./package.json" },
      dependencies: { "@dusk-network/primitives": "^0.1.0" },
      peerDependencies: { "@dusk-network/networks": "^0.6.0", viem: "^2.55.2" },
    };
    const packages = [
      { dir: "packages/primitives", name: "@dusk-network/primitives", version: "0.1.0", license: "MPL-2.0", exports: { ".": "./dist/index.js", "./package.json": "./package.json" } },
      { dir: "packages/networks", name: "@dusk-network/networks", version: "0.6.0", license: "MPL-2.0", exports: { ".": "./dist/index.js", "./networks/*.json": "./networks/*.json", "./package.json": "./package.json" }, jsonFiles: ["mainnet", "testnet"] },
    ];
    const jsr = {
      root: {
        name: "@dusk/app-core",
        version: "0.22.0",
        license: "MPL-2.0",
        exports: { "./amounts": "./src/amounts.ts" },
        workspace: ["./packages/primitives", "./packages/networks"],
        imports: {
          "@dusk-network/primitives": "jsr:@dusk/primitives@^0.1.0",
          "@dusk-network/networks": "jsr:@dusk/networks@^0.6.0",
          viem: "npm:viem@^2.55.2",
        },
      },
      packages: [
        { dir: "packages/primitives", name: "@dusk/primitives", version: "0.1.0", license: "MPL-2.0", exports: { ".": "./src/index.ts" } },
        { dir: "packages/networks", name: "@dusk/networks", version: "0.6.0", license: "MPL-2.0", exports: { ".": "./src/index.ts", "./networks/mainnet.json": "./networks/mainnet.json", "./networks/testnet.json": "./networks/testnet.json" } },
      ],
    };

    assert.equal(versionProblem({ jsr, packages, root, tag: "v0.22.0" }), null);
    assert.match(versionProblem({ jsr, packages, root, tag: "v0.22.1" }) ?? "", /the tag is v0\.22\.1/);
    assert.match(versionProblem({ packages: [{ name: "@dusk-network/primitives", version: "0.2.0" }, packages[1]], root }) ?? "", /requires @dusk-network\/primitives@\^0\.1\.0, workspace has 0\.2\.0/);
    assert.match(versionProblem({ jsr: { ...jsr, root: { ...jsr.root, version: "0.21.0" } }, packages, root }) ?? "", /@dusk\/app-core version is 0\.21\.0/);
    assert.match(versionProblem({ jsr: { ...jsr, packages: [{ ...jsr.packages[0], license: "MIT" }, jsr.packages[1]] }, packages, root }) ?? "", /@dusk\/primitives license is MIT/);
    assert.match(versionProblem({ jsr: { ...jsr, packages: [jsr.packages[0], { ...jsr.packages[1], exports: { ".": "./src/index.ts" } }] }, packages, root }) ?? "", /@dusk\/networks exports/);
    assert.match(versionProblem({ jsr: { ...jsr, root: { ...jsr.root, exports: { "./amounts": "./src/text.ts" } } }, packages, root }) ?? "", /@dusk\/app-core export \.\/amounts points to \.\/src\/text\.ts, expected \.\/src\/amounts\.ts/);
    assert.match(versionProblem({ jsr: { ...jsr, packages: [{ ...jsr.packages[0], exports: undefined }, jsr.packages[1]] }, packages, root }) ?? "", /missing an exports map/);
    assert.match(versionProblem({ jsr: { ...jsr, root: { ...jsr.root, workspace: ["./packages/primitives"] } }, packages, root }) ?? "", /deno\.json workspace/);
    assert.match(versionProblem({ jsr: { ...jsr, root: { ...jsr.root, imports: { ...jsr.root.imports, "@dusk-network/networks": "jsr:@dusk/networks@^0.5.0" } } }, packages, root }) ?? "", /deno\.json imports\[@dusk-network\/networks\]/);
    assert.match(versionProblem({ jsr: { ...jsr, root: { ...jsr.root, imports: { ...jsr.root.imports, viem: "npm:viem@^2.0.0" } } }, packages, root }) ?? "", /deno\.json imports\[viem\]/);
  });

  it("take a version's section of the CHANGELOG, and nothing for an empty one", () => {
    const changelog = "# Changelog\n\n## [0.2.0]\n\n- b\n\n## [0.1.0]\n\n- a\n\n## [0.0.1]\n";

    assert.equal(releaseNotes(changelog, "0.2.0"), "- b");
    assert.equal(releaseNotes(changelog, "0.1.0"), "- a");
    assert.equal(releaseNotes(changelog, "0.0.1"), null);
    assert.equal(releaseNotes(changelog, "0.3.0"), null);
  });
});

describe("the script that counts the bridge views' requests", () => {
  const body = JSON.stringify({ id: 1, jsonrpc: "2.0", method: "eth_getLogs", params: [] });

  it("counts a request whose fetch fails or whose answer can't be read, with its bytes and time", async () => {
    let calls = 0;
    const { fetch, rows } = countingFetch(async () => {
      calls += 1;

      if (calls === 1) throw new TypeError("fetch failed");

      // An answer cut off as it's read.
      return new Response(
        new ReadableStream({
          start: (controller) => controller.error(new Error("connection reset")),
        })
      );
    });

    await assert.rejects(fetch("https://rpc.example/", { body, method: "POST" }), /fetch failed/);
    await assert.rejects(fetch("https://rpc.example/", { body, method: "POST" }), /connection reset/);

    const row = rows.get("rpc.example eth_getLogs");

    assert.equal(row?.requests, 2);
    assert.equal(row?.sent, 2 * Buffer.byteLength(body));
    assert.ok((row?.ms ?? -1) >= 0);
  });

  it("syncs an account's history until it's read whole, and no more", async () => {
    let syncs = 0;
    const history = {
      // As /history's sync answers: what it added, its requests and its state.
      sync: async () => ({ added: 0, requests: 1, state: { synced: (syncs += 1) } }),
      read: async () => ({ complete: syncs >= 3 }),
    };

    await readWhole(history);
    assert.equal(syncs, 3);
  });
});

describe("the data drivers the withdrawal tests run", () => {
  const [first, second] = Object.values(networks.testnet.duskEvm?.drivers ?? {});

  /** A folder of its own, removed after. @param {(dir: URL) => Promise<void>} run */
  const inScratch = async (run) => {
    const path = mkdtempSync(join(tmpdir(), "drivers-"));

    try {
      await run(pathToFileURL(`${path}/`));
    } finally {
      rmSync(path, { force: true, recursive: true });
    }
  };

  it("come from a commit, the files the network's file names", () => {
    assert.match(DRIVERS_URL, /^https:\/\/raw\.githubusercontent\.com\/dusk-network\/bridge-frontend\/[0-9a-f]{40}\/public\/drivers$/);
    assert.deepEqual([first.file, second.file].sort(), ["dispute_game_factory_dd_opt.wasm", "optimism_portal_dd_opt.wasm"]);
  });

  it("aren't kept when what's fetched isn't the pinned bytes, and a fetch that fails is its own failure", async () => {
    await inScratch(async (dir) => {
      /** @type {string[]} */
      const asked = [];
      const fetch = async (/** @type {string} */ url) => (asked.push(url), new Response(Uint8Array.of(0, 0x61, 0x73, 0x6d)));

      await assert.rejects(fetchDrivers({ dir, fetch: /** @type {any} */ (fetch) }), DriverMismatchError);
      assert.deepEqual(asked, [`${DRIVERS_URL}/${first.file}`]);
      assert.equal(existsSync(new URL(first.file, dir)), false);

      // Not found, or no network: the tests skip, and CI's fetch fails.
      await assert.rejects(
        fetchDrivers({ dir, fetch: /** @type {any} */ (async () => new Response("", { status: 404 })) }),
        (error) => !(error instanceof DriverMismatchError) && /HTTP 404/.test(String(error))
      );
    });
  });

  it("are refused when kept with other bytes, and not fetched again", async () => {
    await inScratch(async (dir) => {
      for (const { file } of [first, second]) writeFileSync(new URL(file, dir), "not the driver");

      await assert.rejects(
        fetchDrivers({
          dir,
          fetch: async () => {
            throw new Error("fetched");
          },
        }),
        DriverMismatchError
      );
    });
  });
});

describe("the script that makes /names' table of look-alikes", () => {
  const sample = [
    "# confusables.txt",
    "# Date: 2026-08-06, 01:05:35 GMT",
    "# © 2026 Unicode®, Inc.",
    "",
    "05AD ;\t0596 ;\tMA\t# ( ֭ → ֖ ) HEBREW ACCENT DEHI → HEBREW ACCENT TIPEHA\t# ",
    "0430 ;\t0061 ;\tMA\t# ( а → a ) CYRILLIC SMALL LETTER A → LATIN SMALL LETTER A\t# ",
    "006D ;\t0072 006E ;\tMA\t# ( m → rn ) LATIN SMALL LETTER M → LATIN SMALL LETTER R, LATIN SMALL LETTER N\t# ",
    "",
  ].join("\n");

  it("reads each line of Unicode's file, in order of its source", () => {
    assert.deepEqual(parseConfusables(sample), [
      [0x6d, [0x72, 0x6e]],
      [0x430, [0x61]],
      [0x5ad, [0x596]],
    ]);
    assert.throws(() => parseConfusables("0430 ;\t0061 ;\tXX\t# not one"), /Not a confusables line/);
  });

  it("writes a module of the table with Unicode's notice, which reads back as the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "confusables-"));

    try {
      const file = join(dir, "confusables.js");
      const text = confusablesModule(sample);

      writeFileSync(file, ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);

      const made = await import(pathToFileURL(file).href);

      assert.match(text, /© 2026 Unicode®, Inc\./);
      assert.match(text, /https:\/\/www\.unicode\.org\/license\.txt/);
      assert.equal(made.CONFUSABLES_VERSION, SOURCE.version);
      assert.equal(made.CONFUSABLES, "6d 72 6e;430 61;5ad 596");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("writes nothing from a file that isn't the pinned version's", () => {
    const dir = mkdtempSync(join(tmpdir(), "confusables-"));
    const before = readFileSync(new URL("../packages/primitives/src/confusables.ts", import.meta.url), "utf8");

    try {
      const file = join(dir, "confusables.txt");

      writeFileSync(file, sample);

      const run = spawnSync(process.execPath, [new URL("../scripts/generate-confusables.js", import.meta.url).pathname, file], { encoding: "utf8" });

      assert.equal(run.status, 1);
      assert.match(run.stderr, /SHA-256 differs/);
      assert.equal(readFileSync(new URL("../packages/primitives/src/confusables.ts", import.meta.url), "utf8"), before);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("made the package's table from the pinned version", () => {
    const text = readFileSync(new URL("../packages/primitives/src/confusables.ts", import.meta.url), "utf8");

    assert.match(SOURCE.url, /^https:\/\/www\.unicode\.org\/Public\/\d+\.\d+\.\d+\/security\/confusables\.txt$/);
    assert.ok(SOURCE.url.includes(`/${SOURCE.version}/`));
    assert.ok(text.includes(SOURCE.url) && text.includes(SOURCE.sha256), "its header names the file and its hash");
  });
});
