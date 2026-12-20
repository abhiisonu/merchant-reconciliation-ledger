import { enqueueJob } from "@rupeetrace/application";
import { createHash } from "node:crypto";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { member } from "./access.js";

const maxBytes = 5_000_000;

export function registerDocuments(
  app: FastifyInstance,
  pool?: Pool,
  url = process.env.DOCUMENT_OCR_URL,
) {
  app.addContentTypeParser(
    ["image/png", "image/jpeg", "application/pdf"],
    { parseAs: "buffer", bodyLimit: maxBytes },
    (_request, body, done) => done(null, body),
  );
  app.get("/api/v1/documents/capabilities", async () => ({
    imageReview: Boolean(url),
    pdfReview: Boolean(url),
    asyncReview: Boolean(pool && url),
  }));
  app.post(
    "/api/v1/documents/recognize",
    { bodyLimit: maxBytes },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!url)
        return reply.code(503).send({
          message:
            "Document review is disabled. Start the optional document service.",
        });
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        return reply
          .code(400)
          .send({ message: "Upload one PNG, JPEG, or PDF document." });
      const mediaType = req.headers["content-type"]
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      const lang = req.headers["x-ocr-lang"] === "eng+hin" ? "eng+hin" : "eng";
      const abortController = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) abortController.abort();
      };
      reply.raw.once("close", onClose);
      try {
        const timeoutMs = mediaType === "application/pdf" ? 36_000 : 35_000;
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": mediaType ?? "application/octet-stream",
            "x-ocr-lang": lang,
          },
          body: Uint8Array.from(req.body),
          signal: AbortSignal.any([
            abortController.signal,
            AbortSignal.timeout(timeoutMs),
          ]),
          redirect: "error",
        });
        if (![200, 411, 413, 415, 422, 429, 504].includes(response.status))
          throw Error("Unexpected OCR response");
        const contentLen = Number(response.headers.get("content-length"));
        if (Number.isFinite(contentLen) && contentLen > 64_000_000)
          throw Error("OCR response too large");
        const rawText = await response.text();
        if (rawText.length > 64_000_000) throw Error("OCR response too large");
        const data = JSON.parse(rawText);
        if (response.status === 200 &&
            data?.digest !== createHash("sha256").update(req.body).digest("hex"))
          throw Error("Unexpected OCR digest");
        return reply.code(response.status).send(data);
      } catch {
        if (abortController.signal.aborted || reply.raw.writableEnded) return;
        return reply.code(503).send({
          message: "Document review is temporarily unavailable. Please retry.",
        });
      } finally {
        reply.raw.removeListener("close", onClose);
      }
    },
  );

  if (pool) {
    app.get("/api/v1/documents/recognize-async/:jobId", async (req, reply) => {
      const m = member(req);
      if (m.role !== "admin") {
        return reply.code(403).send({ message: "Administrator access required." });
      }
      const parsed = z.object({ jobId: z.string().uuid() }).safeParse(req.params);
      if (!parsed.success) return reply.code(400).send({ message: "Invalid job identifier." });
      const job = await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: false },
        async (client) => (
          await client.query(
            `SELECT j.id AS "jobId", j.status,
                    CASE WHEN j.status = 'completed' THEN j.result END AS result
             FROM background_jobs j
             JOIN preserved_documents d ON d.tenant = j.tenant AND d.digest = j.payload->>'digest'
             WHERE j.job_type = 'document.ocr' AND j.id = $1::uuid`,
            [parsed.data.jobId],
          )
        ).rows[0],
      );
      if (!job) return reply.code(404).send({ message: "Document job unavailable." });
      // Older workers may still write raster previews during a rolling upgrade.
      if (job.result) {
        delete job.result.preview;
        if (Array.isArray(job.result.pages)) {
          for (const page of job.result.pages) delete page?.preview;
        }
      }
      return job;
    });

    app.post("/api/v1/documents/recognize-async", async (req, reply) => {
      const m = member(req);
      if (m.role !== "admin") {
        return reply.code(403).send({ message: "Administrator access required." });
      }
      if (!url) return reply.code(503).send({ message: "Document review is disabled." });
      const parsed = z
        .object({
          digest: z.string().regex(/^[0-9a-f]{64}$/),
          lang: z.enum(["eng", "eng+hin"]).default("eng"),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ message: "Valid 64-char sha256 digest required" });
      }
      const jobId = await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login, traceId: req.id },
        { write: true },
        async (client) => {
          // Serialize archive removal and queueing even when no document row exists.
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant'), 835))",
          );
          const exists = await client.query(
            `SELECT 1 FROM preserved_documents WHERE digest = $1 LIMIT 1`,
            [parsed.data.digest],
          );
          if (!exists.rowCount) return null;
          const active = await client.query<{ id: string }>(
            `SELECT id FROM background_jobs
             WHERE job_type = 'document.ocr' AND status IN ('queued', 'running')
               AND payload->>'digest' = $1 AND COALESCE(payload->>'lang', 'eng') = $2
             ORDER BY created_at DESC LIMIT 1`,
            [parsed.data.digest, parsed.data.lang],
          );
          if (active.rows[0]?.id) return active.rows[0].id;
          return enqueueJob(client, "document.ocr", {
            digest: parsed.data.digest,
            lang: parsed.data.lang,
            traceId: req.id,
          });
        },
      );
      if (!jobId) {
        return reply.code(404).send({ message: "Archived document not found" });
      }
      return reply.code(202).send({ jobId, status: "queued" });
    });
  }
}
