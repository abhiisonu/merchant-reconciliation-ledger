import { createHash } from "node:crypto";
import { withTransaction } from "@rupeetrace/database";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { member } from "./access.js";

const documentId = z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/) });
const filename = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((v) => Array.from(v).every(char => {
    const point=char.codePointAt(0)!;
    return point>=32&&point!==127;
  }));

function detect(bytes: Buffer) {
  if (bytes.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  if (bytes.length >= 8 && bytes.readBigUInt64BE() === 0x89504e470d0a1a0an)
    return "image/png";
  if (bytes.length >= 3 && bytes.readUIntBE(0, 3) === 0xffd8ff)
    return "image/jpeg";
  return "";
}

export function registerDocumentArchive(app: FastifyInstance, pool: Pool) {
  app.get("/api/v1/documents/archive", async (req) => {
    const m = member(req);
    return withTransaction(
      pool,
      { tenant: m.tenant, actor: m.login },
      { write: false },
      async (c) =>
        (
          await c.query(`SELECT digest,filename,media_type AS "mediaType",octet_length(content) AS bytes,
        stored_at AS "storedAt",actor FROM preserved_documents ORDER BY stored_at DESC`)
        ).rows,
    );
  });
  app.post(
    "/api/v1/documents/archive/:digest",
    { bodyLimit: 5_000_000 },
    async (req, reply) => {
      const m = member(req);
      const id = documentId.safeParse(req.params);
      const query = z.object({ filename }).safeParse(req.query);
      if (!id.success || !query.success || !Buffer.isBuffer(req.body))
        return reply
          .code(400)
          .send({
            message: "Original document and matching fingerprint required.",
          });
      const content = req.body;
      const mediaType = detect(content);
      const digest = createHash("sha256").update(content).digest("hex");
      if (
        !mediaType ||
        req.headers["content-type"] !== mediaType ||
        digest !== id.data.digest
      )
        return reply
          .code(422)
          .send({
            message: "Document type or fingerprint differs from review.",
          });
      const outcome = await withTransaction(
        pool,
        { tenant: m.tenant, actor: m.login },
        { write: true },
        async (c) => {
          await c.query(
            "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant'), 835))",
          );
          if (
            (
              await c.query("SELECT FROM preserved_documents WHERE digest=$1", [
                digest,
              ])
            ).rowCount
          )
            return "duplicate";
          const size = (
            await c.query<{
              bytes: string;
              count: string;
            }>(`SELECT count(*)::text AS count,
        coalesce(sum(octet_length(content)),0)::text AS bytes FROM preserved_documents`)
          ).rows[0]!;
          if (
            Number(size.count) >= 100 ||
            Number(size.bytes) + content.length > 100_000_000
          )
            return "limit";
          await c.query(
            "INSERT INTO preserved_documents(digest,filename,media_type,content) VALUES($1,$2,$3,$4)",
            [digest, query.data.filename, mediaType, content],
          );
          await c.query(
            "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES ('document.preserved','document',$1,$2)",
            [digest, JSON.stringify({ mediaType, bytes: content.length })],
          );
          return "stored";
        },
      );
      if (outcome === "limit")
        return reply
          .code(409)
          .send({ message: "Workspace document archive is full." });
      return { outcome, digest };
    },
  );
  app.get("/api/v1/documents/archive/:digest", async (req, reply) => {
    const m = member(req);
    const id = documentId.safeParse(req.params);
    if (!id.success)
      return reply.code(400).send({ message: "Invalid document identifier." });
    const row = await withTransaction(
      pool,
      { tenant: m.tenant, actor: m.login },
      { write: false },
      async (c) =>
        (
          await c.query<{ content: Buffer; media_type: string }>(
            "SELECT content,media_type FROM preserved_documents WHERE digest=$1",
            [id.data.digest],
          )
        ).rows[0],
    );
    if (!row) return reply.code(404).send({ message: "Document unavailable." });
    const suffix =
      row.media_type === "application/pdf"
        ? "pdf"
        : row.media_type === "image/png"
          ? "png"
          : "jpg";
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="original-${id.data.digest.slice(0, 12)}.${suffix}"`,
      )
      .type("application/octet-stream")
      .send(row.content);
  });
  app.post("/api/v1/documents/archive/:digest/remove", async (req, reply) => {
    const m = member(req);
    const id = documentId.safeParse(req.params);
    if (m.role !== "admin")
      return reply
        .code(403)
        .send({ message: "Administrator access required." });
    if (!id.success)
      return reply.code(400).send({ message: "Invalid document identifier." });
    const deleted = await withTransaction(
      pool,
      { tenant: m.tenant, actor: m.login },
      { write: true },
      async (c) => {
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant'), 835))",
        );
        const result = await c.query(
          "DELETE FROM preserved_documents WHERE digest=$1",
          [id.data.digest],
        );
        if (!result.rowCount) return false;
        // Clear the worker lease with the result. Its conditional completion update
        // must no longer match, even if the same file is subsequently re-uploaded.
        await c.query(
          `UPDATE background_jobs
           SET status='dead_letter', payload='{}', result=NULL, locked_at=NULL,
               locked_by=NULL, last_error='Document removed', updated_at=now()
           WHERE job_type='document.ocr' AND payload->>'digest'=$1`,
          [id.data.digest],
        );
        await c.query(
          "INSERT INTO audit_events(action,entity_type,entity_id,detail) VALUES ('document.removed','document',$1,'{}')",
          [id.data.digest],
        );
        return true;
      },
    );
    if (!deleted)
      return reply.code(404).send({ message: "Document unavailable." });
    return { removed: true };
  });
}
