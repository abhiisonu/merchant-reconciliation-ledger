import { createHash, randomUUID } from "node:crypto";
import {
  ConflictError,
  NotFoundError,
  processGatewayWebhook,
  lockReconciliation,
} from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { member } from "../access.js";
import {
  RazorpayApi,
  providerId,
  razorpayConfig,
  validRazorpaySignature,
  type RazorpayLink,
  type RazorpayPayment,
  type RazorpayRefund,
} from "../razorpay.js";
import { mapError } from "./shared.js";
import {
  registerFinancialOperations,
  storeDispute,
} from "./financialOperations.js";

const uuid = z.string().uuid();
const money = z.number().int().positive().max(1_000_000_000);
const create = z.object({
  id: uuid,
  amountPaise: money,
  description: z.string().trim().min(1).max(200),
});
const refund = z.object({ id: uuid, amountPaise: money });
const idParam = z.object({ id: uuid });
const dateSchema = z.iso.date();
type Link = {
  id: string;
  amount: string;
  description: string;
  provider_id: string | null;
  url: string | null;
  status: string;
  payment_id: string | null;
  payment_reference: string | null;
};
type Refund = {
  id: string;
  link_id: string;
  amount: string;
  provider_id: string | null;
  status: string;
};
const linkFields =
  "id,amount::text,description,provider_id,url,status,payment_id,payment_reference";
const refundFields = "id,link_id,amount::text,provider_id,status";
const providerEvent = z
  .object({
    event: z.string().min(1).max(128),
    payload: z.object({
      payment_link: z
        .object({
          entity: z.object({
            reference_id: z.string().max(100).nullish(),
            id: providerId("plink"),
          }),
        })
        .optional(),
      dispute: z
        .object({ entity: z.object({ id: providerId("disp") }) })
        .optional(),
      refund: z
        .object({
          entity: z.object({
            id: providerId("rfnd"),
            payment_id: providerId("pay"),
          }),
        })
        .optional(),
    }),
  })
  .refine(
    ({ event, payload }) => {
      if (event.startsWith("payment_link.")) return !!payload.payment_link;
      if (event.startsWith("payment.dispute.")) return !!payload.dispute;
      if (event.startsWith("refund.")) return !!payload.refund;
      return true;
    },
    { message: "Known Razorpay event is missing its resource identifier" },
  );
