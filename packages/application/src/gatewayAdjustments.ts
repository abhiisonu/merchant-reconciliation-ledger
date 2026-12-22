import type { PoolClient } from "pg";
import { ConflictError, NotFoundError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";
import { postJournal } from "./ledger.js";

export const GATEWAY_SUSPENSE = "Gateway adjustment suspense";
export type GatewayAdjustment = {
  id: string;
  amount: number;
  description: string;
  paymentReference: string | null;
};
const eligible =
  "(account_type IN ('revenue','expense') OR NOT is_system) AND name NOT IN ('Bank','Gateway clearing','Gateway adjustment suspense','Receivables','Unapplied receipts','FX receivables','Realized FX gain','Realized FX loss','Disputed funds')";
async function ensureSuspense(client: PoolClient) {
  await client.query(
    `INSERT INTO accounts(code,name,account_type,normal_balance,is_system) VALUES('RX_GATEWAY_SUSPENSE',$1,'asset','debit',true) ON CONFLICT DO NOTHING`,
    [GATEWAY_SUSPENSE],
  );
  const account = await client.query(
    "SELECT 1 FROM accounts WHERE name=$1 AND code='RX_GATEWAY_SUSPENSE' AND is_system AND account_type='asset' AND normal_balance='debit'",
    [GATEWAY_SUSPENSE],
  );
  if (!account.rowCount)
    throw new ConflictError(
      "Gateway suspense account conflicts with the existing chart",
    );
}
export async function postGatewayAdjustment(
  client: PoolClient,
  row: GatewayAdjustment,
  batchId: string,
  date: string,
) {
  await lockReconciliation(client);
  if (
    (
      await client.query(
        "SELECT 1 FROM gateway_adjustment_items WHERE provider_id=$1 UNION ALL SELECT 1 FROM gateway_recovery_items WHERE provider_id=$1",
        [row.id],
      )
    ).rowCount
  )
    throw new ConflictError("Provider adjustment was already reconciled");
  await ensureSuspense(client);
  const amount = BigInt(row.amount);
  const journalId = await postJournal(client, {
    source: "gateway-adjustment/" + row.id,
    bookedOn: date,
    eventType: "gateway_adjustment",
    legs: [
      { account: "Gateway clearing", amountPaise: amount.toString() },
      { account: GATEWAY_SUSPENSE, amountPaise: (-amount).toString() },
    ],
  });
  await client.query(
    `INSERT INTO gateway_adjustment_items(provider_id,batch_id,journal_id,amount,description,payment_reference,booked_on) VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      row.id,
      batchId,
      journalId,
      amount.toString(),
      row.description,
      row.paymentReference,
      date,
    ],
  );
  await client.query(
    "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('gateway.adjustment_pending','gateway_adjustment',$1,$2::jsonb)",
    [row.id, JSON.stringify({ batchId, journalId, amount: amount.toString() })],
  );
}
export async function listGatewayAdjustments(client: PoolClient, page = 1) {
  const items = (
    await client.query(
      `SELECT i.provider_id AS id,i.amount::text,i.description,i.payment_reference AS "paymentReference",i.booked_on::text AS date,i.journal_id::text AS "journalId",b.utr,
    r.account,r.reason,r.actor,r.booked_on::text AS "reviewedOn",r.journal_id::text AS "reviewJournalId"
    FROM gateway_adjustment_items i JOIN gateway_offset_batches b ON b.id=i.batch_id
    LEFT JOIN gateway_adjustment_reviews r ON r.provider_id=i.provider_id
    ORDER BY (r.provider_id IS NOT NULL),i.booked_on DESC,i.provider_id LIMIT 51 OFFSET $1`,
      [(page - 1) * 50],
    )
  ).rows;
  const accounts = (
    await client.query(
      `SELECT name,code,account_type AS type FROM accounts WHERE ${eligible} ORDER BY code`,
    )
  ).rows;
  return {
    items: items.slice(0, 50),
    accounts,
    page,
    hasMore: items.length > 50,
  };
}
export async function reviewGatewayAdjustment(
  client: PoolClient,
  id: string,
  input: { account: string; date: string; reason: string },
) {
  await lockReconciliation(client);
  const item = (
    await client.query<{ amount: string; date: string }>(
      `SELECT amount::text,booked_on::text AS date FROM gateway_adjustment_items WHERE provider_id=$1`,
      [id],
    )
  ).rows[0];
  if (!item) throw new NotFoundError("Gateway adjustment not found");
  const existing = (
    await client.query<{
      account: string;
      date: string;
      reason: string;
      journalId: string;
    }>(
      `SELECT account,booked_on::text AS date,reason,journal_id::text AS "journalId" FROM gateway_adjustment_reviews WHERE provider_id=$1`,
      [id],
    )
  ).rows[0];
  if (existing) {
    if (
      existing.account !== input.account ||
      existing.date !== input.date ||
      existing.reason !== input.reason
    )
      throw new ConflictError("Adjustment was already classified");
    return { journalId: existing.journalId };
  }
  if (
    input.date < item.date ||
    !(
      await client.query(
        `SELECT 1 FROM accounts WHERE name=$1 AND ${eligible}`,
        [input.account],
      )
    ).rowCount
  )
    throw new ConflictError(
      "Choose an eligible account and an accounting date on or after the settlement",
    );
  const amount = BigInt(item.amount);
  const journalId = await postJournal(client, {
    source: "gateway-adjustment-review/" + id,
    bookedOn: input.date,
    eventType: "gateway_adjustment_review",
    legs: [
      { account: GATEWAY_SUSPENSE, amountPaise: amount.toString() },
      { account: input.account, amountPaise: (-amount).toString() },
    ],
  });
  await client.query(
    "INSERT INTO gateway_adjustment_reviews(provider_id,journal_id,account,booked_on,reason) VALUES($1,$2,$3,$4,$5)",
    [id, journalId, input.account, input.date, input.reason],
  );
  await client.query(
    "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('gateway.adjustment_reviewed','gateway_adjustment',$1,$2::jsonb)",
    [
      id,
      JSON.stringify({
        journalId,
        account: input.account,
        reason: input.reason,
      }),
    ],
  );
  return { journalId };
}
