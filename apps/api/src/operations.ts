import type { FastifyInstance } from "fastify";

type Paths = Record<string, Record<string, unknown>>;
const registry = new WeakMap<FastifyInstance, Paths>();
const publicApi = new Set([
  "/api/v1/login", "/api/v1/login-options", "/api/v1/invitations/redeem",
  "/api/v1/account-recovery/redeem", "/api/v1/demo/session",
]);

// Register before any service modules, including encapsulated Fastify plugins.
export function captureOperations(app: FastifyInstance) {
  const paths: Paths = {};
  registry.set(app, paths);
  app.addHook("onRoute", ({ method, url }) => {
    if (!/^\/(api\/|health\/|metrics$)/.test(url)) return;
    const path = url.replace(/:(\w+)/g, "{$1}");
    for (const verb of [method].flat()) {
      if (verb === "HEAD") continue;
      const razorpay = path === "/api/v1/webhooks/razorpay";
      const webhook = path === "/api/v1/webhooks/gateway" || razorpay;
      const authenticated = path.startsWith("/api/") && !publicApi.has(path) && !webhook;
      const parameters: object[] = Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) =>
        ({ name, in: "path", required: true, schema: { type: "string" } }));
      if (razorpay) {
        for (const name of ["X-Razorpay-Signature","X-Razorpay-Event-Id"]) parameters.push({name,in:"header",required:true,schema:{type:"string"}});
      } else if (webhook) {
        for (const name of ["Tenant", "Signature", "Timestamp"]) {
          parameters.push({ name: "X-RupeeTrace-" + name, in: "header", required: true, schema: { type: "string" } });
        }
      } else if (verb !== "GET") {
        parameters.push({ name: "X-RupeeTrace-Client", in: "header", required: true, schema: { type: "string", const: "local" } });
      }
      (paths[path] ??= {})[verb.toLowerCase()] = {
        parameters,
        security: authenticated ? [{ session: [] }] : razorpay ? [{ razorpaySignature: [] }] : webhook ? [{ signature: [] }] : [],
        responses: {
          "2XX": { description: "Request succeeded" },
          default: { description: "Request rejected or service unavailable" },
        },
      };
    }
  });
}

export function describeOperations(app: FastifyInstance) {
  return {
    openapi: "3.1.0",
    info: {
      title: "RupeeTrace API",
      version: "2.1.0",
      description: "Route inventory for discovery. Request and response schemas are defined in the application contracts and route validators; this document does not generate a complete schema contract.",
    },
    components: { securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "rx" },
      signature: { type: "apiKey", in: "header", name: "X-RupeeTrace-Signature",
        description: "HMAC-SHA256 hex over Unix seconds, a period and the exact UTF-8 JSON body." },
      razorpaySignature: { type: "apiKey", in: "header", name: "X-Razorpay-Signature", description: "HMAC-SHA256 hex over the exact webhook body." },
    } },
    paths: registry.get(app),
  };
}
