import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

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

const IMPORT_RE = /(?:import|export)\s+(?:[^'"]*from\s+)?["'](@rupeetrace\/[^"']+)["']/g;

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

async function main() {
  const violations = [];
  for (const [relDir, allowed] of Object.entries(LAYER_RULES)) {
    const absDir = join(ROOT, relDir);
    const files = await collectTsFiles(absDir);
    for (const file of files) {
      const content = await readFile(file, "utf8");
      for (const match of content.matchAll(IMPORT_RE)) {
        const pkg = match[1];
        if (!allowed.includes(pkg)) {
          violations.push(`${file.replace(ROOT + "\\", "").replace(ROOT + "/", "")} imports forbidden package ${pkg}`);
        }
      }
      if (relDir === "packages/domain/src" && /\bfrom\s+["'](pg|fastify|node:http|node:fs|node:child_process|node:net)["']/.test(content)) {
        violations.push(`${file} imports infrastructure dependency inside pure domain layer`);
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
