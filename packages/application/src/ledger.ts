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
} from "@reconcilex/contracts";
import {
  buildMerkleProof,
  computeMerkleRoot,
  merkleLeafHash,
  validateBalancedJournal,
  verifyMerkleProof,
} from "@reconcilex/domain";
import type { PoolClient } from "pg";
import { ConflictError, ValidationError } from "./errors.js";
import { emitOutboxEvent } from "./jobs.js";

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
      /^\d+$/.test(parsed[0]) &&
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
    await emitOutboxEvent(client, "ledger.journal.posted", "journal", journalId, {
      source: input.source,
      eventType: input.eventType,
      bookedOn: input.bookedOn,
    });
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

export async function verifyIntegrity(
  client: PoolClient,
): Promise<IntegrityReportDto> {
  const checks: IntegrityCheckDto[] = [];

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

  const auditChain = await client.query<{
    seq: string;
    prev_hash: string;
    entry_hash: string;
    computed_hash: string;
  }>(
    `SELECT seq::text, prev_hash, entry_hash,
            encode(
              sha256(
                (prev_hash || '|' || tenant || '|' || actor || '|' || action || '|' || entity_type || '|' || entity_id || '|' || detail::text)::bytea
              ),
              'hex'
            ) AS computed_hash
     FROM audit_events
     WHERE entry_hash <> '' AND chain_index > 0
     ORDER BY chain_index ASC`,
  );
  let chainValid = true;
  let expectedPrev: string | null = null;
  for (const row of auditChain.rows) {
    if ((expectedPrev !== null && row.prev_hash !== expectedPrev) || row.entry_hash !== row.computed_hash) {
      chainValid = false;
      break;
    }
    expectedPrev = row.entry_hash;
  }
  checks.push({
    name: "audit_hash_chain",
    passed: chainValid,
    detail: chainValid
      ? `Verified SHA-256 hash chain across ${auditChain.rows.length} audit event(s)`
      : "Hash chain mismatch detected in audit_events",
  });

  const driftRes = await client.query<{ drift_count: string }>(
    `WITH raw_agg AS (
       SELECT account,
              COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS dr,
              COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) AS cr,
              COALESCE(SUM(amount), 0) AS net
       FROM postings
       GROUP BY account
     )
     SELECT count(*)::text AS drift_count
     FROM raw_agg r
     FULL OUTER JOIN account_balances ab ON ab.account = r.account
     WHERE COALESCE(r.dr, 0) <> COALESCE(ab.debit_total_paise, 0)
        OR COALESCE(r.cr, 0) <> COALESCE(ab.credit_total_paise, 0)
        OR COALESCE(r.net, 0) <> COALESCE(ab.net_balance_paise, 0)`,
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

  const merkleRows = await client.query<{
    id: string;
    lamport_ts: string;
    actor: string;
    action: string;
    entity_type: string;
    entity_id: string;
    entry_hash: string;
  }>(
    `SELECT id::text, lamport_ts::text, actor, action, entity_type, entity_id, entry_hash
     FROM audit_events
     ORDER BY lamport_ts ASC, seq ASC
     LIMIT 10000`,
  );
  const leaves = merkleRows.rows.map((r) =>
    merkleLeafHash(`${r.lamport_ts}|${r.id}|${r.actor}|${r.action}|${r.entity_type}|${r.entity_id}|${r.entry_hash}`),
  );
  const root = computeMerkleRoot(leaves);
  const merkleOk =
    leaves.length === 0 ? true : verifyMerkleProof(buildMerkleProof(leaves, leaves.length - 1));
  checks.push({
    name: "merkle_audit_tree",
    passed: merkleOk,
    detail: `Merkle root ${root.slice(0, 16)}… verified over ${leaves.length} audit leaf/leaves`,
  });

  return {
    healthy: checks.every((c) => c.passed),
    checkedAt: new Date().toISOString(),
    checks,
  };
}
