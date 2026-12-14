#!/usr/bin/env node
/**
 * Checks every network file against schema.json, and Hyperlane's against
 * hyperlane.schema.json.
 *
 *   node scripts/validate.mjs
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { validate } from "./lib/schema.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...path) => JSON.parse(readFileSync(join(ROOT, ...path), "utf8"));
let failed = 0;

for (const [dir, name] of [["networks", "schema.json"], ["hyperlane", "hyperlane.schema.json"]]) {
  const schema = read(name);

  for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".json")).sort()) {
    const errors = validate(schema, read(dir, file));

    if (errors.length) {
      failed += 1;
      console.log(`${dir}/${file}:`);
      for (const error of errors) console.log(`  ${error}`);
    } else {
      console.log(`${dir}/${file}: ok`);
    }
  }
}

if (failed) process.exitCode = 1;
