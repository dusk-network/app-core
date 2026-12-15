#!/usr/bin/env node
/**
 * Validate root and workspace npm (`package.json`) and JSR (`deno.json` /
 * `jsr.json`) manifests, internal `@dusk-network/*` dependency ranges, JSR
 * workspace/import parity, and (when provided) that a release tag matches
 * the root `@dusk-network/app-core` / `@dusk/app-core` version.
 *
 *   node scripts/check-versions.js [tag]
 */

import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

const NPM_SCOPE = "@dusk-network/";
const JSR_SCOPE = "@dusk/";

/**
 * Expected JSR package name for a `@dusk-network/*` npm package.
 *
 * @param {string} npmName
 * @returns {string}
 */
function jsrNameFor(npmName) {
  return npmName.startsWith(NPM_SCOPE) ? `${JSR_SCOPE}${npmName.slice(NPM_SCOPE.length)}` : npmName;
}

/**
 * Derive the expected JSR `exports` map from an npm `exports` map (excluding
 * `./package.json`, mapping `./dist/<path>.js` -> `./src/<path>.ts`, and
 * expanding `./networks/*.json` when `jsonFiles` are given).
 *
 * @param {Record<string, unknown>} exportsMap
 * @param {ReadonlyArray<string> | undefined} jsonFiles
 * @returns {Record<string, string>}
 */
function expectedJsrExports(exportsMap, jsonFiles) {
  /** @type {Record<string, string>} */
  const out = {};

  for (const [key, rawTarget] of Object.entries(exportsMap)) {
    if (key === "./package.json") continue;
    const target = typeof rawTarget === "string" ? rawTarget : String(/** @type {{ default?: unknown }} */ (rawTarget)?.default ?? "");
    const jsrTarget = target.startsWith("./dist/") && target.endsWith(".js")
      ? `./src/${target.slice("./dist/".length, -".js".length)}.ts`
      : target;

    if (key.includes("*")) {
      if (!jsonFiles?.length) out[key] = jsrTarget;
      else for (const name of jsonFiles) out[key.replace("*", name)] = jsrTarget.replace("*", name);
    } else {
      out[key] = jsrTarget;
    }
  }

  return out;
}

/**
 * Validate root version against an optional release tag, verify every internal
 * `@dusk-network/*` dependency range matches its workspace package's current
 * version (`^x.y.z` or exact `x.y.z`), and when JSR manifests are supplied,
 * verify strict lockstep between npm and JSR names, versions, licenses,
 * exports, workspace membership, and import mappings.
 *
 * @param {{
 *   root: { name: string, version: string, license?: string, exports?: Record<string, unknown>, dependencies?: Record<string, string>, peerDependencies?: Record<string, string> },
 *   packages: ReadonlyArray<{ dir?: string, name: string, version: string, license?: string, exports?: Record<string, unknown>, dependencies?: Record<string, string>, peerDependencies?: Record<string, string>, jsonFiles?: ReadonlyArray<string> }>,
 *   jsr?: {
 *     root: { name: string, version: string, license?: string, exports?: Record<string, string>, workspace?: ReadonlyArray<string>, imports?: Record<string, string> },
 *     packages: ReadonlyArray<{ dir?: string, name: string, version: string, license?: string, exports?: Record<string, string> }>,
 *   },
 *   tag?: string,
 * }} input
 * @returns {string | null}
 */
