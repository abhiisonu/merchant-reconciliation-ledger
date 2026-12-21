import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const LAYER_RULES = {
  "packages/contracts/src": [],
  "packages/domain/src": [],
  "packages/database/src": [],
  "packages/application/src": ["@rupeetrace/contracts", "@rupeetrace/domain", "@rupeetrace/database"],
  "apps/worker/src": ["@rupeetrace/application", "@rupeetrace/database", "@rupeetrace/contracts", "@rupeetrace/domain"],
  "apps/api/src": ["@rupeetrace/application", "@rupeetrace/database", "@rupeetrace/contracts", "@rupeetrace/domain"],
  "apps/web/src": [],
};

// Static imports/exports, import types, import expressions and CommonJS require.
const IMPORT_RE = /\b(?:import|export)\s+(?:[^;'"\x60]*?\bfrom\s*)?["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']/g;
const FIXTURE = "apps/web/src/lib/merchantFixture.test.ts";

function importViolation(file, layer, allowed, specifier) {
  if (specifier.startsWith("@rupeetrace/") && !allowed.includes(specifier)) {
    return `imports forbidden package ${specifier}`;
  }
  if (specifier.startsWith(".")) {
    const target = relative(ROOT, resolve(ROOT, file, "..", specifier)).replaceAll("\\", "/");
    if (target === layer || target.startsWith(layer + "/")) return undefined;
    // The fixture checks that the browser sample agrees with the independent domain engine.
    if (file === FIXTURE && target === "packages/domain/src/index.js") return undefined;
    return `imports outside its source layer: ${specifier}`;
  }
  if (layer === "packages/domain/src" && /^(pg|fastify|node:(http|fs|child_process|net))(\/|$)/.test(specifier)) {
    return `imports infrastructure dependency ${specifier}`;
  }
}

async function collectTsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...(await collectTsFiles(full)));
    } else if (e.isFile() && /\.(ts|tsx)$/.test(e.name)) {
      files.push(full);
    }
  }
  return files;
}

// Verify the import forms that previously bypassed the boundary check.
const source = `
import type { X } from "../../api/src/x.js";
export { X } from "@rupeetrace/application";
const dynamic = import("../../api/src/x.js");
const common = require("../../api/src/x.js");
`;
const imports = [...source.matchAll(IMPORT_RE)].map(match => match[1] ?? match[2]);
assert.equal(imports.length, 4);
for (const specifier of imports) {
  assert.ok(importViolation("apps/web/src/file.ts", "apps/web/src", [], specifier));
}
assert.equal(importViolation("apps/web/src/file.ts", "apps/web/src", [], "./utils.js"), undefined);

async function main() {
  const violations = [];
  for (const [relDir, allowed] of Object.entries(LAYER_RULES)) {
    const absDir = join(ROOT, relDir);
    const files = await collectTsFiles(absDir);
    for (const file of files) {
      const content = await readFile(file, "utf8");
      const path = relative(ROOT, file).replaceAll("\\", "/");
      for (const match of content.matchAll(IMPORT_RE)) {
        const violation = importViolation(path, relDir, allowed, match[1] ?? match[2]);
        if (violation) violations.push(`${path} ${violation}`);
      }
    }
  }

  if (violations.length > 0) {
    console.error("Architectural boundary violations detected:");
    for (const v of violations) console.error(` - ${v}`);
    process.exit(1);
  }
  console.log("Architectural boundary check passed across all 7 workspace modules.");
}

void main();
