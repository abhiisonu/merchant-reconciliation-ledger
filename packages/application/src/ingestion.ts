import { lockReconciliation } from "./reconcile.js";
import { createHash } from "node:crypto";
import type { ImportBatchDto, ImportCsvRequest } from "@reconcilex/contracts";
import { parseCsvDocument } from "@reconcilex/domain";
import type { PoolClient } from "pg";
import { ConflictError, ValidationError } from "./errors.js";
import { emitOutboxEvent } from "./jobs.js";

export function previewCsv(csv: string) {
  try {
    const parsed = parseCsvDocument(csv, 5000);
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
    parsed = parseCsvDocument(req.csv, 5000);
  } catch (err) {
    throw new ConflictError(
      err instanceof Error ? err.message : "Invalid CSV format",
    );
  }

  await lockReconciliation(client);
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

  // Deduplicate within the same CSV payload before hitting PostgreSQL UNNEST
  const seenInBatch = new Map<string, string>();
  const uniqueValidRows = [];
  for (const row of parsed.validRows) {
    const k = `${row.kind}\0${row.externalId}`;
    const prevRaw = seenInBatch.get(k);
    if (prevRaw === undefined) {
      seenInBatch.set(k, row.rawRow);
      uniqueValidRows.push(row);
    } else if (prevRaw === row.rawRow) {
      duplicates++;
    } else {
      quarantineRows.push({
        rowNumber: row.rowNumber,
        rawRow: row.rawRow,
        message: "Duplicate identifier within same file has conflicting payload",
      });
    }
  }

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

    const skippedRows = uniqueValidRows.filter(
      (r) => !insertedSet.has(`${r.kind}\0${r.externalId}`),
    );

    if (skippedRows.length > 0) {
      const existingRes = await client.query<{
        kind: string;
        external_id: string;
        raw_row: string;
      }>(
        `SELECT e.kind, e.external_id, e.raw_row
         FROM evidence e
         JOIN UNNEST($1::text[], $2::text[]) AS s(kind, external_id)
           ON e.kind = s.kind AND e.external_id = s.external_id`,
        [skippedRows.map((r) => r.kind), skippedRows.map((r) => r.externalId)],
      );
      const existingMap = new Map(
        existingRes.rows.map((r) => [`${r.kind}\0${r.external_id}`, r.raw_row]),
      );

      for (const row of skippedRows) {
        if (existingMap.get(`${row.kind}\0${row.externalId}`) === row.rawRow) {
          duplicates++;
        } else {
          quarantineRows.push({
            rowNumber: row.rowNumber,
            rawRow: row.rawRow,
            message: "Existing identifier has different evidence payload",
          });
        }
      }
    }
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

  if (currentTotal + inserted > 50000) {
    throw new ConflictError("Workspace evidence limit (50,000 rows) exceeded");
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

  await emitOutboxEvent(client, "ingestion.batch.completed", "import_batch", batchId, {
    filename: req.filename,
    fileHash,
    inserted,
    duplicates,
    errorCount: quarantineRows.length,
  });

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
    status: r.error_rows > 0 ? "completed_with_errors" : r.status,
    actor: r.actor,
    createdAt: r.created_at.toISOString(),
  }));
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

export async function exportLedgerCsv(client: PoolClient): Promise<string> {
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
     ORDER BY j.id DESC, p.account ASC`,
  );
  const lines = ["journal_id,source,event_type,booked_on,account,amount_paise"];
  for (const r of res.rows) {
    lines.push(
      `${r.journal_id},${escapeCsvTextCell(r.source)},${escapeCsvTextCell(r.event_type)},${r.booked_on},${escapeCsvTextCell(r.account)},${r.amount}`,
    );
  }
  return lines.join("\n");
}
