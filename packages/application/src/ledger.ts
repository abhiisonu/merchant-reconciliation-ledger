import type {
  AccountDto,
  CreateAccountRequest,
  CursorPage,
  CursorQuery,
  IntegrityCheckDto,
  IntegrityReportDto,
  JournalLineDto,
  PostJournalRequest,
  TrialBalanceRowDto,
} from "@rupeetrace/contracts";
import {
  isValidIsoDate,
  validateBalancedJournal,
} from "@rupeetrace/domain";
import type { PoolClient } from "pg";
import { ConflictError, ValidationError } from "./errors.js";

function encodeJournalCursor(journalId: string, account: string): string {
  return Buffer.from(JSON.stringify([journalId, account]), "utf8").toString("base64url");
}

function decodeJournalCursor(cursor: string): [string, string] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      /^[1-9]\d{0,18}$/.test(parsed[0]) &&
      BigInt(parsed[0]) <= 9_223_372_036_854_775_807n &&
      typeof parsed[1] === "string" &&
      parsed[1].length > 0 &&
      parsed[1].length <= 80
    ) {
      return [parsed[0], parsed[1]];
    }
  } catch {
    // fall through
  }
  throw new ValidationError("Invalid pagination cursor");
}

export async function ensureAccounts(client: PoolClient): Promise<void> {
  await client.query("SELECT ensure_default_accounts()");
}

export async function listAccounts(client: PoolClient): Promise<AccountDto[]> {
  const res = await client.query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountDto["accountType"];
    normal_balance: AccountDto["normalBalance"];
    is_system: boolean;
    balance_paise: string;
    created_at: Date;
  }>(
    `SELECT a.id, a.code, a.name, a.account_type, a.normal_balance, a.is_system,
            COALESCE(ab.net_balance_paise, 0)::text AS balance_paise, a.created_at
     FROM accounts a
     LEFT JOIN account_balances ab ON ab.tenant = a.tenant AND ab.account = a.name
     ORDER BY a.code`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    normalBalance: r.normal_balance,
    isSystem: r.is_system,
    balancePaise: r.balance_paise,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function createAccount(
  client: PoolClient,
  input: CreateAccountRequest,
): Promise<AccountDto> {
  if(["Gateway adjustment suspense","Disputed funds","FX receivables","Realized FX gain","Realized FX loss"].includes(input.name)||["RX_GATEWAY_SUSPENSE","RX_DISPUTED_FUNDS","RX_FX_RECEIVABLE","RX_FX_GAIN","RX_FX_LOSS"].includes(input.code))throw new ValidationError("Account reserved for gateway adjustment review");
  await ensureAccounts(client);
  try {
    const res = await client.query<{
      id: string;
      code: string;
      name: string;
      account_type: AccountDto["accountType"];
      normal_balance: AccountDto["normalBalance"];
      is_system: boolean;
      created_at: Date;
    }>(
      `INSERT INTO accounts (code, name, account_type, normal_balance, is_system)
       VALUES ($1, $2, $3, $4, false)
       RETURNING id, code, name, account_type, normal_balance, is_system, created_at`,
      [input.code, input.name, input.accountType, input.normalBalance],
    );
    const row = res.rows[0]!;
    await client.query(
      `INSERT INTO audit_events (action, entity_type, entity_id, detail)
       VALUES ('account.created', 'account', $1, $2)`,
      [row.id, JSON.stringify({ code: row.code, name: row.name })],
    );
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      accountType: row.account_type,
      normalBalance: row.normal_balance,
      isSystem: row.is_system,
      balancePaise: "0",
      createdAt: row.created_at.toISOString(),
    };
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new ConflictError("Account code or name already exists");
    }
    throw err;
  }
}

