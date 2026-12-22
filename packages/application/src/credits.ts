import type { PoolClient } from "pg";
import { buildSettlementLegs } from "@rupeetrace/domain";
import { ConflictError, NotFoundError } from "./errors.js";
import {
  evaluateReconciliation,
  lockReconciliation,
  reviewProposal,
  resolveException,
} from "./reconcile.js";

const credits = `WITH linked AS (
 SELECT bank_external_id, sum(net_paise) FILTER (WHERE status='settled') AS net,
 count(*) FILTER (WHERE status='settled') AS active
 FROM settlements GROUP BY bank_external_id
), credits AS (
 SELECT e.external_id AS id, e.reference, e.business_date::text AS date, e.amount::text AS amount,
 e.row_number AS "rowNumber", e.file_hash AS digest,
 (coalesce(l.net,0)-coalesce(o.debit,0)+coalesce(o.recovery_credit,0)+coalesce(o.adjustment_net,0)+coalesce(f.bank_paise,0))::text AS booked,
 CASE WHEN l.active=0 THEN 'reversed' WHEN coalesce(l.net,0)-coalesce(o.debit,0)+coalesce(o.recovery_credit,0)+coalesce(o.adjustment_net,0)+coalesce(f.bank_paise,0)=e.amount THEN 'settled'
 WHEN l.active>0 OR o.id IS NOT NULL OR f.id IS NOT NULL THEN 'difference' ELSE 'unmatched' END AS status
 FROM evidence e LEFT JOIN linked l ON l.bank_external_id=e.external_id LEFT JOIN gateway_offset_batches o ON o.bank_external_id=e.external_id LEFT JOIN fx_settlements f ON f.bank_id=e.external_id WHERE e.kind='bank'
 AND NOT EXISTS (SELECT 1 FROM rolled_back_evidence rb WHERE rb.kind=e.kind AND rb.external_id=e.external_id)
)`;

export async function listCredits(
  c: PoolClient,
  filter: string,
  search: string,
  page: number,
) {
  const summary = (
    await c.query(`${credits}
 SELECT count(*)::int AS total, coalesce(sum(amount::numeric),0)::text AS received,
 coalesce(sum(booked::numeric),0)::text AS booked,
 count(*) FILTER(WHERE status='settled')::int AS settled,
 coalesce(sum(amount::numeric-booked::numeric),0)::text AS gap FROM credits`)
  ).rows[0];
  const rows = (
    await c.query(
      `${credits}
 SELECT id, reference,date,amount,booked,status FROM credits
 WHERE ($1='all' OR ($1='open' AND status<>'settled') OR status=$1)
 AND (strpos(lower(id),lower($2))>0 OR strpos(lower(reference),lower($2))>0)
 ORDER BY date DESC,id LIMIT 6 OFFSET $3`,
      [filter, search, page * 5],
    )
  ).rows;
  return { summary, items: rows.slice(0, 5), more: rows.length > 5 };
}

