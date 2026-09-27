import { readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { DEFAULT_LAYOUT, MAX_FILE_SIZE } from "../packages/shared/src/index";

let mf: Miniflare;
let db: D1Database;
const op = () => crypto.randomUUID();
const defaults = {
  title: "テスト用タスク",
  description: "説明",
  status: "todo" as const,
  priority: "medium" as const,
  assigneeId: null,
  dueDate: null,
  dueAt: null,
  attachmentIds: [] as string[],
};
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
  member = client("demo-member"),
  outsider = client("demo-outsider");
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
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB", "RESTORE_DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-not-a-production-secret-taskroom-test",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const migration = await readFile(
    "packages/db/migrations/0001_initial.sql",
    "utf8",
  );
  for (const statement of migration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  const seed = await readFile("scripts/seed.sql", "utf8");
  for (const statement of seed
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  const retentionMigration = await readFile(
    "packages/db/migrations/0002_attachment_retention.sql",
    "utf8",
  );
  for (const statement of retentionMigration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("server authorization and input boundaries", () => {
  it("only returns projects, tasks, messages and people belonging to the current user", async () => {
    const a = await owner.snapshot(),
      b = await outsider.snapshot();
    expect(a.tasks.some((t) => t.id === "task-secret")).toBe(false);
    expect(a.projects).toHaveLength(3);
    expect(a.people.every((p) => p.id !== "demo-outsider")).toBe(true);
    expect(b.projects.map((p) => p.id)).toEqual(["project-private"]);
  });
  it("rejects anonymous, foreign projects, foreign tasks and non-admin changes", async () => {
    await expect(client("logged-out").snapshot()).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      outsider.tasks.create({
        ...defaults,
        projectId: "project-web",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      outsider.tasks.update({
        ...defaults,
        id: "task-wireframe",
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      member.projects.update({
        id: "project-web",
        name: "changed",
        description: "",
        color: "#000000",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        assigneeId: "demo-outsider",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("rejects invalid input, untrusted origins and production development sessions", async () => {
    await expect(
      owner.tasks.create({
        ...defaults,
        title: "",
        projectId: "project-web",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const csrf = await mf.dispatchFetch("http://localhost/api/dev/session", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ userId: "demo-owner" }),
    });
    expect(csrf.status).toBe(403);
    const nonlocal = await mf.dispatchFetch(
      "https://public.example/api/dev/session",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "demo-owner" }),
      },
    );
    expect(nonlocal.status).toBe(404);
    const malformed = await mf.dispatchFetch(
      "http://localhost/api/files/%3Cbad%3E",
      { headers: { Cookie: "taskroom_dev=demo-owner" } },
    );
    expect(malformed.status).toBe(400);
  });
});

describe("atomic writes, optimistic versions and idempotency", () => {
  it("replays an identical create once and rejects operation ID reuse with different content", async () => {
    const input = { ...defaults, projectId: "project-web", operationId: op() };
    const first = await owner.tasks.create(input),
      second = await owner.tasks.create(input);
    expect(second.id).toBe(first.id);
    await expect(
      owner.tasks.create({ ...input, title: "different" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await owner.snapshot()).tasks.filter((t) => t.id === first.id),
    ).toHaveLength(1);
  });
  it("accepts one concurrent edit, rolls the other back and preserves the successful result", async () => {
    const task = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      operationId: op(),
    });
    const results = await Promise.allSettled([
      owner.tasks.update({
        ...defaults,
        id: task.id,
        version: 1,
        title: "first edit",
        operationId: op(),
      }),
      member.tasks.update({
        ...defaults,
        id: task.id,
        version: 1,
        title: "second edit",
        operationId: op(),
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    expect(failed.reason.status).toBe(409);
    const saved = (await owner.snapshot()).tasks.find((t) => t.id === task.id);
    expect(saved?.version).toBe(2);
    expect(["first edit", "second edit"]).toContain(saved?.title);
  });
  it("replays an update and a delete without repeating writes", async () => {
    const task = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      operationId: op(),
    });
    const input = {
      ...defaults,
      id: task.id,
      version: 1,
      title: "saved",
      operationId: op(),
    };
    expect(await owner.tasks.update(input)).toEqual(
      await owner.tasks.update(input),
    );
    const removal = { id: task.id, version: 2, operationId: op() };
    expect(await owner.tasks.delete(removal)).toEqual(
      await owner.tasks.delete(removal),
    );
  });
  it("keeps each user's page layout separate and detects stale or fabricated versions", async () => {
    await expect(
      owner.layout.save({
        workspaceId: "workspace-main",
        layout: DEFAULT_LAYOUT,
        version: 12,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    const layout = { ...DEFAULT_LAYOUT, theme: "light" as const };
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout,
      version: 0,
      operationId: op(),
    });
    await expect(
      owner.layout.save({
        workspaceId: "workspace-main",
        layout,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await owner.snapshot()).layout.theme).toBe("light");
    expect((await member.snapshot()).layout.theme).toBe("system");
    await expect(
      outsider.layout.save({
        workspaceId: "workspace-main",
        layout,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("private files and chat-to-task conversion", () => {
  it("validates signatures, actual byte size, permissions and upload identity", async () => {
    expect((await upload(op(), "project-web", "demo-outsider")).status).toBe(
      403,
    );
    expect(
      (
        await upload(
          op(),
          "project-web",
          "demo-owner",
          "<script>alert(1)</script>",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await upload(
          op(),
          "project-web",
          "demo-owner",
          new Uint8Array(MAX_FILE_SIZE + 1),
        )
      ).status,
    ).toBe(413);
    const exactLimit = new Uint8Array(MAX_FILE_SIZE);
    exactLimit.set(new TextEncoder().encode("%PDF-1.7\n"));
    expect(
      (await upload(op(), "project-web", "demo-owner", exactLimit)).status,
    ).toBe(200);
    const id = op();
    expect((await upload(id)).status).toBe(200);
    expect((await upload(id)).status).toBe(200);
    expect(
      (await upload(id, "project-web", "demo-owner", "%PDF-1.7\nother")).status,
    ).toBe(409);
    expect(
      (
        await upload(
          id,
          "project-web",
          "demo-owner",
          "%PDF-1.7\nexample",
          "other.pdf",
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await mf.dispatchFetch(`http://localhost/api/files/${id}`, {
          headers: { Cookie: "taskroom_dev=demo-outsider" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await mf.dispatchFetch(`http://localhost/api/files/${id}`, {
          headers: { Cookie: "taskroom_dev=demo-member" },
        })
      ).status,
    ).toBe(403);
    const own = await mf.dispatchFetch(`http://localhost/api/files/${id}`, {
      headers: { Cookie: "taskroom_dev=demo-owner" },
    });
    expect(own.headers.get("Content-Disposition")).toContain("attachment;");
    expect(own.headers.get("Cache-Control")).toContain("no-store");
    expect(await own.text()).toBe("%PDF-1.7\nexample");
  });
  it("converts a message once even concurrently, carries attachments and retains independent content", async () => {
    const fileId = op();
    await upload(fileId);
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "相談から作るタスク",
      mentions: ["demo-member"],
      attachmentIds: [fileId],
      operationId: op(),
    });
    const input = {
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
    };
    const [a, b] = await Promise.all([
      owner.tasks.create({ ...input, operationId: op() }),
      member.tasks.create({ ...input, operationId: op() }),
    ]);
    expect(a.id).toBe(b.id);
    const state = await owner.snapshot();
    expect(
      state.attachments
        .filter((f) => f.id === fileId)
        .map((f) => f.targetType)
        .sort(),
    ).toEqual(["message", "task"]);
    expect(state.messages.find((m) => m.id === message.id)?.taskId).toBe(a.id);
    await owner.messages.edit({
      id: message.id,
      version: 1,
      body: "投稿だけ編集",
      operationId: op(),
    });
    expect(
      (await owner.snapshot()).tasks.find((t) => t.id === a.id)?.description,
    ).toBe(defaults.description);
    expect(
      (await member.snapshot()).notifications.filter(
        (n) => n.messageId === message.id,
      ),
    ).toHaveLength(1);
  });
  it("rejects foreign, incomplete and over-limit attachments without creating partial tasks", async () => {
    const fileId = op();
    await upload(fileId, "project-private", "demo-outsider");
    await expect(
      owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        attachmentIds: [fileId],
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.messages.create({
        projectId: "project-web",
        body: "",
        mentions: [],
        attachmentIds: Array.from({ length: 6 }, op),
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const stale = op();
    await upload(stale);
    await db
      .prepare("UPDATE attachments SET ready=2 WHERE id=?")
      .bind(stale)
      .run();
    await expect(
      owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        attachmentIds: [stale],
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("invitations and real WebSocket synchronization", () => {
  it("rejects an outsider WebSocket and emits change signals only on authorized connections", async () => {
    const blocked = await mf.dispatchFetch(
      "http://localhost/api/sync?projectId=project-web",
      {
        headers: { Upgrade: "websocket", Cookie: "taskroom_dev=demo-outsider" },
      },
    );
    expect(blocked.status).toBe(403);
    const connected = await mf.dispatchFetch(
      "http://localhost/api/sync?projectId=project-web",
      { headers: { Upgrade: "websocket", Cookie: "taskroom_dev=demo-member" } },
    );
    expect(connected.status).toBe(101);
    const socket = connected.webSocket;
    expect(socket).toBeTruthy();
    socket?.accept();
    const received = new Promise<string>((resolve) =>
      socket?.addEventListener("message", (e) => resolve(String(e.data)), {
        once: true,
      }),
    );
    await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      operationId: op(),
    });
    expect(JSON.parse(await received)).toEqual({
      type: "changed",
      projectId: "project-web",
    });
    socket?.close();
  });
  it("still notifies live peers when another sync socket has closed", async () => {
    const headers = {
      Upgrade: "websocket",
      Cookie: "taskroom_dev=demo-member",
    };
    const stale = await mf.dispatchFetch(
      "http://localhost/api/sync?projectId=project-web",
      { headers },
    );
    const live = await mf.dispatchFetch(
      "http://localhost/api/sync?projectId=project-web",
      { headers },
    );
    expect(stale.status).toBe(101);
    expect(live.status).toBe(101);
    stale.webSocket?.accept();
    live.webSocket?.accept();
    stale.webSocket?.close();
    const received = new Promise<string>((resolve) =>
      live.webSocket?.addEventListener("message", (event) =>
        resolve(String(event.data)),
      ),
    );
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      operationId: op(),
    });
    expect(created.id).toBeTruthy();
    expect(JSON.parse(await received)).toEqual({
      type: "changed",
      projectId: "project-web",
    });
    live.webSocket?.close();
  });
  it("binds invitations to email and expiry, and prevents removed members using their old invite", async () => {
    const project = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "招待テスト",
      description: "",
      color: "#62866b",
      operationId: op(),
    });
    const invite = await owner.invitations.create({
      projectId: project.id,
      email: "member@example.test",
      operationId: op(),
    });
    const token = new URL(invite.url).hash.slice(8);
    await expect(
      outsider.invitations.accept({ token, operationId: op() }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      (await member.invitations.accept({ token, operationId: op() })).projectId,
    ).toBe(project.id);
    await owner.projects.removeMember({
      projectId: project.id,
      userId: "demo-member",
      operationId: op(),
    });
    await expect(
      member.invitations.accept({ token, operationId: op() }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      member.tasks.create({
        ...defaults,
        projectId: project.id,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    const expired = await owner.invitations.create({
      projectId: project.id,
      email: "member@example.test",
      operationId: op(),
    });
    await db
      .prepare(
        "UPDATE invitations SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?",
      )
      .bind(expired.id)
      .run();
    await expect(
      member.invitations.accept({
        token: new URL(expired.url).hash.slice(8),
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("maintenance jobs and partial failures", () => {
  it("retains an upload reservation when both R2 upload and cleanup fail, then recovers", async () => {
    const { upload: uploadFile } = await import("../apps/server/src/files");
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const { createDb } = await import("../packages/db/src/index");
    const id = op(),
      bucket = await mf.getR2Bucket("FILES");
    const env = {
      DB: db,
      FILES: {
        put: async (key: string, bytes: Uint8Array) => {
          await bucket.put(key, bytes);
          throw new Error("simulated lost upload response");
        },
        delete: async () => {
          throw new Error("simulated cleanup outage");
        },
      },
    } as unknown as import("../packages/api/src/context").Env;
    const ctx = {
      env,
      db: createDb(env),
      user: {
        id: "demo-owner",
        name: "Owner",
        email: "owner@example.test",
        image: null,
      },
      local: true,
      waitUntil: () => undefined,
      request: new Request("http://localhost/api/files/project-web", {
        method: "POST",
        headers: {
          "X-Upload-Id": id,
          "X-File-Name": "test.pdf",
          "Content-Type": "application/pdf",
        },
        body: "%PDF-1.7\nexample",
      }),
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(uploadFile(ctx, "project-web")).rejects.toThrow(
        "simulated lost upload response",
      );
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("orphan_cleanup_failed"),
      );
    } finally {
      log.mockRestore();
    }
    expect(await bucket.get(`projects/project-web/${id}`)).not.toBeNull();
    expect(
      (
        await db
          .prepare("SELECT ready FROM attachments WHERE id=?")
          .bind(id)
          .first<{ ready: number }>()
      )?.ready,
    ).toBe(0);
    await db
      .prepare(
        "UPDATE attachments SET created_at='2020-01-01T00:00:00.000Z' WHERE id=?",
      )
      .bind(id)
      .run();
    await cleanupAttachments({
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env);
    expect(await bucket.get(`projects/project-web/${id}`)).toBeNull();
    expect(
      await db.prepare("SELECT 1 FROM attachments WHERE id=?").bind(id).first(),
    ).toBeNull();
  });
  it("creates due notifications once at Tokyo 09:00 and ignores completed tasks", async () => {
    const { reminders } = await import("../apps/server/src/jobs");
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      assigneeId: "demo-member",
      dueDate: "2026-10-05",
      operationId: op(),
    });
    const env = {
      DB: db,
      SYNC: await mf.getDurableObjectNamespace("SYNC"),
    } as unknown as import("../packages/api/src/context").Env;
    await reminders(env, new Date("2026-10-04T23:59:59Z"));
    expect(
      await db
        .prepare("SELECT 1 FROM notifications WHERE task_id=? AND kind='due'")
        .bind(created.id)
        .first(),
    ).toBeNull();
    await reminders(env, new Date("2026-10-05T00:00:00Z"));
    await reminders(env, new Date("2026-10-05T00:01:00Z"));
    expect(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS n FROM notifications WHERE task_id=? AND kind='due'",
          )
          .bind(created.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
    const done = await owner.tasks.create({
      ...defaults,
      status: "done",
      projectId: "project-web",
      assigneeId: "demo-member",
      dueDate: "2026-10-05",
      operationId: op(),
    });
    await reminders(env, new Date("2026-10-05T01:00:00Z"));
    expect(
      await db
        .prepare("SELECT 1 FROM notifications WHERE task_id=? AND kind='due'")
        .bind(done.id)
        .first(),
    ).toBeNull();
  });
  it("removes abandoned files while retaining linked files and retrying R2 failures", async () => {
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const linked = op(),
      orphan = op();
    await upload(linked);
    await upload(orphan);
    await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      attachmentIds: [linked],
      operationId: op(),
    });
    await db
      .prepare(
        "UPDATE attachments SET created_at='2020-01-01T00:00:00.000Z' WHERE id IN (?,?)",
      )
      .bind(linked, orphan)
      .run();
    const bucket = await mf.getR2Bucket("FILES");
    const failedEnv = {
      DB: db,
      FILES: {
        delete: async () => {
          throw new Error("simulated R2 outage");
        },
      },
    } as unknown as import("../packages/api/src/context").Env;
    await expect(cleanupAttachments(failedEnv)).rejects.toThrow(
      "AttachmentCleanupFailed",
    );
    expect(
      (
        await db
          .prepare("SELECT ready FROM attachments WHERE id=?")
          .bind(orphan)
          .first<{ ready: number }>()
      )?.ready,
    ).toBe(2);
    await cleanupAttachments({
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env);
    expect(await bucket.get(`projects/project-web/${orphan}`)).toBeNull();
    expect(await bucket.get(`projects/project-web/${linked}`)).not.toBeNull();
    expect(
      await db
        .prepare("SELECT 1 FROM attachments WHERE id=?")
        .bind(orphan)
        .first(),
    ).toBeNull();
  });
  it("rolls back operations and links if an attachment is claimed after pre-validation", async () => {
    const { atomic, sql, writeGuard } = await import(
      "../packages/api/src/services"
    );
    const { createDb } = await import("../packages/db/src/index");
    const file = op();
    await upload(file);
    await db
      .prepare("UPDATE attachments SET ready=2 WHERE id=?")
      .bind(file)
      .run();
    const env = { DB: db } as import("../packages/api/src/context").Env;
    const ctx = {
      env,
      db: createDb(env),
      user: {
        id: "demo-owner",
        name: "Owner",
        email: "owner@example.test",
        image: null,
      },
      local: true,
      request: new Request("http://localhost"),
      waitUntil: () => undefined,
    };
    const operationId = op();
    await expect(
      atomic(
        ctx,
        "race-test",
        { operationId },
        writeGuard(ctx, "project-web", [file]),
        { ok: true },
        [
          sql(
            ctx,
            "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES(?,'task','should-not-exist')",
            file,
          ),
        ],
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await db
        .prepare("SELECT 1 FROM operations WHERE id=?")
        .bind(operationId)
        .first(),
    ).toBeNull();
    expect(
      await db
        .prepare("SELECT 1 FROM attachment_links WHERE attachment_id=?")
        .bind(file)
        .first(),
    ).toBeNull();
  });
});

describe("attachment retention", () => {
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  it("backfills the completion time of existing completed tasks", async () => {
    const task = await db
      .prepare(
        "SELECT updated_at AS updatedAt,completed_at AS completedAt FROM tasks WHERE id='task-design'",
      )
      .first<{ updatedAt: string; completedAt: string | null }>();
    expect(task?.completedAt).toBe(task?.updatedAt);
  });

  it("expires chat files after seven days without deleting the message", async () => {
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const bucket = await mf.getR2Bucket("FILES");
    const fileId = op();
    expect((await upload(fileId)).status).toBe(200);
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "保存期間を確認する投稿",
      mentions: [],
      attachmentIds: [fileId],
      operationId: op(),
    });
    await db
      .prepare("UPDATE messages SET created_at=? WHERE id=?")
      .bind(daysAgo(8), message.id)
      .run();
    await db
      .prepare("UPDATE attachments SET created_at=? WHERE id=?")
      .bind(daysAgo(8), fileId)
      .run();
    expect((await owner.messages.get({ id: message.id })).attachments).toEqual(
      [],
    );
    expect(
      (await owner.snapshot()).messages.some((item) => item.id === message.id),
    ).toBe(true);
    expect(
      (await owner.snapshot()).attachments.some((item) => item.id === fileId),
    ).toBe(false);
    for (const user of ["demo-owner", "demo-member"]) {
      expect(
        (
          await mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
            headers: { Cookie: `taskroom_dev=${user}` },
          })
        ).status,
      ).toBe(403);
    }
    await expect(
      owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        attachmentIds: [fileId],
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await cleanupAttachments({
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).toBeNull();
    expect(
      await db
        .prepare("SELECT 1 FROM attachments WHERE id=?")
        .bind(fileId)
        .first(),
    ).toBeNull();
  });

  it("keeps task files until seven days after completion, including edits and reopen", async () => {
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const bucket = await mf.getR2Bucket("FILES");
    const fileId = op();
    await upload(fileId);
    const task = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      attachmentIds: [fileId],
      operationId: op(),
    });
    await db
      .prepare("UPDATE attachments SET created_at=? WHERE id=?")
      .bind(daysAgo(8), fileId)
      .run();
    const env = {
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env;
    await cleanupAttachments(env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).not.toBeNull();

    await owner.tasks.update({
      ...defaults,
      id: task.id,
      version: 1,
      status: "done",
      attachmentIds: [fileId],
      operationId: op(),
    });
    const completed = await db
      .prepare("SELECT completed_at AS completedAt FROM tasks WHERE id=?")
      .bind(task.id)
      .first<{ completedAt: string | null }>();
    expect(completed?.completedAt).not.toBeNull();
    await owner.tasks.update({
      ...defaults,
      id: task.id,
      version: 2,
      status: "done",
      description: "完了後に本文を編集",
      attachmentIds: [fileId],
      operationId: op(),
    });
    expect(
      (
        await db
          .prepare("SELECT completed_at AS completedAt FROM tasks WHERE id=?")
          .bind(task.id)
          .first<{ completedAt: string | null }>()
      )?.completedAt,
    ).toBe(completed?.completedAt);
    await db
      .prepare("UPDATE tasks SET completed_at=? WHERE id=?")
      .bind(daysAgo(6), task.id)
      .run();
    await cleanupAttachments(env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).not.toBeNull();

    await owner.tasks.update({
      ...defaults,
      id: task.id,
      version: 3,
      status: "todo",
      attachmentIds: [fileId],
      operationId: op(),
    });
    expect(
      (
        await db
          .prepare("SELECT completed_at AS completedAt FROM tasks WHERE id=?")
          .bind(task.id)
          .first<{ completedAt: string | null }>()
      )?.completedAt,
    ).toBeNull();
    await cleanupAttachments(env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).not.toBeNull();

    await owner.tasks.update({
      ...defaults,
      id: task.id,
      version: 4,
      status: "done",
      attachmentIds: [fileId],
      operationId: op(),
    });
    await db
      .prepare("UPDATE tasks SET completed_at=? WHERE id=?")
      .bind(daysAgo(8), task.id)
      .run();
    const lateFileId = op();
    await upload(lateFileId);
    await expect(
      owner.tasks.update({
        ...defaults,
        id: task.id,
        version: 5,
        status: "done",
        attachmentIds: [lateFileId],
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      (await owner.snapshot()).attachments.some((item) => item.id === fileId),
    ).toBe(false);
    expect(
      (
        await mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
          headers: { Cookie: "taskroom_dev=demo-owner" },
        })
      ).status,
    ).toBe(403);
    await cleanupAttachments(env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).toBeNull();
  });

  it("expires only the chat link while a converted task is still open", async () => {
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const bucket = await mf.getR2Bucket("FILES");
    const fileId = op();
    await upload(fileId);
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "引き継ぐ資料",
      mentions: [],
      attachmentIds: [fileId],
      operationId: op(),
    });
    const task = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
      operationId: op(),
    });
    await db
      .prepare("UPDATE messages SET created_at=? WHERE id=?")
      .bind(daysAgo(8), message.id)
      .run();
    await db
      .prepare("UPDATE attachments SET created_at=? WHERE id=?")
      .bind(daysAgo(8), fileId)
      .run();
    await cleanupAttachments({
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env);
    expect((await owner.messages.get({ id: message.id })).attachments).toEqual(
      [],
    );
    expect(
      (await owner.snapshot()).attachments
        .filter((item) => item.id === fileId)
        .map((item) => [item.targetType, item.targetId]),
    ).toEqual([["task", task.id]]);
    expect(await bucket.get(`projects/project-web/${fileId}`)).not.toBeNull();
    expect(
      (
        await mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
          headers: { Cookie: "taskroom_dev=demo-member" },
        })
      ).status,
    ).toBe(200);
  });

  it("uses updated_at for completed tasks written during the migration rollout", async () => {
    const { cleanupAttachments } = await import("../apps/server/src/jobs");
    const bucket = await mf.getR2Bucket("FILES");
    const fileId = op();
    await upload(fileId);
    const task = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      status: "done",
      attachmentIds: [fileId],
      operationId: op(),
    });
    await db
      .prepare("UPDATE tasks SET completed_at=NULL,updated_at=? WHERE id=?")
      .bind(daysAgo(8), task.id)
      .run();
    await db
      .prepare("UPDATE attachments SET created_at=? WHERE id=?")
      .bind(daysAgo(8), fileId)
      .run();
    expect(
      (
        await mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
          headers: { Cookie: "taskroom_dev=demo-owner" },
        })
      ).status,
    ).toBe(403);
    await cleanupAttachments({
      DB: db,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env);
    expect(await bucket.get(`projects/project-web/${fileId}`)).toBeNull();
  });
});

describe("authentication, rate limit and backup verification", () => {
  it("asks Google to show the account chooser for an invited user", async () => {
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    const env = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.example.test",
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "test-only-google-secret",
    };
    const auth = createAuth(env, createDb(env));
    const response = await auth.api.signInSocial({
      body: { provider: "google", callbackURL: `${env.APP_ORIGIN}/` },
      headers: new Headers({ origin: env.APP_ORIGIN }),
    });
    if (!response.url) throw new Error("Google authorization URL missing");
    expect(new URL(response.url).searchParams.get("prompt")).toBe(
      "select_account",
    );
  });
  it("accepts only the native app callback scheme for Expo sign-in", async () => {
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    const env = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.example.test",
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "test-only-google-secret",
    };
    const auth = createAuth(env, createDb(env));
    const signIn = (callbackURL: string) =>
      auth.handler(
        new Request(`${env.APP_ORIGIN}/api/auth/sign-in/social`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "expo-origin": "kotoseto://",
          },
          body: JSON.stringify({ provider: "google", callbackURL }),
        }),
      );
    const native = await signIn("kotoseto:///");
    expect(native.status).toBe(200);
    expect(await native.text()).toContain("accounts.google.com");
    const foreign = await signIn("other-app:///");
    expect(foreign.status, await foreign.text()).toBe(403);
  });
  it("enforces invite-only registration for both owner and invited emails", async () => {
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    const env = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.example.test",
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      OWNER_EMAIL: "owner@example.test",
    };
    const auth = createAuth(env, createDb(env));
    const validateRegistration =
      auth.options.databaseHooks?.user?.create?.before;
    expect(validateRegistration).toBeTypeOf("function");
    const user = {
      id: op(),
      name: "New user",
      email: "uninvited@example.test",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await expect(validateRegistration?.(user)).rejects.toMatchObject({
      status: "FORBIDDEN",
    });
    await expect(
      validateRegistration?.({ ...user, email: "OWNER@example.test" }),
    ).resolves.toHaveProperty("data");
    await owner.invitations.create({
      projectId: "project-web",
      email: user.email,
      operationId: op(),
    });
    await expect(validateRegistration?.(user)).resolves.toHaveProperty("data");
  });
  it("never uses a development identity in production and limits repeated writes", async () => {
    const { isLocal, getIdentity, rateLimit } = await import(
      "../apps/server/src/security"
    );
    const env = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.example.test",
      BETTER_AUTH_SECRET: "",
    } as import("../packages/api/src/context").Env;
    const request = new Request("http://localhost/api/rpc", {
      headers: {
        Cookie: "taskroom_dev=demo-owner",
        "CF-Connecting-IP": "test-rate-ip",
      },
    });
    expect(isLocal(request, env)).toBe(false);
    expect(await getIdentity(request, env)).toBeNull();
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO request_limits(key,count,expires_at) VALUES(?,240,?)",
      )
      .bind(`test-rate-ip:${Math.floor(now / 60000)}`, now + 120000)
      .run();
    await expect(rateLimit(request, env)).rejects.toMatchObject({
      status: 429,
    });
  });
  it("validates oldest-message keyset and source lookup authorization", async () => {
    const stamp = "2025-01-01T00:00:00.000Z";
    await db.batch(
      Array.from({ length: 55 }, (_, i) =>
        db
          .prepare(
            "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,'project-web','demo-owner','old',?,?)",
          )
          .bind(`old-${String(i).padStart(3, "0")}`, stamp, stamp),
      ),
    );
    const first = await owner.messages.older({
      projectId: "project-web",
      before: "2025-01-02T00:00:00.000Z",
      beforeId: "z",
    });
    const second = await owner.messages.older({
      projectId: "project-web",
      before: first[0].createdAt,
      beforeId: first[0].id,
    });
    const initial = await owner.messages.older({ projectId: "project-web" });
    expect(initial).toHaveLength(50);
    await expect(
      outsider.messages.older({ projectId: "project-web" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(new Set([...first, ...second].map((m) => m.id)).size).toBe(55);
    expect((await owner.messages.get({ id: "old-000" })).message.body).toBe(
      "old",
    );
    await expect(
      outsider.messages.get({ id: "old-000" }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

it("stores private SQL backups, retains seven generations and restores to a fresh D1", async () => {
  const { backup } = await import("../apps/server/src/jobs");
  const bucket = await mf.getR2Bucket("BACKUPS");
  for (let day = 1; day <= 8; day++)
    await bucket.put(
      `daily/2020-01-${String(day).padStart(2, "0")}.sql`,
      "old backup",
    );
  const sql =
    (await readFile("packages/db/migrations/0001_initial.sql", "utf8")) +
    ";\n" +
    (await readFile("scripts/seed.sql", "utf8"));
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      if (String(input).includes("api.cloudflare.com"))
        return Response.json({
          success: true,
          result: {
            status: "complete",
            result: { signed_url: "https://backup.example.test/export.sql" },
          },
        });
      if (String(input) === "https://backup.example.test/export.sql")
        return new Response(sql);
      throw new Error("Unexpected backup destination");
    });
  try {
    await backup({
      BACKUPS: bucket,
      BACKUP_API_TOKEN: "test-only-placeholder",
      CLOUDFLARE_ACCOUNT_ID: "test-account",
      D1_DATABASE_ID: "test-db",
    } as unknown as import("../packages/api/src/context").Env);
    const objects = await bucket.list({ prefix: "daily/" });
    expect(objects.objects).toHaveLength(7);
    expect(objects.objects.map((o) => o.key)).not.toContain(
      "daily/2020-01-01.sql",
    );
    const saved = await bucket.get(
      `daily/${new Date().toISOString().slice(0, 10)}.sql`,
    );
    expect(saved).not.toBeNull();
    const restore = await mf.getD1Database("RESTORE_DB");
    for (const statement of ((await saved?.text()) ?? "")
      .replaceAll("--> statement-breakpoint", "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await restore.prepare(statement).run();
    expect(
      (
        await restore
          .prepare("SELECT COUNT(*) AS n FROM tasks")
          .first<{ n: number }>()
      )?.n,
    ).toBe(9);
    expect(
      (
        await restore
          .prepare(
            "SELECT COUNT(*) AS n FROM project_members WHERE project_id='project-web'",
          )
          .first<{ n: number }>()
      )?.n,
    ).toBe(2);
  } finally {
    fetchMock.mockRestore();
  }
});

it("streams multipart SQL backups across the 16MiB boundary", async () => {
  const { storeBackup } = await import("../apps/server/src/jobs");
  const bucket = await mf.getR2Bucket("BACKUPS");
  const end = new TextEncoder().encode("-- final SQL bytes");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024).fill(32));
      controller.enqueue(end);
      controller.close();
    },
  });
  await storeBackup(bucket as unknown as R2Bucket, "multipart/large.sql", body);
  const saved = await bucket.get("multipart/large.sql");
  expect(saved?.size).toBe(16 * 1024 * 1024 + end.length);
  expect((await saved?.text())?.endsWith("-- final SQL bytes")).toBe(true);
});
