import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { parsers } from "prettier/plugins/typescript";

import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const hash = value => createHash("sha256").update(value).digest("hex");
const manifest = "docs/progress/manifest.json";
const ledger = "docs/progress/review.json";
const register = JSON.parse(read(ledger));
const files = [...new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" }).split("\0").filter(p => p && existsSync(p) && p !== manifest))].sort();
const modules = new Map(files.filter(p => /^(apps|packages)\/[^/]+\/package.json$/.test(p))
  .map(p => [JSON.parse(read(p)).name, posix.dirname(p) + "/src/index.ts"]));
const broken = [];
const artifacts = {};
const names = node => node?.id?.name ?? node?.key?.name;
function inspect(node, record) {
  if (!node || typeof node !== "object") return;
  if (node.type) {
    const name = names(node);
    if (name && /Declaration|Declarator|MethodDefinition/.test(node.type))
      record.symbols.push([name,node.loc.start.line]);
    if (node.type === "CallExpression" && ["app","scope"].includes(node.callee.object?.name) && typeof node.arguments[0]?.value === "string")
      record.routes.push(node.callee.property.name + " " + node.arguments[0].value);
    if (node.source?.value && /Import|Export/.test(node.type)) record.imports.add(node.source.value);
  }
  for (const [key,child] of Object.entries(node)) {
    if (!["tokens","comments","loc","range","parent"].includes(key)) inspect(child,record);
  }
}
for (const path of files) {
  const binary = path.endsWith(".png");
  const content = binary ? readFileSync(path) : read(path);
  const owner = /^(apps|packages)\//.test(path) ? path.split("/")[1] : path.split("/").length > 1 ? path.split("/")[0] : "release";
  const kind = binary ? "image" : path.endsWith(".sql") ? "database" : path.endsWith(".md") ? "documentation" :
    /\.(test|spec)\./.test(path) ? "test" : /\.(tsx?|m?js|css|ps1|html)$/.test(path) ? "source" :
    path === "pnpm-lock.yaml" ? "lockfile" : path.startsWith("fixtures/") ? "fixture" : "configuration";
  const record = artifacts[path] = { owner, kind, hash: hash(content), symbols: [], routes: [], imports:new Set(), dependencies: [], consumers: [] };
  if (/\.(tsx?|m?js)$/.test(path)) {
    inspect(parsers.typescript.parse(content, { filepath: path }), record);
  } else if (kind === "database") {
    for (const m of content.matchAll(/CREATE\s+(?:OR REPLACE\s+)?(?:UNIQUE\s+)?(TABLE|FUNCTION|INDEX|TRIGGER|POLICY|ROLE|VIEW)\s+(?:IF NOT EXISTS\s+)?([\w.]+)/gi))
      record.symbols.push([m[1]+" "+m[2], content.slice(0,m.index).split("\n").length]);
  } else if (path.endsWith(".css")) {
    for (const m of content.matchAll(/@import\s+["']([^"']+)/g)) record.imports.add(m[1]);
  }
  for (const name of record.imports) {
    if (!name.startsWith(".") && !name.startsWith("@rupeetrace/")) continue;
    const raw = modules.get(name) ?? posix.join(posix.dirname(path),name).replace("/dist/", "/src/");
    const stem = raw.replace(/\.js$/,"");
    const resolved = [raw,stem+".ts",stem+".tsx",stem+"/index.ts"].find(file => files.includes(file));
    if (resolved) record.dependencies.push(resolved);
    else broken.push([path,name]);
  }
  record.imports = [...record.imports];
}
for (const [path,row] of Object.entries(artifacts))
  for (const dep of row.dependencies) artifacts[dep].consumers.push(path);
const fingerprint = hash(JSON.stringify(Object.entries(artifacts).filter(([p]) => !p.startsWith("docs/") && !p.endsWith(".md"))
  .map(([p,r])=>[p,r.hash])));
const missing = [];
const ids = new Set();
const states = new Set([
  "VERIFIED", "REMEDIATED_AND_VERIFIED", "RETAINED_WITH_JUSTIFICATION",
  "NOT_APPLICABLE_WITH_JUSTIFICATION", "PARTIALLY_VERIFIED", "BLOCKED", "NOT_REVIEWED", "FAILED",
]);
for (const [path, review] of Object.entries(register.reviews)) {
  if (!artifacts[path] || !states.has(review.status) || !review.evidence?.trim() ||
      !/^[0-9a-f]{64}$/.test(review.hash) || !/^[0-9a-f]{64}$/.test(review.revision)) missing.push(path);
}
for (const finding of register.findings) {
  if (ids.has(finding.id)) missing.push(finding.id);
  ids.add(finding.id);
  if (!finding.owner || !finding.id || !finding.evidence || !finding.risk || !finding.cause || !finding.change || !finding.paths.length || !states.has(finding.status)) missing.push(finding.id);
  for (const path of finding.paths) if (!artifacts[path]) missing.push(path);
}
for (const [path,row] of Object.entries(artifacts)) {
  row.findings = register.findings.filter(f=>f.paths.includes(path)).map(f=>f.id);
  if (path === ledger && register.exclusions["review.json"]?.trim()) {
    // A register cannot attest its own content hash. Validate its structure above.
    row.review = "NOT_APPLICABLE_WITH_JUSTIFICATION";
    row.justification = register.exclusions["review.json"];
    continue;
  }
  const review = register.reviews[path];
  row.review = !review ? "NOT_REVIEWED" : review.hash !== row.hash || review.revision !== fingerprint ? "STALE" : review.status;
}
const requirements = [...read("docs/PRD.md").matchAll(/^\| ([A-Z]+-\d+) \| ([^|]+)/gm)].map(([,id,goal])=>{
  const refs = register.requirements[id];
  if (!refs?.length || refs.some(p=>!artifacts[p])) missing.push(id);
  return {id,goal:goal.trim(),refs};
});
const incomplete = Object.values(artifacts).filter(a =>
  !["VERIFIED","REMEDIATED_AND_VERIFIED","RETAINED_WITH_JUSTIFICATION","NOT_APPLICABLE_WITH_JUSTIFICATION"].includes(a.review)).length;
const summary = { fingerprint, files: files.length, broken, missing, incomplete,
  evidence: register.revision === fingerprint ? "CURRENT_SCOPE" : "STALE",
  unreviewed: Object.values(artifacts).filter(a=>["STALE","NOT_REVIEWED"].includes(a.review)).length };
console.log(JSON.stringify(summary));
const directories = new Set();
for (const file of files) {
  let dir = posix.dirname(file);
  while (dir !== ".") { directories.add(dir); dir = posix.dirname(dir); }
}
const output = JSON.stringify({summary, requirements, directories: [...directories].sort(), artifacts}) + "\n";
if (process.argv.includes("--check")) {
  if (!existsSync(manifest) || read(manifest) !== output) throw new Error("Review manifest changed. Reconcile findings and rerun pnpm review.");
} else writeFileSync(manifest,output);
if (broken.length || missing.length || (process.argv.includes("--release") &&
    (summary.incomplete || register.findings.some(f => !["REMEDIATED_AND_VERIFIED","RETAINED_WITH_JUSTIFICATION","VERIFIED"].includes(f.status)) || summary.evidence !== "CURRENT_SCOPE" || register.blockers.length))) process.exitCode = 1;
