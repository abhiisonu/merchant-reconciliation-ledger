import { Pool } from "pg";
import { passwordCredentials } from "./credentials.js";
import { razorpayConfig, razorpayBankConfig } from "./razorpay.js";

export type HostedProfile =
  | { mode: "guest" }
  | {
      mode: "merchant";
      tenant: string;
      providerMode: "test" | "live";
      login: string;
      password?: string;
    };

export function readHostedProfile(env: NodeJS.ProcessEnv): HostedProfile {
  const mode = env.HOSTED_MODE ?? "guest";
  if (mode === "guest") return { mode };
  if (mode !== "merchant") throw new Error("Invalid hosted profile");
  const gateway = razorpayConfig({
    ...env,
    PUBLIC_DEMO_MODE: "false",
    DEMO_MODE: "false",
  });
  const bank = razorpayBankConfig({
    ...env,
    PUBLIC_DEMO_MODE: "false",
    DEMO_MODE: "false",
  });
  const login = env.HOSTED_ADMIN_LOGIN;
  const password = env.HOSTED_ADMIN_PASSWORD;
  if (
    !gateway ||
    !bank ||
    !login ||
    !/^[\w-]{1,50}$/.test(login) ||
    login.startsWith("guest-") ||
    (password !== undefined && (password.length < 16 || password.length > 200))
  ) {
    throw new Error(
      "Configure the merchant tenant, provider credentials and hosted administrator",
    );
  }
  return {
    mode,
    tenant: gateway.tenant,
    providerMode: gateway.mode === "test" ? "test" : "live",
    login,
    password,
  };
}

export async function prepareHostedProfile(
  owner: string | Pool,
  profile: HostedProfile,
) {
  const pool =
    typeof owner === "string"
      ? new Pool({ connectionString: owner, max: 1 })
      : owner;
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(7132404)");
      const prior = (
        await client.query<{
          mode: string;
          tenant: string | null;
          provider_mode: string | null;
        }>(
          "SELECT mode,tenant,provider_mode FROM hosted_profile WHERE singleton",
        )
      ).rows[0];
      const tenant = profile.mode === "merchant" ? profile.tenant : null;
      const providerMode =
        profile.mode === "merchant" ? profile.providerMode : null;
      if (
        prior &&
        (prior.mode !== profile.mode ||
          prior.tenant !== tenant ||
          prior.provider_mode !== providerMode)
      ) {
        throw new Error("Database belongs to a different hosted profile");
      }
      if (!prior) {
        const memberCount = (
          await client.query<{ total: string; guests: string }>(
            "SELECT count(*)::text AS total,count(*) FILTER(WHERE login LIKE 'guest-%')::text AS guests FROM members",
          )
        ).rows[0]!;
        if (profile.mode === "guest") {
          if (memberCount.total !== memberCount.guests)
            throw new Error("Guest hosting requires its own database");
        } else {
          if (memberCount.total !== "0" || !profile.password)
            throw new Error(
              "Merchant hosting requires a fresh database and initial administrator password",
            );
          const { salt, digest } = await passwordCredentials(profile.password);
          await client.query(
            "INSERT INTO members(login,tenant,role,salt,digest) VALUES($1,$2,'admin',$3,$4)",
            [profile.login, tenant, salt, digest],
          );
        }
        await client.query(
          "INSERT INTO hosted_profile(mode,tenant,provider_mode) VALUES($1,$2,$3)",
          [profile.mode, tenant, providerMode],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    if (typeof owner === "string") await pool.end();
  }
}
