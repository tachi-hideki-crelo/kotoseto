import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { storageTotalLimit, totalUsageSql } from "../packages/api/src/storage";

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
    // A deletion queued before 0024: its size was never recorded.
    db.prepare(
      "INSERT INTO file_deletions(object_key,created_at) VALUES('legacy/queued','2026-09-07T00:00:00.000Z')",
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
    // Unknown sizes count as the largest possible attachment, so queued R2
    // objects never drop out of the app total.
    expect(
      await db
        .prepare(
          "SELECT size FROM file_deletions WHERE object_key='legacy/queued'",
        )
        .first(),
    ).toEqual({ size: 20971520 });
    await db.prepare("DELETE FROM attachments WHERE id='legacy-big'").run();
    await db.prepare("DELETE FROM storage_limits").run();
    await db
      .prepare("DELETE FROM file_deletions WHERE object_key='legacy/queued'")
      .run();
  });
});

describe("storage usage", () => {
  it("counts a queued deletion with no recorded size as the largest attachment", async () => {
    // An older Worker (between migration 0024 and the deploy) queues objects
    // without a size; files are never empty, so 0 means unknown.
    const total = async () =>
      (await db.prepare(`SELECT ${totalUsageSql} AS t`).first<{ t: number }>())
        ?.t ?? 0;
    const before = await total();
    await db
      .prepare(
        "INSERT INTO file_deletions(object_key,created_at) VALUES('old-worker/queued',?)",
      )
      .bind(new Date().toISOString())
      .run();
    try {
      expect((await total()) - before).toBe(20971520);
    } finally {
      await db
        .prepare(
          "DELETE FROM file_deletions WHERE object_key='old-worker/queued'",
        )
        .run();
    }
  });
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
  it("rejects exponent, trailing-garbage and padded values only when they are not plain integers", () => {
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "1e9" })).toBe(
      107374182400,
    );
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: "12abc" })).toBe(
      107374182400,
    );
    expect(storageTotalLimit({ STORAGE_TOTAL_LIMIT_BYTES: " 5 " })).toBe(5);
  });
});

/** A PDF-signed body of exactly `size` bytes (at least the 9-byte header). */
const pdf = (size: number) => `%PDF-1.7\n${"x".repeat(Math.max(0, size - 9))}`;
const id = () => crypto.randomUUID();
const hostUsed = async () => (await owner.storage.usage()).usedBytes;
const totalUsed = async () =>
  Number(
    (
      await db
        .prepare(
          "SELECT (SELECT COALESCE(SUM(size),0) FROM attachments)+(SELECT COALESCE(SUM(size),0) FROM profile_avatars)+(SELECT COALESCE(SUM(size),0) FROM file_deletions WHERE NOT EXISTS(SELECT 1 FROM attachments a WHERE a.object_key=file_deletions.object_key)) AS t",
        )
        .first<{ t: number }>()
    )?.t,
  );
const setHostLimit = (bytes: number) =>
  db
    .prepare(
      "INSERT INTO storage_limits(user_id,bytes,updated_at) VALUES('demo-owner',?,'2026-10-30T00:00:00.000Z') ON CONFLICT(user_id) DO UPDATE SET bytes=excluded.bytes",
    )
    .bind(bytes)
    .run();
const resetLimits = async () => {
  await db.prepare("DELETE FROM storage_limits").run();
  await db
    .prepare("DELETE FROM attachments WHERE project_id='project-web'")
    .run();
  await db.prepare("DELETE FROM attachments WHERE id LIKE 'dummy-%'").run();
  await db.prepare("DELETE FROM file_deletions").run();
};