function conflict(message: string): never {
  throw new ConflictError(message);
}
async function auditCollection(
  client: PoolClient,
  action: string,
  type: "razorpay_link" | "razorpay_refund",
  id: string,
  detail: Record<string, unknown>,
) {
  await client.query(
    "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4::jsonb)",
    [action, type, id, JSON.stringify(detail)],
  );
}
async function readLink(client: PoolClient, id: string) {
  const row = (
    await client.query<Link>(
      `SELECT ${linkFields} FROM razorpay_links WHERE id=$1`,
      [id],
    )
  ).rows[0];
  if (!row) throw new NotFoundError("Payment link not found");
  return row;
}
async function readRefund(client: PoolClient, id: string) {
  const row = (
    await client.query<Refund>(
      `SELECT ${refundFields} FROM razorpay_refunds WHERE id=$1`,
      [id],
    )
  ).rows[0];
  if (!row) throw new NotFoundError("Refund not found");
  return row;
}
async function applyLink(
  client: PoolClient,
  current: Link,
  remote: RazorpayLink,
  payment?: RazorpayPayment,
) {
  await lockReconciliation(client);
  const saved = await readLink(client, current.id);
  if (
    remote.reference_id !== saved.id ||
    (saved.provider_id && saved.provider_id !== remote.id) ||
    Number(saved.amount) !== remote.amount ||
    remote.status === "partially_paid"
  )
    conflict("Unexpected provider link identity or amount");
  // A stale provider response cannot revert a terminal state.
  if (
    ["paid", "cancelled", "expired"].includes(saved.status) &&
    saved.status !== remote.status
  )
    return saved;
  if (remote.status === "paid") {
    if (
      !payment ||
      remote.amount_paid !== remote.amount ||
      payment.amount !== remote.amount ||
      !["captured", "refunded"].includes(payment.status) ||
      remote.payments?.length !== 1 ||
      remote.payments[0]?.payment_id !== payment.id ||
      (saved.payment_id && saved.payment_id !== payment.id)
    )
      conflict("Capture has not been independently verified");
    const reference = payment.order_id ?? payment.id;
    const date = new Date((payment.created_at + 19800) * 1000)
      .toISOString()
      .slice(0, 10);
    // A deterministic capture identity is shared by polling, creation recovery, and webhook delivery.
    await processGatewayWebhook(client, {
      provider: "razorpay-collection",
      eventId: "capture_" + payment.id,
      eventType: "payment.captured",
      externalId: payment.id,
      reference,
      businessDate: date,
      amountPaise: String(payment.amount),
      rawPayload: JSON.stringify({
        paymentId: payment.id,
        reference,
        date,
        amount: payment.amount,
      }),
    });
    await client.query(
      "UPDATE razorpay_links SET payment_id=$2,payment_reference=$3 WHERE id=$1",
      [saved.id, payment.id, reference],
    );
  }
  await client.query(
    "UPDATE razorpay_links SET provider_id=$2,url=$3,status=$4 WHERE id=$1",
    [saved.id, remote.id, remote.short_url, remote.status],
  );
  if (saved.status !== remote.status || !saved.provider_id) {
    await auditCollection(
      client,
      "razorpay.link_status",
      "razorpay_link",
      saved.id,
      {
        status: remote.status,
        providerId: remote.id,
        amountPaise: saved.amount,
      },
    );
  }
  return readLink(client, saved.id);
}
async function verifiedPayment(api: RazorpayApi, remote: RazorpayLink) {
  if (remote.status !== "paid") return undefined;
  const paymentId = remote.payments?.[0]?.payment_id;
  if (!paymentId) conflict("Paid link has no captured payment");
  return api.getPayment(paymentId);
}
async function applyRefund(
  client: PoolClient,
  link: Link,
  remote: RazorpayRefund,
  expected?: Refund,
) {
  await lockReconciliation(client);
  if (remote.payment_id !== link.payment_id)
    conflict("Refund payment mismatch");
  const known = (
    await client.query<Refund>(
      `SELECT ${refundFields} FROM razorpay_refunds WHERE provider_id=$1 OR (id::text=$2 AND link_id=$3)`,
      [remote.id, remote.receipt ?? "", link.id],
    )
  ).rows[0];
  const existing = expected ? await readRefund(client, expected.id) : known;
  if (existing) {
    if (
      existing.link_id !== link.id ||
      Number(existing.amount) !== remote.amount ||
      (existing.provider_id && existing.provider_id !== remote.id) ||
      (expected && remote.receipt !== expected.id)
    )
      conflict("Refund identity or amount mismatch");
    const status =
      existing.status === "processed" || existing.status === "failed"
        ? existing.status
        : remote.status;
    await client.query(
      "UPDATE razorpay_refunds SET provider_id=$2,status=$3 WHERE id=$1",
      [existing.id, remote.id, status],
    );
    if (existing.status !== status || !existing.provider_id) {
      await auditCollection(
        client,
        "razorpay.refund_status",
        "razorpay_refund",
        existing.id,
        { status, providerId: remote.id, amountPaise: existing.amount },
      );
    }
    return readRefund(client, existing.id);
  }
  const id = randomUUID();
  await client.query(
    "INSERT INTO razorpay_refunds(id,link_id,amount,provider_id,status) VALUES($1,$2,$3,$4,$5)",
    [id, link.id, remote.amount, remote.id, remote.status],
  );
  await auditCollection(
    client,
    "razorpay.refund_discovered",
    "razorpay_refund",
    id,
    {
      status: remote.status,
      providerId: remote.id,
      amountPaise: String(remote.amount),
    },
  );
  return readRefund(client, id);
}
export async function syncCollectedPayments(
  pool: Pool,
  ctx: { tenant: string; actor: string },
  api: RazorpayApi,
) {
  const links = await withTransaction(
    pool,
    ctx,
    { write: false },
    async (client) =>
      (
        await client.query<Link>(
          `SELECT ${linkFields} FROM razorpay_links WHERE status IN ('pending','created','paid') ORDER BY last_sync_at NULLS FIRST,created_at LIMIT 10`,
        )
      ).rows,
  );
  for (const local of links) {
    const remote = local.provider_id
      ? await api.getLink(local.provider_id)
      : await api.findLink(local.id);
    const payment = remote ? await verifiedPayment(api, remote) : undefined;
    const refunds = payment ? await api.listRefunds(payment.id) : [];
    await withTransaction(pool, ctx, { write: true }, async (client) => {
      if (remote) {
        const saved = await applyLink(client, local, remote, payment);
        for (const refund of refunds) await applyRefund(client, saved, refund);
      }
      await client.query(
        "UPDATE razorpay_links SET last_sync_at=now() WHERE id=$1",
        [local.id],
      );
    });
  }
  return links.length;
}
type Context = { tenant: string; actor: string };
// Resolve provider resources outside the database transaction; the lease fences
// an obsolete processor before it can commit a business transition.
async function resolveProviderEvent(
  pool: Pool,
  ctx: Context,
  api: RazorpayApi,
  event: z.infer<typeof providerEvent>,
) {
  const tx = <T>(
    context: Context,
    write: boolean,
    fn: (client: PoolClient) => Promise<T>,
  ) => withTransaction(pool, context, { write }, fn);
  let apply: ((client: PoolClient) => Promise<unknown>) | undefined;
  if (event.event.startsWith("payment.dispute.") && event.payload.dispute) {
    const dispute = await api.getDispute(event.payload.dispute.entity.id);
    apply = (client) => storeDispute(client, dispute);
  } else if (
    event.event.startsWith("payment_link.") &&
    event.payload.payment_link
  ) {
    const ref = uuid.safeParse(event.payload.payment_link.entity.reference_id);
    if (ref.success) {
      const local = await tx(
        ctx,
        false,
        async (client) =>
          (
            await client.query<Link>(
              `SELECT ${linkFields} FROM razorpay_links WHERE id=$1`,
              [ref.data],
            )
          ).rows[0],
      );
      if (local) {
        const remote = await api.getLink(event.payload.payment_link.entity.id);
        const payment = await verifiedPayment(api, remote);
        apply = (client) => applyLink(client, local, remote, payment);
      }
    }
  } else if (event.event.startsWith("refund.") && event.payload.refund) {
    const entity = event.payload.refund.entity;
    const local = await tx(
      ctx,
      false,
      async (client) =>
        (
          await client.query<Link>(
            `SELECT ${linkFields} FROM razorpay_links WHERE payment_id=$1`,
            [entity.payment_id],
          )
        ).rows[0],
    );
    if (local) {
      const remote = await api.getRefund(entity.payment_id, entity.id);
      apply = (client) => applyRefund(client, local, remote);
    } else {
      // Refund events can be delivered before the payment-link capture event.
      const remoteLink = await api.findLinkByPayment(entity.payment_id);
      if (remoteLink) {
        const pending = await tx(
          ctx,
          false,
          async (client) =>
            (
              await client.query<Link>(
                `SELECT ${linkFields} FROM razorpay_links WHERE id=$1`,
                [remoteLink.reference_id],
              )
            ).rows[0],
        );
        if (pending) {
          const payment = await verifiedPayment(api, remoteLink);
          const remoteRefund = await api.getRefund(
            entity.payment_id,
            entity.id,
          );
          apply = async (client) => {
            const captured = await applyLink(
              client,
              pending,
              remoteLink,
              payment,
            );
            return applyRefund(client, captured, remoteRefund);
          };
        }
      }
    }
  }
  return apply;
}

