#!/usr/bin/env node
/**
 * Dry-run pack every workspace package and the root `@dusk-network/app-core`
 * facade in dependency order, verifying each tarball builds cleanly and ships
 * zero `.wasm` binaries.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PUBLISH_ORDER = Object.freeze([
  "packages/primitives",
  "packages/networks",
  "packages/provider-wire",
  "packages/dusk-node",
  "packages/archive",
  "packages/contracts",
  "packages/protocols",
  "packages/connect",
  ".",
]);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL("..", import.meta.url));

  for (const dir of PUBLISH_ORDER) {
    const cwd = dir === "." ? root : `${root}/${dir}`;
    const pkg = JSON.parse(readFileSync(`${cwd}/package.json`, "utf8"));
    const report = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--allow-directory=all"], { cwd, encoding: "utf8" }));
    const packed = Array.isArray(report) ? report[0] : Object.values(report)[0];

    if (!packed || !Array.isArray(packed.files) || packed.files.length === 0) {
      throw new Error(`Empty pack report for ${dir}`);
    }
    const paths = new Set(packed.files.map((/** @type {{ path: string }} */ f) => f.path));

    for (const [entry, target] of Object.entries(pkg.exports ?? {})) {
      const targets = typeof target === "string" ? [target] : Object.values(target);

      for (const rel of targets) {
        const normalized = String(rel).replace(/^\.\//, "");
        const ok = normalized.includes("*")
          ? [...paths].some((p) => new RegExp(`^${normalized.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}$`).test(p))
          : paths.has(normalized);

        if (!ok) {
          throw new Error(`${packed.name}: export ${entry} target ${normalized} missing from tarball (run npm run build first)`);
        }
      }
    }
    const wasm = packed.files.filter((/** @type {{ path: string }} */ f) => /\.wasm$/i.test(f.path));

    if (wasm.length) {
      throw new Error(`Unexpected WASM binary in ${packed.name}: ${wasm.map((/** @type {{ path: string }} */ f) => f.path).join(", ")}`);
    }
    console.log(`${packed.name}@${packed.version}: ${packed.files.length} files, ${packed.size} bytes`);
  }
}
