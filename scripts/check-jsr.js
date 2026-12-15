#!/usr/bin/env node
/**
 * Dry-run JSR publish for every workspace package and the root `@dusk/app-core`
 * facade in topological dependency order, verifying type-checking, Fast Check
 * (no slow types), specifier unfurling, and zero `.wasm` files.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PUBLISH_ORDER } from "./check-pack.js";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const deno = process.env.DENO || "deno";
  const allowDirty = process.env.CI ? [] : ["--allow-dirty"];

  for (const dir of PUBLISH_ORDER) {
    const cwd = dir === "." ? root : `${root}/${dir}`;
    const manifestPath = dir === "." ? `${root}/deno.json` : `${cwd}/jsr.json`;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const run = spawnSync(deno, ["publish", "--dry-run", ...allowDirty], { cwd, encoding: "utf8" });

    if (run.error) {
      throw new Error(`Failed to run ${deno} publish --dry-run in ${dir}: ${run.error.message}`);
    }
    const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;

    if (run.status !== 0) {
      console.error(output.trim());
      throw new Error(`JSR dry-run failed for ${manifest.name}@${manifest.version} (${dir})`);
    }
    const files = output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("file://"));

    if (files.length === 0) {
      throw new Error(`No files listed in JSR dry-run for ${manifest.name}@${manifest.version} (${dir})`);
    }
    const wasm = files.filter((line) => /\.wasm\b/i.test(line));

    if (wasm.length) {
      throw new Error(`Unexpected WASM binary in JSR publish of ${manifest.name}: ${wasm.join(", ")}`);
    }
    console.log(`${manifest.name}@${manifest.version}: ${files.length} files (JSR dry-run OK)`);
  }
}
