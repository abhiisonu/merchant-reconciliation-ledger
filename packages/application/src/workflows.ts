import { randomUUID } from "node:crypto";
import type {
  AdjustmentRequest,
  AllocatePaymentRequest,
  CursorPage,
  CursorQuery,
  InvoiceDto,
  PaymentDto,
} from "@rupeetrace/contracts";
import {
  INVOICE_TRANSITIONS,
  PAYMENT_TRANSITIONS,
  assertTransition,
  buildAdjustmentLegs,
  buildAllocationLegs,
  buildUnallocationLegs,
  solveBipartiteAllocationFlow,
  type InvoiceStatus,
  type PaymentStatus,
} from "@rupeetrace/domain";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";
import { postJournal } from "./ledger.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): void {
  if (!UUID_RE.test(value)) {
    throw new ValidationError(`Invalid ${label} UUID`);
  }
}

export async function listInvoicesCursor(
  client: PoolClient,
  query: CursorQuery,
): Promise<CursorPage<InvoiceDto>> {
  const limit = query.limit;
  const params: unknown[] = [limit + 1];
  const conditions: string[] = [];

  if (query.search && query.search.trim().length > 0) {
    params.push(`%${query.search.trim()}%`);
    conditions.push(
      `(external_id ILIKE $${params.length} OR reference ILIKE $${params.length})`,
    );
  }
  if (query.cursor) {
    assertUuid(query.cursor, "cursor");
    params.push(query.cursor);
    conditions.push(`id < $${params.length}::uuid`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await client.query<{
    id: string;
    external_id: string;
    reference: string;
    business_date: string;
    amount_paise: string;
    allocated_paise: string;
    returned_paise: string;
    status: InvoiceDto["status"];
  }>(
    `SELECT id::text, external_id, reference, business_date::text,
            amount_paise::text, allocated_paise::text, status
     FROM invoices
     ${where}
     ORDER BY id DESC
     LIMIT $1`,
    params,
  );

  const hasMore = res.rows.length > limit;
  const slice = hasMore ? res.rows.slice(0, limit) : res.rows;
  const last = slice[slice.length - 1];

  return {
    items: slice.map((r) => ({
      id: r.id,
      externalId: r.external_id,
      reference: r.reference,
      businessDate: r.business_date,
      amountPaise: r.amount_paise,
      allocatedPaise: r.allocated_paise,
      remainingPaise: r.status === "reversed" ? "0" : (BigInt(r.amount_paise) - BigInt(r.allocated_paise)).toString(),
      status: r.status,
    })),
    nextCursor: hasMore && last ? last.id : null,
    hasMore,
  };
}

export async function listPaymentsCursor(
  client: PoolClient,
  query: CursorQuery,
): Promise<CursorPage<PaymentDto>> {
  const limit = query.limit;
  const params: unknown[] = [limit + 1];
  const conditions: string[] = [];

  if (query.search && query.search.trim().length > 0) {
    params.push(`%${query.search.trim()}%`);
    conditions.push(
      `(external_id ILIKE $${params.length} OR reference ILIKE $${params.length})`,
    );
  }
  if (query.cursor) {
    assertUuid(query.cursor, "cursor");
    params.push(query.cursor);
    conditions.push(`id < $${params.length}::uuid`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await client.query<{
    id: string;
    external_id: string;
    reference: string;
    business_date: string;
    amount_paise: string;
    allocated_paise: string;
    returned_paise: string;
    status: PaymentDto["status"];
  }>(
    `SELECT id::text, external_id, reference, business_date::text,
            amount_paise::text, allocated_paise::text, returned_paise::text, status
     FROM payments
     ${where}
     ORDER BY id DESC
     LIMIT $1`,
    params,
  );

  const hasMore = res.rows.length > limit;
  const slice = hasMore ? res.rows.slice(0, limit) : res.rows;
  const last = slice[slice.length - 1];

  return {
    items: slice.map((r) => ({
      id: r.id,
      externalId: r.external_id,
      reference: r.reference,
      businessDate: r.business_date,
      amountPaise: r.amount_paise,
      allocatedPaise: r.allocated_paise,
      unallocatedPaise: r.status === "reversed" ? "0" : (BigInt(r.amount_paise) - BigInt(r.allocated_paise) - BigInt(r.returned_paise)).toString(),
      status: r.status,
    })),
    nextCursor: hasMore && last ? last.id : null,
    hasMore,
  };
}

export async function listSettlements(client: PoolClient, limit = 100) {
  const res = await client.query<{
    id: string;
    payout_external_id: string;
    bank_external_id: string;
    payment_external_id: string;
    business_date: string;
    gross_paise: string;
    fee_paise: string;
    net_paise: string;
    status: string;
  }>(
    `SELECT id::text, payout_external_id, bank_external_id, payment_external_id,
            business_date::text, gross_paise::text, fee_paise::text, net_paise::text, status
     FROM settlements
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    payoutExternalId: r.payout_external_id,
    bankExternalId: r.bank_external_id,
    paymentExternalId: r.payment_external_id,
    businessDate: r.business_date,
    grossPaise: r.gross_paise,
    feePaise: r.fee_paise,
    netPaise: r.net_paise,
    status: r.status,
  }));
}

async function invalidateAllocationProposals(client: PoolClient, payment: string, invoices: string[]) {
  await client.query(
    `UPDATE match_proposals SET status='stale', updated_at=now()
     WHERE status='pending' AND (key LIKE 'allocate/%' OR key LIKE 'allocate-flow/%')
       AND evidence ?| $1::text[]`,
    [[`payment/${payment}`, ...invoices.map((id) => `invoice/${id}`)]],
  );
}

/**
 * Allocates a payment across one or more invoices using deterministic lock ordering
 * (payment first, then invoices sorted by UUID) to prevent deadlocks and enforce
 * exact remaining-balance invariants under concurrent transactions.
 */
export async function allocatePayment(
  client: PoolClient,
  req: AllocatePaymentRequest,
): Promise<{ allocationIds: string[]; journalId: string }> {
  assertUuid(req.paymentId, "paymentId");
  const mergedByInvoice = new Map<string, bigint>();
  for (const item of req.allocations) {
    assertUuid(item.invoiceId, "invoiceId");
    const amt = BigInt(item.amountPaise);
    if (amt <= 0n) throw new ValidationError("Allocation amount must be positive");
    mergedByInvoice.set(item.invoiceId, (mergedByInvoice.get(item.invoiceId) ?? 0n) + amt);
  }
  const normalizedAllocations = [...mergedByInvoice.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([invoiceId, amount]) => ({ invoiceId, amountPaise: amount.toString(), amount }));

  await lockReconciliation(client);
  const payRes = await client.query<{
    id: string;
    external_id: string;
    business_date: string;
    amount_paise: string;
    allocated_paise: string;
    returned_paise: string;
    status: string;
  }>(
    `SELECT id::text, external_id, business_date::text, amount_paise::text, allocated_paise::text, returned_paise::text, status
     FROM payments
     WHERE id = $1::uuid
     FOR UPDATE`,
    [req.paymentId],
  );
  const payment = payRes.rows[0];
  if (!payment) throw new NotFoundError("Payment not found");
  if (payment.status === "reversed") {
    throw new ConflictError("Cannot allocate a reversed payment");
  }

  const sortedInvoiceIds = normalizedAllocations.map((a) => a.invoiceId);
  const invRes = await client.query<{
    id: string;
    external_id: string;
    business_date: string;
    amount_paise: string;
    allocated_paise: string;
    returned_paise: string;
    status: string;
  }>(
    `SELECT id::text, external_id, business_date::text, amount_paise::text, allocated_paise::text, status
     FROM invoices
     WHERE id = ANY($1::uuid[])
     ORDER BY id
     FOR UPDATE`,
    [sortedInvoiceIds],
  );

  const invoiceMap = new Map(invRes.rows.map((r) => [r.id, r]));
  let totalAlloc = 0n;
  for (const item of normalizedAllocations) {
    const inv = invoiceMap.get(item.invoiceId);
    if (!inv) throw new NotFoundError(`Invoice ${item.invoiceId} not found`);
    if (inv.status === "reversed") {
      throw new ConflictError(`Invoice ${inv.external_id} is reversed`);
    }
    if (payment.business_date < inv.business_date) {
      throw new ConflictError(`Payment predates invoice ${inv.external_id}`);
    }
    const invRemaining = BigInt(inv.amount_paise) - BigInt(inv.allocated_paise);
    if (item.amount > invRemaining) {
      throw new ConflictError(
        `Allocation ${item.amount}p exceeds remaining balance ${invRemaining}p on invoice ${inv.external_id}`,
      );
    }
    totalAlloc += item.amount;
  }

  const payRemaining = BigInt(payment.amount_paise) - BigInt(payment.allocated_paise) - BigInt(payment.returned_paise);
  if (totalAlloc > payRemaining) {
    throw new ConflictError(
      `Total allocation ${totalAlloc}p exceeds unallocated payment balance ${payRemaining}p`,
    );
  }

  const legs = buildAllocationLegs(totalAlloc).map((l) => ({
    account: l.account,
    amountPaise: l.amount.toString(),
  }));
  const journalId = await postJournal(client, {
    source: `alloc-manual/${payment.external_id}/${randomUUID()}`,
    bookedOn: payment.business_date,
    eventType: "allocation",
    legs,
  });

  const allocationIds: string[] = [];
  for (const item of normalizedAllocations) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO allocations (payment_id, invoice_id, amount_paise, journal_id)
       VALUES ($1::uuid, $2::uuid, $3::bigint, $4::bigint)
       RETURNING id::text`,
      [payment.id, item.invoiceId, item.amountPaise, journalId],
    );
    allocationIds.push(ins.rows[0]!.id);

    const inv = invoiceMap.get(item.invoiceId)!;
    const newInvAlloc = BigInt(inv.allocated_paise) + item.amount;
    const invStatus: InvoiceStatus = newInvAlloc === BigInt(inv.amount_paise) ? "paid" : "partially_paid";
    assertTransition("invoice", INVOICE_TRANSITIONS, inv.status as InvoiceStatus, invStatus);
    await client.query(
      `UPDATE invoices SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
      [inv.id, newInvAlloc.toString(), invStatus],
    );
  }

  const newPayAlloc = BigInt(payment.allocated_paise) + totalAlloc;
  const payStatus: PaymentStatus =
    newPayAlloc === BigInt(payment.amount_paise) ? "allocated" : "partially_allocated";
  assertTransition("payment", PAYMENT_TRANSITIONS, payment.status as PaymentStatus, payStatus);
  await client.query(
    `UPDATE payments SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
    [payment.id, newPayAlloc.toString(), payStatus],
  );

  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('payment.allocated', 'payment', $1, $2)`,
    [payment.id, JSON.stringify({ allocationIds, totalPaise: totalAlloc.toString() })],
  );

  await invalidateAllocationProposals(client, payment.external_id, invRes.rows.map((r) => r.external_id));
  return { allocationIds, journalId };
}

export async function postAdjustment(
  client: PoolClient,
  req: AdjustmentRequest,
): Promise<{ journalId: string }> {
  let legs;
  try {
    legs = buildAdjustmentLegs(
      req.account,
      req.counterAccount,
      BigInt(req.amountPaise),
    ).map((l) => ({
      account: l.account,
      amountPaise: l.amount.toString(),
    }));
  } catch (err) {
    throw new ValidationError(err instanceof Error ? err.message : "Invalid adjustment");
  }

  const journalId = await postJournal(client, {
    source: `adjustment/${randomUUID()}`,
    bookedOn: req.bookedOn,
    eventType: "adjustment",
    legs,
  });

  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('ledger.adjustment', 'journal', $1, $2)`,
    [journalId, JSON.stringify(req)],
  );

  return { journalId };
}

export async function listAllocations(client: PoolClient, limit = 100) {
  const res = await client.query<{
    id: string;
    payment_id: string;
    invoice_id: string;
    payment_ext: string;
    invoice_ext: string;
    amount_paise: string;
    status: "active" | "reversed";
    created_at: Date;
  }>(
    `SELECT a.id::text, a.payment_id::text, a.invoice_id::text,
            p.external_id AS payment_ext, i.external_id AS invoice_ext,
            a.amount_paise::text, a.status, a.created_at
     FROM allocations a
     JOIN payments p ON p.id = a.payment_id
     JOIN invoices i ON i.id = a.invoice_id
     ORDER BY a.created_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    paymentId: r.payment_id,
    invoiceId: r.invoice_id,
    paymentExternalId: r.payment_ext,
    invoiceExternalId: r.invoice_ext,
    amountPaise: r.amount_paise,
    status: r.status,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function unallocatePayment(
  client: PoolClient,
  allocationId: string,
  reason: string,
): Promise<{ journalId: string }> {
  assertUuid(allocationId, "allocationId");
  await lockReconciliation(client);
  const allocRes = await client.query<{
    id: string;
    payment_id: string;
    invoice_id: string;
    amount_paise: string;
    status: string;
  }>(
    `SELECT id::text, payment_id::text, invoice_id::text, amount_paise::text, status
     FROM allocations
     WHERE id = $1::uuid
     FOR UPDATE`,
    [allocationId],
  );
  const alloc = allocRes.rows[0];
  if (!alloc) throw new NotFoundError("Allocation not found");
  if (alloc.status === "reversed") {
    throw new ConflictError("Allocation is already reversed");
  }

  const payRes = await client.query<{
    id: string;
    external_id: string;
    business_date: string;
    amount_paise: string;
    allocated_paise: string;
  }>(
    `SELECT id::text, external_id, business_date::text, amount_paise::text, allocated_paise::text
     FROM payments WHERE id = $1::uuid FOR UPDATE`,
    [alloc.payment_id],
  );
  const invRes = await client.query<{
    id: string;
    external_id: string;
    amount_paise: string;
    allocated_paise: string;
  }>(
    `SELECT id::text, external_id, amount_paise::text, allocated_paise::text
     FROM invoices WHERE id = $1::uuid FOR UPDATE`,
    [alloc.invoice_id],
  );

  const pay = payRes.rows[0]!;
  const inv = invRes.rows[0]!;
  const amt = BigInt(alloc.amount_paise);

  const legs = buildUnallocationLegs(amt).map((l) => ({
    account: l.account,
    amountPaise: l.amount.toString(),
  }));
  const journalId = await postJournal(client, {
    source: `unalloc/${alloc.id}`,
    bookedOn: pay.business_date,
    eventType: "unallocation",
    legs,
  });

  const newPayAlloc = BigInt(pay.allocated_paise) - amt;
  const newInvAlloc = BigInt(inv.allocated_paise) - amt;
  await client.query(
    `UPDATE payments SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
    [pay.id, newPayAlloc.toString(), newPayAlloc === 0n ? "unallocated" : "partially_allocated"],
  );
  await client.query(
    `UPDATE invoices SET allocated_paise = $2::bigint, status = $3 WHERE id = $1::uuid`,
    [inv.id, newInvAlloc.toString(), newInvAlloc === 0n ? "open" : "partially_paid"],
  );
  await client.query(
    `UPDATE allocations SET status = 'reversed' WHERE id = $1::uuid`,
    [alloc.id],
  );
  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('payment.unallocated', 'allocation', $1, $2)`,
    [alloc.id, JSON.stringify({ reason, journalId, amountPaise: alloc.amount_paise })],
  );

  await invalidateAllocationProposals(client, pay.external_id, [inv.external_id]);
  return { journalId };
}

/**
 * Runs Edmonds-Karp Max-Flow over all open unallocated payments and unpaid invoices
 * sharing references, returning either a mathematically unique optimal allocation plan
 * or an explicit residual-cycle ambiguity diagnosis.
 */
export async function computeOptimalAllocationFlow(client: PoolClient) {
  const openPayments = (
    await client.query<{
      id: string;
      external_id: string;
      reference: string;
      business_date: string;
      amount_paise: string;
      allocated_paise: string;
    }>(
      `SELECT id::text, external_id, reference, business_date::text, (amount_paise-returned_paise)::text AS amount_paise, allocated_paise::text
       FROM payments
       WHERE status IN ('unallocated', 'partially_allocated') AND amount_paise > allocated_paise+returned_paise
       ORDER BY business_date ASC, id ASC
       LIMIT 201`,
    )
  ).rows;

  const openInvoices = (
    await client.query<{
      id: string;
      external_id: string;
      reference: string;
      business_date: string;
      amount_paise: string;
      allocated_paise: string;
    }>(
      `SELECT id::text, external_id, reference, business_date::text, amount_paise::text, allocated_paise::text
       FROM invoices
       WHERE status IN ('open', 'partially_paid')
       ORDER BY business_date ASC, id ASC
       LIMIT 201`,
    )
  ).rows;

  if (openPayments.length > 200 || openInvoices.length > 200) {
    throw new ConflictError("Allocation flow exceeds the 200-record limit on either side. Narrow the outstanding workload before running this analysis.");
  }

  const invByRef = new Map<string, typeof openInvoices>();
  for (const inv of openInvoices) {
    const list = invByRef.get(inv.reference) ?? [];
    list.push(inv);
    invByRef.set(inv.reference, list);
  }

  const flowRes = solveBipartiteAllocationFlow(
    openPayments.map((p) => ({
      id: p.id,
      unallocatedPaise: BigInt(p.amount_paise) - BigInt(p.allocated_paise),
      compatibleInvoiceIds: (invByRef.get(p.reference) ?? [])
        .filter(i => i.business_date <= p.business_date)
        .map(i => i.id),
    })),
    openInvoices.map((i) => ({
      id: i.id,
      remainingPaise: BigInt(i.amount_paise) - BigInt(i.allocated_paise),
    })),
  );

  if (flowRes.kind === "unique") {
    return {
      kind: "unique" as const,
      totalFlowPaise: flowRes.totalFlow.toString(),
      edges: flowRes.edges.map((e) => ({
        paymentId: e.paymentId,
        invoiceId: e.invoiceId,
        amountPaise: e.amountPaise.toString(),
      })),
    };
  }
  if (flowRes.kind === "ambiguous") {
    return {
      kind: "ambiguous" as const,
      totalFlowPaise: flowRes.totalFlow.toString(),
      reason: flowRes.reason,
    };
  }
  return { kind: "empty" as const };
}
