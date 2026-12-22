import type { PoolClient } from "pg";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { postJournal } from "./ledger.js";
import { lockReconciliation } from "./reconcile.js";

interface ReturnInput {
  paymentId: string;
  kind: "refund" | "chargeback";
  reference: string;
  amountPaise: string;
  feePaise: string;
  date: string;
  reason: string;
}
type Entry = Omit<ReturnInput, "kind"> & {
  kind: ReturnInput["kind"] | "reversal";
  reverses?: string;
  offsetBatchId?: string;
};

export async function listPaymentReturns(
  client: PoolClient,
  paymentId: string,
) {
  return (
    await client.query(
      `SELECT r.id, r.kind,r.reference,r.amount_paise::text AS "amountPaise",
    r.fee_paise::text AS "feePaise",r.booked_on::text AS date,r.reason,r.actor,
    r.journal_id::text AS "journalId",r.reverses,r.funding_account AS "fundingAccount",r.offset_batch_id AS "offsetBatchId",
    coalesce((SELECT sum(principal) FROM gateway_recovery_items WHERE return_id=r.id),0)::text AS "recoveredPrincipal",
    coalesce((SELECT sum(fee) FROM gateway_recovery_items WHERE return_id=r.id),0)::text AS "recoveredFee",
    EXISTS (SELECT FROM payment_returns v WHERE v.reverses=r.id) AS reversed
    FROM payment_returns r WHERE r.payment_id=$1 ORDER BY r.created_at DESC LIMIT 100`,
      [paymentId],
    )
  ).rows;
}

async function postReturn(client: PoolClient, input: Entry) {
  const amount = BigInt(input.amountPaise);
  const fee = BigInt(input.feePaise);
  const direction = input.kind === "reversal" ? -1n : 1n;
  const legs = [
    {
      account: "Unapplied receipts",
      amountPaise: (direction * amount).toString(),
    },
    { account: input.offsetBatchId ? "Gateway clearing" : "Bank", amountPaise: (-direction * (amount + fee)).toString() },
  ];
  if (fee > 0n)
    legs.push({
      account: "Processing fees",
      amountPaise: (direction * fee).toString(),
    });
  const journalId = await postJournal(client, {
    source: "return/" + input.reference,
    bookedOn: input.date,
    eventType: "payment_" + input.kind,
    legs,
  });
  try {
    const {
      rows: [row],
    } = await client.query<{ id: string }>(
      `INSERT INTO payment_returns
      (payment_id,journal_id,kind,reference,amount_paise,fee_paise,booked_on,reason,reverses,funding_account,offset_batch_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [
        input.paymentId,
        journalId,
        input.kind,
        input.reference,
        input.amountPaise,
        input.feePaise,
        input.date,
        input.reason,
        input.reverses ?? null,
        input.offsetBatchId ? "Gateway clearing" : "Bank",
        input.offsetBatchId ?? null,
      ],
    );
    await client.query(
      `UPDATE match_proposals SET status='stale',updated_at=now()
      WHERE status='pending' AND evidence ? (SELECT 'payment/'||external_id FROM payments WHERE id=$1)`,
      [input.paymentId],
    );
    await client.query(
      `INSERT INTO audit_events(action,entity_type,entity_id,detail)
      VALUES ($1,'payment_return',$2,$3)`,
      [
        "payment." + input.kind,
        row!.id,
        JSON.stringify({
          journalId,
          reason: input.reason,
          reference: input.reference,
        }),
      ],
    );
    return { id: row!.id, journalId };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "23514")
      throw new ConflictError(
        "Check the available payment balance, settlement date and original event. Unallocate funds if needed.",
      );
    if (code === "23505")
      throw new ConflictError(
        "This reference or reversal has already been recorded.",
      );
    throw error;
  }
}

export async function recordPaymentReturn(
  client: PoolClient,
  input: ReturnInput,
) {
  if (!UUID_RE.test(input.paymentId)) throw new ValidationError("Invalid payment id");
  await lockReconciliation(client);
  return postReturn(client, input);
}
export async function recordOffsetReturn(client: PoolClient,input: ReturnInput,offsetBatchId: string) {
  await lockReconciliation(client);
  return postReturn(client,{...input,offsetBatchId});
}
export async function reversePaymentReturn(
  client: PoolClient,
  id: string,
  reference: string,
  date: string,
  reason: string,
) {
  if (!UUID_RE.test(id)) throw new ValidationError("Invalid return id");
  await lockReconciliation(client);
  const original = (
    await client.query<{
      paymentId: string;
      amountPaise: string;
      feePaise: string;
    }>(
      `SELECT payment_id AS "paymentId", amount_paise::text AS "amountPaise", fee_paise::text AS "feePaise"
     FROM payment_returns WHERE id=$1 AND kind<>'reversal' AND offset_batch_id IS NULL`,
      [id],
    )
  ).rows[0];
  if (!original) throw new NotFoundError("Refund or chargeback not found");
  return postReturn(client, {
    ...original,
    kind: "reversal",
    reference,
    date,
    reason,
    reverses: id,
  });
}
