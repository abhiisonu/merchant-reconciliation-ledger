import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";

export function registerStatic(app: FastifyInstance, root: string) {
  // A canonical origin must come from operator configuration, never request headers.
  const base = process.env.PUBLIC_ORIGIN?.trim();
  if (base && (!/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/.test(base) || new URL(base).origin !== base)) {
    throw new Error("PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash");
  }
  const published = base && process.env.DEMO_MODE !== "true";
  app.get("/robots.txt", async (_req, reply) => {
    return reply.type("text/plain; charset=utf-8").send(published
      ? `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /health/\nDisallow: /metrics\nDisallow: /*?*\nSitemap: ${base}/sitemap.xml\n`
      : "User-agent: *\nDisallow: /\n");
  });

  app.get("/sitemap.xml", async (_req, reply) => {
    if (!published) return reply.code(404).send();
    return reply.type("application/xml; charset=utf-8").send(
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc></url></urlset>`,
    );
  });

  app.get("/", async (req, reply) => {
    reply.header("cache-control", "no-cache");
    const indexable = published && req.url === "/";
    if (!indexable) reply.header("x-robots-tag", "noindex, nofollow");
    const html = await readFile(resolve(root, "index.html"), "utf8");
    return reply.type("text/html; charset=utf-8").send(indexable
      ? html.replace("noindex, nofollow", "index, follow").replace("</head>",
        `<link rel="canonical" href="${base}/"><meta property="og:url" content="${base}/"></head>`)
      : html);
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
