import type { PoolClient } from "pg";
import { ConflictError, NotFoundError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";
import { postJournal } from "./ledger.js";
export const FX_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "AED",
  "SGD",
  "AUD",
  "CAD",
  "KWD",
  "BHD",
  "OMR",
] as const;
type Invoice = {
  id: string;
  reference: string;
  currency: (typeof FX_CURRENCIES)[number];
  foreignMinor: string;
  quoteNumerator: string;
  quoteDenominator: string;
  quoteSource: string;
  date: string;
};
type Settlement = {
  id: string;
  bankId: string;
  foreignMinor: string;
  feePaise: string;
  evidenceReference: string;
};
async function ensureFxAccounts(client: PoolClient) {
  for (const [code, name, type, balance] of [
    ["RX_FX_RECEIVABLE", "FX receivables", "asset", "debit"],
    ["RX_FX_GAIN", "Realized FX gain", "revenue", "credit"],
    ["RX_FX_LOSS", "Realized FX loss", "expense", "debit"],
  ]) {
    await client.query(
      "INSERT INTO accounts(code,name,account_type,normal_balance,is_system) VALUES($1,$2,$3,$4,true) ON CONFLICT DO NOTHING",
      [code, name, type, balance],
    );
    if (
      !(
        await client.query(
          "SELECT 1 FROM accounts WHERE code=$1 AND name=$2 AND account_type=$3 AND normal_balance=$4 AND is_system",
          [code, name, type, balance],
        )
      ).rowCount
    )
      throw new ConflictError("FX control account conflicts with chart");
  }
}
export async function bookFxInvoice(client: PoolClient, input: Invoice) {
  await lockReconciliation(client);
  const prior = (
    await client.query(
      'SELECT reference,currency,foreign_minor::text,quote_numerator::text,quote_denominator::text,quote_source,booked_on::text,journal_id::text AS "journalId" FROM fx_invoices WHERE id=$1',
      [input.id],
    )
  ).rows[0];
  if (prior) {
    if (
      prior.reference !== input.reference ||
      prior.currency !== input.currency ||
      prior.foreign_minor !== input.foreignMinor ||
      prior.quote_numerator !== input.quoteNumerator ||
      prior.quote_denominator !== input.quoteDenominator ||
      prior.quote_source !== input.quoteSource ||
      prior.booked_on !== input.date
    )
      throw new ConflictError("FX invoice request ID already used");
    return { journalId: prior.journalId };
  }
  if (
    (
      await client.query("SELECT 1 FROM fx_invoices WHERE reference=$1", [
        input.reference,
      ])
    ).rowCount
  )
    throw new ConflictError("FX invoice reference already booked");
  const minor = BigInt(input.foreignMinor),
    numerator = BigInt(input.quoteNumerator),
    denominator = BigInt(input.quoteDenominator);
  const carrying = (minor * numerator * 2n + denominator) / (2n * denominator);
  if (carrying <= 0n || carrying > 900_000_000_000_000_000n)
    throw new ConflictError("Functional invoice value outside supported range");
  await ensureFxAccounts(client);
  const journalId = await postJournal(client, {
    source: "fx-invoice/" + input.id,
    bookedOn: input.date,
    eventType: "fx_invoice",
    legs: [
      { account: "FX receivables", amountPaise: carrying.toString() },
      { account: "Revenue", amountPaise: (-carrying).toString() },
    ],
  });
  await client.query(
    "INSERT INTO fx_invoices(id,reference,currency,foreign_minor,functional_paise,quote_numerator,quote_denominator,quote_source,booked_on,journal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      input.id,
      input.reference,
      input.currency,
      input.foreignMinor,
      carrying.toString(),
      input.quoteNumerator,
      input.quoteDenominator,
      input.quoteSource,
      input.date,
      journalId,
    ],
  );
  await audit(client, input.id, "invoice", journalId);
  return { journalId };
}
export async function settleFxInvoice(
  client: PoolClient,
  invoiceId: string,
  input: Settlement,
) {
  await lockReconciliation(client);
  const prior = (
    await client.query(
      'SELECT invoice_id,bank_id,foreign_minor::text,fee_paise::text,evidence_reference,journal_id::text AS "journalId" FROM fx_settlements WHERE id=$1',
      [input.id],
    )
  ).rows[0];
  if (prior) {
    if (
      prior.invoice_id !== invoiceId ||
      prior.bank_id !== input.bankId ||
      prior.foreign_minor !== input.foreignMinor ||
      prior.fee_paise !== input.feePaise ||
      prior.evidence_reference !== input.evidenceReference
    )
      throw new ConflictError("FX settlement request ID already used");
    return { journalId: prior.journalId };
  }
  const invoice = (
    await client.query(
      "SELECT i.foreign_minor::text,i.functional_paise::text,i.booked_on::text,coalesce((SELECT sum(foreign_minor) FROM fx_settlements WHERE invoice_id=i.id),0)::text AS paid,coalesce((SELECT sum(carrying_paise) FROM fx_settlements WHERE invoice_id=i.id),0)::text AS carrying FROM fx_invoices i WHERE id=$1",
      [invoiceId],
    )
  ).rows[0];
  if (!invoice) throw new NotFoundError("Foreign invoice not found");
  const bank = (
    await client.query(
      "SELECT amount::text,business_date::text FROM evidence e WHERE kind='bank' AND external_id=$1 AND NOT EXISTS(SELECT FROM rolled_back_evidence WHERE kind='bank' AND external_id=e.external_id) AND NOT EXISTS(SELECT FROM settlements WHERE bank_external_id=e.external_id) AND NOT EXISTS(SELECT FROM gateway_offset_batches WHERE bank_external_id=e.external_id) AND NOT EXISTS(SELECT FROM fx_settlements WHERE bank_id=e.external_id)",
      [input.bankId],
    )
  ).rows[0];
  if (!bank || bank.business_date < invoice.booked_on)
    throw new ConflictError(
      "Select unused bank credit on or after invoice date",
    );
  const total = BigInt(invoice.foreign_minor),
    paid = BigInt(invoice.paid),
    minor = BigInt(input.foreignMinor);
  if (minor <= 0n || paid + minor > total)
    throw new ConflictError("Settlement exceeds outstanding foreign amount");
  const carrying =
    ((paid + minor) * BigInt(invoice.functional_paise)) / total -
    BigInt(invoice.carrying);
  const net = BigInt(bank.amount),
    fee = BigInt(input.feePaise),
    delta = net + fee - carrying;
  const legs = [{ account: "Bank", amountPaise: net.toString() }];
  if (fee)
    legs.push({ account: "Processing fees", amountPaise: fee.toString() });
  if (carrying)
    legs.push({
      account: "FX receivables",
      amountPaise: (-carrying).toString(),
    });
  if (delta)
    legs.push({
      account: delta > 0n ? "Realized FX gain" : "Realized FX loss",
      amountPaise: (-delta).toString(),
    });
  const journalId = await postJournal(client, {
    source: "fx-settlement/" + input.id,
    bookedOn: bank.business_date,
    eventType: "fx_settlement",
    legs,
  });
  await client.query(
    "INSERT INTO fx_settlements(id,invoice_id,bank_id,foreign_minor,carrying_paise,bank_paise,fee_paise,evidence_reference,booked_on,journal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      input.id,
      invoiceId,
      input.bankId,
      minor.toString(),
      carrying.toString(),
      net.toString(),
      fee.toString(),
      input.evidenceReference,
      bank.business_date,
      journalId,
    ],
  );
  await client.query(
    "UPDATE match_proposals SET status='stale',updated_at=now() WHERE status='pending' AND evidence ? $1",
    ["bank/" + input.bankId],
  );
  await audit(client, input.id, "settlement", journalId);
  return { journalId };
}
async function audit(
  client: PoolClient,
  id: string,
  action: string,
  journalId: string,
) {
  await client.query(
    "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES($1,'fx',$2,$3::jsonb)",
    ["fx." + action, id, JSON.stringify({ journalId })],
  );
}
export async function listFxInvoices(client: PoolClient) {
  const invoices = (
    await client.query(`SELECT i.id,i.reference,i.currency,i.foreign_minor::text AS "foreignMinor",i.functional_paise::text AS "functionalPaise",i.booked_on::text AS date,i.quote_source AS "quoteSource",i.journal_id::text AS "journalId",
 (i.foreign_minor-coalesce(sum(s.foreign_minor),0))::text AS remaining
 FROM fx_invoices i LEFT JOIN fx_settlements s ON s.invoice_id=i.id GROUP BY i.tenant,i.id ORDER BY i.booked_on DESC LIMIT 100`)
  ).rows;
  const settlements = (
    await client.query(
      `SELECT id,invoice_id AS "invoiceId",bank_id AS "bankId",foreign_minor::text AS "foreignMinor",carrying_paise::text AS "carryingPaise",bank_paise::text AS "bankPaise",fee_paise::text AS "feePaise",booked_on::text AS date,journal_id::text AS "journalId" FROM fx_settlements ORDER BY booked_on DESC LIMIT 200`,
    )
  ).rows;
  const banks = (
    await client.query(
      `SELECT external_id AS id,reference,amount::text,business_date::text AS date FROM evidence e WHERE kind='bank' AND NOT EXISTS(SELECT FROM settlements WHERE bank_external_id=e.external_id) AND NOT EXISTS(SELECT FROM gateway_offset_batches WHERE bank_external_id=e.external_id) AND NOT EXISTS(SELECT FROM fx_settlements WHERE bank_id=e.external_id) AND NOT EXISTS(SELECT FROM rolled_back_evidence WHERE kind='bank' AND external_id=e.external_id) ORDER BY business_date DESC LIMIT 100`,
    )
  ).rows;
  return { invoices, settlements, banks };
}
