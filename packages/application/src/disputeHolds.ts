import type { PoolClient } from "pg";
import { ConflictError, NotFoundError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";
import { postJournal } from "./ledger.js";
import type { RecoveryCredit } from "./gatewaySettlement.js";
export const DISPUTED_FUNDS = "Disputed funds";
export type DisputeHold = {
  id: string;
  disputeId: string;
  paymentId: string;
  principal: number;
  fee: number;
};
async function ensureDisputedFunds(client: PoolClient) {
  await client.query(
    "INSERT INTO accounts(code,name,account_type,normal_balance,is_system) VALUES('RX_DISPUTED_FUNDS',$1,'asset','debit',true) ON CONFLICT DO NOTHING",
    [DISPUTED_FUNDS],
  );
  if (
    !(
      await client.query(
        "SELECT 1 FROM accounts WHERE name=$1 AND code='RX_DISPUTED_FUNDS' AND is_system",
        [DISPUTED_FUNDS],
      )
    ).rowCount
  )
    throw new ConflictError("Dispute hold account conflicts with chart");
}
export async function postDisputeHold(
  client: PoolClient,
  hold: DisputeHold,
  batchId: string,
  date: string,
) {
  await lockReconciliation(client);
  const payment = (
    await client.query<{ id: string; available: string }>(
      "SELECT id,(amount_paise-allocated_paise-returned_paise-held_paise)::text AS available FROM payments WHERE external_id=$1 AND journal_id IS NOT NULL AND status<>'reversed'",
      [hold.paymentId],
    )
  ).rows[0];
  if (!payment || BigInt(payment.available) < BigInt(hold.principal))
    throw new ConflictError(
      "Book and unallocate the disputed payment before reserving funds",
    );
  if (
    (
      await client.query(
        "SELECT 1 FROM dispute_holds WHERE dispute_id=$1 OR provider_id=$2",
        [hold.disputeId, hold.id],
      )
    ).rowCount
  )
    throw new ConflictError("Dispute hold already booked");
  await ensureDisputedFunds(client);
  const principal = BigInt(hold.principal),
    fee = BigInt(hold.fee);
  const legs = [
    { account: DISPUTED_FUNDS, amountPaise: principal.toString() },
    { account: "Gateway clearing", amountPaise: (-principal - fee).toString() },
  ];
  if (fee)
    legs.push({ account: "Processing fees", amountPaise: fee.toString() });
  const journalId = await postJournal(client, {
    source: "dispute-hold/" + hold.id,
    bookedOn: date,
    eventType: "dispute_hold",
    legs,
  });
  await client.query(
    "INSERT INTO dispute_holds(dispute_id,provider_id,payment_id,batch_id,journal_id,principal,fee,booked_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      hold.disputeId,
      hold.id,
      payment.id,
      batchId,
      journalId,
      hold.principal,
      hold.fee,
      date,
    ],
  );
  await audit(client, hold.disputeId, "hold", journalId);
}
async function readHold(client: PoolClient, id: string) {
  return (
    await client.query<{
      payment_id: string;
      external_id: string;
      principal: string;
      fee: string;
      held: string;
      lost: string;
      refunded_fee: string;
      booked_on: string;
    }>(
      `
  SELECT h.payment_id,p.external_id,h.principal::text,h.fee::text,h.booked_on::text,
  (h.principal-coalesce(sum(e.principal) FILTER(WHERE e.kind IN ('release','loss')),0))::text AS held,
  (coalesce(sum(e.principal) FILTER(WHERE e.kind='loss'),0)-coalesce(sum(e.principal) FILTER(WHERE e.kind='recovery'),0))::text AS lost,
  coalesce(sum(e.fee),0)::text AS refunded_fee FROM dispute_holds h JOIN payments p ON p.id=h.payment_id LEFT JOIN dispute_hold_events e ON e.dispute_id=h.dispute_id WHERE h.dispute_id=$1 GROUP BY h.tenant,h.dispute_id,p.external_id`,
      [id],
    )
  ).rows[0];
}
export async function resolveDisputeHoldLoss(
  client: PoolClient,
  id: string,
  paymentId: string,
  deducted: number,
  date: string,
) {
  await lockReconciliation(client);
  const hold = await readHold(client, id);
  if (!hold || hold.external_id !== paymentId)
    throw new NotFoundError("Dispute hold not found");
  const previous = (
    await client.query<{ journalId: string }>(
      "SELECT journal_id::text AS \"journalId\" FROM dispute_hold_events WHERE dispute_id=$1 AND kind='loss'",
      [id],
    )
  ).rows[0];
  if (previous) return previous;
  if (date < hold.booked_on)
    throw new ConflictError("Loss resolution cannot precede the hold");
  const principal = BigInt(hold.held);
  if (principal <= 0n || principal !== BigInt(deducted))
    throw new ConflictError(
      "Verified final loss does not match remaining held principal",
    );
  const journalId = await postJournal(client, {
    source: "dispute-hold-loss/" + id,
    bookedOn: date,
    eventType: "dispute_hold_loss",
    legs: [
      { account: "Unapplied receipts", amountPaise: principal.toString() },
      { account: DISPUTED_FUNDS, amountPaise: (-principal).toString() },
    ],
  });
  await client.query(
    "INSERT INTO dispute_hold_events(provider_id,dispute_id,kind,principal,fee,journal_id,booked_on) VALUES($1,$2,'loss',$3,0,$4,$5)",
    ["loss_" + id, id, principal.toString(), journalId, date],
  );
  await audit(client, id, "loss", journalId);
  return { journalId };
}
export async function postDisputeHoldCredit(
  client: PoolClient,
  row: RecoveryCredit,
  batchId: string,
  date: string,
): Promise<boolean> {
  const hold = await readHold(client, row.disputeId);
  if (!hold) return false;
  if (hold.external_id !== row.paymentId)
    throw new ConflictError("Hold credit payment mismatch");
  const held = BigInt(hold.held),
    lost = BigInt(hold.lost),
    deducted = BigInt(row.deducted);
  const principalLimit = held + lost - deducted;
  if (row.feeReversed && BigInt(row.providerFee) !== BigInt(hold.fee))
    throw new ConflictError("Reversed hold fee mismatch");
  const feeLimit = row.feeReversed
    ? BigInt(hold.fee) - BigInt(hold.refunded_fee)
    : 0n;
  const credit = BigInt(row.credit);
  if (
    principalLimit < 0n ||
    feeLimit < 0n ||
    credit <= 0n ||
    credit > principalLimit + feeLimit
  )
    throw new ConflictError("Hold recovery exceeds verified remaining funds");
  let principal = 0n,
    fee = 0n;
  if (credit === principalLimit + feeLimit) {
    principal = principalLimit;
    fee = feeLimit;
  } else if (feeLimit === 0n) principal = credit;
  else if (principalLimit === 0n) fee = credit;
  else
    throw new ConflictError(
      "Hold credit cannot be uniquely split between principal and fee",
    );
  if (held > 0n && lost > 0n)
    throw new ConflictError("Hold and loss allocation requires review");
  const kind = lost > 0n ? "recovery" : "release";
  const legs = [
    { account: "Gateway clearing", amountPaise: credit.toString() },
  ];
  if (principal)
    legs.push({
      account: kind === "release" ? DISPUTED_FUNDS : "Unapplied receipts",
      amountPaise: (-principal).toString(),
    });
  if (fee)
    legs.push({ account: "Processing fees", amountPaise: (-fee).toString() });
  const journalId = await postJournal(client, {
    source: "dispute-hold-credit/" + row.id,
    bookedOn: date,
    eventType: "dispute_hold_" + kind,
    legs,
  });
  await client.query(
    "INSERT INTO dispute_hold_events(provider_id,dispute_id,kind,principal,fee,batch_id,journal_id,booked_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      row.id,
      row.disputeId,
      kind,
      principal.toString(),
      fee.toString(),
      batchId,
      journalId,
      date,
    ],
  );
  await audit(client, row.disputeId, kind, journalId);
  return true;
}
async function audit(
  client: PoolClient,
  id: string,
  action: string,
  journalId: string,
) {
  await client.query(
    "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES($1,'dispute_hold',$2,$3::jsonb)",
    ["dispute." + action, id, JSON.stringify({ journalId })],
  );
}
export async function listDisputeHolds(client: PoolClient) {
  return (await client.query(`SELECT h.dispute_id AS id,h.payment_id,p.external_id,h.principal::text,h.fee::text,h.booked_on::text,
    (h.principal-coalesce(sum(e.principal) FILTER(WHERE e.kind IN ('release','loss')),0))::text AS held,
    (coalesce(sum(e.principal) FILTER(WHERE e.kind='loss'),0)-coalesce(sum(e.principal) FILTER(WHERE e.kind='recovery'),0))::text AS lost,
    coalesce(sum(e.fee),0)::text AS refunded_fee
    FROM (SELECT * FROM dispute_holds ORDER BY booked_on DESC,dispute_id LIMIT 100) h
    JOIN payments p ON p.tenant=h.tenant AND p.id=h.payment_id
    LEFT JOIN dispute_hold_events e ON e.tenant=h.tenant AND e.dispute_id=h.dispute_id
    GROUP BY h.tenant,h.dispute_id,h.payment_id,p.external_id,h.principal,h.fee,h.booked_on
    ORDER BY h.booked_on DESC,h.dispute_id`)).rows;
}
