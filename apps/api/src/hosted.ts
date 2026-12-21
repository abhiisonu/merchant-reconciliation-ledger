import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Pool } from "pg";

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
function servicePassword(value: string | undefined) {
  if (!value || value.length < 32) return undefined;
  return /^[a-f0-9]{48,128}$/.test(value) ? value : createHash("sha256").update(value).digest("hex");
}
const apiPassword = servicePassword(process.env.DEMO_API_PASSWORD);
const workerPassword = servicePassword(process.env.DEMO_WORKER_PASSWORD);
if (!ownerUrl || !apiPassword || !workerPassword ||
    !/^[a-f0-9]{48,128}$/.test(apiPassword) || !/^[a-f0-9]{48,128}$/.test(workerPassword) ||
    apiPassword === workerPassword) throw new Error("Configure a migration URL and distinct generated service secrets.");

const baseEnv = {...process.env};
delete baseEnv.MIGRATION_DATABASE_URL;
delete baseEnv.DEMO_API_PASSWORD;
delete baseEnv.DEMO_WORKER_PASSWORD;
delete baseEnv.DATABASE_URL_FILE;
function child(path: string, env: NodeJS.ProcessEnv) {
  return spawn(process.execPath,[path],{env,stdio:"inherit"});
}
const migration = child("apps/api/dist/migrate.js",{...baseEnv,DATABASE_URL:ownerUrl});
await new Promise<void>((resolve,reject)=>{
  migration.once("error",reject);
  migration.once("exit",code=>code===0?resolve():reject(new Error("Migration failed")));
});
const pool = new Pool({connectionString:ownerUrl,max:1});
try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(7132403)");
    for (const [login,role,password] of [
      ["merchant_api_login","merchant_api",apiPassword],
      ["merchant_worker_login","merchant_worker",workerPassword],
    ] as const) {
      const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1",[login]);
      // Role names are static and passwords constrained to hexadecimal above.
      if (!exists.rowCount) await client.query(`CREATE ROLE ${login} LOGIN INHERIT IN ROLE ${role} PASSWORD '${password}'`);
    }
    await client.query("COMMIT");
  } catch(err) { await client.query("ROLLBACK"); throw err; }
  finally {client.release();}
} finally { await pool.end(); }
function serviceUrl(login:string,password:string) {
  const url=new URL(ownerUrl!);
  url.username=login;url.password=password;
  return url.href;
}
const common={...baseEnv, PUBLIC_DEMO_MODE:"true", DEMO_MODE:"false",COOKIE_SECURE:"true"};
const worker=child("apps/worker/dist/worker.js",{...common,DATABASE_URL:serviceUrl("merchant_worker_login",workerPassword),
  WORKER_CONCURRENCY:"1",WORKER_POLL_MS:"5000"});
const api=child("apps/api/dist/server.js",{...common,DATABASE_URL:serviceUrl("merchant_api_login",apiPassword),HOST:"0.0.0.0"});
let stopping=false;
function stop(code:number) {
  if(stopping)return;
  stopping=true;
  worker.kill("SIGTERM");api.kill("SIGTERM");
  process.exitCode=code;
}
for(const processChild of [worker,api]){
  processChild.once("error",()=>stop(1));
  processChild.once("exit",code=>stop(code??1));
}
process.on("SIGTERM",()=>stop(0));
process.on("SIGINT",()=>stop(0));
