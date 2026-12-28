import { randomUUID } from "node:crypto";
import { syncBankMovements } from "@rupeetrace/application";
import { withTransaction } from "@rupeetrace/database";
import type { Pool, PoolClient } from "pg";
import type { FastifyBaseLogger } from "fastify";
import {
  RazorpayApi,
  BankWindowTooLarge,
  razorpayConfig,
  razorpayBankConfig,
  indiaDate,
} from "./razorpay.js";
import { storeDispute } from "./routes/financialOperations.js";
import {
  processRazorpayInbox,
  syncCollectedPayments,
} from "./routes/razorpayRoutes.js";

type Job = "bank" | "disputes" | "payments";
type Factory = (
  cfg: NonNullable<ReturnType<typeof razorpayConfig>>,
) => RazorpayApi;
const dayMs = 86400000;
function addDays(date: string, days: number) {
  return new Date(Date.parse(date + "T00:00:00Z") + days * dayMs)
    .toISOString()
    .slice(0, 10);
}
function epoch(date: string, end = false) {
  return (
    Date.parse(date + (end ? "T23:59:59+05:30" : "T00:00:00+05:30")) / 1000
  );
}
// Keep the overlap for late transactions, but shrink dense windows before
// committing a cursor. A single oversized day must fail without skipping data.
export async function fetchBankWindow(
  api: RazorpayApi,
  account: string,
  from: string,
  today: string,
  previous: string | null = null,
) {
  const ends = new Set(
    [7, 3, 1, 0].map((days) => [addDays(from, days), today].sort()[0]!),
  );
  for (const through of ends) {
    // If the overlap alone fills the window, start at the next unprocessed day.
    if (previous && previous < today && through <= previous) {
      return fetchBankWindow(api, account, addDays(previous, 1), today);
    }
    try {
      const movements = await api.bankTransactions(
        account,
        epoch(from),
        epoch(through, true),
      );
      return { through, movements };
    } catch (error) {
      if (!(error instanceof BankWindowTooLarge) || through === from)
        throw error;
    }
  }
  throw new Error("No bank statement window available");
}

