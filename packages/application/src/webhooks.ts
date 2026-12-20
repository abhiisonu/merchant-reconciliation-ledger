import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { isValidIsoDate, parsePaise } from "@rupeetrace/domain";
import { ConflictError, ValidationError } from "./errors.js";
import { lockReconciliation } from "./reconcile.js";

export interface WebhookEventInput {
  provider: string;
  eventId: string;
  eventType: "payment.captured" | "payout.settled" | "bank.credit" | "ping";
  externalId?: string;
  reference?: string;
  businessDate?: string;
  amountPaise?: string;
  feePaise?: string;
  rawPayload: string;
}

export interface WebhookResult {
  status: "processed" | "duplicate" | "ignored";
  provider: string;
  eventId: string;
  evidenceExternalId: string | null;
}

/**
 * Constant-time HMAC-SHA256 webhook signature verifier with replay-window enforcement.
 * Format: `X-RupeeTrace-Signature: <hex>` and `X-RupeeTrace-Timestamp: <unix-seconds>`
 * Signed payload: `${timestamp}.${rawBody}`
 */
export function verifyWebhookSignature(opts: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret: string;
  nowMs?: number;
  maxSkewSec?: number;
}): { ok: true } | { ok: false; reason: string } {
  const {
    rawBody,
    signatureHeader,
    timestampHeader,
    secret,
    nowMs = Date.now(),
    maxSkewSec = 300,
  } = opts;
  if (!secret) return { ok: false, reason: "Webhook secret is not configured" };
  if (!signatureHeader || !timestampHeader) {
    return { ok: false, reason: "Missing webhook signature or timestamp header" };
  }
  if (!/^[1-9]\d{0,15}$/.test(timestampHeader)) {
    return { ok: false, reason: "Invalid webhook timestamp" };
  }
  const ts = Number(timestampHeader);
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    return { ok: false, reason: "Invalid webhook timestamp" };
  }
  const skew = Math.abs(Math.floor(nowMs / 1000) - ts);
  if (skew > maxSkewSec) {
    return { ok: false, reason: "Webhook timestamp outside replay window" };
  }
  const expectedHex = createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  const normalizedSig = signatureHeader.trim().toLowerCase().replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/.test(normalizedSig)) {
    return { ok: false, reason: "Malformed webhook signature" };
  }
  const a = Buffer.from(normalizedSig, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "Invalid webhook signature" };
  }
  return { ok: true };
}

/**
 * Idempotently ingests a verified payment/settlement/bank webhook event into PostgreSQL.
 * Duplicate (tenant, provider, event_id) deliveries short-circuit without side effects.
 */
