import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { storageTotalLimit } from "../packages/api/src/storage";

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
const owner = client(),
  member = client("demo-member");
async function upload(
  id: string,
  project = "project-web",
  user = "demo-owner",
  body: string | Uint8Array = "%PDF-1.7\nexample",
  name = "sample.pdf",
) {
  return mf.dispatchFetch(`http://localhost/api/files/${project}`, {
    method: "POST",
    headers: {
      Cookie: `taskroom_dev=${user}`,
      "Content-Type": "application/pdf",
      "X-Upload-Id": id,
      "X-File-Name": encodeURIComponent(name),
    },
    body,
  });
}
async function run(sql: string, separator: string) {
  for (const statement of sql
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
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
      BETTER_AUTH_SECRET: "local-only-storage-limits-test-secret",
      OWNER_EMAIL: "owner@example.test",
      STORAGE_TOTAL_LIMIT_BYTES: "1000000",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const files = (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const apply = async (names: string[]) => {
    for (const file of names)
      await run(
        await readFile(`packages/db/migrations/${file}`, "utf8"),
        "--> statement-breakpoint",
      );
  };
  // Everything before 0024 runs first so the backfill sees legacy rows.
  await apply(files.filter((file) => file < "0024"));
  await run(await readFile("scripts/seed.sql", "utf8"), ";");
  await db.batch([
    db.prepare(
      "INSERT INTO projects(id,workspace_id,name,description,color,created_at) VALUES('project-two-admins','workspace-main','管理者が2人','','#6686b0','2026-09-05T00:00:00.000Z')",
    ),
    db.prepare(
      "INSERT INTO project_members(project_id,user_id,role) VALUES('project-two-admins','demo-owner','admin'),('project-two-admins','demo-member','admin')",
    ),
    db.prepare(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('legacy-big','project-web','demo-owner','big.bin','application/octet-stream',2147483648,'legacy/big','hash',1,'2026-09-06T00:00:00.000Z')",
    ),
  ]);
  await apply(files.filter((file) => file >= "0024"));
});
afterAll(async () => {
  await mf?.dispose();
});

describe("storage limit migration", () => {
  it("backfills hosts, keeps ambiguous projects hostless and raises heavy users' limits", async () => {
    const host = (id: string) =>
      db
        .prepare("SELECT host_id AS h FROM projects WHERE id=?")
        .bind(id)
        .first<{ h: string | null }>();
    expect((await host("project-web"))?.h).toBe("demo-owner");
    expect((await host("project-private"))?.h).toBe("demo-outsider");
    expect((await host("project-two-admins"))?.h).toBeNull();
    expect(
      await db.prepare("SELECT user_id AS u, bytes FROM storage_limits").all(),
    ).toMatchObject({
      results: [{ u: "demo-owner", bytes: 5368709120 }],
    });
    await db.prepare("DELETE FROM attachments WHERE id='legacy-big'").run();
    await db.prepare("DELETE FROM storage_limits").run();
  });
});

describe("storage usage", () => {
  it("counts every attachment in projects the user hosts, including members' uploads", async () => {
    const body = `%PDF-1.7\n${"x".repeat(1000)}`;
    const response = await upload(
      crypto.randomUUID(),
      "project-web",
      "demo-member",
      body,
    );
    expect(response.status).toBe(200);
    expect(await owner.storage.usage()).toMatchObject({
      limitBytes: 1073741824,
    });
    expect((await owner.storage.usage()).usedBytes).toBe(body.length);
    expect((await member.storage.usage()).usedBytes).toBe(0);
    await db
      .prepare("DELETE FROM attachments WHERE project_id='project-web'")
      .run();
  });
  it("falls back to 100GiB when the total limit setting is missing or invalid", () => {
    expect(storageTotalLimit({})).toBe(107374182400);
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "-1" })).toBe(
      107374182400,
    );
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "1000000" })).toBe(
      1000000,
    );
  });
});
