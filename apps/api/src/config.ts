import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z
    .url()
    .startsWith("postgres://")
    .or(z.url().startsWith("postgresql://")),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
});

export function config(env: NodeJS.ProcessEnv = process.env) {
  return schema.parse(env);
}