export async function processRazorpayInbox(
  pool: Pool,
  cfg: NonNullable<ReturnType<typeof razorpayConfig>>,
  api = new RazorpayApi(cfg),
) {
  const ctx = { tenant: cfg.tenant, actor: "webhook:razorpay" };
  const tx = <T>(fn: (client: PoolClient) => Promise<T>) =>
    withTransaction(pool, ctx, { write: true }, fn);
  let completed = 0,
    failed = 0;
  for (let i = 0; i < 10; i++) {
    const token = randomUUID();
    const job = await tx(
      async (client) =>
        (
          await client.query<{ id: string; payload: unknown }>(
            `
      UPDATE razorpay_events SET lease_token=$1,lease_until=now()+interval '2 minutes'
      WHERE tenant=current_setting('app.tenant') AND id=(
        SELECT id FROM razorpay_events WHERE status='pending' AND next_at<=now()
        AND (lease_until IS NULL OR lease_until<=now()) ORDER BY next_at,received_at,id
        LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id,payload`,
            [token],
          )
        ).rows[0],
    );
    if (!job) break;
    try {
      const apply = await resolveProviderEvent(
        pool,
        ctx,
        api,
        providerEvent.parse(job.payload),
      );
      const applied = await tx(async (client) => {
        await lockReconciliation(client);
        const lease = await client.query(
          "SELECT 1 FROM razorpay_events WHERE id=$1 AND status='pending' AND lease_token=$2 AND lease_until>now() FOR UPDATE",
          [job.id, token],
        );
        if (!lease.rowCount) return false;
        if (apply) await apply(client);
        await client.query(
          "UPDATE razorpay_events SET status='completed',payload=NULL,lease_token=NULL,lease_until=NULL,processed_at=now(),last_error=NULL WHERE id=$1",
          [job.id],
        );
        return true;
      });
      if (applied) completed++;
    } catch (error) {
      failed++;
      const providerStatus = error instanceof Error ? /Razorpay request failed \((\d{3})\)/.exec(error.message)?.[1] : undefined;
      const reason = providerStatus ? `provider_http_${providerStatus}` : error instanceof ConflictError ? "financial_conflict" : error instanceof z.ZodError ? "invalid_provider_data" : "processing_failure";
      await tx(async (client) => {
        await client.query(
          `UPDATE razorpay_events SET attempts=attempts+1,lease_token=NULL,lease_until=NULL,last_error=$3,
          status=CASE WHEN attempts+1>=8 THEN 'dead_letter' ELSE 'pending' END,
          next_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer))
          WHERE id=$1 AND lease_token=$2`,
          [job.id, token, reason],
        );
      });
    }
  }
  return { completed, failed };
}