export async function processGatewayWebhook(
  client: PoolClient,
  input: WebhookEventInput,
): Promise<WebhookResult> {
  const provider = input.provider.trim().toLowerCase();
  const eventId = input.eventId.trim();
  if (!provider || !eventId) {
    throw new ValidationError("Webhook provider and eventId are required");
  }
  const payloadHash = createHash("sha256").update(input.rawPayload).digest("hex");

  // Inspect the winning delivery after acquiring the same transaction lock as CSV imports.
  await lockReconciliation(client);
  const existing = await client.query<{ payload_sha256: string; evidence_external_id: string | null }>(
    `SELECT payload_sha256, evidence_external_id
     FROM webhook_events
     WHERE provider = $1 AND event_id = $2`,
    [provider, eventId],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].payload_sha256 !== payloadHash) {
      throw new ConflictError("Webhook event ID already belongs to a different payload");
    }
    return {
      status: "duplicate",
      provider,
      eventId,
      evidenceExternalId: existing.rows[0]!.evidence_external_id,
    };
  }

  if (input.eventType === "ping") {
    await client.query(
      `INSERT INTO webhook_events (provider, event_id, event_type, payload_sha256, status)
       VALUES ($1, $2, $3, $4, 'ignored')`,
      [provider, eventId, input.eventType, payloadHash],
    );
    return { status: "ignored", provider, eventId, evidenceExternalId: null };
  }

  const kind =
    input.eventType === "payment.captured"
      ? "payment"
      : input.eventType === "payout.settled"
        ? "payout"
        : "bank";

  const externalId = input.externalId?.trim() ?? "";
  const rawReference = input.reference?.trim() ?? "";
  const reference = kind === "payment" ? rawReference.toUpperCase() : rawReference;
  const businessDate = input.businessDate?.trim() ?? "";
  // Allow gateway identifiers up to 120 chars (matching maxParamLength: 128) while rejecting whitespace, controls, and query delimiters.
  const isValidGatewayId = (value: string) => {
    if (value.length < 1 || value.length > 120 || /[?\s&#]/.test(value)) return false;
    if (encodeURIComponent(value).length > 128) return false;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
    }
    return true;
  };
  if (!isValidGatewayId(externalId) || !isValidGatewayId(reference) || !isValidIsoDate(businessDate)) {
    throw new ValidationError("Webhook financial event requires valid externalId, reference (max 120 chars, no whitespace/controls), and YYYY-MM-DD businessDate");
  }
  // Browsers normalize dot segments before sending a credit detail request.
  if (kind === "bank" && (externalId === "." || externalId === "..")) {
    throw new ValidationError("Invalid bank credit identifier");
  }

  let amount: bigint;
  let fee: bigint;
  try {
    amount = parsePaise(input.amountPaise ?? "0");
    fee = parsePaise(input.feePaise ?? "0");
  } catch {
    throw new ValidationError("Webhook amounts must be canonical unsigned paise strings");
  }
  if (amount <= 0n || fee < 0n || fee >= amount) {
    throw new ValidationError("Webhook amountPaise must be positive and feePaise must be non-negative and less than amountPaise");
  }

  if (kind !== "payout" && fee !== 0n) {
    throw new ValidationError("Only payouts may specify a nonzero fee");
  }

  const previous = await client.query<{ identical: boolean; rolled_back: boolean }>(
    `SELECT reference = $3 AND business_date = $4::date AND amount = $5::bigint AND fee = $6::bigint AS identical,
            EXISTS (
              SELECT 1 FROM rolled_back_evidence r
              WHERE r.tenant = evidence.tenant AND r.kind = evidence.kind AND r.external_id = evidence.external_id
            ) AS rolled_back
     FROM evidence WHERE kind = $1 AND external_id = $2`,
    [kind, externalId, reference, businessDate, amount.toString(), fee.toString()],
  );
  if (previous.rows[0]?.rolled_back) {
    throw new ConflictError("Webhook identifier belongs to a rolled-back import batch");
  }
  if (previous.rows[0] && !previous.rows[0].identical) {
    throw new ConflictError("Webhook conflicts with existing financial evidence");
  }
  const status = previous.rows[0] ? "duplicate" : "processed";
  await client.query(
    `INSERT INTO webhook_events (provider, event_id, event_type, payload_sha256, status, evidence_external_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [provider, eventId, input.eventType, payloadHash, status, externalId],
  );
  if (status === "duplicate") {
    return { status, provider, eventId, evidenceExternalId: externalId };
  }

  const countRes = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM evidence`,
  );
  if (Number(countRes.rows[0]?.count ?? "0") >= 50000) {
    throw new ConflictError("Workspace evidence limit (50,000 rows) exceeded");
  }

  await client.query(
    `INSERT INTO evidence (kind, external_id, reference, business_date, amount, fee, raw_row, file_hash, row_number)
     VALUES ($1, $2, $3, $4::date, $5::bigint, $6::bigint, $7, $8, 1)`,
    [
      kind,
      externalId,
      reference,
      businessDate,
      amount.toString(),
      fee.toString(),
      input.rawPayload,
      `webhook:${provider}:${payloadHash}`,
    ],
  );
  await client.query(
    `UPDATE match_proposals SET status = 'stale', updated_at = now() WHERE status = 'pending'`,
  );

  await client.query(
    `INSERT INTO audit_events (action, entity_type, entity_id, detail)
     VALUES ('webhook.processed', 'evidence', $1, $2::jsonb)`,
    [
      `${kind}/${externalId}`,
      JSON.stringify({ provider, eventId, eventType: input.eventType, amountPaise: amount.toString() }),
    ],
  );

  return {
    status: "processed",
    provider,
    eventId,
    evidenceExternalId: externalId,
  };
}