// Only show unclaimed payouts with a booked receipt and no competing direct reference.
// The same query runs again inside the locked posting transaction.
async function candidates(c: PoolClient, bank: string, lock = false) {
  const options = (
    await c.query(
      `SELECT p.id::text AS "payoutId",p.external_id AS payout,p.reference AS payment,
 p.business_date::text AS date,p.amount::text AS gross,p.fee::text AS fee,
 b.business_date::text AS "bookedOn", bx.id AS "bankIssue", px.id AS "payoutIssue", bx.run_id AS "runId"
 FROM evidence b JOIN evidence p ON p.kind='payout' AND p.amount-p.fee=b.amount AND p.business_date<=b.business_date
 JOIN payments r ON r.external_id=p.reference AND r.amount_paise=p.amount AND r.status<>'reversed' AND r.business_date<=p.business_date
 JOIN reconciliation_exceptions bx ON bx.record=b.external_id AND bx.kind='bank' AND bx.category='unmatched_bank' AND bx.status='open'
 JOIN reconciliation_exceptions px ON px.record=p.external_id AND px.kind='payout' AND px.category='missing_bank_settlement' AND px.status='open'
 WHERE b.kind='bank' AND b.external_id=$1
 AND p.external_id !~ '^UTR_[A-Z0-9]{6,24}--'
 AND NOT EXISTS (SELECT 1 FROM rolled_back_evidence rb WHERE
 (rb.kind=b.kind AND rb.external_id=b.external_id) OR (rb.kind=p.kind AND rb.external_id=p.external_id)
 OR (rb.kind='payment' AND rb.external_id=p.reference))
 AND NOT EXISTS(SELECT 1 FROM evidence e WHERE ((e.kind='bank' AND e.reference=p.external_id) OR
 (e.kind='payout' AND (e.external_id=b.reference OR (e.reference=p.reference AND e.id<>p.id))))
 AND NOT EXISTS (SELECT 1 FROM rolled_back_evidence rb WHERE rb.kind=e.kind AND rb.external_id=e.external_id))
 AND NOT EXISTS(SELECT 1 FROM gateway_offset_batches o WHERE o.bank_external_id=b.external_id)
 AND NOT EXISTS(SELECT 1 FROM fx_settlements f WHERE f.bank_id=b.external_id)
 AND NOT EXISTS(SELECT 1 FROM settlements s WHERE s.bank_external_id=b.external_id OR s.payout_external_id=p.external_id OR s.payment_external_id=p.reference)
 AND NOT EXISTS(SELECT 1 FROM match_proposals m WHERE m.status IN ('pending','rejected') AND
 (m.evidence ? ('bank/'||b.external_id) OR m.evidence ? ('payout/'||p.external_id)))
 ORDER BY p.business_date DESC,p.id LIMIT 21 ${lock ? "FOR UPDATE OF bx, px" : ""}`,
      [bank],
    )
  ).rows;
  if (!options.length || options.length > 20) return options;
  // An import can create a competing subset after the last reconciliation.
  // Recheck only actionable credit details and repeat under lock before posting.
  const { exceptions } = await evaluateReconciliation(c, 0n);
  if (!exceptions.some(e => e.kind === "bank" && e.record === bank && e.category === "unmatched_bank")) {
    return [];
  }
  const available = new Set(exceptions
    .filter(e => e.kind === "payout" && e.category === "missing_bank_settlement")
    .map(e => e.record));
  return options.filter(option => available.has(option.payout));
}

