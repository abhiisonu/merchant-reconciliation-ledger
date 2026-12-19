import { fetchLedgerCsvBatch } from "@rupeetrace/application";
import { createPgPool } from "@rupeetrace/database";
import { expect, it } from "vitest";

it("exports every posting once across numeric width boundaries and protects spreadsheet text", async () => {
  const pool = createPgPool(process.env.DATABASE_URL ??
    "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TEMP TABLE journals AS
        SELECT id, '=formula' AS source, 'test' AS event_type, current_date AS booked_on
        FROM unnest(ARRAY[9,10,99,100,9007199254740993]::bigint[]) id;
      CREATE TEMP TABLE postings AS
        SELECT id AS journal_id, account, amount FROM journals
        CROSS JOIN (VALUES ('Bank',123),('Revenue',-123)) p(account,amount);
    `);
    const rows: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 3; page++) {
      const batch = await fetchLedgerCsvBatch(client, cursor, 2);
      expect(batch.hasMore).toBe(page < 2);
      cursor = batch.lastJournalId;
      rows.push(...batch.chunk.trimEnd().split("\n"));
    }
    expect(rows.map(row => row.split(",")[0])).toEqual(
      ["9007199254740993", "100", "99", "10", "9"].flatMap(id => [id, id]),
    );
    expect(rows.every(row => row.includes(`,"'=formula",`))).toBe(true);
    expect(rows.filter(row => row.endsWith(",-123"))).toHaveLength(5);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