describe("per-host upload limits", () => {
  afterEach(resetLimits);

  it("accepts an upload that exactly reaches the host limit and rejects one byte more", async () => {
    await setHostLimit((await hostUsed()) + 100);
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
    const over = await upload(id(), "project-web", "demo-owner", pdf(10));
    expect(over.status).toBe(403);
    const text = await over.text();
    expect(text).toContain("添付の容量が上限（");
  });
  it("rejects exactly one byte over the host limit", async () => {
    await setHostLimit((await hostUsed()) + 99);
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(403);
  });
  it("charges a member's upload to the host and shows the member message", async () => {
    await setHostLimit((await hostUsed()) + 50);
    const res = await upload(id(), "project-web", "demo-member", pdf(100));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain(
      "このプロジェクトのホストの添付の容量が上限に達しています",
    );
  });
  it("replays an already reserved upload ID even when the host is at the limit", async () => {
    const uploadId = id();
    await setHostLimit((await hostUsed()) + 100);
    expect(
      (await upload(uploadId, "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
    expect(
      (await upload(uploadId, "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
  });
  it("frees space when an attachment is deleted", async () => {
    const first = id();
    await setHostLimit((await hostUsed()) + 100);
    expect(
      (await upload(first, "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(403);
    const before = await hostUsed();
    await db.prepare("DELETE FROM attachments WHERE id=?").bind(first).run();
    expect(await hostUsed()).toBe(before - 100);
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
  });
  it("stops counting an attachment toward the host as soon as it is unlinked and older than a day", async () => {
    const linked = id();
    await setHostLimit((await hostUsed()) + 100);
    expect(
      (await upload(linked, "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
    await db
      .prepare(
        "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES(?,'task','task-wireframe')",
      )
      .bind(linked)
      .run();
    await db
      .prepare(
        "UPDATE attachments SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?",
      )
      .bind(linked)
      .run();
    const before = await hostUsed();
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(403);
    // Removing it from the task deletes the link, as task.update does.
    await db
      .prepare("DELETE FROM attachment_links WHERE attachment_id=?")
      .bind(linked)
      .run();
    expect(await hostUsed()).toBe(before - 100);
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
  });
  it("keeps counting a fresh unlinked upload toward the host and the app total", async () => {
    const before = await hostUsed();
    const total = await totalUsed();
    expect(
      (await upload(id(), "project-web", "demo-owner", pdf(100))).status,
    ).toBe(200);
    expect(await hostUsed()).toBe(before + 100);
    expect(await totalUsed()).toBe(total + 100);
  });
  it("still counts unlinked old attachments toward the app total until cleanup", async () => {
    await setHostLimit(10 * 1073741824);
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('dummy-stale','project-private','demo-outsider','d.bin','application/octet-stream',?,'dummy/stale','h',1,'2026-01-01T00:00:00.000Z')",
      )
      .bind(1000000 - (await totalUsed()))
      .run();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await upload(id(), "project-web", "demo-owner", pdf(10));
      expect(res.status).toBe(403);
      expect(await res.text()).toContain(
        "現在アップロードを受け付けられません",
      );
    } finally {
      log.mockRestore();
    }
  });
  it("keeps counting a deleted project's attachments until the deletion job removes them", async () => {
    await setHostLimit(10 * 1073741824);
    const { id: projectId } = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "容量の検証",
      color: "#6686b0",
      operationId: id(),
    });
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('dummy-del',?,'demo-owner','d.bin','application/octet-stream',500,'dummy/del','h',1,'2026-10-30T00:00:00.000Z')",
      )
      .bind(projectId)
      .run();
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('dummy-fill','project-private','demo-outsider','d.bin','application/octet-stream',?,'dummy/fill','h',1,'2026-10-30T00:00:00.000Z')",
      )
      .bind(1000000 - (await totalUsed()))
      .run();
    const refused = async () => {
      const res = await upload(id(), "project-web", "demo-owner", pdf(100));
      return { status: res.status, text: await res.text() };
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await refused()).status).toBe(403);
      await owner.projects.delete({ id: projectId, operationId: id() });
      expect(
        await db
          .prepare("SELECT object_key AS k, size FROM file_deletions")
          .all(),
      ).toMatchObject({ results: [{ k: "dummy/del", size: 500 }] });
      // The R2 object is still there, so the freed rows must not free capacity.
      const stillFull = await refused();
      expect(stillFull.status).toBe(403);
      expect(stillFull.text).toContain("現在アップロードを受け付けられません");
      await db.prepare("DELETE FROM file_deletions").run();
      expect((await refused()).status).toBe(200);
    } finally {
      log.mockRestore();
    }
  });
  it("blocks uploads to a project whose host cannot be determined", async () => {
    const res = await upload(
      id(),
      "project-two-admins",
      "demo-owner",
      pdf(100),
    );
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).toContain("ホストが決まっていない");
    expect(text).not.toContain("0MB");
  });
  it("enforces the total limit and logs it", async () => {
    await setHostLimit(10 * 1073741824);
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('dummy-total','project-private','demo-outsider','d.bin','application/octet-stream',?,'dummy/total','h',1,'2026-10-30T00:00:00.000Z')",
      )
      .bind(1000000 - (await totalUsed()))
      .run();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await upload(id(), "project-web", "demo-owner", pdf(10));
      expect(res.status).toBe(403);
      expect(await res.text()).toContain(
        "現在アップロードを受け付けられません",
      );
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({ event: "storage_total_limit" }),
      );
    } finally {
      log.mockRestore();
    }
  });
});
