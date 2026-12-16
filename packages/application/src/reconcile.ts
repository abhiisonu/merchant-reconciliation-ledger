import type {
  ExceptionDto,
  MatchProposalDto,
  ReconciliationRunDto,
} from "@reconcilex/contracts";
import {
  type EvidenceRecord,
  runDeterministicReconciliation,
} from "@reconcilex/domain";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError } from "./errors.js";
import { emitOutboxEvent } from "./jobs.js";
import { postJournal } from "./ledger.js";

// Serialize generation and decisions with evidence changes within a merchant.
export async function lockReconciliation(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant'), 734))");
}

export async function runReconciliation(
  client: PoolClient,
  tolerancePaise = 0n,
): Promise<ReconciliationRunDto> {
  const start = Date.now();
  await lockReconciliation(client);
  const evRes = await client.query<{
    id: string;
    kind: EvidenceRecord["kind"];
    external_id: string;
    reference: string;
    business_date: string;
    amount: string;
    fee: string;
  }>(
    `SELECT id::text, kind, external_id, reference, business_date::text,
            amount::text, fee::text
     FROM evidence e
     WHERE NOT EXISTS (
       SELECT 1 FROM settlements s
       WHERE (e.kind = 'payout' AND s.payout_external_id = e.external_id)
          OR (e.kind = 'bank' AND s.bank_external_id = e.external_id)
     )
     ORDER BY id`,
  );

  const decRes = await client.query<{ key: string; outcome: string }>(
    `SELECT key, outcome FROM decisions`,
  );
  const decided = new Map<string, string>();
  for (const d of decRes.rows) {
    decided.set(d.key, d.outcome);
  }
  for (const key of decided.keys()) {
    if (key.startsWith("reverse/")) {
      decided.set(key.slice(8), "reversed");
    }
  }

  const rows: EvidenceRecord[] = evRes.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    externalId: r.external_id,
    reference: r.reference,
    businessDate: r.business_date,
    amountPaise: r.amount,
    feePaise: r.fee,
  }));

  const result = runDeterministicReconciliation(rows, decided, { tolerancePaise });
  const durationMs = Date.now() - start;

  const runRes = await client.query<{ id: string; triggered_by: string; created_at: Date }>(
    `INSERT INTO reconciliation_runs (status, proposals_created, exceptions_created, ambiguous_count, duration_ms, summary)
     VALUES ('completed', $1, $2, $3, $4, $5::jsonb)
     RETURNING id::text, triggered_by, created_at`,
    [
      result.proposals.length,
      result.exceptions.length,
      result.ambiguousCount,
      durationMs,
      JSON.stringify(result.summary),
    ],
  );
  const run = runRes.rows[0]!;

  if (result.proposals.length > 0) {
    await client.query(
      `INSERT INTO match_proposals (
         run_id, key, rule_id, rule_version, title, explanation,
         confidence, business_date, evidence, discrepancy_paise, legs, status
       )
       SELECT $1::uuid, u.key, u.rule_id, u.rule_version, u.title, u.explanation,
              u.confidence, u.business_date::date, u.evidence::jsonb, u.discrepancy_paise::bigint,
              u.legs::jsonb, 'pending'
       FROM UNNEST(
         $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
         $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
       ) AS u(key, rule_id, rule_version, title, explanation, confidence, business_date, evidence, discrepancy_paise, legs)
       ON CONFLICT (tenant, key) DO UPDATE
       SET run_id = EXCLUDED.run_id, status = 'pending',
           rule_id = EXCLUDED.rule_id,
           rule_version = EXCLUDED.rule_version,
           title = EXCLUDED.title,
           explanation = EXCLUDED.explanation,
           confidence = EXCLUDED.confidence,
           business_date = EXCLUDED.business_date,
           evidence = EXCLUDED.evidence,
           discrepancy_paise = EXCLUDED.discrepancy_paise,
           legs = EXCLUDED.legs,
           updated_at = now()
       WHERE match_proposals.status IN ('pending', 'stale')`,
      [
        run.id,
        result.proposals.map((p) => p.key),
        result.proposals.map((p) => p.ruleId),
        result.proposals.map((p) => p.ruleVersion),
        result.proposals.map((p) => p.title),
        result.proposals.map((p) => p.explanation),
        result.proposals.map((p) => p.confidence),
        result.proposals.map((p) => p.date),
        result.proposals.map((p) => JSON.stringify(p.evidence)),
        result.proposals.map((p) => p.discrepancyPaise),
        result.proposals.map((p) => JSON.stringify(p.legs)),
      ],
    );
  }

  await client.query(
    `UPDATE match_proposals SET status = 'stale', updated_at = now()
     WHERE status = 'pending' AND run_id IS DISTINCT FROM $1::uuid`,
    [run.id],
  );

  if (result.exceptions.length > 0) {
    await client.query(
      `INSERT INTO reconciliation_exceptions (run_id, record, kind, category, reason, status)
       SELECT $1::uuid, u.record, u.kind, u.category, u.reason, 'open'
       FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS u(record, kind, category, reason)
       ON CONFLICT (tenant, record, category) DO UPDATE
       SET run_id = EXCLUDED.run_id, status = 'open', resolution_note = NULL, resolved_by = NULL,
           reason = EXCLUDED.reason,
           updated_at = now()
       WHERE reconciliation_exceptions.status = 'open'
          OR (reconciliation_exceptions.status = 'resolved' AND reconciliation_exceptions.resolved_by = 'system:reconciliation')`,
      [
        run.id,
        result.exceptions.map((e) => e.record),
        result.exceptions.map((e) => e.kind),
        result.exceptions.map((e) => e.category),
        result.exceptions.map((e) => e.reason),
      ],
    );
  }

  await client.query(
    `UPDATE reconciliation_exceptions SET status = 'resolved', updated_at = now(),
       resolution_note = 'No longer observed in the latest run', resolved_by = 'system:reconciliation'
     WHERE status = 'open' AND run_id IS DISTINCT FROM $1::uuid`,
    [run.id],
  );

  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('reconciliation.completed', 'reconciliation_run', $1, $2)`,
    [
      run.id,
      JSON.stringify({
        proposalsCreated: result.proposals.length,
        exceptionsCreated: result.exceptions.length,
        ambiguousCount: result.ambiguousCount,
        durationMs,
      }),
    ],
  );

  return {
    id: run.id,
    status: "completed",
    triggeredBy: run.triggered_by,
    proposalsCreated: result.proposals.length,
    exceptionsCreated: result.exceptions.length,
    ambiguousCount: result.ambiguousCount,
    durationMs,
    createdAt: run.created_at.toISOString(),
  };
}

export async function listProposals(
  client: PoolClient,
  status?: string,
): Promise<MatchProposalDto[]> {
  const params: unknown[] = [];
  let where = "";
  if (status) {
    params.push(status);
    where = "WHERE status = $1";
  }
  const res = await client.query<{
    id: string;
    key: string;
    rule_id: string;
    rule_version: string;
    title: string;
    explanation: string;
    confidence: MatchProposalDto["confidence"];
    business_date: string;
    evidence: string[];
    discrepancy_paise: string;
    legs: [string, string][];
    status: MatchProposalDto["status"];
  }>(
    `SELECT id::text, key, rule_id, rule_version, title, explanation,
            confidence, business_date::text, evidence, discrepancy_paise::text, legs, status
     FROM match_proposals
     ${where}
     ORDER BY created_at DESC, key`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id,
    key: r.key,
    ruleId: r.rule_id,
    ruleVersion: r.rule_version,
    title: r.title,
    explanation: r.explanation,
    confidence: r.confidence,
    date: r.business_date,
    evidence: r.evidence,
    discrepancyPaise: r.discrepancy_paise,
    legs: r.legs,
    status: r.status,
  }));
}

export async function reviewProposal(
  client: PoolClient,
  key: string,
  outcome: "approved" | "rejected",
  expectedEvidence: string[],
): Promise<{ outcome: "approved" | "rejected"; journalId?: string }> {
  await lockReconciliation(client);
  const propRes = await client.query<{
    id: string;
    key: string;
    title: string;
    business_date: string;
    evidence: string[];
    legs: [string, string][];
    status: string;
  }>(
    `SELECT id::text, key, title, business_date::text, evidence, legs, status
     FROM match_proposals
     WHERE key = $1
     FOR UPDATE`,
    [key],
  );
  const proposal = propRes.rows[0];
  if (!proposal || proposal.status !== "pending") {
    throw new ConflictError("Proposal already decided or no longer pending");
  }
  if (JSON.stringify(proposal.evidence) !== JSON.stringify(expectedEvidence)) {
    throw new ConflictError("Evidence changed since proposal was loaded");
  }

  let journalId: string | undefined;
  if (outcome === "approved") {
    journalId = await postJournal(client, {
      source: proposal.key,
      bookedOn: proposal.business_date,
      eventType: proposal.key.split("/")[0] ?? "reconciliation",
      legs: proposal.legs.map(([account, amountPaise]) => ({
        account,
        amountPaise,
      })),
    });

    // Sync authoritative sub-ledger entities when booking invoices/payments
    if (proposal.key.startsWith("book/")) {
      const evId = proposal.key.slice(5);
      const evRow = (
        await client.query<{
          kind: string;
          external_id: string;
          reference: string;
          business_date: string;
          amount: string;
        }>(
          `SELECT kind, external_id, reference, business_date::text, amount::text FROM evidence WHERE id = $1::bigint`,
          [evId],
        )
      ).rows[0];

      if (evRow?.kind === "invoice") {
        await client.query(
          `INSERT INTO invoices (external_id, reference, business_date, amount_paise, journal_id)
           VALUES ($1, $2, $3::date, $4::bigint, $5::bigint)
           ON CONFLICT (tenant, external_id) DO NOTHING`,
          [evRow.external_id, evRow.reference, evRow.business_date, evRow.amount, journalId],
        );
      } else if (evRow?.kind === "payment") {
        await client.query(
          `INSERT INTO payments (external_id, reference, business_date, amount_paise, journal_id)
           VALUES ($1, $2, $3::date, $4::bigint, $5::bigint)
           ON CONFLICT (tenant, external_id) DO NOTHING`,
          [evRow.external_id, evRow.reference, evRow.business_date, evRow.amount, journalId],
        );
      }
    } else if (proposal.key.startsWith("allocate/") || proposal.key.startsWith("allocate-flow/")) {
      const paymentExt = proposal.evidence.find((e) => e.startsWith("payment/"))?.slice(8);
      const invoiceExts = proposal.evidence
        .filter((e) => e.startsWith("invoice/"))
        .map((e) => e.slice(8))
        .sort();
      const allocAmount = proposal.legs
        .map(([, amt]) => BigInt(amt))
        .find((a) => a > 0n) ?? 0n;

      if (paymentExt && invoiceExts.length > 0 && allocAmount > 0n) {
        const pay = (
          await client.query<{ id: string; amount_paise: string; allocated_paise: string }>(
            `SELECT id::text, amount_paise::text, allocated_paise::text
             FROM payments WHERE external_id = $1 AND status <> 'reversed' FOR UPDATE`,
            [paymentExt],
          )
        ).rows[0];
        const invRows = (
          await client.query<{ id: string; external_id: string; amount_paise: string; allocated_paise: string }>(
            `SELECT id::text, external_id, amount_paise::text, allocated_paise::text
             FROM invoices WHERE external_id = ANY($1::text[]) AND status <> 'reversed' ORDER BY id FOR UPDATE`,
            [invoiceExts],
          )
        ).rows;

        if (!pay || invRows.length !== invoiceExts.length) {
          throw new ConflictError("Payment or invoice no longer available for allocation");
        }
        let remainingToAlloc = allocAmount;
        const payAvail = BigInt(pay.amount_paise) - BigInt(pay.allocated_paise);
        if (remainingToAlloc > payAvail) {
          throw new ConflictError(`Payment ${paymentExt} no longer has sufficient unallocated balance`);
        }
        for (const inv of invRows) {
          if (remainingToAlloc <= 0n) break;
          const invAvail = BigInt(inv.amount_paise) - BigInt(inv.allocated_paise);
          const slice = remainingToAlloc < invAvail ? remainingToAlloc : invAvail;
          if (slice <= 0n) continue;
          await client.query(
            `INSERT INTO allocations (payment_id, invoice_id, amount_paise, journal_id)
             VALUES ($1::uuid, $2::uuid, $3::bigint, $4::bigint)`,
            [pay.id, inv.id, slice.toString(), journalId],
          );
          const newInvAlloc = BigInt(inv.allocated_paise) + slice;
          await client.query(
            `UPDATE invoices SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
            [inv.id, newInvAlloc.toString(), newInvAlloc === BigInt(inv.amount_paise) ? "paid" : "partially_paid"],
          );
          remainingToAlloc -= slice;
        }
        if (remainingToAlloc > 0n) {
          throw new ConflictError(`Target invoices no longer have sufficient remaining balance`);
        }
        const newPayAlloc = BigInt(pay.allocated_paise) + allocAmount;
        await client.query(
          `UPDATE payments SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
          [pay.id, newPayAlloc.toString(), newPayAlloc === BigInt(pay.amount_paise) ? "allocated" : "partially_allocated"],
        );
      } else {
        throw new ConflictError("Incomplete allocation proposal");
      }
    } else if (proposal.key.startsWith("settle/") || proposal.key.startsWith("settle-batch/")) {
      const payoutExts = proposal.evidence
        .filter((e) => e.startsWith("payout/"))
        .map((e) => e.slice(7));
      const bankEv = proposal.evidence.find((e) => e.startsWith("bank/"))?.slice(5) ?? "";
      if (payoutExts.length > 0 && bankEv) {
        const payouts = (
          await client.query<{ external_id: string; reference: string; amount: string; fee: string }>(
            `SELECT external_id, reference, amount::text, fee::text
             FROM evidence WHERE kind = 'payout' AND external_id = ANY($1::text[])`,
            [payoutExts],
          )
        ).rows;
        if (payouts.length !== payoutExts.length) {
          throw new ConflictError("Settlement evidence is incomplete");
        }
        const payments = await client.query(
          `SELECT external_id FROM payments WHERE external_id = ANY($1::text[])
           AND status <> 'reversed' ORDER BY id FOR UPDATE`,
          [payouts.map((p) => p.reference)],
        );
        if (payments.rows.length !== new Set(payouts.map((p) => p.reference)).size) {
          throw new ConflictError("Settlement payment is missing or reversed");
        }
        // Tolerance matching adjusts the fee to the observed bank credit.
        // Keep original evidence intact and persist what the journal booked.
        const bankAmount = proposal.legs.find(([name]) => name === "Bank")?.[1];
        if (!bankAmount) throw new ConflictError("Settlement has no bank leg");
        let remaining = BigInt(bankAmount);
        for (const payout of payouts) {
          const gross = BigInt(payout.amount);
          const fee = payouts.length === 1 ? gross - remaining : BigInt(payout.fee);
          if (fee < 0n || fee >= gross) throw new ConflictError("Invalid settlement fee");
          const net = gross - fee;
          remaining -= net;
          const inserted = await client.query(
            `INSERT INTO settlements (
               payout_external_id, bank_external_id, payment_external_id,
               business_date, gross_paise, fee_paise, net_paise, journal_id
             )
             VALUES ($1, $2, $3, $4::date, $5::bigint, $6::bigint, $7::bigint, $8::bigint)
             ON CONFLICT (tenant, payout_external_id) DO NOTHING`,
            [
              payout.external_id,
              bankEv,
              payout.reference,
              proposal.business_date,
              payout.amount,
              fee.toString(),
              net.toString(),
              journalId,
            ],
          );
          if (!inserted.rowCount) throw new ConflictError("Payout already settled");
        }
        if (remaining !== 0n) throw new ConflictError("Settlement does not balance to bank credit");
      } else {
        throw new ConflictError("Incomplete settlement proposal");
      }
    }
  }

  await client.query(
    `UPDATE match_proposals SET status = $2, updated_at = now() WHERE id = $1::uuid`,
    [proposal.id, outcome],
  );
  await client.query(
    `INSERT INTO decisions (key, outcome, detail)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (tenant, key) DO NOTHING`,
    [
      proposal.key,
      outcome,
      JSON.stringify({
        key: proposal.key,
        title: proposal.title,
        date: proposal.business_date,
        evidence: proposal.evidence,
        legs: proposal.legs,
      }),
    ],
  );
  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ($1, 'match_proposal', $2, $3)`,
    [
      `proposal.${outcome}`,
      proposal.id,
      JSON.stringify({ key: proposal.key, journalId }),
    ],
  );
  await emitOutboxEvent(
    client,
    `reconciliation.proposal.${outcome}`,
    "match_proposal",
    proposal.id,
    { key: proposal.key, outcome, journalId },
  );

  return { outcome, journalId };
}

