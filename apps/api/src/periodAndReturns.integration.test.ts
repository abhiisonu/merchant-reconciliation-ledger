import { randomUUID } from "node:crypto";
import { createPgPool, withTransaction } from "@rupeetrace/database";
import { afterAll, expect, test } from "vitest";

const pool = createPgPool(process.env.DATABASE_URL ??
  "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace");
afterAll(() => pool.end());
const workspace = () => ({ tenant: "period-" + randomUUID(), actor: "fixture" });

test("period closure and journal posting serialize even without an existing period row", async () => {
  const ctx = workspace();
  const post = `SELECT post_journal('test','2026-01-03','test',
    '[{"account":"Bank","amount":"5000000000000000000"},
      {"account":"Gateway clearing","amount":"5000000000000000000"},
      {"account":"Revenue","amount":"-5000000000000000000"},
      {"account":"Receivables","amount":"-5000000000000000000"}]')`;
  const close = "INSERT INTO accounting_periods(period,status) VALUES ('2026-01','closed')";
  const competing = (sql: string) => withTransaction(pool, ctx, { write: true }, async c => {
    await c.query("SET LOCAL lock_timeout = '150ms'");
    await c.query(sql);
  });
  await withTransaction(pool, ctx, { write: true }, async c => {
    await c.query(post);
    await expect(competing(close)).rejects.toMatchObject({ code: "55P03" });
  });
  await withTransaction(pool, ctx, { write: true }, async c => {
    await c.query(close);
    await expect(competing(post)).rejects.toMatchObject({ code: "55P03" });
  });
  await expect(competing(post)).rejects.toThrow("Accounting period 2026-01 is closed");
  await expect(withTransaction(pool, ctx, { write: true, isolation: "REPEATABLE READ" },
    c => c.query(post))).rejects.toThrow("require READ COMMITTED");
});

test("a journal waiting on a closing period rechecks the committed status", async () => {
  const ctx = workspace();
  let waiting: Promise<void> | undefined;
  await withTransaction(pool, ctx, { write: true }, async c => {
    await c.query("INSERT INTO accounting_periods(period,status) VALUES ('2026-01','closed')");
    const post = withTransaction(pool, ctx, { write: true }, other => other.query(
      `SELECT post_journal('waiting','2026-01-03','test',
       '[{"account":"Bank","amount":"1"},{"account":"Revenue","amount":"-1"}]')`));
    waiting = expect(post).rejects.toThrow("Accounting period 2026-01 is closed");
    // Wait for the shared journal lock to queue before committing the close.
    await expect.poll(async () => (await c.query(
      `SELECT 1 FROM pg_locks held JOIN pg_locks waiter
         USING (locktype, database, classid, objid, objsubid)
       WHERE held.pid = pg_backend_pid() AND held.locktype = 'advisory'
         AND held.granted AND NOT waiter.granted`)).rowCount,
      { timeout: 2500 }).toBe(1);
  });
  await waiting;
});

test("chargeback guard rejects a balanced journal with a one-paise fee discrepancy above 2^53", async () => {
  const ctx = workspace();
  await expect(withTransaction(pool, ctx, { write: true }, async c => {
    await c.query(`INSERT INTO payments(external_id,reference,business_date,amount_paise)
                   VALUES ('p','payment','2026-01-01',4)`);
    await c.query(`INSERT INTO settlements(payout_external_id,bank_external_id,payment_external_id,
                   business_date,gross_paise,fee_paise,net_paise) VALUES ('po','b','p','2026-01-01',4,0,4)`);
    const journal = await c.query(`SELECT post_journal('return','2026-01-02','payment_chargeback',
      '[{"account":"Bank","amount":"-9007199254740996"},
        {"account":"Processing fees","amount":"9007199254740992"},
        {"account":"Unapplied receipts","amount":"4"}]') AS id`);
    await c.query(`INSERT INTO payment_returns(payment_id,journal_id,kind,reference,amount_paise,
                   fee_paise,booked_on,reason)
                   SELECT id,$1,'chargeback','cb',4,9007199254740993,'2026-01-02','synthetic' FROM payments`,
      [journal.rows[0].id]);
  })).rejects.toThrow("Return must correspond to its own balanced journal");
});
