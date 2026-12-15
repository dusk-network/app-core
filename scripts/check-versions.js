#!/usr/bin/env node
/**
 * Validate root and workspace package manifests, internal `@dusk-network/*`
 * dependency ranges, and (when provided) that a release tag matches the root
 * `@dusk-network/app-core` version.
 *
 *   node scripts/check-versions.js [tag]
 */

import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Validate root version against an optional release tag, and verify every
 * internal `@dusk-network/*` dependency range matches its workspace package's
 * current version (`^x.y.z` or exact `x.y.z`).
 *
 * @param {{
 *   root: { name: string, version: string, dependencies?: Record<string, string>, peerDependencies?: Record<string, string> },
 *   packages: ReadonlyArray<{ name: string, version: string, dependencies?: Record<string, string>, peerDependencies?: Record<string, string> }>,
 *   tag?: string,
 * }} input
 * @returns {string | null}
 */
export function versionProblem({ packages, root, tag }) {
  if (tag !== undefined && tag !== `v${root.version}`) return `the tag is ${tag}, the version ${root.version}`;

  const versions = new Map(packages.map((pkg) => [pkg.name, pkg.version]));

  for (const pkg of [root, ...packages]) {
    for (const [dep, range] of Object.entries({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      const actual = versions.get(dep);

      if (actual === undefined) continue;
      if (range !== `^${actual}` && range !== actual) {
        return `${pkg.name} requires ${dep}@${range}, workspace has ${actual}`;
      }
    }
  }

  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const readJson = (/** @type {string} */ rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
  const root = readJson("package.json");
  const packages = readdirSync(new URL("../packages", import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readJson(`packages/${entry.name}/package.json`))
    .sort((a, b) => a.name.localeCompare(b.name));
  const tag = process.argv[2];
  const problem = versionProblem({ packages, root, tag });

  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  } else {
    console.log(`version ${root.version}${tag ? `, tag ${tag}` : ""} (${packages.length} workspace packages checked)`);
  }
}
