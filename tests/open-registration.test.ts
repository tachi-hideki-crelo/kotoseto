import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { bootstrapWorkspace } from "../packages/api/src/services";

let mf: Miniflare, emptyDb: D1Database;
const op = () => crypto.randomUUID();
function client(user = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return mf.dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
const newcomer = client("demo-newcomer");
async function migrate(db: D1Database) {
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB", "EMPTY_DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-open-registration-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  emptyDb = (await mf.getD1Database("EMPTY_DB")) as unknown as D1Database;
  await migrate(db);
  await migrate(emptyDb);
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("open registration workspace", () => {
  it("adds a newly registered user to the main workspace without exposing other projects", async () => {
    const snapshot = await newcomer.snapshot();
    expect(snapshot.workspace?.id).toBe("workspace-main");
    expect(snapshot.projects).toEqual([]);
    const { id } = await newcomer.projects.create({
      workspaceId: "workspace-main",
      name: "はじめてのプロジェクト",
      color: "#62866b",
      operationId: op(),
    });
    expect((await newcomer.snapshot()).projects.map((p) => p.id)).toEqual([id]);
    expect((await newcomer.snapshot()).people.map((p) => p.id)).toEqual([
      "demo-newcomer",
    ]);
  });
  it("does nothing for a non-owner while the main workspace does not exist", async () => {
    const ctx = {
      env: { DB: emptyDb, OWNER_EMAIL: "owner@example.test" },
      user: { id: "first-user", email: "first@example.test" },
    } as unknown as Context;
    await expect(bootstrapWorkspace(ctx)).resolves.toBeUndefined();
    expect(
      (
        await emptyDb
          .prepare("SELECT COUNT(*) AS n FROM workspace_members")
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});