export async function postJournal(
  client: PoolClient,
  input: PostJournalRequest,
): Promise<string> {
  if (!isValidIsoDate(input.bookedOn)) throw new ValidationError("Invalid journal booking date");
  if(input.legs.some(leg=>leg.account==="Gateway adjustment suspense")&&!["gateway_adjustment","gateway_adjustment_review"].includes(input.eventType))throw new ValidationError("Gateway adjustment suspense requires the dedicated review workflow");
  try {
    validateBalancedJournal(
      input.legs.map((l) => ({
        account: l.account,
        amount: BigInt(l.amountPaise),
      })),
    );
  } catch (err) {
    throw new ValidationError(err instanceof Error ? err.message : "Invalid journal");
  }
  const payload = input.legs.map((l) => ({
    account: l.account,
    amount: l.amountPaise,
  }));
  try {
    const res = await client.query<{ journal_id: string }>(
      `SELECT post_journal($1, $2::date, $3, $4::jsonb)::text AS journal_id`,
      [input.source, input.bookedOn, input.eventType, JSON.stringify(payload)],
    );
    const journalId = res.rows[0]!.journal_id;
    await client.query(
      `INSERT INTO audit_events (action, entity_type, entity_id, detail)
       VALUES ('journal.posted', 'journal', $1, $2)`,
      [
        journalId,
        JSON.stringify({
          source: input.source,
          eventType: input.eventType,
          bookedOn: input.bookedOn,
          legs: payload,
        }),
      ],
    );

    return journalId;
  } catch (err) {
    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr.code === "23505" && pgErr.constraint === "journals_tenant_source_key") {
      throw new ConflictError(`Journal source "${input.source}" already exists`);
    }
    if (err instanceof Error && /Accounting period .* is closed/i.test(err.message)) {
      throw new ConflictError(err.message);
    }
    if (err instanceof Error && /Unknown account|Journal must balance/i.test(err.message)) {
      throw new ValidationError(err.message);
    }
    throw err;
  }
}

export async function listAccountingPeriods(client: PoolClient) {
  const res = await client.query<{
    period: string;
    status: "open" | "closed";
    closed_by: string | null;
    closed_at: Date | null;
  }>(
    `SELECT period, status, closed_by, closed_at
     FROM accounting_periods
     ORDER BY period DESC`,
  );
  return res.rows.map((r) => ({
    period: r.period,
    status: r.status,
    closedBy: r.closed_by,
    closedAt: r.closed_at ? r.closed_at.toISOString() : null,
  }));
}

