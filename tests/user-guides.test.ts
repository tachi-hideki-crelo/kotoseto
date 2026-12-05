import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";

let mf: Miniflare, db: D1Database;
function client(user: string): AppRouterClient {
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
async function runFile(path: string, separator: string) {
  for (const statement of (await readFile(path, "utf8"))
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
}
const count = async (query: string) =>
  (await db.prepare(query).first<{ n: number }>())?.n;

// A fresh database per test: the guide rows are the state under test.
beforeEach(async () => {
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
      BETTER_AUTH_SECRET: "local-only-guide-test-secret-not-a-production-key",
      OWNER_EMAIL: "owner@example.test",
    },
    outboundService: async () => new RuntimeResponse(null, { status: 404 }),
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    await runFile(`packages/db/migrations/${file}`, "--> statement-breakpoint");
  await runFile("scripts/seed.sql", ";");
});
afterEach(async () => {
  await mf?.dispose();
});

describe("welcome guide", () => {
  it("returns welcome=false for a user with no row, per platform", async () => {
    const first = client("demo-first");
    expect((await first.snapshot({ platform: "mobile" })).guides).toEqual({
      welcome: false,
    });
    expect((await first.snapshot()).guides).toEqual({ welcome: false });
  });

  it("returns welcome=true for the users seed-guides marks as seen", async () => {
    await runFile("scripts/seed-guides.sql", ";");
    expect((await client("demo-owner").snapshot()).guides).toEqual({
      welcome: true,
    });
    expect(
      (await client("demo-member").snapshot({ platform: "mobile" })).guides,
    ).toEqual({ welcome: true });
    // The first-run accounts stay unseen so the E2E can open the guide.
    expect((await client("demo-first").snapshot()).guides).toEqual({
      welcome: false,
    });
    expect((await client("demo-invitee").snapshot()).guides).toEqual({
      welcome: false,
    });
  });

  it("dismiss records only the given platform and is idempotent", async () => {
    const first = client("demo-first");
    for (let i = 0; i < 2; i++)
      expect(
        await first.guide.dismiss({ guide: "welcome", platform: "web" }),
      ).toEqual({ ok: true });
    expect((await first.snapshot()).guides).toEqual({ welcome: true });
    expect((await first.snapshot({ platform: "mobile" })).guides).toEqual({
      welcome: false,
    });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM user_guides WHERE user_id='demo-first'",
      ),
    ).toBe(1);
  });

  it("rejects unknown guide names and platforms", async () => {
    const first = client("demo-first");
    await expect(
      first.guide.dismiss({
        guide: "tour",
        platform: "web",
      } as unknown as Parameters<typeof first.guide.dismiss>[0]),
    ).rejects.toThrow();
    await expect(
      first.guide.dismiss({
        guide: "welcome",
        platform: "tablet",
      } as unknown as Parameters<typeof first.guide.dismiss>[0]),
    ).rejects.toThrow();
  });

  it("omits guides instead of failing when the table is missing", async () => {
    await db.prepare("DROP TABLE user_guides").run();
    const snapshot = await client("demo-owner").snapshot();
    expect(snapshot.user.id).toBe("demo-owner");
    expect(snapshot.guides).toBeUndefined();
  });

  it("account deletion removes the person's guide rows", async () => {
    const newcomer = client("demo-newcomer");
    await newcomer.guide.dismiss({ guide: "welcome", platform: "mobile" });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM user_guides WHERE user_id='demo-newcomer'",
      ),
    ).toBe(1);
    expect(
      await newcomer.account.delete({
        decisions: [],
        confirmation: "退会する",
        operationId: crypto.randomUUID(),
      }),
    ).toEqual({ deleted: true });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM user_guides WHERE user_id='demo-newcomer'",
      ),
    ).toBe(0);
  });
});
