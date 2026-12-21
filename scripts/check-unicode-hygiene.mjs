import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCAN_DIRS = ["apps", "packages", "scripts", "tests", "demo", ".github"];
const EXT_RE = /\.(ts|tsx|js|mjs|sql|yml|yaml|css|json|html)$/;
// Zero-width spaces/joiners and Trojan-Source bidirectional overrides
const FORBIDDEN_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFFD]/u;
const ALLOWED_BOM_TEST = /reconciliation\.test\.ts$/;

async function walk(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "dist" || e.name === "backups") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await walk(full)));
    } else if (e.isFile() && EXT_RE.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  const hits = [];
  let scanned = 0;

  for (const dir of SCAN_DIRS) {
    const abs = join(ROOT, dir);
    let files = [];
    try {
      files = await walk(abs);
    } catch {
      continue;
    }
    for (const file of files) {
      if (ALLOWED_BOM_TEST.test(file)) continue;
      scanned++;
      const text = await readFile(file, "utf8");
      const m = text.match(FORBIDDEN_RE);
      if (m) {
        hits.push(`${file.replace(ROOT + "\\", "").replace(ROOT + "/", "")} contains forbidden Unicode codepoint U+${m[0].codePointAt(0).toString(16).toUpperCase()}`);
      }
    }
  }

  if (hits.length > 0) {
    console.error("Unicode hygiene check failed:");
    for (const h of hits) console.error(` - ${h}`);
    process.exit(1);
  }
  console.log(`Unicode hygiene check passed across ${scanned} source/config files (0 hidden or bidi characters).`);
}

void main();
