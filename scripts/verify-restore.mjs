import { execFileSync } from "node:child_process";

import { randomUUID } from "node:crypto";

const container = process.env.RX_DB_CONTAINER ||
  execFileSync("docker", ["compose", "ps", "-q", "db"], { encoding: "utf8" }).trim();
if (!container) throw new Error("Start the demo database or set RX_DB_CONTAINER");
const restoreDb = "restore_verify_" + randomUUID().replaceAll("-", "");
const archive = "/tmp/" + restoreDb + ".dump";
function run(...args) {
  execFileSync("docker", ["exec", container, ...args], { stdio: "inherit" });
}

function psql(db, sql) {
  return execFileSync(
    "docker",
    ["exec", container, "psql", "-X", "-q", "-U", "rupeetrace", "-d", db, "-v", "ON_ERROR_STOP=1", "-tAc", sql],
    { encoding: "utf8" },
  ).trim();
}

// Fingerprint every application table, including newly added financial and
// identity tables. Only digests and counts leave PostgreSQL, never row contents.
function tableFingerprints(db) {
  const statements = psql(db, `SELECT format(
    'SELECT %L AS name, count(*)::text AS rows, encode(sha256(convert_to(coalesce(string_agg(digest, '''' ORDER BY digest COLLATE "C"), ''''), ''UTF8'')), ''hex'') AS digest FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text, ''UTF8'')), ''hex'') AS digest FROM %I.%I t) hashes',
    schemaname || '.' || tablename, schemaname, tablename)
    FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE "C"`);
  if (!statements) throw new Error("No application tables found");
  return JSON.parse(psql(db, `SET TIME ZONE 'UTC'; SELECT json_agg(f ORDER BY name COLLATE "C") FROM (${statements.split(/\r?\n/).join(" UNION ALL ")}) f`));
}

function sequenceFingerprints(db) {
  const statements = psql(db, `SELECT format('SELECT %L AS name, last_value::text, is_called FROM %I.%I', schemaname || '.' || sequencename, schemaname, sequencename) FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename COLLATE "C"`);
  if (!statements) throw new Error("No application sequences found");
  return JSON.parse(psql(db, `SELECT json_agg(s ORDER BY name COLLATE "C") FROM (${statements.split(/\r?\n/).join(" UNION ALL ")}) s`));
}

function compare(name, source, restored) {
  if (JSON.stringify(source) !== JSON.stringify(restored)) {
    throw new Error(`Restore ${name} parity check failed`);
  }
}

const verificationQuery = `
SELECT json_build_object(
  'postings_sum', (SELECT COALESCE(SUM(amount), 0)::text FROM postings),
  'per_tenant_unbalanced', (
    SELECT COUNT(*) FROM (
      SELECT tenant, SUM(amount) AS s FROM postings GROUP BY tenant HAVING SUM(amount) <> 0
    ) t
  ),
  'unbalanced_journals', (
    SELECT COUNT(*) FROM (
      SELECT j.id FROM journals j LEFT JOIN postings p ON p.journal_id=j.id AND p.tenant=j.tenant
      GROUP BY j.id HAVING COUNT(p.amount)<2 OR SUM(p.amount)<>0
    ) invalid
  ),
  'posting_fingerprint', (
    SELECT encode(sha256(convert_to(coalesce(string_agg(ROW(tenant,journal_id,account,amount)::text,
      '|' ORDER BY tenant,journal_id,account,amount),''),'UTF8')), 'hex') FROM postings
  ),
  'audit_count', (SELECT COUNT(*) FROM audit_events),
  'audit_chain_digest', (
    SELECT COALESCE(encode(sha256(convert_to(string_agg(id::text || ':' || entry_hash, '|' ORDER BY id), 'UTF8')), 'hex'), 'empty')
    FROM audit_events
  ),
  'preserved_docs_count', (SELECT COUNT(*) FROM preserved_documents),
  'preserved_docs_corrupt', (
    SELECT COUNT(*) FROM preserved_documents WHERE encode(sha256(content), 'hex') <> digest
  ),
  'preserved_docs_digest', (
    SELECT COALESCE(encode(sha256(convert_to(string_agg(tenant || ':' || digest || ':' || octet_length(content), '|' ORDER BY tenant, digest), 'UTF8')), 'hex'), 'empty')
    FROM preserved_documents
  ),
  'invoices_sum', (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise), 0)::text FROM invoices),
  'payments_sum', (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise), 0)::text FROM payments),
  'settlements_sum', (SELECT COUNT(*) || ':' || COALESCE(SUM(net_paise), 0)::text FROM settlements),
  'returns_sum', (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise), 0)::text FROM payment_returns)
)::text;
`;

// Run against a quiescent synthetic database. Never replace a pre-existing database.
run("createdb", "-U", "rupeetrace", "-T", "template0", restoreDb);
try {
  run("pg_dump", "-U", "rupeetrace", "-Fc", "-f", archive, "rupeetrace");
  run("pg_restore", "-U", "rupeetrace", "--exit-on-error", "--single-transaction", "-d", restoreDb, archive);
  const src = JSON.parse(psql("rupeetrace", verificationQuery));
  const dst = JSON.parse(psql(restoreDb, verificationQuery));
  if (dst.postings_sum !== "0" || dst.per_tenant_unbalanced || dst.unbalanced_journals ||
      dst.preserved_docs_corrupt || JSON.stringify(src) !== JSON.stringify(dst)) {
    throw new Error("Restore integrity or source parity check failed");
  }
  const tables = tableFingerprints("rupeetrace");
  compare("table data", tables, tableFingerprints(restoreDb));
  const sequences = sequenceFingerprints("rupeetrace");
  compare("sequence", sequences, sequenceFingerprints(restoreDb));
  const isolated = psql(restoreDb, `
    BEGIN;
    SET LOCAL ROLE rupeetrace_workspace;
    SET LOCAL app.tenant = 'restore-verification-empty-tenant';
    SELECT count(*) FROM postings;
    ROLLBACK;
  `);
  if (!isolated.split(/\r?\n/).includes("0")) throw new Error("Restored tenant policy failed");
  console.log(`Restore verified: ${tables.length} tables and ${sequences.length} sequences match, accounting and tenant isolation checks passed.`);
} finally {
  try {
    run("rm", "-f", archive);
  } finally {
    run("dropdb", "-U", "rupeetrace", restoreDb);
  }
}