export async function runGatewaySyncCycle(
  pool: Pool,
  factory: Factory = (cfg) => new RazorpayApi(cfg),
  env = process.env,
) {
  const cfg = razorpayConfig(env);
  if (!cfg || env.RAZORPAY_SYNC_ENABLED !== "true")
    return { completed: 0, failed: 0 };
  const ctx = { tenant: cfg.tenant, actor: "scheduler:gateway" };
  const bank = razorpayBankConfig(env);
  const jobs: Job[] = bank
    ? ["bank", "disputes", "payments"]
    : ["disputes", "payments"];
  let completed = 0,
    failed = 0;
  const tx = <T>(fn: (client: PoolClient) => Promise<T>) =>
    withTransaction(pool, ctx, { write: true }, fn);
  for (const job of jobs) {
    const token = randomUUID();
    const claimed = await tx(async (client) => {
      await client.query(
        "INSERT INTO gateway_sync_state(job) VALUES($1) ON CONFLICT(tenant,job) DO NOTHING",
        [job],
      );
      return (
        await client.query<{ bank_cursor: string | null }>(
          `UPDATE gateway_sync_state SET lease_token=$2,lease_until=now()+interval '15 minutes'
        WHERE job=$1 AND next_at<=now() AND (lease_until IS NULL OR lease_until<=now()) RETURNING bank_cursor::text`,
          [job, token],
        )
      ).rows[0];
    });
    if (!claimed) continue;
    let cursor: string | null = null;
    try {
      const finish = async (client: PoolClient) => {
        const updated = await client.query(
          `UPDATE gateway_sync_state SET last_success=now(),next_at=now()+interval '15 minutes',lease_token=NULL,lease_until=NULL,failures=0,last_error=NULL,bank_cursor=coalesce($3::date,bank_cursor) WHERE job=$1 AND lease_token=$2`,
          [job, token, cursor],
        );
        if (!updated.rowCount) throw new Error("Synchronization lease lost");
      };
      const ensureLease = async (client: PoolClient) => {
        const row = await client.query(
          "SELECT 1 FROM gateway_sync_state WHERE job=$1 AND lease_token=$2 AND lease_until>now() FOR UPDATE",
          [job, token],
        );
        if (!row.rowCount) throw new Error("Synchronization lease lost");
      };
      if (job === "bank" && bank) {
        const today = indiaDate(Math.floor(Date.now() / 1000));
        const initial = env.RAZORPAY_SYNC_FROM;
        if (
          initial &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(initial) ||
            !Number.isFinite(Date.parse(initial)) ||
            new Date(Date.parse(initial)).toISOString().slice(0, 10) !==
              initial ||
            initial > today)
        )
          throw new Error("Invalid bank synchronization start date");
        const from = claimed.bank_cursor
          ? addDays(claimed.bank_cursor, -1)
          : (initial ?? addDays(today, -1));
        const { through, movements } = await fetchBankWindow(
          factory(bank),
          bank.account,
          from,
          today,
          claimed.bank_cursor,
        );
        cursor = through;
        await tx(async (client) => {
          await ensureLease(client);
          await syncBankMovements(client, movements);
          await finish(client);
        });
      } else if (job === "disputes") {
        const disputes = await factory(cfg).listDisputes();
        await tx(async (client) => {
          await ensureLease(client);
          for (const dispute of disputes) await storeDispute(client, dispute);
          await finish(client);
        });
      } else {
        // Payment and refund writes are independently replay-safe; the lease
        // prevents ordinary overlap, while a later retry can recover any partial run.
        await syncCollectedPayments(pool, ctx, factory(cfg));
        await tx(async (client) => {
          await ensureLease(client);
          await finish(client);
        });
      }
      completed++;
    } catch {
      failed++;
      await tx(async (client) => {
        await client.query(
          `UPDATE gateway_sync_state SET failures=failures+1,last_error='Provider or database synchronization failed',lease_token=NULL,lease_until=NULL,next_at=now()+make_interval(secs=>least(3600,60*power(2,least(failures,5))::integer)) WHERE job=$1 AND lease_token=$2`,
          [job, token],
        );
      });
    }
  }
  return { completed, failed };
}
export function startGatewaySync(
  pool: Pool,
  log: Pick<FastifyBaseLogger, "warn">,
) {
  const cfg = razorpayConfig();
  if (!cfg) return async () => {};
  let active: Promise<unknown> | undefined;
  let inbox: Promise<unknown> | undefined;
  let stopped = false;
  const tick = () => {
    if (stopped || active || process.env.RAZORPAY_SYNC_ENABLED !== "true")
      return;
    active = runGatewaySyncCycle(pool)
      .catch(() => log.warn("Gateway synchronization cycle failed"))
      .finally(() => {
        active = undefined;
      });
  };
  const tickInbox = () => {
    if (stopped || inbox) return;
    inbox = processRazorpayInbox(pool, cfg)
      .then((result) => {
        if (result.failed) log.warn("Razorpay webhook processing will retry");
      })
      .catch(() => log.warn("Razorpay webhook inbox cycle failed"))
      .finally(() => {
        inbox = undefined;
      });
  };
  const timer = setInterval(tick, 60_000);
  const inboxTimer = setInterval(tickInbox, 2_000);
  timer.unref();
  inboxTimer.unref();
  tick();
  tickInbox();
  return async () => {
    stopped = true;
    clearInterval(timer);
    clearInterval(inboxTimer);
    if (active || inbox)
      await Promise.race([
        Promise.allSettled([active, inbox]),
        new Promise<void>((resolve) => setTimeout(resolve, 30000).unref()),
      ]);
  };
}