export async function setAccountingPeriodStatus(
  client: PoolClient,
  period: string,
  status: "open" | "closed",
) {
  await client.query(
    `INSERT INTO accounting_periods (period, status, closed_by, closed_at)
     VALUES ($1, $2, CASE WHEN $2 = 'closed' THEN current_setting('app.actor') ELSE NULL END,
             CASE WHEN $2 = 'closed' THEN now() ELSE NULL END)
     ON CONFLICT (tenant, period) DO UPDATE
     SET status = EXCLUDED.status,
         closed_by = EXCLUDED.closed_by,
         closed_at = EXCLUDED.closed_at`,
    [period, status],
  );
  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ($1, 'accounting_period', $2, $3)`,
    [`period.${status}`, period, JSON.stringify({ period, status })],
  );
  return { period, status };
}

export async function getJournalDetail(client: PoolClient, journalId: string) {
  const header = await client.query<{
    id: string;
    source: string;
    event_type: string;
    booked_on: string;
    created_at: Date;
  }>(
    `SELECT id::text, source, event_type, booked_on::text, created_at
     FROM journals WHERE id = $1::bigint`,
    [journalId],
  );
  if (header.rowCount === 0) return null;
  const legs = await client.query<{ account: string; amount: string }>(
    `SELECT account, amount::text FROM postings WHERE journal_id = $1::bigint ORDER BY account`,
    [journalId],
  );
  const h = header.rows[0]!;
  return {
    id: h.id,
    source: h.source,
    eventType: h.event_type,
    bookedOn: h.booked_on,
    createdAt: h.created_at.toISOString(),
    legs: legs.rows.map((l) => ({ account: l.account, amountPaise: l.amount })),
  };
}

export async function getTrialBalance(
  client: PoolClient,
): Promise<TrialBalanceRowDto[]> {
  const res = await client.query<{
    account: string;
    code: string;
    account_type: TrialBalanceRowDto["accountType"];
    net_balance: string;
  }>(
    `SELECT a.name AS account, a.code, a.account_type,
            COALESCE(ab.net_balance_paise, 0)::text AS net_balance
     FROM accounts a
     LEFT JOIN account_balances ab ON ab.tenant = a.tenant AND ab.account = a.name
     ORDER BY a.code`,
  );
  return res.rows.map((r) => {
    const net = BigInt(r.net_balance);
    return {
      account: r.account,
      code: r.code,
      accountType: r.account_type,
      debitPaise: net > 0n ? net.toString() : "0",
      creditPaise: net < 0n ? (-net).toString() : "0",
      netBalancePaise: r.net_balance,
    };
  });
}

export async function listJournalsCursor(
  client: PoolClient,
  query: CursorQuery,
): Promise<CursorPage<JournalLineDto>> {
  const limit = query.limit;
  let cursorJournalId: string | null = null;
  let cursorAccount: string | null = null;
  if (query.cursor) {
    [cursorJournalId, cursorAccount] = decodeJournalCursor(query.cursor);
  }

  const params: unknown[] = [limit + 1];
  const conditions: string[] = [];
  if (query.search && query.search.trim().length > 0) {
    params.push(`%${query.search.trim()}%`);
    conditions.push(
      `(j.source ILIKE $${params.length} OR p.account ILIKE $${params.length})`,
    );
  }
  if (cursorJournalId && cursorAccount) {
    params.push(cursorJournalId, cursorAccount);
    conditions.push(
      `(j.id, p.account) < ($${params.length - 1}::bigint, $${params.length})`,
    );
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await client.query<{
    journal_id: string;
    source: string;
    event_type: string;
    booked_on: string;
    created_at: Date;
    account: string;
    amount: string;
  }>(
    `SELECT j.id::text AS journal_id, j.source, j.event_type,
            j.booked_on::text, j.created_at, p.account, p.amount::text
     FROM journals j
     JOIN postings p ON p.journal_id = j.id
     ${where}
     ORDER BY j.id DESC, p.account DESC
     LIMIT $1`,
    params,
  );

  const hasMore = res.rows.length > limit;
  const slice = hasMore ? res.rows.slice(0, limit) : res.rows;
  const last = slice[slice.length - 1];

  return {
    items: slice.map((r) => ({
      journalId: r.journal_id,
      source: r.source,
      eventType: r.event_type,
      bookedOn: r.booked_on,
      createdAt: r.created_at.toISOString(),
      account: r.account,
      amountPaise: r.amount,
    })),
    nextCursor: hasMore && last ? encodeJournalCursor(last.journal_id, last.account) : null,
    hasMore,
  };
}

async function verifySubledger(client: PoolClient): Promise<IntegrityCheckDto[]> {
  // Compare each document independently. Equal and opposite errors can leave
  // tenant-wide totals unchanged. Only active allocations consume a balance.
  const { rows: [counts] } = await client.query<{
    invoices: string;
    payments: string;
    bookings: string;
    allocations: string;
    settlements: string;
  }>(
    `WITH invoice_totals AS (
       SELECT invoice_id, sum(amount_paise) AS amount
       FROM allocations WHERE status = 'active' GROUP BY invoice_id
     ), payment_totals AS (
       SELECT payment_id, sum(amount_paise) AS amount
       FROM allocations WHERE status = 'active' GROUP BY payment_id
     ), posted AS (
       SELECT j.id, j.source, j.booked_on, j.event_type,
              jsonb_object_agg(p.account, p.amount) AS legs,
              jsonb_object_agg(p.account, -p.amount) FILTER (WHERE j.event_type = 'reversal') AS inverse
       FROM journals j JOIN postings p ON p.journal_id = j.id
       GROUP BY j.id
     ), bookings AS (
       SELECT journal_id, business_date, 'invoice' AS kind, external_id, status,
              jsonb_build_object('Receivables', amount_paise, 'Revenue', -amount_paise) AS legs
       FROM invoices
       UNION ALL
       SELECT journal_id, business_date, 'payment', external_id, status,
              jsonb_build_object('Gateway clearing', amount_paise, 'Unapplied receipts', -amount_paise)
       FROM payments
     ), allocation_journals AS (
       -- The original journal includes every split, even after a reversal.
       SELECT a.journal_id, sum(a.amount_paise) AS amount,
              count(DISTINCT a.payment_id) AS payment_count,
              bool_and(i.id IS NOT NULL AND p.id IS NOT NULL) AS linked
       FROM allocations a
       LEFT JOIN invoices i ON i.id = a.invoice_id
       LEFT JOIN payments p ON p.id = a.payment_id
       GROUP BY a.journal_id
     ), settlement_journals AS (
       -- A batch has several payouts but only one bank credit. A single
       -- payout may have an approved fee adjustment to match the bank.
       SELECT s.journal_id, sum(s.net_paise) AS net, sum(s.gross_paise) AS gross,
              sum(s.fee_paise) AS fee, count(*) AS payouts,
              count(DISTINCT s.bank_external_id) AS banks, max(b.amount) AS credit,
              bool_or(s.status = 'reversed') AS reversed, count(DISTINCT s.status) AS statuses,
              max('settle/' || e.id) AS single_source, max('settle-batch/' || b.id) AS batch_source,
              bool_and(b.reference = s.payout_external_id) AS direct_reference,
              max(s.bank_external_id) AS bank_id,
              bool_and(s.fee_paise = e.fee) AS original_fees,
              bool_and(p.id IS NOT NULL AND e.id IS NOT NULL AND b.id IS NOT NULL
                       AND s.gross_paise = p.amount_paise AND s.gross_paise = e.amount
                       AND e.reference = p.external_id AND p.business_date <= e.business_date
                       AND e.business_date <= b.business_date AND s.business_date = b.business_date
                       AND (s.status = 'reversed' OR p.status <> 'reversed')) AS linked,
              max(s.business_date) AS booked_on
       FROM settlements s
       LEFT JOIN payments p ON p.external_id = s.payment_external_id
       LEFT JOIN evidence e ON e.kind = 'payout' AND e.external_id = s.payout_external_id
       LEFT JOIN evidence b ON b.kind = 'bank' AND b.external_id = s.bank_external_id
       GROUP BY s.journal_id
     )
     SELECT
       (SELECT count(*) FROM invoices i LEFT JOIN invoice_totals t ON t.invoice_id = i.id
        WHERE i.allocated_paise <> coalesce(t.amount, 0)
           OR CASE WHEN i.status = 'reversed' THEN i.allocated_paise <> 0
                   WHEN i.allocated_paise = 0 THEN i.status <> 'open'
                   WHEN i.allocated_paise = i.amount_paise THEN i.status <> 'paid'
                   ELSE i.status <> 'partially_paid' END) AS invoices,
       (SELECT count(*) FROM payments p LEFT JOIN payment_totals t ON t.payment_id = p.id
        WHERE p.allocated_paise <> coalesce(t.amount, 0)
           OR CASE WHEN p.status = 'reversed' THEN p.allocated_paise <> 0
                   WHEN p.allocated_paise = 0 THEN p.status <> 'unallocated'
                   WHEN p.allocated_paise = p.amount_paise THEN p.status <> 'allocated'
                   ELSE p.status <> 'partially_allocated' END) AS payments,
       (SELECT count(*) FROM bookings b LEFT JOIN posted j ON j.id = b.journal_id
        LEFT JOIN evidence e ON j.source = 'book/' || e.id
        LEFT JOIN posted r ON r.source = 'reverse/' || j.source
        WHERE j.id IS NULL OR j.legs <> b.legs OR j.booked_on <> b.business_date
           OR (b.status = 'reversed') <> (r.id IS NOT NULL)
           OR (r.id IS NOT NULL AND r.inverse IS DISTINCT FROM j.legs)
           OR (j.event_type = 'book' AND (e.id IS NULL OR e.kind <> b.kind
               OR e.external_id <> b.external_id OR e.business_date <> b.business_date)))
       + (SELECT count(*) FROM posted j WHERE j.event_type = 'book' AND j.source LIKE 'book/%'
          AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.journal_id = j.id)) AS bookings,
       (SELECT count(*) FROM allocation_journals a LEFT JOIN posted j ON j.id = a.journal_id
        WHERE j.id IS NULL OR NOT a.linked OR a.payment_count <> 1
           OR j.legs <> jsonb_build_object('Unapplied receipts', a.amount, 'Receivables', -a.amount))
       + (SELECT count(*) FROM allocations a LEFT JOIN posted j ON j.source = 'unalloc/' || a.id
          WHERE (a.status = 'reversed') <> (j.id IS NOT NULL)
             OR j.legs <> jsonb_build_object('Receivables', a.amount_paise, 'Unapplied receipts', -a.amount_paise))
       + (SELECT count(*) FROM posted j WHERE j.event_type IN ('allocate', 'allocate-flow', 'allocation')
          AND split_part(j.source, '/', 1) IN ('allocate', 'allocate-flow', 'alloc-manual')
          AND NOT EXISTS (SELECT 1 FROM allocation_journals a WHERE a.journal_id = j.id)) AS allocations,
       (SELECT count(*) FROM settlement_journals s LEFT JOIN posted j ON j.id = s.journal_id
        LEFT JOIN posted r ON r.source = 'reverse/' || j.source
        LEFT JOIN match_proposals m ON m.key = j.source AND m.status = 'approved'
        LEFT JOIN gateway_offset_batches o ON o.journal_id=s.journal_id
        WHERE j.id IS NULL OR NOT s.linked OR s.banks <> 1 OR s.credit <> s.net-coalesce(o.debit,0)+coalesce(o.recovery_credit,0)+coalesce(o.adjustment_net,0)
           OR s.statuses <> 1 OR s.reversed <> (r.id IS NOT NULL)
           OR (r.id IS NOT NULL AND r.inverse IS DISTINCT FROM j.legs)
           OR (o.id IS NULL AND (m.id IS NULL OR NOT (m.evidence ? ('bank/' || s.bank_id))
           OR (s.payouts = 1 AND j.source <> s.single_source)
           OR (s.payouts = 1 AND NOT s.direct_reference
               AND (m.rule_id <> 'MANUAL-NET' OR NOT s.original_fees))
           OR (s.payouts > 1 AND j.source <> s.batch_source)))
           OR (o.id IS NOT NULL AND (j.source<>'offset-settlement/'||o.utr OR o.bank_external_id<>s.bank_id OR o.booked_on<>s.booked_on OR NOT s.original_fees OR s.reversed
             OR o.debit<>((SELECT coalesce(sum(amount_paise+fee_paise),0) FROM payment_returns WHERE offset_batch_id=o.id)+(SELECT coalesce(sum(principal+fee),0) FROM dispute_holds WHERE batch_id=o.id))))
           OR s.booked_on <> j.booked_on OR (s.payouts > 1 AND NOT s.original_fees)
           OR j.legs <> jsonb_strip_nulls(jsonb_build_object(
                'Bank', s.net-coalesce(o.debit,0)+coalesce(o.recovery_credit,0)+coalesce(o.adjustment_net,0), 'Gateway clearing', -s.gross+coalesce(o.debit,0)-coalesce(o.recovery_credit,0)-coalesce(o.adjustment_net,0), 'Processing fees', nullif(s.fee, 0))))
       + (SELECT count(*) FROM posted j WHERE j.event_type IN ('settle', 'settle-batch')
          AND split_part(j.source, '/', 1) IN ('settle', 'settle-batch')
          AND NOT EXISTS (SELECT 1 FROM settlement_journals s WHERE s.journal_id = j.id))
       AS settlements`,
  );
  const { invoices, payments, bookings, allocations, settlements } = counts!;
  return [
    {
      name: "allocation_projection_drift",
      passed: invoices === "0" && payments === "0",
      detail: `${invoices} invoice(s) and ${payments} payment(s) with incorrect allocated totals or status`,
    },
    {
      name: "booking_journals",
      passed: bookings === "0",
      detail: `${bookings} discrepancies between booked documents and journal entries`,
    },
    {
      name: "allocation_journals",
      passed: allocations === "0",
      detail: `${allocations} discrepancies in allocation or reversal journals`,
    },
    {
      name: "settlement_integrity",
      passed: settlements === "0",
      detail: `${settlements} discrepancies between settlements, payments, bank evidence and journals`,
    },
  ];
}

export async function verifyIntegrity(
  client: PoolClient,
): Promise<IntegrityReportDto> {
  const checks: IntegrityCheckDto[] = [];
  const returns = await client.query<{mismatches: string}>(`
    WITH changes AS (
      SELECT payment_id, CASE WHEN kind='reversal' THEN -amount_paise ELSE amount_paise END AS amount FROM payment_returns
      UNION ALL
      SELECT r.payment_id,-g.principal FROM gateway_recovery_items g JOIN payment_returns r ON r.id=g.return_id
      UNION ALL SELECT h.payment_id,CASE WHEN e.kind='loss' THEN e.principal ELSE -e.principal END FROM dispute_hold_events e JOIN dispute_holds h ON h.dispute_id=e.dispute_id WHERE e.kind IN ('loss','recovery')
    ), totals AS (
      SELECT payment_id,sum(amount) AS returned FROM changes GROUP BY payment_id
    )
    SELECT count(*)::text AS mismatches FROM payments p LEFT JOIN totals t ON t.payment_id=p.id
    WHERE p.returned_paise<>coalesce(t.returned,0) OR p.allocated_paise+p.returned_paise+p.held_paise>p.amount_paise`);
  checks.push({name:"payment_return_totals",passed:returns.rows[0]!.mismatches==="0",
    detail:`${returns.rows[0]!.mismatches} payments disagree with their refund and chargeback histories`});

  const offsetChecks=await client.query<{mismatches:string}>(`
    WITH settlements_total AS (
      SELECT journal_id,sum(gross_paise) gross,sum(fee_paise) fee FROM settlements GROUP BY journal_id
    ), deductions AS (
      SELECT batch_id,sum(amount) debit FROM (SELECT offset_batch_id AS batch_id,amount_paise::numeric+fee_paise AS amount FROM payment_returns WHERE offset_batch_id IS NOT NULL UNION ALL SELECT batch_id,principal::numeric+fee FROM dispute_holds) x GROUP BY batch_id
    ), recoveries AS (
      SELECT batch_id,sum(amount) credit FROM (SELECT batch_id,principal::numeric+fee AS amount FROM gateway_recovery_items UNION ALL SELECT batch_id,principal::numeric+fee FROM dispute_hold_events WHERE batch_id IS NOT NULL) x GROUP BY batch_id
    ), adjustments AS (
      SELECT batch_id,sum(amount) net,count(*) count FROM gateway_adjustment_items GROUP BY batch_id
    ), journal_legs AS (
      SELECT journal_id,jsonb_object_agg(account,amount) legs FROM postings GROUP BY journal_id
    )
    SELECT (
      SELECT count(*) FROM gateway_offset_batches b
      LEFT JOIN settlements_total s ON s.journal_id=b.journal_id
      LEFT JOIN deductions d ON d.batch_id=b.id LEFT JOIN recoveries g ON g.batch_id=b.id LEFT JOIN adjustments a ON a.batch_id=b.id
      LEFT JOIN journals j ON j.id=b.journal_id LEFT JOIN journal_legs l ON l.journal_id=b.journal_id
      LEFT JOIN evidence e ON e.kind='bank' AND e.external_id=b.bank_external_id
      WHERE b.debit<>coalesce(d.debit,0) OR b.recovery_credit<>coalesce(g.credit,0) OR b.adjustment_net<>coalesce(a.net,0) OR b.adjustment_count<>coalesce(a.count,0)
      OR j.id IS NULL OR j.event_type<>'offset-settlement' OR j.source<>'offset-settlement/'||b.utr OR j.booked_on<>b.booked_on
      OR e.id IS NULL OR e.reference<>b.utr OR e.business_date<>b.booked_on
      OR EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind='bank' AND r.external_id=b.bank_external_id)
      OR e.amount<>coalesce(s.gross,0)-coalesce(s.fee,0)-b.debit+b.recovery_credit+b.adjustment_net
      OR l.legs IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object('Bank',e.amount,'Gateway clearing',-coalesce(s.gross,0)+b.debit-b.recovery_credit-b.adjustment_net,'Processing fees',nullif(coalesce(s.fee,0),0)))
    ) + (
      SELECT count(*) FROM gateway_recovery_items g JOIN payment_returns r ON r.id=g.return_id
      LEFT JOIN journals j ON j.id=g.journal_id LEFT JOIN journal_legs l ON l.journal_id=g.journal_id
      WHERE r.kind<>'chargeback' OR r.booked_on>g.booked_on OR j.id IS NULL OR j.booked_on<>g.booked_on OR j.event_type<>'gateway_recovery'
      OR l.legs IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object('Gateway clearing',g.principal::numeric+g.fee,'Unapplied receipts',nullif(-g.principal,0),'Processing fees',nullif(-g.fee,0)))
    ) + (
      SELECT count(*) FROM (SELECT return_id,sum(principal) principal,sum(fee) fee FROM gateway_recovery_items GROUP BY return_id) g JOIN payment_returns r ON r.id=g.return_id
      WHERE g.principal>r.amount_paise OR g.fee>r.fee_paise OR EXISTS(SELECT FROM payment_returns v WHERE v.reverses=r.id)
    ) + (
      SELECT count(*) FROM gateway_adjustment_items a LEFT JOIN journals j ON j.id=a.journal_id LEFT JOIN journal_legs l ON l.journal_id=a.journal_id
      JOIN gateway_offset_batches b ON b.id=a.batch_id
      WHERE j.id IS NULL OR j.event_type<>'gateway_adjustment' OR j.booked_on<>a.booked_on OR a.booked_on<>b.booked_on
      OR l.legs IS DISTINCT FROM jsonb_build_object('Gateway clearing',a.amount,'Gateway adjustment suspense',-a.amount)
    ) + (
      SELECT count(*) FROM gateway_adjustment_reviews r JOIN gateway_adjustment_items a ON a.provider_id=r.provider_id
      LEFT JOIN journals j ON j.id=r.journal_id LEFT JOIN journal_legs l ON l.journal_id=r.journal_id
      WHERE j.id IS NULL OR j.event_type<>'gateway_adjustment_review' OR j.booked_on<>r.booked_on OR r.booked_on<a.booked_on
      OR l.legs IS DISTINCT FROM jsonb_build_object('Gateway adjustment suspense',a.amount,r.account,-a.amount)
    ) + (
      SELECT count(*) FROM postings p WHERE p.account='Gateway adjustment suspense' AND NOT EXISTS(SELECT FROM gateway_adjustment_items a WHERE a.journal_id=p.journal_id)
      AND NOT EXISTS(SELECT FROM gateway_adjustment_reviews r WHERE r.journal_id=p.journal_id)
    ) AS mismatches`);
  checks.push({name:"gateway_offset_integrity",passed:offsetChecks.rows[0]!.mismatches==="0",detail:`${offsetChecks.rows[0]!.mismatches} inconsistent gateway offset or recovery records`});
  const holds=await client.query<{mismatches:string}>(`WITH journal_legs AS (SELECT journal_id,jsonb_object_agg(account,amount) legs FROM postings GROUP BY journal_id), totals AS (
    SELECT h.payment_id,h.principal-coalesce((SELECT sum(principal) FROM dispute_hold_events WHERE dispute_id=h.dispute_id AND kind IN ('release','loss')),0) held FROM dispute_holds h
  ), sums AS (SELECT payment_id,sum(held) held FROM totals GROUP BY payment_id)
  SELECT ((
    SELECT count(*) FROM payments p LEFT JOIN sums s ON s.payment_id=p.id WHERE p.held_paise<>coalesce(s.held,0) OR p.held_paise+p.returned_paise+p.allocated_paise>p.amount_paise
  )+(SELECT count(*) FROM dispute_holds h LEFT JOIN journal_legs j ON j.journal_id=h.journal_id
    WHERE j.legs IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object('Disputed funds',h.principal,'Gateway clearing',-h.principal::numeric-h.fee,'Processing fees',nullif(h.fee,0))))
  +(SELECT count(*) FROM dispute_hold_events e LEFT JOIN journal_legs j ON j.journal_id=e.journal_id
    WHERE j.legs IS DISTINCT FROM CASE e.kind WHEN 'loss' THEN jsonb_build_object('Unapplied receipts',e.principal,'Disputed funds',-e.principal)
    WHEN 'release' THEN jsonb_strip_nulls(jsonb_build_object('Gateway clearing',e.principal::numeric+e.fee,'Disputed funds',nullif(-e.principal,0),'Processing fees',nullif(-e.fee,0)))
    ELSE jsonb_strip_nulls(jsonb_build_object('Gateway clearing',e.principal::numeric+e.fee,'Unapplied receipts',nullif(-e.principal,0),'Processing fees',nullif(-e.fee,0))) END))::text AS mismatches`);
  checks.push({name:"dispute_hold_totals",passed:holds.rows[0]!.mismatches==="0",detail:`${holds.rows[0]!.mismatches} payments with inconsistent dispute reserves`});
  const fx=await client.query<{mismatches:string}>(`WITH journal_legs AS (SELECT journal_id,jsonb_object_agg(account,amount) legs FROM postings GROUP BY journal_id) SELECT (
    SELECT count(*) FROM fx_invoices i LEFT JOIN (SELECT invoice_id,sum(foreign_minor) minor,sum(carrying_paise) carrying FROM fx_settlements GROUP BY invoice_id) s ON s.invoice_id=i.id
    WHERE coalesce(s.minor,0)>i.foreign_minor OR coalesce(s.carrying,0)<>floor(coalesce(s.minor,0)*i.functional_paise::numeric/i.foreign_minor)
  )+(SELECT count(*) FROM fx_settlements f LEFT JOIN evidence e ON e.kind='bank' AND e.external_id=f.bank_id WHERE e.id IS NULL OR e.amount<>f.bank_paise OR e.business_date<>f.booked_on
    OR EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind='bank' AND r.external_id=f.bank_id)
    OR EXISTS(SELECT FROM settlements s WHERE s.bank_external_id=f.bank_id)
    OR EXISTS(SELECT FROM gateway_offset_batches b WHERE b.bank_external_id=f.bank_id))
  +(SELECT count(*) FROM fx_invoices i LEFT JOIN journal_legs j ON j.journal_id=i.journal_id WHERE j.legs IS DISTINCT FROM jsonb_build_object('FX receivables',i.functional_paise,'Revenue',-i.functional_paise))
  +(SELECT count(*) FROM fx_settlements f LEFT JOIN journal_legs j ON j.journal_id=f.journal_id WHERE j.legs IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object('Bank',f.bank_paise,'Processing fees',nullif(f.fee_paise,0),'FX receivables',nullif(-f.carrying_paise,0),'Realized FX gain',CASE WHEN f.bank_paise::numeric+f.fee_paise>f.carrying_paise THEN f.carrying_paise::numeric-f.bank_paise-f.fee_paise END,'Realized FX loss',CASE WHEN f.bank_paise::numeric+f.fee_paise<f.carrying_paise THEN f.carrying_paise::numeric-f.bank_paise-f.fee_paise END))) AS mismatches`);
  checks.push({name:"fx_ledger_integrity",passed:fx.rows[0]!.mismatches==="0",detail:`${fx.rows[0]!.mismatches} foreign invoice or settlement discrepancies`});
  const unbalanced = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM (
       SELECT journal_id FROM postings GROUP BY journal_id HAVING sum(amount) <> 0 OR count(*) < 2
     ) t`,
  );
  const unbalCount = Number(unbalanced.rows[0]?.count ?? "0");
  checks.push({
    name: "balanced_journals",
    passed: unbalCount === 0,
    detail:
      unbalCount === 0
        ? "All journals have >= 2 legs and sum to exactly 0 paise"
        : `${unbalCount} unbalanced journal(s) detected`,
  });

  const tbSum = await client.query<{ total: string }>(
    `SELECT COALESCE(sum(amount), 0)::text AS total FROM postings`,
  );
  const totalNet = tbSum.rows[0]?.total ?? "0";
  checks.push({
    name: "trial_balance_zero",
    passed: totalNet === "0",
    detail: `Net trial balance across all accounts is ${totalNet} paise`,
  });

  const emptyJournals = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM journals j
     LEFT JOIN postings p ON p.journal_id = j.id
     WHERE p.journal_id IS NULL`,
  );
  const emptyCount = Number(emptyJournals.rows[0]?.count ?? "0");
  checks.push({
    name: "no_empty_journals",
    passed: emptyCount === 0,
    detail:
      emptyCount === 0
        ? "Zero header-only journals"
        : `${emptyCount} journal(s) have no postings`,
  });

  const overAlloc = await client.query<{ count: string }>(
    `SELECT (
       (SELECT count(*) FROM invoices WHERE allocated_paise > amount_paise OR allocated_paise < 0) +
       (SELECT count(*) FROM payments WHERE allocated_paise > amount_paise OR allocated_paise < 0)
     )::text AS count`,
  );
  const overAllocCount = Number(overAlloc.rows[0]?.count ?? "0");
  checks.push({
    name: "allocation_bounds",
    passed: overAllocCount === 0,
    detail:
      overAllocCount === 0
        ? "All invoice and payment allocations are within [0, amount]"
        : `${overAllocCount} over-allocated record(s) found`,
  });

  checks.push(...await verifySubledger(client));

  let chainValid = true;
  let expectedPrev: string | null = null;
  let afterChainIndex = 0;
  let verifiedCount = 0;
  while (true) {
    const auditChain = await client.query<{
      chain_index: string;
      prev_hash: string;
      entry_hash: string;
      computed_hash: string;
    }>(
      `SELECT chain_index::text, prev_hash, entry_hash,
              encode(
                sha256(
                  (prev_hash || '|' || tenant || '|' || actor || '|' || action || '|' || entity_type || '|' || entity_id || '|' || detail::text)::bytea
                ),
                'hex'
              ) AS computed_hash
       FROM audit_events
       WHERE entry_hash <> '' AND chain_index::bigint > $1::bigint
       ORDER BY chain_index::bigint ASC
       LIMIT 2000`,
      [afterChainIndex],
    );
    if (auditChain.rows.length === 0) break;
    for (const row of auditChain.rows) {
      if ((expectedPrev !== null && row.prev_hash !== expectedPrev) || row.entry_hash !== row.computed_hash) {
        chainValid = false;
        break;
      }
      expectedPrev = row.entry_hash;
      afterChainIndex = Number(row.chain_index);
      verifiedCount++;
    }
    if (!chainValid || auditChain.rows.length < 2000) break;
  }
  checks.push({
    name: "audit_hash_chain",
    passed: chainValid,
    detail: chainValid
      ? `Verified SHA-256 hash chain across ${verifiedCount} audit event(s)`
      : "Hash chain mismatch detected in audit_events",
  });

  const driftRes = await client.query<{ drift_count: string }>(
    `WITH raw_agg AS (
       SELECT account,
              COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS dr,
              COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) AS cr,
              COALESCE(SUM(amount), 0) AS net, count(*) AS tx_count
       FROM postings
       GROUP BY account
     )
     SELECT count(*)::text AS drift_count
     FROM raw_agg r
     FULL OUTER JOIN account_balances ab ON ab.account = r.account
     WHERE r.account IS NULL OR ab.account IS NULL
        OR r.tx_count <> ab.tx_count
        OR r.dr <> ab.debit_total_paise
        OR r.cr <> ab.credit_total_paise
        OR r.net <> ab.net_balance_paise`,
  );
  const driftCount = Number(driftRes.rows[0]?.drift_count ?? "0");
  checks.push({
    name: "balance_projection_drift",
    passed: driftCount === 0,
    detail:
      driftCount === 0
        ? "account_balances projection matches raw postings sum with 0 paise drift"
        : `${driftCount} account(s) show projection drift`,
  });

  return {
    healthy: checks.every((c) => c.passed),
    checkedAt: new Date().toISOString(),
    checks,
  };
}
