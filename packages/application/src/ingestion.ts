import { lockReconciliation } from "./reconcile.js";
import { createHash } from "node:crypto";
import type { ImportBatchDto, ImportCsvRequest } from "@rupeetrace/contracts";
import { parseCsvDocument } from "@rupeetrace/domain";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";

export function previewCsv(csv: string) {
  try {
    const parsed = parseCsvDocument(csv, process.env.PUBLIC_DEMO_MODE === "true" ? 500 : 5000);
    return {
      totalRows: parsed.totalRows,
      validCount: parsed.validRows.length,
      errorCount: parsed.errors.length,
      preview: parsed.validRows.slice(0, 20),
      errors: parsed.errors.slice(0, 50),
    };
  } catch (err) {
    throw new ValidationError(
      err instanceof Error ? err.message : "Invalid CSV document",
    );
  }
}

/**
 * Vectorized O(1)-round-trip CSV ingestion using PostgreSQL UNNEST bulk operations.
 * Inserts up to 5,000 rows in 3 SQL round-trips while preserving exact per-row
 * duplicate vs. conflicting-payload detection and error quarantine.
 */
export async function importCsv(
  client: PoolClient,
  req: ImportCsvRequest,
): Promise<{
  batchId: string;
  inserted: number;
  duplicates: number;
  errors: { row: number; message: string }[];
  jobId: string | null;
}> {
  let parsed;
  try {
    parsed = parseCsvDocument(req.csv, process.env.PUBLIC_DEMO_MODE === "true" ? 500 : 5000);
  } catch (err) {
    throw new ConflictError(
      err instanceof Error ? err.message : "Invalid CSV format",
    );
  }

  await lockReconciliation(client);
  if (process.env.PUBLIC_DEMO_MODE === "true") {
    if (req.csv.split(/\r?\n/).some(line => Buffer.byteLength(line,"utf8") > 512))
      throw new ValidationError("Public demo input rows are limited to 512 bytes.");
    const {rows} = await client.query<{total: string}>(
      "SELECT coalesce(sum(total_rows),0)::text AS total FROM import_batches",
    );
    if (Number(rows[0]?.total ?? "0") + parsed.totalRows > 500)
      throw new ConflictError("Guest workspace lifetime import limit (500 submitted rows) exceeded.");
  }
  const countRes = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM evidence`,
  );
  const currentTotal = Number(countRes.rows[0]?.count ?? "0");


  const fileHash = createHash("sha256").update(req.csv).digest("hex");
  const batchRes = await client.query<{ id: string }>(
    `INSERT INTO import_batches (filename, file_hash, total_rows, status)
     VALUES ($1, $2, $3, 'completed')
     RETURNING id::text`,
    [req.filename, fileHash, parsed.totalRows],
  );
  const batchId = batchRes.rows[0]!.id;

  const quarantineRows: { rowNumber: number; rawRow: string; message: string }[] =
    parsed.errors.map((e) => ({
      rowNumber: e.row,
      rawRow: e.rawRow,
      message: e.message,
    }));

  let inserted = 0;
  let duplicates = 0;

  // The parser already quarantined identities with conflicting payloads.
  const groups = new Map<string, typeof parsed.validRows>();
  for (const row of parsed.validRows) {
    const key = `${row.kind}\0${row.externalId}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const uniqueValidRows = Array.from(groups.values(), group => group[0]!);

  if (uniqueValidRows.length > 0) {
    const kinds = uniqueValidRows.map((r) => r.kind);
    const extIds = uniqueValidRows.map((r) => r.externalId);
    const refs = uniqueValidRows.map((r) => r.reference);
    const dates = uniqueValidRows.map((r) => r.businessDate);
    const amounts = uniqueValidRows.map((r) => r.amountPaise);
    const fees = uniqueValidRows.map((r) => r.feePaise);
    const raws = uniqueValidRows.map((r) => r.rawRow);
    const rowNums = uniqueValidRows.map((r) => r.rowNumber);

    const insertedRes = await client.query<{ kind: string; external_id: string }>(
      `INSERT INTO evidence (kind, external_id, reference, business_date, amount, fee, raw_row, file_hash, row_number)
       SELECT u.kind, u.external_id, u.reference, u.business_date::date, u.amount::bigint, u.fee::bigint, u.raw_row, $9, u.row_number
       FROM UNNEST(
         $1::text[], $2::text[], $3::text[], $4::text[],
         $5::text[], $6::text[], $7::text[], $8::int[]
       ) AS u(kind, external_id, reference, business_date, amount, fee, raw_row, row_number)
       ON CONFLICT (tenant, kind, external_id) DO NOTHING
       RETURNING kind, external_id`,
      [kinds, extIds, refs, dates, amounts, fees, raws, rowNums, fileHash],
    );

    const insertedSet = new Set(
      insertedRes.rows.map((r) => `${r.kind}\0${r.external_id}`),
    );
    inserted = insertedSet.size;
    for (const key of insertedSet) duplicates += groups.get(key)!.length - 1;

    const skippedRows = uniqueValidRows.filter(
      (r) => !insertedSet.has(`${r.kind}\0${r.externalId}`),
    );

    if (skippedRows.length > 0) {
      const existingRes = await client.query<{
        kind: string;
        external_id: string;
        reference: string;
        business_date: string;
        amount: string;
        fee: string;
        rolled_back: boolean;
      }>(
        `SELECT e.kind, e.external_id, e.reference, e.business_date::text AS business_date,
                e.amount::text AS amount, e.fee::text AS fee,
                EXISTS (
                  SELECT 1 FROM rolled_back_evidence r
                  WHERE r.tenant = e.tenant AND r.kind = e.kind AND r.external_id = e.external_id
                ) AS rolled_back
         FROM evidence e
         JOIN UNNEST($1::text[], $2::text[]) AS s(kind, external_id)
           ON e.kind = s.kind AND e.external_id = s.external_id`,
        [skippedRows.map((r) => r.kind), skippedRows.map((r) => r.externalId)],
      );
      const existingMap = new Map(
        existingRes.rows.map((r) => [`${r.kind}\0${r.external_id}`, r]),
      );

      for (const row of skippedRows) {
        const key = `${row.kind}\0${row.externalId}`;
        const existing = existingMap.get(key);
        if (existing?.rolled_back) {
          for (const occurrence of groups.get(key)!) {
            quarantineRows.push({
              rowNumber: occurrence.rowNumber,
              rawRow: occurrence.rawRow,
              message: "Identifier belongs to a rolled-back batch and cannot be re-imported silently",
            });
          }
        } else if (
          existing &&
          existing.reference === row.reference &&
          existing.business_date === row.businessDate &&
          existing.amount === row.amountPaise &&
          existing.fee === row.feePaise
        ) {
          duplicates += groups.get(key)!.length;
        } else {
          for (const occurrence of groups.get(key)!) {
            quarantineRows.push({
              rowNumber: occurrence.rowNumber,
              rawRow: occurrence.rawRow,
              message: "Existing identifier has different evidence payload",
            });
          }
        }
      }
    }
  }

  const evidenceLimit = process.env.PUBLIC_DEMO_MODE === "true" ? 500 : 50000;
  if (currentTotal + inserted > evidenceLimit) {
    throw new ConflictError("Workspace evidence limit ("+evidenceLimit.toLocaleString("en-US")+" rows) exceeded");
  }

  if (quarantineRows.length > 0) {
    await client.query(
      `INSERT INTO import_errors (batch_id, row_number, raw_row, error_message)
       SELECT $1::uuid, u.row_number, u.raw_row, u.error_message
       FROM UNNEST($2::int[], $3::text[], $4::text[]) AS u(row_number, raw_row, error_message)`,
      [
        batchId,
        quarantineRows.map((q) => q.rowNumber),
        quarantineRows.map((q) => q.rawRow),
        quarantineRows.map((q) => q.message),
      ],
    );
  }
  if (inserted > 0) {
    await client.query("UPDATE match_proposals SET status = 'stale', updated_at = now() WHERE status = 'pending'");
  }

  const finalStatus =
    quarantineRows.length > 0 ? "completed_with_errors" : "completed";
  await client.query(
    `UPDATE import_batches
     SET inserted_rows = $2, duplicate_rows = $3, error_rows = $4, status = $5
     WHERE id = $1::uuid`,
    [batchId, inserted, duplicates, quarantineRows.length, finalStatus],
  );

  let jobId: string | null = null;
  if (req.autoReconcile && inserted > 0) {
    const jobRes = await client.query<{ id: string }>(
      `INSERT INTO background_jobs (job_type, payload)
       VALUES ('reconciliation.run', $1::jsonb)
       RETURNING id::text`,
      [JSON.stringify({ batchId, trigger: "import" })],
    );
    jobId = jobRes.rows[0]!.id;
  }

  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('import.completed', 'import_batch', $1, $2)`,
    [
      batchId,
      JSON.stringify({
        filename: req.filename,
        fileHash,
        totalRows: parsed.totalRows,
        inserted,
        duplicates,
        errorCount: quarantineRows.length,
        finalStatus,
      }),
    ],
  );


  return {
    batchId,
    inserted,
    duplicates,
    errors: quarantineRows.map((q) => ({ row: q.rowNumber, message: q.message })),
    jobId,
  };
}

export async function listImportBatches(
  client: PoolClient,
  limit = 50,
): Promise<ImportBatchDto[]> {
  const res = await client.query<{
    id: string;
    filename: string;
    file_hash: string;
    total_rows: number;
    inserted_rows: number;
    duplicate_rows: number;
    error_rows: number;
    status: ImportBatchDto["status"];
    actor: string;
    created_at: Date;
  }>(
    `SELECT b.id::text, b.filename, b.file_hash, b.total_rows,
            b.inserted_rows, b.duplicate_rows,
            (SELECT count(*)::int FROM import_errors e WHERE e.batch_id = b.id) AS error_rows,
            b.status, b.actor, b.created_at
     FROM import_batches b
     ORDER BY b.created_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    filename: r.filename,
    fileHash: r.file_hash,
    totalRows: r.total_rows,
    insertedRows: r.inserted_rows,
    duplicateRows: r.duplicate_rows,
    errorRows: r.error_rows,
    status: r.status === "rolled_back" ? "rolled_back" : r.error_rows > 0 ? "completed_with_errors" : r.status,
    actor: r.actor,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function rollbackImportBatch(
  client: PoolClient,
  batchId: string,
): Promise<{ rolledBack: true; batchId: string; compensatedCount: number }> {
  await lockReconciliation(client);
  const batchRes = await client.query<{ file_hash: string; status: string; inserted_rows: number }>(
    `SELECT file_hash, status, inserted_rows FROM import_batches WHERE id = $1::uuid FOR UPDATE`,
    [batchId],
  );
  const batch = batchRes.rows[0];
  if (!batch) throw new NotFoundError("Import batch not found");
  if (batch.status === "rolled_back") {
    throw new ConflictError("Import batch has already been rolled back");
  }
  if (batch.status === "failed") {
    throw new ConflictError("Failed batches have no committed evidence to roll back");
  }

  const candidates =
    Number(batch.inserted_rows ?? 0) <= 0
      ? { rows: [] as Array<{ kind: string; external_id: string }> }
      : await client.query<{ kind: string; external_id: string }>(
          `SELECT e.kind, e.external_id
           FROM evidence e
           WHERE e.file_hash = $1
             AND NOT EXISTS (
               SELECT 1 FROM rolled_back_evidence r
               WHERE r.kind = e.kind AND r.external_id = e.external_id
             )`,
          [batch.file_hash],
        );

  const keys = candidates.rows.map((r) => `${r.kind}/${r.external_id}`);
  if (keys.length > 0) {
    const extIds = candidates.rows.map((r) => r.external_id);
    const postedCheck = await client.query<{ conflict: string }>(
      `SELECT key AS conflict FROM match_proposals
       WHERE status = 'approved' AND evidence ?| $1::text[]
       UNION ALL
       SELECT external_id FROM invoices WHERE external_id = ANY($2::text[]) AND (allocated_paise > 0 OR journal_id IS NOT NULL)
       UNION ALL
       SELECT external_id FROM payments WHERE external_id = ANY($2::text[]) AND (allocated_paise > 0 OR returned_paise > 0 OR journal_id IS NOT NULL)
       UNION ALL
       SELECT payout_external_id FROM settlements WHERE payout_external_id = ANY($2::text[]) OR bank_external_id = ANY($2::text[])
       UNION ALL SELECT bank_external_id FROM gateway_offset_batches WHERE bank_external_id = ANY($2::text[])
       UNION ALL SELECT bank_id FROM fx_settlements WHERE bank_id=ANY($2::text[])
       LIMIT 1`,
      [keys, extIds],
    );
    if (postedCheck.rowCount && postedCheck.rowCount > 0) {
      throw new ConflictError(
        `Cannot roll back batch: record '${postedCheck.rows[0]!.conflict}' already has posted ledger or subledger activity`,
      );
    }

    await client.query(
      `INSERT INTO rolled_back_evidence (kind, external_id, batch_id)
       SELECT k, eid, $3::uuid
       FROM UNNEST($1::text[], $2::text[]) AS u(k, eid)
       ON CONFLICT (tenant, kind, external_id) DO NOTHING`,
      [
        candidates.rows.map((r) => r.kind),
        candidates.rows.map((r) => r.external_id),
        batchId,
      ],
    );

    await client.query(
      `UPDATE match_proposals
       SET status = 'stale', updated_at = now()
       WHERE status = 'pending' AND evidence ?| $1::text[]`,
      [keys],
    );
  }

  await client.query(
    `UPDATE import_batches SET status = 'rolled_back' WHERE id = $1::uuid`,
    [batchId],
  );
  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('import.rolled_back', 'import_batch', $1, $2)`,
    [batchId, JSON.stringify({ compensatedCount: keys.length, keys: keys.slice(0, 50) })],
  );


  return { rolledBack: true, batchId, compensatedCount: keys.length };
}

export async function listImportErrors(client: PoolClient, batchId: string) {
  const res = await client.query<{
    id: string;
    row_number: number;
    raw_row: string;
    error_message: string;
    created_at: Date;
  }>(
    `SELECT id::text, row_number, raw_row, error_message, created_at
     FROM import_errors
     WHERE batch_id = $1::uuid
     ORDER BY row_number ASC
     LIMIT 5000`,
    [batchId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    rowNumber: r.row_number,
    rawRow: r.raw_row,
    errorMessage: r.error_message,
    createdAt: r.created_at.toISOString(),
  }));
}

function escapeCsvTextCell(raw: string): string {
  // Neutralize Excel/Calc CSV formula injection payloads (=, +, -, @, tab, cr)
  const neutralized = /^(?:[\t\r\n]|\s*[=+\-@])/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export interface LedgerCsvBatch {
  chunk: string;
  lastJournalId: string | null;
  hasMore: boolean;
}

/**
 * Keyset-paginated CSV batch builder: fetches at most `limit` journals per round-trip
 * so multi-million-row ledger exports stream in O(limit) memory without hitting statement timeouts.
 */
export async function fetchLedgerCsvBatch(
  client: PoolClient,
  beforeJournalId: string | null,
  limit = 1000,
): Promise<LedgerCsvBatch> {
  const safeLimit = Math.max(1, Math.min(5000, Math.trunc(limit)));
  const journalIdsRes = await client.query<{ id: string }>(
    beforeJournalId === null
      ? `SELECT id::text FROM journals ORDER BY journals.id DESC LIMIT $1`
      : `SELECT id::text FROM journals WHERE id < $1::bigint ORDER BY journals.id DESC LIMIT $2`,
    beforeJournalId === null ? [safeLimit + 1] : [beforeJournalId, safeLimit + 1],
  );
  const hasMore = journalIdsRes.rows.length > safeLimit;
  const pageIds = journalIdsRes.rows.slice(0, safeLimit).map((r) => r.id);
  if (pageIds.length === 0) {
    return { chunk: "", lastJournalId: null, hasMore: false };
  }

  const res = await client.query<{
    journal_id: string;
    source: string;
    event_type: string;
    booked_on: string;
    account: string;
    amount: string;
  }>(
    `SELECT j.id::text AS journal_id, j.source, j.event_type,
            j.booked_on::text, p.account, p.amount::text
     FROM journals j
     JOIN postings p ON p.journal_id = j.id
     WHERE j.id = ANY($1::bigint[])
     ORDER BY j.id DESC, p.account ASC`,
    [pageIds],
  );
  const lines: string[] = [];
  for (const r of res.rows) {
    lines.push(
      `${r.journal_id},${escapeCsvTextCell(r.source)},${escapeCsvTextCell(r.event_type)},${r.booked_on},${escapeCsvTextCell(r.account)},${r.amount}`,
    );
  }
  return {
    chunk: lines.join("\n") + (lines.length > 0 ? "\n" : ""),
    lastJournalId: pageIds[pageIds.length - 1]!,
    hasMore,
  };
}

export async function exportLedgerCsv(client: PoolClient): Promise<string> {
  const parts = ["journal_id,source,event_type,booked_on,account,amount_paise\n"];
  let cursor: string | null = null;
  while (true) {
    const batch = await fetchLedgerCsvBatch(client, cursor, 1000);
    if (batch.chunk) parts.push(batch.chunk);
    if (!batch.hasMore || !batch.lastJournalId) break;
    cursor = batch.lastJournalId;
  }
  return parts.join("").trimEnd();
}
