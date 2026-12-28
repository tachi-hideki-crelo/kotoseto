import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import {
  Miniflare,
  type Request as RuntimeRequest,
  Response as RuntimeResponse,
} from "miniflare";
import type { AppRouterClient } from "../../packages/api/src/routers/index";

export async function startPlanWorker(
  options: {
    enabled?: boolean;
    vars?: Record<string, string>;
    // False leaves the database without a table.
    migrated?: boolean;
    // Answers the Worker's requests to other servers.
    outbound?: (request: Request) => Promise<Response>;
  } = {},
) {
  const { enabled = true, vars = {}, migrated = true, outbound } = options;
  const mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-plan-limits-test-secret",
      OWNER_EMAIL: "owner@example.test",
      ...(enabled ? { PLAN_LIMITS_ENABLED: "true" } : {}),
      ...vars,
    },
    ...(outbound && {
      outboundService: async (request: RuntimeRequest) => {
        const response = await outbound(
          new Request(request.url, {
            method: request.method,
            headers: [...request.headers],
            body: ["GET", "HEAD"].includes(request.method)
              ? undefined
              : await request.arrayBuffer(),
          }),
        );
        const body = response.body ? await response.arrayBuffer() : null;
        return new RuntimeResponse(body, {
          status: response.status,
          headers: [...response.headers],
        });
      },
    }),
  });
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const run = async (sql: string, separator: string) => {
    for (const statement of sql
      .split(separator)
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  };
  for (const file of (migrated ? await readdir("packages/db/migrations") : [])
    .filter((file) => file.endsWith(".sql"))
    .sort())
    await run(
      await readFile(`packages/db/migrations/${file}`, "utf8"),
      "--> statement-breakpoint",
    );
  if (migrated)
    for (const file of ["scripts/seed.sql", "scripts/seed-hosts.sql"])
      await run(await readFile(file, "utf8"), ";");

  const client = (user = "demo-owner"): AppRouterClient =>
    createORPCClient(
      new RPCLink({
        url: "http://localhost/api/rpc",
        fetch: async (request, init) => {
          const input = new Request(request, init);
          input.headers.set("Cookie", `taskroom_dev=${user}`);
          return mf.dispatchFetch(input.url, {
            method: input.method,
            headers: Object.fromEntries(input.headers),
            body:
              input.method === "GET" ? undefined : await input.arrayBuffer(),
          }) as unknown as Promise<Response>;
        },
      }),
    );
  // A PDF of exactly `size` bytes, so tests can fill a project's quota.
  const upload = (project: string, size: number, user = "demo-owner") => {
    const body = new Uint8Array(size);
    body.set(new TextEncoder().encode("%PDF-1.7\n").subarray(0, size));
    return mf.dispatchFetch(`http://localhost/api/files/${project}`, {
      method: "POST",
      headers: {
        Cookie: `taskroom_dev=${user}`,
        "Content-Type": "application/pdf",
        "X-Upload-Id": crypto.randomUUID(),
        "X-File-Name": "sample.pdf",
      },
      body,
    }) as unknown as Promise<Response>;
  };
  return { mf, db, client, upload, dispose: () => mf.dispose() };
}

export async function setPlus(
  db: D1Database,
  userId: string,
  over: {
    source?: "manual" | "revenuecat";
    active?: 0 | 1;
    expiresAt?: string | null;
  } = {},
) {
  const { source = "manual", active = 1, expiresAt = null } = over;
  await db
    .prepare(
      "INSERT OR REPLACE INTO subscriptions(user_id,source,active,expires_at,updated_at) VALUES(?,?,?,?,?)",
    )
    .bind(userId, source, active, expiresAt, new Date().toISOString())
    .run();
}

export async function clearPlus(db: D1Database, userId: string) {
  await db
    .prepare("DELETE FROM subscriptions WHERE user_id=?")
    .bind(userId)
    .run();
}

// The added users only fill member seats: the dev cookie signs in seeded demo
// users alone, so they cannot call the API.
export async function addUsers(
  db: D1Database,
  projectId: string,
  count: number,
): Promise<string[]> {
  const ids = Array.from(
    { length: count },
    () => `plan-user-${crypto.randomUUID()}`,
  );
  for (const id of ids)
    await db.batch([
      db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified) VALUES(?,?,?,1)",
        )
        .bind(id, "追加の利用者", `${id}@example.test`),
      db
        .prepare(
          "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) SELECT workspace_id,? FROM projects WHERE id=?",
        )
        .bind(id, projectId),
      db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'member')",
        )
        .bind(projectId, id),
    ]);
  return ids;
}
