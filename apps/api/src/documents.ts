import type { FastifyInstance } from "fastify";

const maxBytes = 5_000_000;

export function registerDocuments(
  app: FastifyInstance,
  url = process.env.DOCUMENT_OCR_URL,
) {
  app.addContentTypeParser(
    ["image/png", "image/jpeg"],
    { parseAs: "buffer", bodyLimit: maxBytes },
    (_request, body, done) => done(null, body),
  );
  app.get("/api/v1/documents/capabilities", async () => ({
    imageReview: Boolean(url),
  }));
  app.post(
    "/api/v1/documents/recognize",
    { bodyLimit: maxBytes },
    async (req, reply) => {
      if (!url)
        return reply
          .code(503)
          .send({
            message:
              "Image review is disabled. Start the optional document service.",
          });
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        return reply
          .code(400)
          .send({ message: "Upload one PNG or JPEG image." });
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: Uint8Array.from(req.body),
          signal: AbortSignal.timeout(15_000),
          redirect: "error",
        });
        if (![200, 422, 429, 413].includes(response.status))
          throw Error("Unexpected OCR response");
        return reply.code(response.status).send(await response.json());
      } catch {
        return reply
          .code(503)
          .send({
            message: "Image review is temporarily unavailable. Please retry.",
          });
      }
    },
  );
}
