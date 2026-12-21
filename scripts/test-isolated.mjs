import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const project = `rt-test-${randomUUID().slice(0, 12)}`;
const composeArgs = ["compose", "-p", project, "-f", "compose.test.yaml"];
function compose(args, capture = false) {
  const result = spawnSync("docker", [...composeArgs, ...args], {
    cwd: root, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error || result.status !== 0) throw new Error(`Docker Compose failed: ${args.join(" ")}`, { cause: result.error });
  return result.stdout;
}
function pnpm(args, env) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: root, env, stdio: "inherit",
  });
  if (result.error || result.status !== 0) throw new Error(`pnpm ${args.join(" ")} failed`, { cause: result.error });
}
try {
  compose(["up", "-d", "--wait"]);
  const address = compose(["port", "db", "5432"], true).trim();
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error("Expected a loopback test database port");
  const env = { ...process.env, DATABASE_URL: `postgres://rupeetrace:disposable-test-only@${address}/rupeetrace`, RUPEETRACE_ISOLATED_TEST: "1" };
  delete env.DATABASE_URL_FILE;
  pnpm(["db:migrate"], env);
  pnpm(["-r", "test"], env);
} finally {
  compose(["down", "--volumes", "--remove-orphans"]);
}
