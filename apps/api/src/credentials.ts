import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
export const demoPassword = "synthetic-demo";
export const demoMembers = [
  ["admin", "demo", "admin"],
  ["analyst", "demo", "analyst"],
  ["auditor", "demo", "auditor"],
  ["other-analyst", "other-merchant", "analyst"],
] as const;

export async function passwordCredentials(password: string) {
  const salt = randomBytes(24).toString("hex");
  const digest = (await derive(password, salt, 64)) as Buffer;
  return { salt, digest: digest.toString("hex") };
}

export async function matchesPassword(
  password: string,
  credentials?: { salt: string; digest: string },
) {
  const hash = (await derive(
    password,
    credentials?.salt ?? "missing-member",
    64,
  )) as Buffer;
  if (!credentials) return false;
  const stored = Buffer.from(credentials.digest, "hex");
  return stored.length === hash.length && timingSafeEqual(stored, hash);
}
