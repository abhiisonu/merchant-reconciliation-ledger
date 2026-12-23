import type {
  ExceptionDto,
  MatchProposalDto,
  ReconciliationRunDto,
} from "@rupeetrace/contracts";
import {
  type EvidenceRecord,
  runDeterministicReconciliation,
} from "@rupeetrace/domain";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { postJournal } from "./ledger.js";

// Serialize generation and decisions with evidence changes within a merchant.
export async function lockReconciliation(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant'), 734))");
}

// Both paths use these exact inputs. The caller supplies a repeatable-read snapshot
// for previews or holds the tenant reconciliation lock for persisted runs.
export async function evaluateReconciliation(client: PoolClient, tolerancePaise: bigint) {
  const evRes = await client.query<{
    id: string;
    kind: EvidenceRecord["kind"];
    external_id: string;
    reference: string;
    business_date: string;
    amount: string;
    gross_amount: string;
    fee: string;
  }>(
    `SELECT e.id::text, kind, e.external_id, e.reference, e.business_date::text,
            GREATEST(0, e.amount - coalesce(p.returned_paise, 0) - coalesce(p.held_paise,0) - coalesce(p.allocated_paise, 0) - coalesce(i.allocated_paise, 0))::text AS amount,
            (e.amount - coalesce(p.returned_paise, 0))::text AS gross_amount,
            fee::text
     FROM evidence e
     LEFT JOIN payments p ON e.kind='payment' AND p.external_id=e.external_id
     LEFT JOIN invoices i ON e.kind='invoice' AND i.external_id=e.external_id
     WHERE (
         (e.kind = 'payment' AND (e.amount - coalesce(p.returned_paise, 0)) > 0)
         OR (e.kind <> 'payment' AND (e.amount - coalesce(i.allocated_paise, 0)) > 0)
       )
       AND coalesce(p.status, '') <> 'reversed'
       AND coalesce(i.status, '') <> 'reversed'
       AND NOT EXISTS (
       SELECT 1 FROM settlements s
       WHERE (e.kind = 'payout' AND s.payout_external_id = e.external_id)
          OR (e.kind = 'bank' AND s.bank_external_id = e.external_id)
     ) AND NOT EXISTS (SELECT 1 FROM gateway_offset_batches o WHERE e.kind='bank' AND o.bank_external_id=e.external_id)
     AND NOT EXISTS(SELECT 1 FROM fx_settlements f WHERE e.kind='bank' AND f.bank_id=e.external_id)
     AND NOT EXISTS (
       SELECT 1 FROM rolled_back_evidence r
       WHERE r.kind = e.kind AND r.external_id = e.external_id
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
    grossAmountPaise: r.gross_amount,
    feePaise: r.fee,
  }));

  const { rows: closedTransfers } = await client.query<{ reference: string }>(
    `SELECT DISTINCT substring(payout_external_id FROM '^UTR_([A-Z0-9]{6,24})--') AS reference
     FROM settlements WHERE payout_external_id ~ '^UTR_[A-Z0-9]{6,24}--'`
  );
  return runDeterministicReconciliation(rows, decided, {
    tolerancePaise, closedTransferReferences: new Set(closedTransfers.map(row => row.reference)),
  });
}

interface QueueEntry {
  key: string;
  description: string;
  content: string;
}

function compareQueue(current: QueueEntry[], projected: QueueEntry[]) {
  const existing = new Map(current.map((row) => [row.key, row]));
  const examples: { change: "added" | "updated" | "removed"; description: string }[] = [];
  let added = 0;
  let updated = 0;
  for (const row of projected) {
    const previous = existing.get(row.key);
    existing.delete(row.key);
    if (previous?.content === row.content) continue;
    if (previous) updated++;
    else added++;
    if (examples.length < 3) {
      examples.push({ change: previous ? "updated" : "added", description: row.description });
    }
  }
  for (const row of existing.values()) {
    if (examples.length === 3) break;
    examples.push({ change: "removed", description: row.description });
  }
  return { before: current.length, after: projected.length, added, updated, removed: existing.size, examples };
}

function proposalEntry(p: Omit<MatchProposalDto, "id" | "status">): QueueEntry {
  return {
    key: p.key,
    description: `${p.title} · ${p.evidence[0] ?? p.key}`,
    // Compare substantive fields only. Every saved run assigns a fresh run ID.
    content: JSON.stringify([p.ruleId, p.ruleVersion, p.title, p.explanation, p.confidence,
      p.date, p.evidence, p.discrepancyPaise, p.legs]),
  };
}

function exceptionEntry(e: Pick<ExceptionDto, "record" | "kind" | "category" | "reason">): QueueEntry {
  return {
    key: JSON.stringify([e.record, e.category]),
    description: `${e.record} · ${e.reason}`,
    content: JSON.stringify([e.kind, e.reason]),
  };
}

export async function previewReconciliation(client: PoolClient, tolerancePaise = 0n) {
  const result = await evaluateReconciliation(client, tolerancePaise);
  const pending = await queryProposals(client, "pending", null);
  // Match the exception upsert below. Only a system resolution may be reopened.
  const { rows } = await client.query<{
    record: string; kind: string; category: string; reason: string; status: string;
  }>(`SELECT record, kind, category, reason, status FROM reconciliation_exceptions
      WHERE NOT (status = 'resolved' AND resolved_by IS NOT DISTINCT FROM 'system:reconciliation')
      ORDER BY record, category`);
  const closed = new Set(rows.filter((e) => e.status !== "open").map((e) => exceptionEntry(e).key));
  const projected = result.exceptions.map(exceptionEntry).filter((e) => !closed.has(e.key));
  return {
    tolerancePaise: tolerancePaise.toString(),
    ambiguousCount: result.ambiguousCount,
    summary: result.summary,
    proposals: compareQueue(pending.map(proposalEntry), result.proposals.map(proposalEntry)),
    exceptions: compareQueue(rows.filter((e) => e.status === "open").map(exceptionEntry), projected),
    keptClosed: result.exceptions.length - projected.length,
  };
}

export async function runReconciliation(
  client: PoolClient,
  tolerancePaise = 0n,
): Promise<ReconciliationRunDto> {
  const start = Date.now();
  await lockReconciliation(client);
  const result = await evaluateReconciliation(client, tolerancePaise);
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
    const deduped = new Map<string, (typeof result.exceptions)[number]>();
    for (const ex of result.exceptions) {
      deduped.set(`${ex.record}\0${ex.category}`, ex);
    }
    const uniqueExceptions = Array.from(deduped.values());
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
        uniqueExceptions.map((e) => e.record),
        uniqueExceptions.map((e) => e.kind),
        uniqueExceptions.map((e) => e.category),
        uniqueExceptions.map((e) => e.reason),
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
): Promise<(MatchProposalDto & { runId: string | null })[]> {
  return queryProposals(client, status, 2000);
}

// The review screen is bounded. The preview compares the entire tenant queue.
async function queryProposals(client: PoolClient, status: string | undefined, limit: number | null) {
  const params: unknown[] = [limit];
  let where = "";
  if (status) {
    params.push(status);
    where = "WHERE status = $2";
  }
  const res = await client.query<{
    id: string;
    run_id: string | null;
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
    `SELECT id::text, run_id::text, key, rule_id, rule_version, title, explanation,
            confidence, business_date::text, evidence, discrepancy_paise::text, legs, status
     FROM match_proposals
     ${where}
     ORDER BY created_at DESC, key
     LIMIT $1`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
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
  expectedRunId?: string,
): Promise<{ outcome: "approved" | "rejected"; journalId?: string }> {
  await lockReconciliation(client);
  return reviewLockedProposal(client, key, outcome, expectedEvidence, undefined, expectedRunId);
}

export const MAX_EXACT_APPROVALS = 50;

export async function approveExactProposals(
  client: PoolClient,
  proposals: readonly { key: string; runId: string; evidence: string[] }[],
) {
  if (proposals.length < 1 || proposals.length > MAX_EXACT_APPROVALS) {
    throw new ValidationError(`Select between 1 and ${MAX_EXACT_APPROVALS} proposals`);
  }
  if (new Set(proposals.map((p) => p.key)).size !== proposals.length) {
    throw new ValidationError("Each proposal can appear only once");
  }

  // The caller owns one transaction for the batch, including audit writes.
  await lockReconciliation(client);
  for (const { key, runId, evidence } of proposals) {
    await reviewLockedProposal(client, key, "approved", evidence, { runId });
  }
  return { approved: proposals.length };
}

async function reviewLockedProposal(
  client: PoolClient,
  key: string,
  outcome: "approved" | "rejected",
  expectedEvidence: string[],
  exactReview?: { runId: string },
  expectedRunId?: string,
) {
  const propRes = await client.query<{
    id: string;
    run_id: string | null;
    confidence: string;
    discrepancy_paise: string;
    key: string;
    title: string;
    business_date: string;
    evidence: string[];
    legs: [string, string][];
    status: string;
  }>(
    `SELECT id::text, run_id::text, confidence, discrepancy_paise::text,
            key, title, business_date::text, evidence, legs, status
     FROM match_proposals
     WHERE key = $1
     FOR UPDATE`,
    [key],
  );
  const proposal = propRes.rows[0];
  if (!proposal || proposal.status !== "pending") {
    throw new ConflictError("Proposal already decided or no longer pending");
  }
  if (outcome === "approved" && proposal.key.startsWith("settle/") && proposal.discrepancy_paise !== "0") {
    throw new ConflictError("Settlement discrepancy requires corrected source evidence");
  }
  if (expectedRunId !== undefined && proposal.run_id !== expectedRunId) {
    throw new ConflictError("A newer run replaced this proposal. Review the updated list.");
  }
  if (exactReview) {
    if (!proposal.run_id || proposal.run_id !== exactReview.runId) {
      throw new ConflictError("A newer run replaced this proposal. Review the updated list.");
    }
    if (proposal.confidence !== "exact" || proposal.discrepancy_paise !== "0") {
      throw new ConflictError("Only exact proposals with zero discrepancy can be approved together");
    }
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
          await client.query<{ id: string; amount_paise: string; gross_amount_paise: string; allocated_paise: string }>(
            `SELECT id::text, (amount_paise-returned_paise-held_paise)::text AS amount_paise, amount_paise::text AS gross_amount_paise, allocated_paise::text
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
          [pay.id, newPayAlloc.toString(), newPayAlloc === BigInt(pay.gross_amount_paise) ? "allocated" : "partially_allocated"],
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
        // Check before inserting any rows so one grouped settlement can share its bank credit.
        const payments = await client.query(
          `SELECT p.external_id FROM payments p WHERE p.external_id = ANY($1::text[])
           AND p.status <> 'reversed'
           AND NOT EXISTS (
             SELECT 1 FROM settlements s
             WHERE s.payment_external_id = p.external_id OR s.bank_external_id = $2
           )
           ORDER BY p.id FOR UPDATE`,
          [payouts.map((p) => p.reference), bankEv],
        );
        if (payments.rows.length !== payouts.length) {
          throw new ConflictError("Payment unavailable or bank credit already settled");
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
     ORDER BY created_at DESC
     LIMIT 2000`,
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