export async function traceCredit(c: PoolClient, id: string) {
  const credit = (
    await c.query(`${credits} SELECT * FROM credits WHERE id=$1`, [id])
  ).rows[0];
  if (!credit) throw new NotFoundError("Bank entry not found");
  const payouts = (
    await c.query(
      `SELECT s.payout_external_id AS payout,s.payment_external_id AS payment,
 s.gross_paise::text AS gross,s.fee_paise::text AS fee,s.net_paise::text AS net,s.status,
 s.journal_id::text AS journal,j.source,d.actor, m.explanation, p.fee::text AS "reportedFee",
 coalesce((SELECT json_agg(json_build_object('invoice',i.external_id,'amount',a.amount_paise::text) ORDER BY i.external_id)
 FROM allocations a JOIN invoices i ON i.id=a.invoice_id WHERE a.payment_id=r.id AND a.status='active'),'[]') AS allocations
 FROM settlements s JOIN journals j ON j.id=s.journal_id
 JOIN payments r ON r.external_id=s.payment_external_id
 JOIN evidence p ON p.kind='payout' AND p.external_id=s.payout_external_id
 LEFT JOIN decisions d ON d.key=j.source LEFT JOIN match_proposals m ON m.key=j.source
 WHERE s.bank_external_id=$1 ORDER BY s.payout_external_id`,
      [id],
    )
  ).rows;
  const offsets=(await c.query(`SELECT r.reference,r.kind,r.amount_paise::text AS amount,r.fee_paise::text AS fee,r.journal_id::text AS journal
    FROM payment_returns r JOIN gateway_offset_batches o ON o.id=r.offset_batch_id
    WHERE o.bank_external_id=$1 ORDER BY r.reference`,[id])).rows;
  const recoveries=(await c.query(`SELECT g.provider_id AS reference,'recovery' AS kind,g.principal::text AS amount,g.fee::text,g.journal_id::text AS journal
    FROM gateway_recovery_items g JOIN gateway_offset_batches o ON o.id=g.batch_id WHERE o.bank_external_id=$1 ORDER BY g.provider_id`,[id])).rows;
  const adjustments=(await c.query(`SELECT a.provider_id AS reference,a.amount::text,a.description,a.journal_id::text AS journal,r.account,r.journal_id::text AS "reviewJournal" FROM gateway_adjustment_items a JOIN gateway_offset_batches o ON o.id=a.batch_id LEFT JOIN gateway_adjustment_reviews r ON r.provider_id=a.provider_id WHERE o.bank_external_id=$1 ORDER BY a.provider_id`,[id])).rows;
  const fx=(await c.query(`SELECT f.journal_id::text AS journal,f.foreign_minor::text AS "foreignMinor",i.currency,f.carrying_paise::text AS carrying,f.bank_paise::text AS bank,f.fee_paise::text AS fee,i.reference FROM fx_settlements f JOIN fx_invoices i ON i.id=f.invoice_id WHERE f.bank_id=$1`,[id])).rows[0];
  const offsetBatch=(await c.query("SELECT journal_id::text AS journal FROM gateway_offset_batches WHERE bank_external_id=$1",[id])).rows[0];
  const entries = (
    await c.query(
      `SELECT j.id::text AS journal,j.source,j.booked_on::text AS date,p.account,p.amount::text AS amount
 FROM journals j JOIN postings p ON p.journal_id=j.id
 WHERE j.source=ANY($1::text[]) OR j.id::text=ANY($2::text[]) ORDER BY j.id,p.account`,
      [payouts.flatMap((p) => [p.source, "reverse/" + p.source]),[...offsets,...recoveries,...adjustments,...(offsetBatch?[offsetBatch]:[]),...(fx?[fx]:[])].map(r=>r.journal).concat(adjustments.flatMap(row=>row.reviewJournal?[row.reviewJournal]:[]))],
    )
  ).rows;
  const issues = (
    await c.query(
      `SELECT category,reason,status,resolution_note AS note FROM reconciliation_exceptions
 WHERE kind='bank' AND record=$1 ORDER BY created_at DESC`,
      [id],
    )
  ).rows;
  const proposals = (
    await c.query(
      `SELECT title,explanation,status FROM match_proposals WHERE evidence ? $1 AND status IN ('pending','rejected')`,
      ["bank/" + id],
    )
  ).rows;
  const options = credit.status === "unmatched" ? await candidates(c, id) : [];
  return {
    credit,
    payouts,
    offsets,
    recoveries,
    adjustments,
    fx,
    entries,
    issues,
    proposals,
    options: options.length > 20 ? [] : options,
    tooMany: options.length > 20,
  };
}

export async function settleCredit(
  c: PoolClient,
  id: string,
  payout: string,
  reason: string,
) {
  await lockReconciliation(c);
  const options = await candidates(c, id, true);
  const row = options.find((x) => x.payout === payout);
  if (!row || options.length > 20)
    throw new ConflictError(
      "This payout is no longer eligible. Refresh the bank record.",
    );
  const key = "settle/" + row.payoutId;
  const evidence = ["bank/" + id, "payout/" + payout, "payment/" + row.payment];
  const legs = buildSettlementLegs(BigInt(row.gross), BigInt(row.fee)).map(
    (l) => [l.account, l.amount.toString()],
  );
  const inserted = await c.query(
    `INSERT INTO match_proposals(run_id,key,rule_id,rule_version,title,explanation,confidence,business_date,evidence,legs)
 VALUES($1,$2,'MANUAL-NET','1','Reviewed bank reference mismatch',$3,'deterministic',$4,$5::jsonb,$6::jsonb)
 ON CONFLICT(tenant,key) DO UPDATE SET run_id=excluded.run_id,rule_id=excluded.rule_id,rule_version=excluded.rule_version,
 title=excluded.title,explanation=excluded.explanation,confidence=excluded.confidence,business_date=excluded.business_date,
 evidence=excluded.evidence,legs=excluded.legs,discrepancy_paise=0,status='pending',updated_at=now()
 WHERE match_proposals.status='stale'`,
    [
      row.runId,
      key,
      reason,
      row.bookedOn,
      JSON.stringify(evidence),
      JSON.stringify(legs),
    ],
  );
  if (!inserted.rowCount)
    throw new ConflictError("This payout already has a decision");
  const result = await reviewProposal(c, key, "approved", evidence);
  for (const issue of [row.bankIssue, row.payoutIssue])
    await resolveException(c, issue, "resolved", reason);
  return result;
}
