import { processGatewayWebhook, verifyWebhookSignature } from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";

const webhookPayloadSchema = z.object({
  provider: z.string().min(2).max(40),
  eventId: z.string().min(3).max(120),
  eventType: z.enum(["payment.captured", "payout.settled", "bank.credit", "ping"]),
  externalId: z.string().min(1).max(120).optional(),
  reference: z.string().min(1).max(120).optional(),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  amountPaise: z.string().regex(/^\d{1,18}$/).optional(),
  feePaise: z.string().regex(/^\d{1,18}$/).optional(),
});

const TENANT_RE = /^[a-z0-9_-]{2,48}$/i;

/**
 * Registers HMAC-SHA256 authenticated, replay-protected gateway webhook endpoints.
 * Uses an encapsulated Fastify scope to capture exact raw request bytes for signature verification.
 */
export function registerWebhookRoutes(
  app: FastifyInstance,
  pool: Pool,
  mapError: (err: unknown, reply: FastifyReply) => unknown,
) {
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer", bodyLimit: 64 * 1024 },
      (_req, body, done) => {
        try {
          const raw = typeof body === "string" ? body : new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(body);
          done(null, { raw, parsed: JSON.parse(raw) as unknown });
        } catch (err) {
          const parseErr = err instanceof Error ? err : new SyntaxError("Invalid JSON body");
          (parseErr as Error & { statusCode?: number }).statusCode = 400;
          done(parseErr, undefined);
        }
      },
    );

    scope.post("/api/v1/webhooks/gateway", async (req, reply) => {
      try {
        // The provider signs the body, not routing headers. Bind each key to one workspace.
        const secret = process.env.WEBHOOK_SECRET;
        const tenant = process.env.WEBHOOK_TENANT;
        if (!secret || !tenant || !TENANT_RE.test(tenant)) {
          return reply.code(503).send({ message: "Webhook ingestion is disabled" });
        }
        const envelope = req.body as { raw: string; parsed: unknown } | undefined;
        if (!envelope || typeof envelope.raw !== "string") {
          return reply.code(400).send({ message: "Expected JSON webhook body" });
        }

        const sigCheck = verifyWebhookSignature({
          rawBody: envelope.raw,
          signatureHeader: req.headers["x-rupeetrace-signature"] as string | undefined,
          timestampHeader: req.headers["x-rupeetrace-timestamp"] as string | undefined,
          secret,
        });
        if (!sigCheck.ok) {
          return reply.code(401).send({ message: sigCheck.reason });
        }

        const rawTenant = req.headers["x-rupeetrace-tenant"];
        if (rawTenant !== tenant) {
          return reply.code(403).send({ message: "Workspace does not match webhook configuration" });
        }

        const payload = webhookPayloadSchema.parse(envelope.parsed);
        const result = await withTransaction(
          pool,
          { tenant, actor: `webhook:${payload.provider}` },
          { write: true },
          (client) =>
            processGatewayWebhook(client, {
              ...payload,
              rawPayload: envelope.raw,
            }),
        );
        return reply.code(result.status === "processed" ? 201 : 200).send(result);
      } catch (err) {
        return mapError(err, reply);
      }
    });
  });
}