export function versionProblem({ jsr, packages, root, tag }) {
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

  if (jsr) {
    const checkPair = (/** @type {typeof root & { jsonFiles?: ReadonlyArray<string> }} */ npmPkg, /** @type {{ name: string, version: string, license?: string, exports?: Record<string, string> }} */ jsrPkg) => {
      const expectedName = jsrNameFor(npmPkg.name);

      if (jsrPkg.name !== expectedName) return `JSR manifest for ${npmPkg.name} is named ${jsrPkg.name}, expected ${expectedName}`;
      if (jsrPkg.version !== npmPkg.version) return `${jsrPkg.name} version is ${jsrPkg.version}, package.json has ${npmPkg.version}`;
      if (npmPkg.license && jsrPkg.license !== npmPkg.license) return `${jsrPkg.name} license is ${jsrPkg.license}, package.json has ${npmPkg.license}`;

      if (!npmPkg.exports || !jsrPkg.exports) {
        return `${jsrPkg.name} or ${npmPkg.name} is missing an exports map`;
      }
      const expected = expectedJsrExports(npmPkg.exports, npmPkg.jsonFiles);
      const expectedKeys = Object.keys(expected).sort();
      const actualKeys = Object.keys(jsrPkg.exports).sort();

      if (expectedKeys.length !== actualKeys.length || expectedKeys.some((k, i) => k !== actualKeys[i])) {
        return `${jsrPkg.name} exports [${actualKeys.join(", ")}] do not match package.json [${expectedKeys.join(", ")}]`;
      }
      for (const key of expectedKeys) {
        if (jsrPkg.exports[key] !== expected[key]) {
          return `${jsrPkg.name} export ${key} points to ${jsrPkg.exports[key]}, expected ${expected[key]}`;
        }
      }

      return null;
    };

    const rootIssue = checkPair(root, jsr.root);

    if (rootIssue) return rootIssue;

    if (jsr.packages.length !== packages.length) {
      return `JSR has ${jsr.packages.length} workspace packages, npm has ${packages.length}`;
    }

    const byName = new Map(jsr.packages.map((pkg) => [pkg.name, pkg]));

    for (const npmPkg of packages) {
      const expectedName = jsrNameFor(npmPkg.name);
      const jsrPkg = byName.get(expectedName);

      if (!jsrPkg) return `missing JSR manifest for ${npmPkg.name} (${expectedName})`;
      const pkgIssue = checkPair(npmPkg, jsrPkg);

      if (pkgIssue) return pkgIssue;
    }

    const expectedDirs = packages.filter((p) => p.dir).map((p) => `./${p.dir}`).sort();

    if (expectedDirs.length === packages.length) {
      const actualDirs = [...(jsr.root.workspace ?? [])].sort();

      if (expectedDirs.length !== actualDirs.length || expectedDirs.some((d, i) => d !== actualDirs[i])) {
        return `deno.json workspace [${actualDirs.join(", ")}] does not match packages/* [${expectedDirs.join(", ")}]`;
      }
    }

    const imports = jsr.root.imports ?? {};

    for (const npmPkg of packages) {
      const mapped = imports[npmPkg.name];
      const expectedJsr = jsrNameFor(npmPkg.name);
      const caret = `jsr:${expectedJsr}@^${npmPkg.version}`;
      const exact = `jsr:${expectedJsr}@${npmPkg.version}`;

      if (mapped !== caret && mapped !== exact) {
        return `deno.json imports[${npmPkg.name}] is ${mapped ?? "missing"}, expected ${caret}`;
      }
    }

    const viemRange = root.peerDependencies?.viem;

    if (viemRange && imports.viem !== `npm:viem@${viemRange}`) {
      return `deno.json imports[viem] is ${imports.viem ?? "missing"}, expected npm:viem@${viemRange}`;
    }
  }

  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const readJson = (/** @type {string} */ rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
  const root = readJson("package.json");
  const rootJsr = readJson("deno.json");
  const pkgDirs = readdirSync(new URL("../packages", import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const packages = pkgDirs.map((name) => {
    const pkg = readJson(`packages/${name}/package.json`);
    const jsonFiles =
      name === "networks"
        ? readdirSync(new URL("../packages/networks/networks", import.meta.url))
            .filter((f) => f.endsWith(".json"))
            .map((f) => f.slice(0, -5))
            .sort()
        : undefined;

    return { ...pkg, dir: `packages/${name}`, ...(jsonFiles ? { jsonFiles } : {}) };
  });
  const jsrPackages = pkgDirs.map((name) => ({ ...readJson(`packages/${name}/jsr.json`), dir: `packages/${name}` }));
  const tag = process.argv[2];
  const problem = versionProblem({ jsr: { packages: jsrPackages, root: rootJsr }, packages, root, tag });

  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  } else {
    console.log(`version ${root.version}${tag ? `, tag ${tag}` : ""} (${packages.length} workspace packages checked, npm + JSR in lockstep)`);
  }
}
