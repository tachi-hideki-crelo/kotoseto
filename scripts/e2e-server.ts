import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// An isolated, disposable local environment. Never connects to Cloudflare resources.
mkdirSync("test-results", { recursive: true });
writeFileSync("test-results/server-errors.log", "");
const state = await mkdtemp(join(tmpdir(), "taskroom-e2e-"));
const noLocalVars = join(state, "e2e.env");
const cli = resolve("node_modules/wrangler/bin/wrangler.js");
const config = ["--config", "apps/server/wrangler.test.jsonc"];
const portInput = process.env.E2E_PORT ?? "8788";
const port = String(Number(portInput));
if (!/^\d+$/.test(portInput) || Number(port) < 1024 || Number(port) > 65535)
  throw new Error("E2E_PORT must be a local unprivileged port");
let child: ChildProcess | undefined,
  stopping = false;
function run(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    child = spawn("node", [cli, ...args, ...config], {
      stdio: ["inherit", "inherit", "pipe"],
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: "false",
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
      },
    });
    child.stderr?.on("data", (data: Buffer) => {
      process.stderr.write(data);
      appendFileSync("test-results/server-errors.log", data);
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 || stopping
        ? resolve()
        : reject(new Error(`Local test server exited with ${code}`)),
    );
  });
}
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    stopping = true;
    child?.kill(signal);
  });
try {
  // An explicit env file makes wrangler skip apps/server/.dev.vars and .env, so
  // a developer's local secrets cannot turn on real mail or other services here.
  writeFileSync(noLocalVars, "");
  await run([
    "d1",
    "migrations",
    "apply",
    "taskroom-e2e",
    "--local",
    "--persist-to",
    state,
  ]);
  await run([
    "d1",
    "execute",
    "taskroom-e2e",
    "--local",
    "--persist-to",
    state,
    "--file",
    "scripts/seed.sql",
  ]);
  await run([
    "d1",
    "execute",
    "taskroom-e2e",
    "--local",
    "--persist-to",
    state,
    "--file",
    "scripts/seed-hosts.sql",
  ]);
  await run([
    "d1",
    "execute",
    "taskroom-e2e",
    "--local",
    "--persist-to",
    state,
    "--file",
    "scripts/seed-guides.sql",
  ]);
  await run([
    "dev",
    "--port",
    port,
    "--ip",
    "127.0.0.1",
    "--inspector-port",
    "0",
    "--var",
    `APP_ORIGIN:http://127.0.0.1:${port}`,
    ...(process.env.E2E_PLAN_LIMITS === "1"
      ? [
          "--var",
          "PLAN_LIMITS_ENABLED:true",
          // Made up, so that Plus is on sale. A spec that reaches RevenueCat
          // has to answer in its place.
          "REVENUECAT_PROJECT_ID:fake-e2e-project",
          "REVENUECAT_WEB_KEY:rcb_fake_e2e_key",
          "REVENUECAT_SECRET_KEY:fake-e2e-secret",
        ]
      : []),
    "--env-file",
    noLocalVars,
    "--persist-to",
    state,
  ]);
} finally {
  await rm(state, { recursive: true, force: true });
}