export function registerRazorpayRoutes(
  app: FastifyInstance,
  pool: Pool,
  apiFactory = (cfg: NonNullable<ReturnType<typeof razorpayConfig>>) =>
    new RazorpayApi(cfg),
) {
  registerFinancialOperations(app, pool, apiFactory);
  const configured = () => razorpayConfig();
  function service(req: FastifyRequest, reply: FastifyReply, admin = false) {
    const cfg = configured(),
      m = member(req);
    if (!cfg || cfg.tenant !== m.tenant) {
      reply.code(503).send({
        message: "Razorpay collection is not configured for this workspace",
      });
      return;
    }
    if (admin && m.role !== "admin") {
      reply.code(403).send({ message: "Administrator access required" });
      return;
    }
    return { api: apiFactory(cfg), ctx: { tenant: m.tenant, actor: m.login } };
  }
  const tx = <T>(
    ctx: Context,
    write: boolean,
    fn: (client: PoolClient) => Promise<T>,
  ) => withTransaction(pool, ctx, { write }, fn);
  async function syncLink(
    ctx: Context,
    api: RazorpayApi,
    local: Link,
    cancel = false,
  ) {
    let remote = local.provider_id
      ? await api.getLink(local.provider_id)
      : await api.findLink(local.id);
    if (!remote) return local;
    if (cancel && remote.status === "created")
      remote = await api.cancelLink(remote.id);
    const payment = await verifiedPayment(api, remote);
    const refunds = payment ? await api.listRefunds(payment.id) : [];
    return tx(ctx, true, async (client) => {
      const link = await applyLink(client, local, remote!, payment);
      for (const entry of refunds) await applyRefund(client, link, entry);
      return link;
    });
  }
  async function synchronizeRefund(api: RazorpayApi, link: Link, entry: Refund) {
    const paymentId = link.payment_id;
    if (!paymentId) conflict("Only verified captured payments can be refunded");
    if (entry.provider_id) return api.getRefund(paymentId, entry.provider_id);
    const recover = async () => {
      const matches = (await api.listRefunds(paymentId)).filter(refund => refund.receipt === entry.id);
      if (matches.length > 1) conflict("Multiple provider refunds have the same request reference");
      return matches[0];
    };
    const prior = await recover();
    if (prior) return prior;
    try {
      return await api.createRefund(paymentId, entry.id, Number(entry.amount));
    } catch (error) {
      const recovered = await recover();
      if (recovered) return recovered;
      if (error instanceof Error && /Razorpay request failed \(409\)/.test(error.message)) conflict("Provider refund is in progress; synchronize the existing request again");
      throw error;
    }
  }
  app.get("/api/v1/razorpay/status", async (req) => {
    const cfg = configured();
    const enabled = cfg?.tenant === member(req).tenant;
    return {
      enabled,
      mode: enabled ? cfg?.mode : null,
      canManage: enabled && member(req).role === "admin",
    };
  });
  app.get("/api/v1/razorpay/links", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      return await tx(s.ctx, false, async (client) => ({
        links: (
          await client.query<Link>(
            `SELECT ${linkFields} FROM razorpay_links ORDER BY created_at DESC LIMIT 100`,
          )
        ).rows,
        refunds: (
          await client.query<Refund>(
            `SELECT ${refundFields} FROM razorpay_refunds WHERE link_id IN (SELECT id FROM razorpay_links ORDER BY created_at DESC LIMIT 100) ORDER BY created_at DESC`,
          )
        ).rows,
      }));
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/links", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const input = create.parse(req.body);
      const local = await tx(s.ctx, true, async (client) => {
        await lockReconciliation(client);
        const inserted = await client.query(
          "INSERT INTO razorpay_links(id,amount,description) VALUES($1,$2,$3) ON CONFLICT(tenant,id) DO NOTHING",
          [input.id, input.amountPaise, input.description],
        );
        const row = await readLink(client, input.id);
        if (
          Number(row.amount) !== input.amountPaise ||
          row.description !== input.description
        )
          conflict("Payment request ID was already used");
        if (inserted.rowCount)
          await auditCollection(
            client,
            "razorpay.link_requested",
            "razorpay_link",
            row.id,
            { amountPaise: row.amount },
          );
        return row;
      });
      if (local.provider_id) return syncLink(s.ctx, s.api, local);
      let remote = await s.api.findLink(local.id);
      if (!remote) {
        try {
          remote = await s.api.createLink(
            local.id,
            input.amountPaise,
            input.description,
          );
        } catch (error) {
          remote = await s.api.findLink(local.id);
          if (!remote) throw error;
        }
      }
      const payment = await verifiedPayment(s.api, remote);
      return await tx(s.ctx, true, (client) =>
        applyLink(client, local, remote!, payment),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  for (const operation of ["sync", "cancel"] as const)
    app.post("/api/v1/razorpay/links/:id/" + operation, async (req, reply) => {
      const s = service(req, reply, true);
      if (!s) return;
      try {
        const { id } = idParam.parse(req.params);
        return await syncLink(
          s.ctx,
          s.api,
          await tx(s.ctx, false, (client) => readLink(client, id)),
          operation === "cancel",
        );
      } catch (error) {
        return mapError(error, reply);
      }
    });
  app.post("/api/v1/razorpay/links/:id/refunds", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = idParam.parse(req.params),
        input = refund.parse(req.body);
      const { link, entry } = await tx(s.ctx, true, async (client) => {
        await lockReconciliation(client);
        const link = await readLink(client, id);
        if (link.status !== "paid" || !link.payment_id)
          conflict("Only verified captured payments can be refunded");
        const inserted = await client.query(
          "INSERT INTO razorpay_refunds(id,link_id,amount) VALUES($1,$2,$3) ON CONFLICT(tenant,id) DO NOTHING",
          [input.id, id, input.amountPaise],
        );
        const entry = await readRefund(client, input.id);
        if (entry.link_id !== id || Number(entry.amount) !== input.amountPaise)
          conflict("Refund request ID was already used");
        const total = (
          await client.query<{ total: string }>(
            "SELECT COALESCE(sum(amount),0)::text AS total FROM razorpay_refunds WHERE link_id=$1 AND status<>'failed'",
            [id],
          )
        ).rows[0]!;
        if (BigInt(total.total) > BigInt(link.amount))
          conflict("Refund exceeds captured amount");
        if (inserted.rowCount)
          await auditCollection(
            client,
            "razorpay.refund_requested",
            "razorpay_refund",
            entry.id,
            { amountPaise: entry.amount, linkId: link.id },
          );
        return { link, entry };
      });
      const remote = await synchronizeRefund(s.api, link, entry);
      return await tx(s.ctx, true, (client) =>
        applyRefund(client, link, remote, entry),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.post("/api/v1/razorpay/refunds/:id/sync", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      const { id } = idParam.parse(req.params);
      const { entry, link } = await tx(s.ctx, false, async (client) => {
        const entry = await readRefund(client, id);
        return { entry, link: await readLink(client, entry.link_id) };
      });
      const remote = await synchronizeRefund(s.api, link, entry);
      return await tx(s.ctx, true, (client) =>
        applyRefund(client, link, remote, entry),
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/settlements", async (req, reply) => {
    const s = service(req, reply);
    if (!s) return;
    try {
      const { date } = z.object({ date: dateSchema }).parse(req.query);
      return await s.api.settlements(date);
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.get("/api/v1/razorpay/webhook-status", async (req, reply) => {
    const s = service(req, reply, true);
    if (!s) return;
    try {
      return await tx(
        s.ctx,
        false,
        async (client) =>
          (
            await client.query(`SELECT
        count(*) FILTER(WHERE status='pending')::int AS pending,
        count(*) FILTER(WHERE status='pending' AND attempts>0)::int AS retrying,
        count(*) FILTER(WHERE status='dead_letter')::int AS "deadLetter",
        min(received_at) FILTER(WHERE status='pending') AS "oldestPending",
        max(processed_at) AS "lastProcessed"
        FROM razorpay_events`)
          ).rows[0],
      );
    } catch (error) {
      return mapError(error, reply);
    }
  });
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer", bodyLimit: 128 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post("/api/v1/webhooks/razorpay", async (req, reply) => {
      try {
        const cfg = configured();
        if (!cfg)
          return reply
            .code(503)
            .send({ message: "Razorpay integration disabled" });
        const raw = req.body;
        if (
          !Buffer.isBuffer(raw) ||
          !validRazorpaySignature(
            raw,
            req.headers["x-razorpay-signature"],
            cfg.webhook,
          )
        )
          return reply
            .code(401)
            .send({ message: "Invalid Razorpay signature" });
        const eventId = z
          .string()
          .min(1)
          .max(128)
          .parse(req.headers["x-razorpay-event-id"]);
        const digest = createHash("sha256").update(raw).digest("hex");
        const ctx = { tenant: cfg.tenant, actor: "webhook:razorpay" };
        const existing = await tx(
          ctx,
          false,
          async (client) =>
            (
              await client.query<{ digest: string }>(
                "SELECT digest FROM razorpay_events WHERE id=$1",
                [eventId],
              )
            ).rows[0],
        );
        if (existing) {
          if (existing.digest !== digest) conflict("Event ID conflict");
          return { status: "duplicate" };
        }
        let decoded: unknown;
        try {
          decoded = JSON.parse(raw.toString("utf8"));
        } catch {
          return reply.code(400).send({ message: "Invalid webhook JSON" });
        }
        const event = providerEvent.parse(decoded);
        return await tx(ctx, true, async (client) => {
          const claim = await client.query(
            "INSERT INTO razorpay_events(id,digest,status,payload) VALUES($1,$2,'pending',$3::jsonb) ON CONFLICT(tenant,id) DO NOTHING",
            [eventId, digest, JSON.stringify(event)],
          );
          const stored = (
            await client.query<{ digest: string }>(
              "SELECT digest FROM razorpay_events WHERE id=$1",
              [eventId],
            )
          ).rows[0];
          if (stored?.digest !== digest) conflict("Event ID conflict");
          return { status: claim.rowCount ? "accepted" : "duplicate" };
        });
      } catch (error) {
        return mapError(error, reply);
      }
    });
  });
}
