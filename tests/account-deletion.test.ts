import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";

let mf: Miniflare, db: D1Database;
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
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-account-deletion-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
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
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("deleted accounts", () => {
  it("rejects a deleted user's dev session", async () => {
    await db
      .prepare("UPDATE user SET deleted_at=? WHERE id='demo-leaver'")
      .bind(Date.now())
      .run();
    try {
      await expect(client("demo-leaver").snapshot()).rejects.toMatchObject({
        status: 401,
      });
    } finally {
      await db
        .prepare("UPDATE user SET deleted_at=NULL WHERE id='demo-leaver'")
        .run();
    }
    expect((await client("demo-leaver").snapshot()).workspace?.id).toBe(
      "workspace-main",
    );
  });
});
