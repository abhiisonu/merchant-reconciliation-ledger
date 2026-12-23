import {
  ConflictError,
  NotFoundError,
  postOffsetSettlement,
  syncBankMovements,
  listDisputeHolds,
  resolveDisputeHoldLoss,
  listGatewayAdjustments,
  reviewGatewayAdjustment,
  lockReconciliation,
  type OffsetGroup,
} from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { member } from "../access.js";
import {
  indiaDate,
  providerId,
  RazorpayApi,
  razorpayBankConfig,
  razorpayConfig,
  type RazorpayDispute,
} from "../razorpay.js";
import { mapError, withIdempotency } from "./shared.js";

type Factory = (
  cfg: NonNullable<ReturnType<typeof razorpayConfig>>,
) => RazorpayApi;
const date = z.iso.date();
const money = z.number().int().nonnegative();
const reportRow = z.object({
  entity_id: z.string().min(1).max(64),
  type: z.string(),
  currency: z.literal("INR"),
  amount: money,
  credit: money,
  debit: money,
  fee: money,
  tax: money,
  settled: z.literal(true),
  on_hold: z.literal(false),
  settled_at: z.number().int().positive(),
  settlement_id: z.string(),
  settlement_utr: z.string().nullish(),
  payment_id: z.string().nullable().optional(),
  dispute_id: z.string().nullable().optional(),
  order_id: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});
const proofType = z.enum([
  "billing_proof",
  "shipping_proof",
  "explanation_letter",
  "term_and_conditions",
]);
const fields =
  "id,payment_id,amount::text,status,phase,respond_by::text,deducted::text,fee::text,reason,balance_sufficient";
