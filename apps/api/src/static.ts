import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";

export function registerStatic(app: FastifyInstance, root: string) {
  app.get("/", async (_req, reply) => {
    reply.header("cache-control", "no-cache");
    return reply
      .type("text/html; charset=utf-8")
      .send(await readFile(resolve(root, "index.html")));
  });

  app.get<{ Params: { file: string } }>("/assets/:file", async (req, reply) => {
    const file = req.params.file;
    if (!/^[A-Za-z0-9_-]+\.(css|js|woff2)$/.test(file)) {
      return reply.code(404).send();
    }
    try {
      const content = await readFile(resolve(root, "assets", file));
      const mime = file.endsWith(".woff2")
        ? "font/woff2"
        : file.endsWith(".js")
          ? "application/javascript; charset=utf-8"
          : "text/css; charset=utf-8";
      reply.header("cache-control", "public, max-age=31536000, immutable");
      return reply
        .type(mime)
        .send(content);
    } catch {
      return reply.code(404).send();
    }
  });
}