export async function listExceptions(
  client: PoolClient,
  status?: string,
): Promise<ExceptionDto[]> {
  const params: unknown[] = [];
  let where = "";
  if (status) {
    params.push(status);
    where = "WHERE status = $1";
  }
  const res = await client.query<{
    id: string;
    record: string;
    kind: string;
    category: string;
    reason: string;
    status: ExceptionDto["status"];
    resolution_note: string | null;
    created_at: Date;
  }>(
    `SELECT id::text, record, kind, category, reason, status, resolution_note, created_at
     FROM reconciliation_exceptions
     ${where}
     ORDER BY created_at DESC`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id,
    record: r.record,
    kind: r.kind,
    category: r.category,
    reason: r.reason,
    status: r.status,
    resolutionNote: r.resolution_note,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function resolveException(
  client: PoolClient,
  id: string,
  status: "resolved" | "ignored",
  note: string,
): Promise<void> {
  const res = await client.query(
    `UPDATE reconciliation_exceptions
     SET status = $2, resolution_note = $3, resolved_by = current_setting('app.actor'), updated_at = now()
     WHERE id = $1::uuid
     RETURNING id`,
    [id, status, note],
  );
  if (res.rowCount === 0) {
    throw new NotFoundError("Exception not found");
  }
  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('exception.updated', 'reconciliation_exception', $1, $2)`,
    [id, JSON.stringify({ status, note })],
  );
}