export async function storeDispute(
  client: PoolClient,
  dispute: RazorpayDispute,
) {
  await lockReconciliation(client);
  const previous = (
    await client.query<{
      payment_id: string;
      amount: string;
      status: string;
      phase: string;
      deducted: string;
      fee: string;
      respond_by: string | null;
    }>(`SELECT ${fields} FROM razorpay_disputes WHERE id=$1`, [dispute.id])
  ).rows[0];
  if (
    previous &&
    (previous.payment_id !== dispute.payment_id ||
      Number(previous.amount) !== dispute.amount)
  )
    throw new ConflictError("Dispute identity changed");
  const deducted = dispute.amount_deducted ?? 0,
    fee = dispute.fee && !dispute.fee.reversed ? dispute.fee.amount : 0;
  if (deducted > dispute.amount)
    throw new ConflictError("Dispute deduction exceeds its principal");
  if (
    previous &&
    ["won", "lost", "closed"].includes(previous.status) &&
    previous.phase === dispute.phase &&
      ["open", "under_review", "action_required"].includes(dispute.status)
  )
    return previous;
  await client.query(
    `INSERT INTO razorpay_disputes(id,payment_id,amount,status,phase,respond_by,deducted,fee,reason,balance_sufficient)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(tenant,id) DO UPDATE SET status=excluded.status,phase=excluded.phase,respond_by=excluded.respond_by,deducted=excluded.deducted,fee=excluded.fee,reason=excluded.reason,balance_sufficient=excluded.balance_sufficient,updated_at=now()`,
    [
      dispute.id,
      dispute.payment_id,
      dispute.amount,
      dispute.status,
      dispute.phase,
      dispute.respond_by ?? null,
      deducted,
      fee,
      dispute.reason_code,
      dispute.is_balance_sufficient ?? null,
    ],
  );
  if (
    !previous ||
    previous.status !== dispute.status ||
    previous.phase !== dispute.phase ||
    Number(previous.deducted) !== deducted ||
    Number(previous.fee) !== fee
  )
    await client.query(
      "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('razorpay.dispute_status','razorpay_dispute',$1,$2::jsonb)",
      [
        dispute.id,
        JSON.stringify({
          status: dispute.status,
          phase: dispute.phase,
          deducted,
          fee,
        }),
      ],
    );
  return (
    await client.query(`SELECT ${fields} FROM razorpay_disputes WHERE id=$1`, [
      dispute.id,
    ])
  ).rows[0];
}
async function verifiedOffsetGroup(
  api: RazorpayApi,
  day: string,
  utr: string,
  settlementIdHint?: string,
): Promise<OffsetGroup> {
  const report = await api.settlements(day);
  const identity = z.object({
    settlement_id: z.string(),
    settlement_utr: z.string().nullish(),
  });
  const identified = report.items.flatMap((item) => {
    const parsed = identity.safeParse(item);
    return parsed.success ? [{ item, ...parsed.data }] : [];
  });
  const candidates = new Set(
    identified
      .filter((row) => row.settlement_utr?.toUpperCase() === utr)
      .map((row) => row.settlement_id),
  );
  if (settlementIdHint) candidates.add(settlementIdHint);
  if (candidates.size !== 1)
    throw new ConflictError(
      "Supply the unique settlement ID when the report lacks a UTR",
    );
  const settlementId = [...candidates][0]!;
  const group = identified.filter((row) => row.settlement_id === settlementId);
  if (
    report.items.some(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "settlement_id" in item &&
        item.settlement_id === settlementId &&
        !group.some((row) => row.item === item),
    )
  )
    throw new ConflictError("Incomplete settlement report identity");
  if (!group.length) throw new NotFoundError("Settlement transfer not found");
  const rows = z.array(reportRow).parse(group.map((row) => row.item));
  if (
    rows.some(
      (row) =>
        (row.settlement_utr != null &&
          row.settlement_utr.toUpperCase() !== utr) ||
        indiaDate(row.settled_at) !== day,
    )
  )
    throw new ConflictError("Incomplete or conflicting settlement group");
  {
    const transfer = await api.getSettlement(settlementId);
    const net = rows.reduce(
      (sum, row) => sum + BigInt(row.credit) - BigInt(row.debit),
      0n,
    );
    if (
      transfer.id !== settlementId ||
      transfer.status !== "processed" ||
      transfer.utr?.toUpperCase() !== utr ||
      BigInt(transfer.amount) !== net
    )
      throw new ConflictError(
        "Settlement transfer does not confirm the UTR and total",
      );
  }
  const result: OffsetGroup = {
    utr,
    date: day,
    payments: [],
    returns: [],
    recoveries: [],
    adjustments: [],
    holds: [],
  };
  for (const row of rows) {
    if (row.type === "payment") {
      const fee = row.amount - row.credit;
      if (
        !row.amount ||
        row.debit !== 0 ||
        fee < 0 ||
        (fee !== row.fee && fee !== row.fee + row.tax)
      )
        throw new ConflictError("Invalid payment settlement amounts");
      result.payments.push({
        id: providerId("pay").parse(row.entity_id),
        reference: row.order_id ?? row.entity_id,
        date: day,
        gross: row.amount,
        fee,
      });
    } else if (row.type === "refund" && row.payment_id) {
      const paymentId = providerId("pay").parse(row.payment_id);
      const remote = await api.getRefund(paymentId, row.entity_id);
      if (
        remote.status !== "processed" ||
        remote.payment_id !== paymentId ||
        remote.id !== row.entity_id ||
        remote.amount !== row.amount ||
        row.debit !== row.amount ||
        row.credit !== 0 ||
        row.fee !== 0 ||
        row.tax !== 0
      )
        throw new ConflictError("Refund debit is not independently verified");
      result.returns.push({
        id: remote.id,
        paymentId,
        kind: "refund",
        principal: remote.amount,
        fee: 0,
      });
    } else if (row.dispute_id) {
      const remote = await api.getDispute(row.dispute_id);
      const principal = remote.amount_deducted ?? 0,
        fee = remote.fee && !remote.fee.reversed ? remote.fee.amount : 0;
      if (row.credit > 0 && row.debit === 0 && row.type === "adjustment") {
        if (
          !["won", "lost", "closed"].includes(remote.status) ||
          remote.id !== row.dispute_id ||
          (row.payment_id && row.payment_id !== remote.payment_id) ||
          row.amount !== row.credit ||
          (remote.status !== "won" && !remote.fee?.reversed)
        )
          throw new ConflictError(
            "Dispute recovery is not verified by the provider",
          );
        result.recoveries!.push({
          id: z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,64}$/)
            .parse(row.entity_id),
          disputeId: remote.id,
          paymentId: remote.payment_id,
          credit: row.credit,
          deducted: principal,
          feeReversed: remote.fee?.reversed === true,
          providerFee: remote.fee?.amount ?? 0,
        });
        continue;
      }
      if (
        remote.deduct_at_onset === true &&
        row.debit > 0 &&
        row.credit === 0
      ) {
        const heldPrincipal = row.amount,
          heldFee = remote.fee?.amount ?? 0;
        if (
          heldPrincipal <= 0 ||
          heldPrincipal > remote.amount ||
          row.debit !== heldPrincipal + heldFee ||
          (row.payment_id && row.payment_id !== remote.payment_id) ||
          remote.id !== row.dispute_id
        )
          throw new ConflictError(
            "Provider hold deduction does not match dispute evidence",
          );
        result.holds!.push({
          id: row.entity_id,
          disputeId: remote.id,
          paymentId: remote.payment_id,
          principal: heldPrincipal,
          fee: heldFee,
        });
        continue;
      }
      if (
        remote.status !== "lost" ||
        principal <= 0 ||
        row.credit !== 0 ||
        row.debit !== principal + fee ||
        (row.payment_id && row.payment_id !== remote.payment_id)
      )
        throw new ConflictError(
          "Dispute debit requires a confirmed loss and fee",
        );
      result.returns.push({
        id: remote.id,
        paymentId: remote.payment_id,
        kind: "chargeback",
        principal,
        fee,
      });
    } else if (row.type === "adjustment") {
      if (
        row.credit > 0 === row.debit > 0 ||
        row.amount !== Math.abs(row.credit - row.debit) ||
        row.fee !== 0 ||
        row.tax !== 0
      )
        throw new ConflictError(
          "Adjustment amount or fee evidence is ambiguous",
        );
      const description =
        (row.description ?? "Unclassified provider adjustment")
          .replace(/[\p{Cc}\p{Cf}]/gu, " ")
          .trim()
          .slice(0, 200) || "Unclassified provider adjustment";
      result.adjustments!.push({
        id: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,64}$/)
          .parse(row.entity_id),
        amount: row.credit - row.debit,
        description,
        paymentReference: row.payment_id ?? null,
      });
    } else
      throw new ConflictError(
        "Unsupported settlement member; review the entire transfer",
      );
  }
  return result;
}
export function registerFinancialOperations(
  app: FastifyInstance,
  pool: Pool,
  apiFactory: Factory,
) {
  function service(req: FastifyRequest, reply: FastifyReply, admin = false) {
    const cfg = razorpayConfig(),
      m = member(req);
    if (!cfg || cfg.tenant !== m.tenant) {
      reply.code(503).send({ message: "Merchant gateway is unavailable" });
      return;
    }
    if (admin && m.role !== "admin") {
      reply.code(403).send({ message: "Administrator access required" });
      return;
    }
    return {
      cfg,
      api: apiFactory(cfg),
      ctx: { tenant: m.tenant, actor: m.login },
    };
  }
  const tx = <T>(
    ctx: { tenant: string; actor: string },
    write: boolean,
    fn: (client: PoolClient) => Promise<T>,
  ) => withTransaction(pool, ctx, { write }, fn);
  app.get("/api/v1/razorpay/finance/status", async (req) => {
    const cfg = razorpayConfig(),
      m = member(req);
    return {
      enabled: cfg?.tenant === m.tenant,
      bankEnabled: razorpayBankConfig()?.tenant === m.tenant,
      canManage: cfg?.tenant === m.tenant && m.role === "admin",
    };
  });
  app.post("/api/v1/razorpay/bank/sync", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const config = razorpayBankConfig();
      if (!config)
        return reply
          .code(503)
          .send({ message: "RazorpayX bank credentials are unavailable" });
      const input = z.object({ from: date, to: date }).parse(req.body);
      const from = Date.parse(input.from + "T00:00:00+05:30") / 1000,
        to = Date.parse(input.to + "T23:59:59+05:30") / 1000;
      if (to < from || to - from > 31 * 86400)
        throw new ConflictError("Select a date range of at most 31 days");
      const rows = await apiFactory(config).bankTransactions(
        config.account,
        from,
        to,
      );
      return await tx(s.ctx, true, (client) => syncBankMovements(client, rows));
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/bank/transactions", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      return await tx(
        s.ctx,
        false,
        async (client) =>
          (
            await client.query(
              "SELECT id,reference,booked_on::text AS date,credit::text,debit::text FROM bank_sync_transactions ORDER BY booked_on DESC,id DESC LIMIT 100",
            )
          ).rows,
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/offsets/preview", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const input = z
        .object({
          date,
          utr: z.string().regex(/^[A-Z0-9]{6,24}$/),
          settlementId: providerId("setl").optional(),
        })
        .parse(req.body);
      const group = await verifiedOffsetGroup(
        s.api,
        input.date,
        input.utr,
        input.settlementId,
      );
      const banks = await tx(
        s.ctx,
        false,
        async (client) =>
          (
            await client.query(
              "SELECT e.external_id AS id,e.amount::text,e.business_date::text AS date FROM evidence e WHERE kind='bank' AND reference=$1 AND NOT EXISTS(SELECT FROM rolled_back_evidence r WHERE r.kind=e.kind AND r.external_id=e.external_id)",
              [input.utr],
            )
          ).rows,
      );
      return { group, banks };
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/offsets/post", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const input = z
        .object({
          date,
          utr: z.string().regex(/^[A-Z0-9]{6,24}$/),
          settlementId: providerId("setl").optional(),
          bankId: z.string().min(1).max(120),
          confirmAdjustments: z.boolean().optional(),
        })
        .parse(req.body);
      const group = await verifiedOffsetGroup(
        s.api,
        input.date,
        input.utr,
        input.settlementId,
      );
      return await tx(s.ctx, true, (client) =>
        postOffsetSettlement(
          client,
          group,
          input.bankId,
          input.confirmAdjustments === true,
        ),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/adjustments", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      const { page } = z
        .object({ page: z.coerce.number().int().min(1).max(10000).default(1) })
        .parse(req.query);
      return await tx(s.ctx, false, (client) =>
        listGatewayAdjustments(client, page),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/adjustments/:id/review", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = z
        .object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
        .parse(req.params);
      const input = z
        .object({
          account: z.string().trim().min(2).max(80),
          date,
          reason: z.string().trim().min(3).max(300),
        })
        .parse(req.body);
      return await tx(s.ctx, true, (client) => withIdempotency(req,reply,client,s.ctx.tenant,{id,...input},async()=>({data:await reviewGatewayAdjustment(client,id,input)})));
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/sync-status", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      return {
        enabled: process.env.RAZORPAY_SYNC_ENABLED === "true",
        jobs: await tx(
          s.ctx,
          false,
          async (client) =>
            (
              await client.query(
                "SELECT job,next_at::text,last_success::text,failures,last_error,bank_cursor::text FROM gateway_sync_state ORDER BY job",
              )
            ).rows,
        ),
      };
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/holds", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      return await tx(s.ctx, false, listDisputeHolds);
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/holds/:id/loss", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = z.object({ id: providerId("disp") }).parse(req.params);
      const input = z.object({ date, confirm: z.string() }).parse(req.body);
      const remote = await s.api.getDispute(id);
      if (
        input.confirm !== id ||
        remote.status !== "lost" ||
        !remote.amount_deducted
      )
        throw new ConflictError("A confirmed final dispute loss is required");
      return await tx(s.ctx, true, (client) =>
        resolveDisputeHoldLoss(
          client,
          id,
          remote.payment_id,
          remote.amount_deducted!,
          input.date,
        ),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/disputes", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      return await tx(
        s.ctx,
        false,
        async (client) =>
          (
            await client.query(
              `SELECT ${fields} FROM razorpay_disputes ORDER BY updated_at DESC LIMIT 100`,
            )
          ).rows,
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/disputes/sync", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const rows = await s.api.listDisputes();
      await tx(s.ctx, true, async (client) => {
        for (const row of rows) await storeDispute(client, row);
      });
      return { received: rows.length };
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/disputes/:id/evidence", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = z.object({ id: providerId("disp") }).parse(req.params);
      const current = await s.api.getDispute(id);
      checkOpen(current);
      const input = z
        .object({
          name: z.string().regex(/^[A-Za-z0-9._-]{1,120}$/),
          mime: z.enum(["application/pdf", "image/png", "image/jpeg"]),
          base64: z
            .string()
            .min(4)
            .max(1_400_000)
            .regex(/^[A-Za-z0-9+/]+={0,2}$/),
        })
        .parse(req.body);
      const bytes = Buffer.from(input.base64, "base64");
      if (
        bytes.length > 1_000_000 ||
        bytes.toString("base64") !== input.base64 ||
        (input.mime === "application/pdf" &&
          bytes.subarray(0, 5).toString() !== "%PDF-") ||
        (input.mime === "image/png" &&
          bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") ||
        (input.mime === "image/jpeg" &&
          bytes.subarray(0, 3).toString("hex") !== "ffd8ff")
      )
        throw new ConflictError("Invalid evidence file");
      const document = await s.api.uploadEvidence(
        input.name,
        input.mime,
        new Uint8Array(bytes),
      );
      await tx(s.ctx, true, async (client) => {
        await storeDispute(client, current);
        await client.query(
          "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES('razorpay.evidence_uploaded','razorpay_dispute',$1,$2::jsonb)",
          [id, JSON.stringify({ documentId: document.id })],
        );
      });
      return document;
    } catch (error) {
      return mapError(error, reply);
    }
  });
  function checkOpen(dispute: RazorpayDispute) {
    if (
      !["open", "action_required"].includes(dispute.status) ||
      !dispute.respond_by ||
      dispute.respond_by <= Date.now() / 1000
    )
      throw new ConflictError("Dispute is not open for a response");
  }
  app.post("/api/v1/razorpay/disputes/:id/respond", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = z.object({ id: providerId("disp") }).parse(req.params);
      const input = z
        .discriminatedUnion("action", [
          z.object({ action: z.literal("accept"), confirm: z.string() }),
          z.object({
            action: z.enum(["draft", "submit"]),
            amount: money,
            summary: z.string().trim().max(1000),
            proofType,
            documents: z.array(providerId("doc")).min(1).max(10),
          }),
        ])
        .parse(req.body);
      const current = await s.api.getDispute(id);
      if (input.action === "accept" && current.status === "lost")
        return await tx(s.ctx, true, (client) => storeDispute(client, current));
      if (input.action === "submit" && current.status === "under_review")
        return await tx(s.ctx, true, (client) => storeDispute(client, current));
      checkOpen(current);
      if (input.action === "accept" && input.confirm !== id)
        throw new ConflictError(
          "Confirm the exact dispute ID before accepting",
        );
      if (input.action !== "accept" && input.amount > current.amount)
        throw new ConflictError("Contest amount exceeds dispute");
      const next =
        input.action === "accept"
          ? await s.api.acceptDispute(id)
          : await s.api.contestDispute(id, {
              action: input.action,
              amount: input.amount,
              summary: input.summary,
              [input.proofType]: input.documents,
            });
      return await tx(s.ctx, true, (client) => storeDispute(client, next));
    } catch (error) {
      return mapError(error, reply);
    }
  });
}
