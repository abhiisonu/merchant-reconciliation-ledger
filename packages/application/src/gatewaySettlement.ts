import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { ConflictError, ValidationError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";
import { postJournal } from "./ledger.js";
import { recordOffsetReturn } from "./paymentReturns.js";
import { processGatewayWebhook } from "./webhooks.js";

export type BankMovement = {
  id: string;
  reference: string | null;
  date: string;
  credit: number;
  debit: number;
};
export async function syncBankMovements(
  client: PoolClient,
  movements: BankMovement[],
) {
  await lockReconciliation(client);
  let inserted = 0,
    credits = 0;
  for (const row of movements) {
    const previous = (
      await client.query<{ same: boolean }>(
        `SELECT reference IS NOT DISTINCT FROM $2 AND booked_on=$3::date AND credit=$4 AND debit=$5 AS same FROM bank_sync_transactions WHERE id=$1`,
        [row.id, row.reference, row.date, row.credit, row.debit],
      )
    ).rows[0];
    if (previous && !previous.same)
      throw new ConflictError(
        "A bank transaction changed after synchronization",
      );
    if (previous) continue;
    await client.query(
      "INSERT INTO bank_sync_transactions(id,reference,booked_on,credit,debit) VALUES($1,$2,$3,$4,$5)",
      [row.id, row.reference, row.date, row.credit, row.debit],
    );
    inserted++;
    if (row.credit > 0 && row.reference) {
      // Do not duplicate a credit already independently imported with the same transfer reference.
      const duplicates = (
        await client.query<{ external_id: string }>(
          `SELECT external_id FROM evidence WHERE kind='bank' AND reference=$1 AND business_date=$2 AND amount=$3 AND NOT EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind='bank' AND r.external_id=evidence.external_id)`,
          [row.reference, row.date, row.credit],
        )
      ).rows;
      const other = (
        await client.query(
          "SELECT 1 FROM bank_sync_transactions WHERE reference=$1 AND booked_on=$2 AND credit=$3 AND id<>$4 LIMIT 1",
          [row.reference, row.date, row.credit, row.id],
        )
      ).rowCount;
      if (
        duplicates.length === 0 ||
        (other && !duplicates.some((item) => item.external_id === row.id))
      ) {
        await processGatewayWebhook(client, {
          provider: "razorpayx-bank",
          eventId: row.id,
          eventType: "bank.credit",
          externalId: row.id,
          reference: row.reference,
          businessDate: row.date,
          amountPaise: String(row.credit),
          rawPayload: JSON.stringify(row),
        });
        credits++;
      }
    }
  }
  if (inserted)
    await client.query(
      "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('bank.synchronized','bank_sync',$1,$2::jsonb)",
      [movements[0]?.id ?? "empty", JSON.stringify({ inserted, credits })],
    );
  return { inserted, credits, received: movements.length };
}
export type OffsetPayment = {
  id: string;
  reference: string;
  date: string;
  gross: number;
  fee: number;
};
export type OffsetReturn = {
  id: string;
  paymentId: string;
  kind: "refund" | "chargeback";
  principal: number;
  fee: number;
};
export type OffsetGroup = {
  utr: string;
  date: string;
  payments: OffsetPayment[];
  returns: OffsetReturn[];
};
export async function postOffsetSettlement(
  client: PoolClient,
  group: OffsetGroup,
  bankId: string,
) {
  await lockReconciliation(client);
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        utr: group.utr,
        date: group.date,
        payments: [...group.payments].sort((a, b) => a.id.localeCompare(b.id)),
        returns: [...group.returns].sort((a, b) => a.id.localeCompare(b.id)),
      }),
    )
    .digest("hex");
  const prior = (
    await client.query(
      'SELECT id,journal_id::text AS "journalId",bank_external_id,report_sha256 FROM gateway_offset_batches WHERE utr=$1',
      [group.utr],
    )
  ).rows[0];
  if (prior) {
    if (prior.bank_external_id !== bankId || prior.report_sha256 !== digest)
      throw new ConflictError(
        "Transfer already recorded with different evidence",
      );
    return { id: prior.id, journalId: prior.journalId };
  }
  if (!group.payments.length || !group.returns.length)
    throw new ValidationError("A mixed payout needs payments and offsets");
  const ids = new Set(group.payments.map((row) => row.id));
  const returnIds = new Set(group.returns.map((row) => row.id));
  if (
    ids.size !== group.payments.length ||
    returnIds.size !== group.returns.length
  )
    throw new ConflictError("Duplicate report members");
  const gross = group.payments.reduce(
    (sum, row) => sum + BigInt(row.gross),
    0n,
  );
  const fees = group.payments.reduce((sum, row) => sum + BigInt(row.fee), 0n);
  const debit = group.returns.reduce(
    (sum, row) => sum + BigInt(row.principal) + BigInt(row.fee),
    0n,
  );
  const net = gross - fees - debit;
  const bank = (
    await client.query<{
      amount: string;
      business_date: string;
      reference: string;
    }>(
      `SELECT amount::text,business_date::text,reference FROM evidence e WHERE kind='bank' AND external_id=$1 AND NOT EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind='bank' AND r.external_id=e.external_id)`,
      [bankId],
    )
  ).rows[0];
  if (
    !bank ||
    bank.reference !== group.utr ||
    bank.business_date < group.date ||
    net <= 0n ||
    BigInt(bank.amount) !== net
  )
    throw new ConflictError(
      "Independent bank credit does not match the exact net settlement",
    );
  const candidateCount = (
    await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM evidence e WHERE kind='bank' AND reference=$1 AND amount=$2 AND business_date>=$3 AND NOT EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind='bank' AND r.external_id=e.external_id)`,
      [group.utr, net.toString(), group.date],
    )
  ).rows[0]!;
  if (candidateCount.count !== "1")
    throw new ConflictError("Ambiguous independent bank credit");
  const duplicate = await client.query(
    "SELECT 1 FROM settlements WHERE bank_external_id=$1 OR payment_external_id=ANY($2::text[]) LIMIT 1",
    [bankId, [...ids]],
  );
  if (duplicate.rowCount)
    throw new ConflictError("Payment or bank credit already settled");
  for (const row of group.payments) {
    const booked = (
      await client.query<{ amount: string; business_date: string }>(
        `SELECT amount_paise::text AS amount,business_date::text FROM payments WHERE external_id=$1 AND journal_id IS NOT NULL AND status<>'reversed'`,
        [row.id],
      )
    ).rows[0];
    if (
      !booked ||
      BigInt(booked.amount) !== BigInt(row.gross) ||
      booked.business_date > group.date ||
      row.fee < 0 ||
      row.fee >= row.gross
    )
      throw new ConflictError(
        "Approve the original captured payment before settlement",
      );
    await processGatewayWebhook(client, {
      provider: "razorpay-offset",
      eventId: "payout_" + group.utr + "_" + row.id,
      eventType: "payout.settled",
      externalId: "UTR_" + group.utr + "--" + row.id,
      reference: row.id,
      businessDate: group.date,
      amountPaise: String(row.gross),
      feePaise: String(row.fee),
      rawPayload: JSON.stringify({
        utr: group.utr,
        date: group.date,
        id: row.id,
        gross: row.gross,
        fee: row.fee,
      }),
    });
  }
  const legs = [
    { account: "Bank", amountPaise: net.toString() },
    { account: "Gateway clearing", amountPaise: (debit - gross).toString() },
  ];
  if (fees)
    legs.push({ account: "Processing fees", amountPaise: fees.toString() });
  const journalId = await postJournal(client, {
    source: "offset-settlement/" + group.utr,
    bookedOn: bank.business_date,
    eventType: "offset-settlement",
    legs,
  });
  const batch = (
    await client.query<{ id: string }>(
      `INSERT INTO gateway_offset_batches(utr,bank_external_id,booked_on,journal_id,debit,report_sha256) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [
        group.utr,
        bankId,
        bank.business_date,
        journalId,
        debit.toString(),
        digest,
      ],
    )
  ).rows[0]!;
  for (const row of group.payments)
    await client.query(
      `INSERT INTO settlements(payout_external_id,bank_external_id,payment_external_id,business_date,gross_paise,fee_paise,net_paise,journal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        "UTR_" + group.utr + "--" + row.id,
        bankId,
        row.id,
        bank.business_date,
        row.gross,
        row.fee,
        row.gross - row.fee,
        journalId,
      ],
    );
  for (const row of group.returns) {
    const payment = (
      await client.query<{ id: string }>(
        `SELECT id FROM payments WHERE external_id=$1 AND status<>'reversed' AND journal_id IS NOT NULL`,
        [row.paymentId],
      )
    ).rows[0];
    if (!payment) throw new ConflictError("Book the returned payment first");
    await recordOffsetReturn(
      client,
      {
        paymentId: payment.id,
        kind: row.kind,
        reference: row.id,
        amountPaise: String(row.principal),
        feePaise: String(row.fee),
        date: bank.business_date,
        reason: "Verified settlement offset " + group.utr,
      },
      batch.id,
    );
  }
  await client.query(
    "UPDATE match_proposals SET status='stale',updated_at=now() WHERE status='pending'",
  );
  await client.query(
    `INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('settlement.offset_posted','gateway_offset_batch',$1,$2::jsonb)`,
    [
      batch.id,
      JSON.stringify({
        utr: group.utr,
        bankId,
        journalId,
        debit: debit.toString(),
        net: net.toString(),
      }),
    ],
  );
  return { id: batch.id, journalId };
}
