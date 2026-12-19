import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { registerStatic } from "./static.js";

it("publishes only the configured landing URL and never a workspace query or injected host", async () => {
  const root = fileURLToPath(new URL("../../web/", import.meta.url));
  const previous = { ...process.env };
  try {
    for (const demo of ["true", "false"]) {
      process.env.PUBLIC_ORIGIN = "https://merchant.example";
      process.env.DEMO_MODE = demo;
      const app = buildApp({ query: async () => ({ rows: [] }) } as never);
      registerStatic(app, root);
      try {
        const map = await app.inject({url:"/sitemap.xml", headers:{host:"untrusted.example"}});
        expect(map.statusCode).toBe(demo === "true" ? 404 : 200);
        expect(map.body).not.toContain("untrusted.example");
        const landing = await app.inject("/");
        if (demo === "false") {
          expect(map.body).toContain("<loc>https://merchant.example/</loc>");
          expect(landing.body).toContain('rel="canonical" href="https://merchant.example/"');
        } else expect(landing.headers["x-robots-tag"]).toContain("noindex");
        const workspace = await app.inject("/?view=ledger");
        expect(workspace.headers["x-robots-tag"]).toContain("noindex");
        expect(workspace.body).not.toContain('rel="canonical"');
      } finally { await app.close(); }
    }
  } finally {
    for (const key of ["PUBLIC_ORIGIN", "DEMO_MODE"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
