import { randomUUID } from "node:crypto";
import { createPgPool } from "@rupeetrace/database";
import { afterAll, expect, it } from "vitest";

const pool = createPgPool(
  process.env.DATABASE_URL ??
    "postgres://rupeetrace:local-synthetic-only@127.0.0.1:55432/rupeetrace",
  1,
);
afterAll(async () => {
  await pool.end();
});

it("limits tenant-less service permissions and scopes workspace access to the selected tenant", async () => {
  const client = await pool.connect();
  const login = randomUUID();
  const tenants = [randomUUID(), randomUUID()];
  const denied = async (sql: string) => {
    await client.query("SAVEPOINT denial");
    await expect(client.query(sql)).rejects.toMatchObject({ code: "42501" });
    await client.query("ROLLBACK TO SAVEPOINT denial");
    await client.query("RELEASE SAVEPOINT denial");
  };
  try {
    await client.query("BEGIN");
    const roles = await client.query(
      `SELECT rolname FROM pg_roles
       WHERE rolname IN ('merchant_api','merchant_worker')
         AND NOT (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb OR rolreplication)
         AND pg_has_role(rolname,'rupeetrace_workspace','SET')
         AND NOT pg_has_role(rolname,'rupeetrace_workspace','USAGE')`,
    );
    expect(roles.rowCount).toBe(2);

    // Scope the session identity itself so SET ROLE is checked against the
    // runtime membership rather than the test database administrator.
    await client.query("SET LOCAL SESSION AUTHORIZATION merchant_api");
    await client.query("SET LOCAL app.tenant = ''");
    await denied("UPDATE members SET role='admin' WHERE false");
    await denied("UPDATE members SET disabled_at=NULL WHERE false");
    await denied("UPDATE members SET tenant='other' WHERE false");
    await denied("SELECT * FROM invoices LIMIT 0");
    await denied("SELECT * FROM background_jobs LIMIT 0");
    await denied("SET LOCAL ROLE merchant_worker");
    await client.query(
      "INSERT INTO members(login,tenant,role,salt,digest) VALUES ($1,$2,'admin','salt','digest')",
      [login, tenants[0]],
    );
    await client.query(
      `INSERT INTO sessions(token,login,expires_at)
       VALUES ($1,$3,now() - interval '1 hour'),($2,$3,now() + interval '1 hour')`,
      [randomUUID(), randomUUID(), login],
    );
    const invitation = "a".repeat(32) + randomUUID().replaceAll("-", "");
    await client.query(
      `INSERT INTO workspace_invitations(token_hash,tenant,role,created_by,expires_at)
       SELECT $1,$2,'analyst',$3,now()+interval '1 hour' FROM members
       WHERE login=$3 AND tenant=$2 AND role='admin' AND disabled_at IS NULL FOR SHARE`,
      [invitation, tenants[0], login],
    );
    for (const tenant of [tenants[1], tenants[0]]) {
      const result = await client.query("SELECT public.revoke_invitation($1,$2,$3) AS revoked", [
        login, tenant, invitation.slice(0,12),
      ]);
      expect(result.rows).toEqual([{ revoked: tenant === tenants[0] }]);
    }
    await client.query("SET LOCAL ROLE rupeetrace_workspace");
    await denied("SELECT token FROM sessions LIMIT 0");
    for (const tenant of tenants) {
      await client.query("SELECT set_config('app.tenant',$1,true)", [tenant]);
      await client.query(
        "INSERT INTO background_jobs(job_type) VALUES ('integrity.verify')",
      );
      await client.query(
        "INSERT INTO outbox_events(topic,aggregate_type,aggregate_id) VALUES ('test','test',$1)",
        [tenant],
      );
      expect(
        (await client.query("SELECT tenant FROM background_jobs")).rows,
      ).toEqual([{ tenant }]);
    }
    await client.query("RESET SESSION AUTHORIZATION");
    await client.query("SET LOCAL SESSION AUTHORIZATION merchant_worker");
    await denied("SELECT token FROM sessions LIMIT 0");
    await denied("SELECT digest FROM members LIMIT 0");
    await denied("SELECT token_hash FROM workspace_invitations LIMIT 0");
    await denied("UPDATE background_jobs SET payload = '{}' WHERE false");
    await denied("UPDATE outbox_events SET tenant = 'other' WHERE false");
    await denied("SET LOCAL ROLE merchant_api");
    const jobs = await client.query(
      `UPDATE background_jobs SET status='running', attempts=attempts+1, locked_at=now()
       WHERE tenant=ANY($1::text[]) RETURNING tenant`,
      [tenants],
    );
    expect(jobs.rowCount).toBe(2);
    const events = await client.query(
      `SELECT id FROM outbox_events WHERE tenant=ANY($1::text[])
       FOR UPDATE SKIP LOCKED`,
      [tenants],
    );
    expect(events.rowCount).toBe(2);
    await client.query(
      "INSERT INTO worker_heartbeats(worker_id,concurrency) VALUES ($1,1)",
      [login],
    );
    // Match the two synthetic timestamps, including the unexpired session.
    const cleanup = await client.query(
      "DELETE FROM sessions WHERE expires_at IN (now()-interval '1 hour', now()+interval '1 hour')",
    );
    expect(cleanup.rowCount).toBe(1);
    await client.query("SET LOCAL ROLE rupeetrace_workspace");
    expect(
      (await client.query("SELECT tenant FROM background_jobs")).rows,
    ).toEqual([{ tenant: tenants[1] }]);
    await client.query("RESET SESSION AUTHORIZATION");
    await client.query("SET LOCAL SESSION AUTHORIZATION merchant_api");
    expect(
      (
        await client.query(
          "SELECT * FROM sessions WHERE login=$1 AND expires_at>now()",
          [login],
        )
      ).rowCount,
    ).toBe(1);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
