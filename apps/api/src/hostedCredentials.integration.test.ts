import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { rotateHostedCredentials } from "./hostedCredentials.js";
import { isolatedTestDatabaseUrl } from "./testDatabase.js";

it("rotates both hosted service logins and rejects the previous passwords", async () => {
  const owner = isolatedTestDatabaseUrl();
  const first = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")] as const;
  const second = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")] as const;
  const roles = ["merchant_api_login", "merchant_worker_login"] as const;
  async function authenticate(role: string, password: string) {
    const url = new URL(owner);
    url.username = role;
    url.password = password;
    const client = new Client({ connectionString: url.href });
    try {
      await client.connect();
      expect((await client.query("SELECT current_user")).rows[0]?.current_user).toBe(role);
    } finally {
      await client.end();
    }
  }
  await rotateHostedCredentials(owner, ...first);
  for (const [i, role] of roles.entries()) await authenticate(role, first[i]!);
  await rotateHostedCredentials(owner, ...second);
  for (const [i, role] of roles.entries()) {
    await expect(authenticate(role, first[i]!)).rejects.toMatchObject({ code: "28P01" });
    await authenticate(role, second[i]!);
  }
});
