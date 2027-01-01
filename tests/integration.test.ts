import { readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { symmetricEncrypt } from "better-auth/crypto";
import { SignJWT } from "jose";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  type CompletedTaskVisibility,
  DEFAULT_LAYOUT,
  DEFAULT_SUMMARY_CARDS,
  draftSaveFailure,
  MAX_FILE_SIZE,
  type SummaryCard,
  tokyoDate,
} from "../packages/shared/src/index";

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
  const mobileMigration = await readFile(
    "packages/db/migrations/0003_mobile.sql",
    "utf8",
  );
  for (const statement of mobileMigration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  const historyMigration = await readFile(
    "packages/db/migrations/0004_completed_history.sql",
    "utf8",
  );
  for (const statement of historyMigration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  const chatMigration = await readFile(
    "packages/db/migrations/0005_chat_unread.sql",
    "utf8",
  );
  for (const statement of chatMigration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  const profileMigration = await readFile(
    "packages/db/migrations/0006_user_profiles.sql",
    "utf8",
  );
  for (const statement of profileMigration
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  await db
    .prepare(
      await readFile("packages/db/migrations/0007_project_emoji.sql", "utf8"),
    )
    .run();
  for (const statement of (
    (await readFile("packages/db/migrations/0008_task_start.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    // Memo widgets read personal notes.
    (await readFile("packages/db/migrations/0009_personal_notes.sql", "utf8"))
  ).split("--> statement-breakpoint"))
    await db.prepare(statement.trim()).run();
  for (const statement of (
    (await readFile(
      "packages/db/migrations/0010_mobile_page_layouts.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0011_recurring_tasks.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0012_project_lifecycle.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0013_completion_notifications.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0014_login_confirmation.sql",
      "utf8",
    )) +
    "--> statement-breakpoint" +
    (await readFile(
      "packages/db/migrations/0015_friends_invitations.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0018_message_deletion.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0019_widget_sort.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0020_widget_name.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0021_widget_add_button.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0023_login_confirmed.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0024_storage_limits.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    (await readFile(
      "packages/db/migrations/0025_account_deletion.sql",
      "utf8",
    )) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0026_report_block.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0027_task_drafts.sql", "utf8")) +
    "\n--> statement-breakpoint\n" +
    (await readFile("packages/db/migrations/0029_plans.sql", "utf8")) +
    "--> statement-breakpoint" +
    (await readFile("packages/db/migrations/0032_widget_keys.sql", "utf8")) +
    "--> statement-breakpoint" +
    (await readFile("packages/db/migrations/0033_task_categories.sql", "utf8"))
  )
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});

describe("chat history search", () => {
  it("searches older posts literally within the current project and rejects other members", async () => {
    const prefix = `search-${crypto.randomUUID()}`;
    const oldDate = "2024-01-01T00:00:00.000Z";
    const phrase = `REPORT 100% ${prefix}`;
    await db.batch([
      db
        .prepare(
          "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,'project-web','demo-owner',?,?,?)",
        )
        .bind(`${prefix}-target`, phrase, oldDate, oldDate),
      db
        .prepare(
          "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,'project-web','demo-owner',?,?,?)",
        )
        .bind(
          `${prefix}-decoy`,
          phrase.replace("100%", "100X"),
          oldDate,
          oldDate,
        ),
      ...Array.from({ length: 205 }, (_, index) =>
        db
          .prepare(
            "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,'project-web','demo-owner','unrelated',?,?)",
          )
          .bind(
            `${prefix}-filler-${index}`,
            new Date(Date.now() + index * 1000).toISOString(),
            new Date(Date.now() + index * 1000).toISOString(),
          ),
      ),
    ]);
    try {
      expect(
        (await owner.snapshot()).messages.some(
          (message) => message.id === `${prefix}-target`,
        ),
      ).toBe(false);
      const result = await member.messages.search({
        projectId: "project-web",
        query: phrase.toLowerCase(),
      });
      expect(result).toMatchObject({
        truncated: false,
        messages: [{ id: `${prefix}-target`, body: phrase }],
      });
      await expect(
        outsider.messages.search({ projectId: "project-web", query: phrase }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        client("logged-out").messages.search({
          projectId: "project-web",
          query: phrase,
        }),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        owner.messages.search({ projectId: "project-web", query: "a" }),
      ).rejects.toMatchObject({ status: 400 });
    } finally {
      await db
        .prepare("DELETE FROM messages WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
    }
  });

  it("returns at most 50 newest matching posts", async () => {
    const prefix = `search-${crypto.randomUUID()}`;
    const time = "2024-01-01T00:00:00.000Z";
    await db.batch(
      Array.from({ length: 52 }, (_, index) =>
        db
          .prepare(
            "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,'project-web','demo-owner',?,?,?)",
          )
          .bind(
            `${prefix}-${String(index).padStart(2, "0")}`,
            prefix,
            time,
            time,
          ),
      ),
    );
    try {
      const result = await owner.messages.search({
        projectId: "project-web",
        query: prefix,
      });
      expect(result.messages).toHaveLength(50);
      expect(result.truncated).toBe(true);
      expect(result.messages[0]?.id).toBe(`${prefix}-51`);
    } finally {
      await db
        .prepare("DELETE FROM messages WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
    }
  });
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
  it("opens an older notification outside the snapshot and enforces current access", async () => {
    const prefix = `tap-${crypto.randomUUID()}`;
    const oldest = `${prefix}-0`;
    const start = Date.now() + 60_000;
    const statements = Array.from({ length: 101 }, (_, index) =>
      db
        .prepare(
          "INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) VALUES(?,'demo-owner','project-web','assignment','task-wireframe','old task',?,?)",
        )
        .bind(
          `${prefix}-${index}`,
          `${prefix}-${index}`,
          new Date(start + index * 1000).toISOString(),
        ),
    );
    await db.batch(statements);
    try {
      expect(
        (await owner.snapshot()).notifications.some(
          (item) => item.id === oldest,
        ),
      ).toBe(false);
      expect(
        (await owner.notifications.get({ id: oldest })).notification,
      ).toMatchObject({
        id: oldest,
        projectId: "project-web",
        taskId: "task-wireframe",
      });
      expect((await owner.tasks.get({ id: "task-wireframe" })).task.id).toBe(
        "task-wireframe",
      );
      await expect(
        outsider.notifications.get({ id: oldest }),
      ).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        outsider.tasks.get({ id: "task-wireframe" }),
      ).rejects.toMatchObject({
        status: 403,
      });
      await db
        .prepare("DELETE FROM project_members WHERE project_id=? AND user_id=?")
        .bind("project-web", "demo-owner")
        .run();
      await expect(
        owner.notifications.get({ id: oldest }),
      ).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      await db
        .prepare(
          "INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES('project-web','demo-owner','admin')",
        )
        .run();
      await db
        .prepare("DELETE FROM notifications WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
    }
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
  it("loads every snapshot collection beyond 100 projects while preserving membership boundaries", async () => {
    const lastProject = op();
    const ids: string[] = [
      ...Array.from({ length: 104 }, () => op()),
      lastProject,
    ];
    const hidden = op();
    const all = JSON.stringify([...ids, hidden]);
    try {
      await db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,color,created_at,host_id) SELECT value,'workspace-main','多数プロジェクトの検証','#725bd4','2026-10-17',CASE WHEN value=? THEN 'demo-outsider' ELSE 'demo-owner' END FROM json_each(?)",
        )
        .bind(hidden, all)
        .run();
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) SELECT value,CASE WHEN value=? THEN 'demo-outsider' ELSE 'demo-owner' END,'admin' FROM json_each(?)",
        )
        .bind(hidden, all)
        .run();
      const visibleTask = await owner.tasks.create({
        ...defaults,
        projectId: lastProject,
        operationId: op(),
      });
      const visibleMessage = await owner.messages.create({
        projectId: lastProject,
        body: "100件より後の投稿",
        operationId: op(),
      });
      const hiddenTask = await outsider.tasks.create({
        ...defaults,
        projectId: hidden,
        operationId: op(),
      });
      const hiddenMessage = await outsider.messages.create({
        projectId: hidden,
        body: "別メンバーだけの投稿",
        operationId: op(),
      });
      for (const completedHistory of [false, true]) {
        const result = await owner.snapshot({ completedHistory });
        expect(result.projects.map((project) => project.id)).toEqual(
          expect.arrayContaining(ids),
        );
        expect(result.projects.some((project) => project.id === hidden)).toBe(
          false,
        );
        expect(result.tasks.some((task) => task.id === visibleTask.id)).toBe(
          true,
        );
        expect(result.tasks.some((task) => task.id === hiddenTask.id)).toBe(
          false,
        );
        expect(
          result.messages.some((message) => message.id === visibleMessage.id),
        ).toBe(true);
        expect(
          result.messages.some((message) => message.id === hiddenMessage.id),
        ).toBe(false);
        expect(
          result.people.filter((person) => ids.includes(person.projectId)),
        ).toHaveLength(ids.length);
        expect(
          result.people.some((person) => person.projectId === hidden),
        ).toBe(false);
      }
    } finally {
      for (const table of [
        "notifications",
        "tasks",
        "messages",
        "project_members",
      ])
        await db
          .prepare(
            `DELETE FROM ${table} WHERE project_id IN (SELECT value FROM json_each(?))`,
          )
          .bind(all)
          .run();
      await db
        .prepare(
          "DELETE FROM projects WHERE id IN (SELECT value FROM json_each(?))",
        )
        .bind(all)
        .run();
    }
  });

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
      owner.layout.save({
        workspaceId: "workspace-private",
        layout,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("personal summary card persistence", () => {
  it("serves compatible old-client layouts and preserves new status choices on their saves for both platforms", async () => {
    for (const platform of ["web", "mobile"] as const) {
      const before = await owner.snapshot({ platform, summaryCardsVersion: 2 });
      try {
        const cards: SummaryCard[] = ["in_progress", "today", "todo", "all"];
        const saved = await owner.layout.save({
          workspaceId: "workspace-main",
          platform,
          summaryCardsVersion: 2,
          layout: { ...before.layout, summaryCards: cards },
          version: before.layoutVersion,
          operationId: op(),
        });
        const legacy = await owner.snapshot({ platform });
        expect(legacy.layout.summaryCards).toEqual([
          "progress",
          "today",
          "all",
        ]);
        expect(
          (await owner.snapshot({ platform, summaryCardsVersion: 2 })).layout
            .summaryCards,
        ).toEqual(cards);
        const replay = {
          workspaceId: "workspace-main",
          platform,
          layout: { ...legacy.layout, theme: "dark" as const },
          version: saved.version,
          operationId: op(),
        };
        const result = await owner.layout.save(replay);
        expect(await owner.layout.save(replay)).toEqual(result);
        const modern = await owner.snapshot({
          platform,
          summaryCardsVersion: 2,
        });
        expect(modern.layout.summaryCards).toEqual(cards);
        expect(modern.layout.theme).toBe("dark");
        await owner.layout.save({
          workspaceId: "workspace-main",
          platform,
          summaryCardsVersion: 2,
          layout: { ...modern.layout, summaryCards: ["today", "todo"] },
          version: modern.layoutVersion,
          operationId: op(),
        });
        const subset = await owner.snapshot({ platform });
        await owner.layout.save({
          workspaceId: "workspace-main",
          platform,
          layout: { ...subset.layout, summaryCards: ["progress", "overdue"] },
          version: subset.layoutVersion,
          operationId: op(),
        });
        expect(
          (await owner.snapshot({ platform, summaryCardsVersion: 2 })).layout
            .summaryCards,
        ).toEqual(["todo", "overdue"]);
      } finally {
        const current = await owner.snapshot({
          platform,
          summaryCardsVersion: 2,
        });
        await owner.layout.save({
          workspaceId: "workspace-main",
          platform,
          summaryCardsVersion: 2,
          layout: before.layout,
          version: current.layoutVersion,
          operationId: op(),
        });
      }
    }
  });
  it("validates the card protocol version and does not mutate saved preferences on invalid requests", async () => {
    const before = await owner.snapshot({ summaryCardsVersion: 2 });
    await expect(
      owner.snapshot({ summaryCardsVersion: 3 as 2 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      owner.layout.save({
        workspaceId: "workspace-main",
        summaryCardsVersion: 3 as 2,
        layout: before.layout,
        version: before.layoutVersion,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const after = await owner.snapshot({ summaryCardsVersion: 2 });
    expect(after.layout).toEqual(before.layout);
    expect(after.layoutVersion).toBe(before.layoutVersion);
  });
  it("saves the choice only for its owner, replays safely and rejects stale or other workspace writes", async () => {
    const before = await owner.snapshot();
    const memberBefore = await member.snapshot();
    const summaryCards: SummaryCard[] = ["today", "upcoming", "overdue"];
    const input = {
      workspaceId: "workspace-main",
      layout: { ...before.layout, summaryCards },
      version: before.layoutVersion,
      operationId: op(),
    };
    const result = await owner.layout.save(input);
    expect(await owner.layout.save(input)).toEqual(result);
    const saved = await owner.snapshot();
    expect(saved.layout.summaryCards).toEqual(summaryCards);
    expect(saved.layout.views).toEqual(before.layout.views);
    expect(saved.layout.theme).toBe(before.layout.theme);
    expect(saved.layoutVersion).toBe(before.layoutVersion + 1);
    expect((await member.snapshot()).layout).toEqual(memberBefore.layout);
    await expect(
      owner.layout.save({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      owner.layout.save({
        ...input,
        workspaceId: "workspace-private",
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await owner.snapshot()).layout.summaryCards).toEqual(summaryCards);
  });
  it("preserves the choice when an older client saves only its views and theme", async () => {
    const before = await owner.snapshot();
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: { views: before.layout.views, theme: "dark" },
      version: before.layoutVersion,
      operationId: op(),
    });
    const after = await owner.snapshot();
    expect(after.layout.summaryCards).toEqual(before.layout.summaryCards);
    expect(after.layout.theme).toBe("dark");
    expect(after.layoutVersion).toBe(before.layoutVersion + 1);
  });
  it("defaults old stored data without replacing its views or theme and saves an empty choice", async () => {
    const before = await member.snapshot();
    const legacy = { ...before.layout } as Partial<typeof before.layout>;
    delete legacy.summaryCards;
    await db
      .prepare(
        "INSERT INTO page_layouts(user_id,workspace_id,data,version) VALUES(?,?,?,1) ON CONFLICT(user_id,workspace_id) DO UPDATE SET data=excluded.data,version=page_layouts.version+1",
      )
      .bind("demo-member", "workspace-main", JSON.stringify(legacy))
      .run();
    const loaded = await member.snapshot({ summaryCardsVersion: 2 });
    expect(loaded.layout.summaryCards).toEqual(DEFAULT_SUMMARY_CARDS);
    expect(loaded.layout.views).toEqual(before.layout.views);
    expect(loaded.layout.theme).toBe(before.layout.theme);
    await member.layout.save({
      workspaceId: "workspace-main",
      layout: { ...loaded.layout, summaryCards: [] },
      version: loaded.layoutVersion,
      operationId: op(),
    });
    expect((await member.snapshot()).layout.summaryCards).toEqual([]);
  });
  it("rejects invalid card choices without changing saved settings", async () => {
    const before = await owner.snapshot();
    for (const summaryCards of [
      ["today", "today"],
      ["unknown"],
    ] as SummaryCard[][]) {
      await expect(
        owner.layout.save({
          workspaceId: "workspace-main",
          layout: { ...before.layout, summaryCards },
          version: before.layoutVersion,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    const after = await owner.snapshot();
    expect(after.layout).toEqual(before.layout);
    expect(after.layoutVersion).toBe(before.layoutVersion);
  });
});

describe("personal completed task visibility persistence", () => {
  it("saves each policy only for the current account without removing shared tasks", async () => {
    const memberBefore = await member.snapshot();
    const originalTask = (await owner.tasks.get({ id: "task-design" })).task;
    for (const completedTaskVisibility of [
      "keep",
      "immediate",
      "7_days",
      "1_month",
      "3_months",
    ] as const) {
      const before = await owner.snapshot();
      const input = {
        workspaceId: "workspace-main",
        layout: { ...before.layout, completedTaskVisibility },
        version: before.layoutVersion,
        operationId: op(),
      };
      const result = await owner.layout.save(input);
      expect(await owner.layout.save(input)).toEqual(result);
      const after = await owner.snapshot();
      expect(after.layout.completedTaskVisibility).toBe(
        completedTaskVisibility,
      );
      expect(after.layoutVersion).toBe(before.layoutVersion + 1);
      expect(after.layout.views).toEqual(before.layout.views);
      expect(after.layout.summaryCards).toEqual(before.layout.summaryCards);
      expect(after.tasks).toEqual(before.tasks);
      expect((await owner.tasks.get({ id: originalTask.id })).task).toEqual(
        originalTask,
      );
      expect((await member.snapshot()).layout).toEqual(memberBefore.layout);
      expect((await member.tasks.get({ id: originalTask.id })).task).toEqual(
        originalTask,
      );
      await expect(
        owner.layout.save({ ...input, operationId: op() }),
      ).rejects.toMatchObject({ status: 409 });
    }
    const saved = await owner.snapshot();
    await expect(
      owner.layout.save({
        workspaceId: "workspace-private",
        layout: { ...saved.layout, completedTaskVisibility: "immediate" },
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await owner.snapshot()).layout).toEqual(saved.layout);
  });
  it("preserves the policy when older clients change views, theme or summary cards", async () => {
    const initial = await owner.snapshot();
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: { ...initial.layout, completedTaskVisibility: "3_months" },
      version: initial.layoutVersion,
      operationId: op(),
    });
    const before = await owner.snapshot();
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: { views: before.layout.views, theme: "light" },
      version: before.layoutVersion,
      operationId: op(),
    });
    const afterTheme = await owner.snapshot();
    expect(afterTheme.layout.completedTaskVisibility).toBe("3_months");
    expect(afterTheme.layout.summaryCards).toEqual(before.layout.summaryCards);
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: {
        views: afterTheme.layout.views,
        theme: afterTheme.layout.theme,
        summaryCards: ["all"],
      },
      version: afterTheme.layoutVersion,
      operationId: op(),
    });
    const afterCards = await owner.snapshot();
    expect(afterCards.layout.completedTaskVisibility).toBe("3_months");
    expect(afterCards.layout.summaryCards).toEqual(["all"]);
    const { summaryCards: _, ...withoutCards } = afterCards.layout;
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: { ...withoutCards, completedTaskVisibility: "keep" },
      version: afterCards.layoutVersion,
      operationId: op(),
    });
    const restored = await owner.snapshot();
    expect(restored.layout.completedTaskVisibility).toBe("keep");
    expect(restored.layout.summaryCards).toEqual(["all"]);
  });
  it("defaults old stored layouts to keep and preserves that default on an old-client save", async () => {
    const before = await member.snapshot();
    const legacy = {
      views: before.layout.views,
      theme: before.layout.theme,
      summaryCards: before.layout.summaryCards,
    };
    await db
      .prepare(
        "UPDATE page_layouts SET data=?,version=version+1 WHERE user_id=? AND workspace_id=?",
      )
      .bind(JSON.stringify(legacy), "demo-member", "workspace-main")
      .run();
    const loaded = await member.snapshot();
    expect(loaded.layout.completedTaskVisibility).toBe("keep");
    expect(loaded.layout.views).toEqual(before.layout.views);
    await member.layout.save({
      workspaceId: "workspace-main",
      layout: legacy,
      version: loaded.layoutVersion,
      operationId: op(),
    });
    expect((await member.snapshot()).layout.completedTaskVisibility).toBe(
      "keep",
    );
  });
  it("rejects invalid policies without changing settings or task data", async () => {
    const before = await owner.snapshot();
    for (const invalid of ["delete", "30_days", null, 7, {}]) {
      await expect(
        owner.layout.save({
          workspaceId: "workspace-main",
          layout: {
            ...before.layout,
            completedTaskVisibility: invalid as CompletedTaskVisibility,
          },
          version: before.layoutVersion,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    const after = await owner.snapshot();
    expect(after.layout).toEqual(before.layout);
    expect(after.layoutVersion).toBe(before.layoutVersion);
    expect(after.tasks).toEqual(before.tasks);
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
  it("checks the maximum hibernated connection set within the free D1 query budget", async () => {
    const { authorizedSyncConnections } = await import(
      "../apps/server/src/security"
    );
    const sessionId = op();
    await db
      .prepare(
        "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id) VALUES(?,?,?,?,?,'demo-owner')",
      )
      .bind(sessionId, Date.now() + 60_000, op(), Date.now(), Date.now())
      .run();
    let queries = 0;
    const limitedDb = {
      prepare(query: string) {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => {
              expect(values.length).toBeLessThanOrEqual(100);
              return wrap(statement.bind(...values));
            },
            all: async <T>() => {
              if (++queries > 50) throw new Error("D1 query budget exceeded");
              return statement.all<T>();
            },
          }) as D1PreparedStatement;
        return wrap(db.prepare(query));
      },
    } as D1Database;
    try {
      const authorized = await authorizedSyncConnections(
        {
          DB: limitedDb,
          APP_ENV: "production",
        } as import("../packages/api/src/context").Env,
        Array.from({ length: 32768 }, () => ({
          userId: "demo-owner",
          sessionId,
          projectId: "project-web",
        })),
      );
      expect(authorized.size).toBe(32768);
      expect(authorized.has(0)).toBe(true);
      expect(authorized.has(32767)).toBe(true);
      expect(queries).toBeGreaterThan(0);
      expect(queries).toBeLessThanOrEqual(50);
    } finally {
      await db.prepare("DELETE FROM session WHERE id=?").bind(sessionId).run();
    }
  });
  it("keeps session, confirmation and membership checks when batching sync access", async () => {
    const { authorizedSyncConnections } = await import(
      "../apps/server/src/security"
    );
    const valid = op(),
      expired = op(),
      unconfirmed = op();
    for (const [id, expiresAt, confirmed] of [
      [valid, Date.now() + 60_000, 1],
      [expired, Date.now() - 60_000, 1],
      [unconfirmed, Date.now() + 60_000, 0],
    ] as const) {
      await db
        .prepare(
          "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id,email_confirmed) VALUES(?,?,?,?,?,'demo-owner',?)",
        )
        .bind(id, expiresAt, op(), Date.now(), Date.now(), confirmed)
        .run();
    }
    const connections = [
      { userId: "demo-owner", sessionId: valid, projectId: "project-web" },
      { userId: "demo-owner", sessionId: expired, projectId: "project-web" },
      {
        userId: "demo-owner",
        sessionId: unconfirmed,
        projectId: "project-web",
      },
      { userId: "demo-member", sessionId: valid, projectId: "project-web" },
      { userId: "demo-owner", sessionId: valid, projectId: "missing-project" },
      { userId: "demo-owner", sessionId: valid, projectId: null },
      { userId: "demo-owner", sessionId: "local", projectId: "project-web" },
    ];
    try {
      expect(
        await authorizedSyncConnections(
          {
            DB: db,
            APP_ENV: "production",
          } as import("../packages/api/src/context").Env,
          connections,
        ),
      ).toEqual(new Set([0, 5]));
      expect(
        await authorizedSyncConnections(
          {
            DB: db,
            APP_ENV: "development",
          } as import("../packages/api/src/context").Env,
          connections,
        ),
      ).toEqual(new Set([0, 5, 6]));
      await db
        .prepare("UPDATE user SET email_verified=0 WHERE id='demo-owner'")
        .run();
      expect(
        await authorizedSyncConnections(
          {
            DB: db,
            APP_ENV: "production",
          } as import("../packages/api/src/context").Env,
          connections,
        ),
      ).toEqual(new Set());
    } finally {
      await db
        .prepare("UPDATE user SET email_verified=1 WHERE id='demo-owner'")
        .run();
      await db
        .prepare("DELETE FROM session WHERE id IN (?,?,?)")
        .bind(valid, expired, unconfirmed)
        .run();
    }
  });
  it.each(["ip", "user"] as const)(
    "rate limits %s WebSocket connection attempts before upgrading",
    async (scope) => {
      const now = Date.now(),
        window = Math.floor(now / 60000);
      const ip = `198.51.100.${scope === "ip" ? "72" : "73"}`;
      const prefix =
        scope === "ip" ? `sync-ip:${ip}` : "sync-user:demo-owner:project-web";
      const keys = [window, window + 1].map((value) => `${prefix}:${value}`);
      for (const key of keys)
        await db
          .prepare(
            "INSERT OR REPLACE INTO request_limits(key,count,expires_at) VALUES(?,?,?)",
          )
          .bind(key, scope === "ip" ? 3000 : 60, now + 120000)
          .run();
      try {
        const response = await mf.dispatchFetch(
          "http://localhost/api/sync?projectId=project-web",
          {
            headers: {
              Upgrade: "websocket",
              Cookie: "taskroom_dev=demo-owner",
              "CF-Connecting-IP": ip,
            },
          },
        );
        if (response.webSocket) {
          response.webSocket.accept();
          response.webSocket.close();
        }
        expect(response.status).toBe(429);
      } finally {
        for (const key of keys)
          await db
            .prepare("DELETE FROM request_limits WHERE key=?")
            .bind(key)
            .run();
      }
    },
  );
  it("allows a 20-project, 12-tab sync burst without spending the mutation quota", async () => {
    const ip = "198.51.100.74";
    const projects = Array.from({ length: 20 }, () => op());
    const window = Math.floor(Date.now() / 60000);
    const keys = [window, window + 1].map((value) => `${ip}:${value}`);
    const sockets: WebSocket[] = [];
    try {
      for (const project of projects)
        await db.batch([
          db
            .prepare(
              "INSERT INTO projects(id,workspace_id,name,color,created_at) VALUES(?,'workspace-main','Sync burst test','#123456',?)",
            )
            .bind(project, new Date().toISOString()),
          db
            .prepare(
              "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','member')",
            )
            .bind(project),
        ]);
      for (const key of keys)
        await db
          .prepare(
            "INSERT INTO request_limits(key,count,expires_at) VALUES(?,3000,?)",
          )
          .bind(key, Date.now() + 120000)
          .run();
      for (let tab = 0; tab < 12; tab++)
        for (const project of [undefined, ...projects]) {
          const response = await mf.dispatchFetch(
            `http://localhost/api/sync${project ? `?projectId=${project}` : ""}`,
            {
              headers: {
                Upgrade: "websocket",
                Cookie: "taskroom_dev=demo-owner",
                "CF-Connecting-IP": ip,
              },
            },
          );
          if (response.webSocket) {
            response.webSocket.accept();
            sockets.push(response.webSocket as unknown as WebSocket);
          }
          expect(response.status).toBe(101);
        }
      expect(sockets).toHaveLength(252);
      const consumed = await db
        .prepare(
          "SELECT SUM(count) AS count FROM request_limits WHERE key IN (?,?)",
        )
        .bind(...keys)
        .first<{ count: number }>();
      expect(consumed?.count).toBe(6000);
      const blockedMutation = await mf.dispatchFetch(
        "http://localhost/api/rpc/snapshot",
        {
          method: "POST",
          headers: {
            Cookie: "taskroom_dev=demo-owner",
            "CF-Connecting-IP": ip,
            "Content-Type": "application/json",
          },
          body: "{}",
        },
      );
      expect(blockedMutation.status).toBe(429);
    } finally {
      for (const socket of sockets) socket.close();
      for (const project of projects)
        await db.batch([
          db
            .prepare("DELETE FROM project_members WHERE project_id=?")
            .bind(project),
          db.prepare("DELETE FROM projects WHERE id=?").bind(project),
        ]);
      for (const key of keys)
        await db
          .prepare("DELETE FROM request_limits WHERE key=?")
          .bind(key)
          .run();
    }
  });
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
  it("binds invitations to expiry, and prevents removed members using their old invite", async () => {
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
  it("logs only known maintenance failure codes", async () => {
    const { maintenanceErrorCode } = await import("../apps/server/src/jobs");
    expect(maintenanceErrorCode(new Error("BackupExportHTTP401"))).toBe(
      "BackupExportHTTP401",
    );
    expect(maintenanceErrorCode(new Error("BackupMissingBookmark"))).toBe(
      "BackupMissingBookmark",
    );
    expect(
      maintenanceErrorCode(new Error("Bearer private-token in service error")),
    ).toBe("UnknownError");
  });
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
      sessionId: "local",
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
  it("handles the same upload ID racing after both requests read no reservation", async () => {
    const { upload: uploadFile } = await import("../apps/server/src/files");
    const { createDb } = await import("../packages/db/src/index");
    const id = op();
    let reads = 0;
    let release = () => {};
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const racingDb = {
      prepare(query: string) {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => wrap(statement.bind(...values)),
            run: () => statement.run(),
            all: <T>() => statement.all<T>(),
            first: async <T>() => {
              const result = await statement.first<T>();
              if (query.startsWith("SELECT uploader_id") && reads < 2) {
                reads++;
                if (reads === 2) release();
                await bothRead;
              }
              return result;
            },
          }) as D1PreparedStatement;
        return wrap(db.prepare(query));
      },
    } as D1Database;
    const bucket = await mf.getR2Bucket("FILES");
    const env = {
      DB: racingDb,
      FILES: bucket,
    } as unknown as import("../packages/api/src/context").Env;
    const context = () => ({
      env,
      db: createDb(env),
      user: {
        id: "demo-owner",
        name: "Owner",
        email: "owner@example.test",
        image: null,
      },
      local: true,
      sessionId: "local",
      waitUntil: () => undefined,
      request: new Request("http://localhost/api/files/project-web", {
        method: "POST",
        headers: {
          "X-Upload-Id": id,
          "X-File-Name": "sample.pdf",
          "Content-Type": "application/pdf",
        },
        body: "%PDF-1.7\nexample",
      }),
    });
    const results = await Promise.allSettled([
      uploadFile(context(), "project-web"),
      uploadFile(context(), "project-web"),
    ]);
    expect(reads).toBe(2);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    for (const result of results) {
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ code: "CONFLICT" });
    }
    expect((await upload(id)).status).toBe(200);
    expect(await bucket.get(`projects/project-web/${id}`)).not.toBeNull();
    expect(
      await db
        .prepare("SELECT ready FROM attachments WHERE id=?")
        .bind(id)
        .first(),
    ).toEqual({ ready: 1 });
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
  it.each(["completed", "postponed", "reassigned", "deleted"] as const)(
    "does not notify the selected assignee when a task is %s before the reminder insert",
    async (change) => {
      const { reminders } = await import("../apps/server/src/jobs");
      const task = await owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        assigneeId: "demo-member",
        dueDate: "2026-10-05",
        operationId: op(),
      });
      let changed = false;
      const racingDb = {
        batch: db.batch.bind(db),
        prepare(query: string) {
          if (!query.startsWith("SELECT t.id,t.project_id"))
            return db.prepare(query);
          const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
            ({
              bind: (...values: unknown[]) => wrap(statement.bind(...values)),
              first: <T>() => statement.first<T>(),
              run: () => statement.run(),
              all: async <T>() => {
                const result = await statement.all<T>();
                if (
                  query.includes("FROM tasks t JOIN project_members") &&
                  !changed
                ) {
                  changed = true;
                  const mutation = {
                    completed: "UPDATE tasks SET status='done' WHERE id=?",
                    postponed:
                      "UPDATE tasks SET remind_at='2026-10-06T00:00:00.000Z' WHERE id=?",
                    reassigned:
                      "UPDATE tasks SET assignee_id='demo-owner' WHERE id=?",
                    deleted: "DELETE FROM tasks WHERE id=?",
                  }[change];
                  await db.prepare(mutation).bind(task.id).run();
                }
                return result;
              },
            }) as D1PreparedStatement;
          return wrap(db.prepare(query));
        },
      } as D1Database;
      try {
        await reminders(
          {
            DB: racingDb,
            SYNC: await mf.getDurableObjectNamespace("SYNC"),
          } as unknown as import("../packages/api/src/context").Env,
          new Date("2026-10-05T02:00:00Z"),
        );
        expect(changed).toBe(true);
        expect(
          await db
            .prepare(
              "SELECT 1 FROM notifications WHERE task_id=? AND kind='due'",
            )
            .bind(task.id)
            .first(),
        ).toBeNull();
      } finally {
        await db.prepare("DELETE FROM tasks WHERE id=?").bind(task.id).run();
        await db
          .prepare("DELETE FROM notifications WHERE task_id=?")
          .bind(task.id)
          .run();
      }
    },
  );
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
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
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
      sessionId: "local",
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
  it("allows registration without an invitation and limits sign-up attempts", async () => {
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
    // The only user-creation hook is the daily sign-up cap; no invitation
    // check exists (the cap itself is covered in auth-confirmation tests).
    expect(Object.keys(auth.options.databaseHooks ?? {}).sort()).toEqual([
      "session",
      "user",
    ]);
    expect(Object.keys(auth.options.databaseHooks?.user ?? {})).toEqual([
      "create",
    ]);
    expect(auth.options.rateLimit?.customRules).toMatchObject({
      "/sign-up/email": { window: 600, max: 5 },
      "/sign-in/email": { window: 600, max: 20 },
      "/sign-in/social": { window: 600, max: 20 },
    });
  });
  it("skips the confirmation code only for the review account's password sign-in", async () => {
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    await db
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,login_confirmed_at) VALUES('review-user','Review','review@example.test',1,1)",
      )
      .run();
    const base = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.example.test",
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      OWNER_EMAIL: "owner@example.test",
      AUTH_EMAIL_ENABLED: "true",
    };
    const hookFor = (extra: { REVIEW_ACCOUNT_EMAIL?: string }) => {
      const env = { ...base, ...extra };
      const hook = createAuth(env, createDb(env)).options.databaseHooks?.session
        ?.create?.before;
      if (!hook) throw new Error("session create hook missing");
      return hook;
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const create = hookFor({ REVIEW_ACCOUNT_EMAIL: "Review@Example.test" });
      const session = { userId: "review-user" } as never;
      expect(
        await create(session, { path: "/sign-in/email" } as never),
      ).toMatchObject({ data: { emailConfirmed: true } });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        JSON.stringify({ event: "review_account_login" }),
      );
      warn.mockClear();
      expect(
        await create(session, { path: "/callback/google" } as never),
      ).toMatchObject({ data: { emailConfirmed: false } });
      expect(await create(session, null as never)).toMatchObject({
        data: { emailConfirmed: false },
      });
      expect(
        await create(
          { userId: "demo-member" } as never,
          {
            path: "/sign-in/email",
          } as never,
        ),
      ).toMatchObject({ data: { emailConfirmed: false } });
      expect(warn).not.toHaveBeenCalled();
      const unset = hookFor({});
      expect(
        await unset(session, { path: "/sign-in/email" } as never),
      ).toMatchObject({ data: { emailConfirmed: false } });
      // The owner address must never be configured as the bypass.
      const owner = hookFor({ REVIEW_ACCOUNT_EMAIL: " OWNER@example.test " });
      expect(
        await owner(
          { userId: "demo-owner" } as never,
          {
            path: "/sign-in/email",
          } as never,
        ),
      ).toMatchObject({ data: { emailConfirmed: false } });
      // A row that has never passed a login code does not get the bypass,
      // even when a provider marked its address verified.
      await db
        .prepare(
          "UPDATE user SET login_confirmed_at=NULL WHERE id='review-user'",
        )
        .run();
      expect(
        await create(session, { path: "/sign-in/email" } as never),
      ).toMatchObject({ data: { emailConfirmed: false } });
      await db
        .prepare(
          "UPDATE user SET email_verified=0,login_confirmed_at=1 WHERE id='review-user'",
        )
        .run();
      expect(
        await create(session, { path: "/sign-in/email" } as never),
      ).toMatchObject({ data: { emailConfirmed: false } });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      await db.prepare("DELETE FROM user WHERE id='review-user'").run();
    }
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

it("stores private SQL backups, retains four generations and restores to a fresh D1", async () => {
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
    expect(objects.objects.map((o) => o.key)).toEqual([
      "daily/2020-01-06.sql",
      "daily/2020-01-07.sql",
      "daily/2020-01-08.sql",
      `daily/${new Date().toISOString().slice(0, 10)}.sql`,
    ]);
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

describe("never-confirmed account cleanup", () => {
  const DAY = 86_400_000;
  it("covers every foreign key to user that would block a delete", async () => {
    const { USER_RESTRICT_REFERENCES } = await import(
      "../apps/server/src/jobs"
    );
    // D1 does not allow PRAGMA foreign_key_list, so read the stored DDL.
    const tables = await db
      .prepare("SELECT name,sql FROM sqlite_master WHERE type='table'")
      .all<{ name: string; sql: string }>();
    const found: string[] = [];
    const policy = (rest: string) =>
      !/ON DELETE (CASCADE|SET NULL)/i.test(rest);
    for (const { name, sql } of tables.results) {
      for (const m of sql.matchAll(
        /FOREIGN KEY\s*\(\s*[`"]?(\w+)[`"]?\s*\)\s*REFERENCES\s+[`"]?user[`"]?\s*\(\s*[`"]?id[`"]?\s*\)([^,]*)/gi,
      ))
        if (policy(m[2])) found.push(`${name}.${m[1]}`);
      for (const m of sql.matchAll(
        /[`"]?(\w+)[`"]?\s+text\b[^,]*?REFERENCES\s+[`"]?user[`"]?\s*\(\s*[`"]?id[`"]?\s*\)([^,]*)/gi,
      ))
        if (policy(m[2])) found.push(`${name}.${m[1]}`);
    }
    expect(found.sort()).toEqual(
      USER_RESTRICT_REFERENCES.map(([t, c]) => `${t}.${c}`).sort(),
    );
  });
  it("deletes only old, never-confirmed, non-invited accounts that nothing references, and only while login codes are on", async () => {
    const { cleanupUnconfirmedUsers } = await import("../apps/server/src/jobs");
    const now = new Date("2026-11-20T00:00:00.000Z");
    const prefix = `unconfirmed-${op()}`;
    const make = async (
      name: string,
      ageDays: number,
      opts: { invitedEra?: number; confirmedAt?: number | null } = {},
    ) => {
      const id = `${prefix}-${name}`;
      const at = now.getTime() - ageDays * DAY;
      await db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at,login_confirmed_at,invited_era) VALUES(?,?,?,0,?,?,?,?)",
        )
        .bind(
          id,
          name,
          `${id}@example.test`,
          at,
          at,
          opts.confirmedAt ?? null,
          opts.invitedEra ?? 0,
        )
        .run();
      await db
        .prepare(
          "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id,email_confirmed) VALUES(?,?,?,?,?,?,0)",
        )
        .bind(`${id}-s`, at + DAY, `${id}-token`, at, at, id)
        .run();
      await db
        .prepare(
          "INSERT INTO account(id,account_id,provider_id,user_id,created_at,updated_at) VALUES(?,?,'credential',?,?,?)",
        )
        .bind(`${id}-a`, id, id, at, at)
        .run();
      return id;
    };
    const old = await make("old", 8);
    const recent = await make("recent", 6);
    const invited = await make("invited", 30, { invitedEra: 1 });
    const confirmed = await make("confirmed", 30, {
      confirmedAt: now.getTime() - 20 * DAY,
    });
    const active = await make("active", 30);
    await db
      .prepare("UPDATE session SET email_confirmed=1 WHERE id=?")
      .bind(`${active}-s`)
      .run();
    // An old unconfirmed account that is logging in right now (its pending
    // session has not expired) must not be deleted under the code it was sent.
    const loggingIn = await make("logging-in", 30);
    await db
      .prepare("UPDATE session SET expires_at=? WHERE id=?")
      .bind(now.getTime() + DAY, `${loggingIn}-s`)
      .run();
    const member = await make("member", 30);
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES('project-web',?,'member')",
      )
      .bind(member)
      .run();
    // A suspended account stays, so deleting it cannot lift the suspension.
    const suspended = await make("suspended", 30);
    await db
      .prepare("UPDATE user SET suspended_at=? WHERE id=?")
      .bind(now.getTime() - 20 * DAY, suspended)
      .run();
    const exists = async (id: string) =>
      (await db.prepare("SELECT 1 FROM user WHERE id=?").bind(id).first()) !==
      null;
    try {
      const env = (flag?: string) =>
        ({
          DB: db,
          AUTH_EMAIL_ENABLED: flag,
        }) as unknown as import("../packages/api/src/context").Env;
      // Without login codes nobody ever gets login_confirmed_at: keep everyone.
      await cleanupUnconfirmedUsers(env(undefined), now);
      await cleanupUnconfirmedUsers(env("false"), now);
      expect(await exists(old)).toBe(true);
      await cleanupUnconfirmedUsers(env("true"), now);
      expect(await exists(old)).toBe(false);
      expect(await exists(active)).toBe(true);
      for (const kept of [
        recent,
        invited,
        confirmed,
        member,
        loggingIn,
        suspended,
      ])
        expect(await exists(kept), kept).toBe(true);
      expect(
        await db
          .prepare("SELECT 1 FROM session WHERE id=?")
          .bind(`${old}-s`)
          .first(),
      ).toBeNull();
      expect(
        await db
          .prepare("SELECT 1 FROM account WHERE id=?")
          .bind(`${old}-a`)
          .first(),
      ).toBeNull();
      expect(
        await db
          .prepare("SELECT 1 FROM session WHERE id=?")
          .bind(`${recent}-s`)
          .first(),
      ).not.toBeNull();
    } finally {
      await db
        .prepare("DELETE FROM project_members WHERE user_id=?")
        .bind(member)
        .run();
      await db
        .prepare("DELETE FROM user WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
    }
  });
  describe("provider tokens of deleted accounts", () => {
    const now = new Date("2026-11-20T00:00:00.000Z");
    const SECRET = "test-only-cleanup-revoke-secret";
    const BUNDLE_ID = "dev.crelo.kotoseto";
    const encrypted = (data: string) => symmetricEncrypt({ key: SECRET, data });
    async function applePrivateKey() {
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const body = btoa(
        String.fromCharCode(
          ...new Uint8Array(
            await crypto.subtle.exportKey("pkcs8", pair.privateKey),
          ),
        ),
      );
      return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----`;
    }
    const appleSecrets = async () => ({
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY1234567",
      APPLE_PRIVATE_KEY: await applePrivateKey(),
      APPLE_SERVICE_ID: "dev.crelo.service",
    });
    const env = (extra: Record<string, string> = {}) =>
      ({
        DB: db,
        AUTH_EMAIL_ENABLED: "true",
        BETTER_AUTH_SECRET: SECRET,
        ...extra,
      }) as unknown as import("../packages/api/src/context").Env;
    // A 30-day-old, never-confirmed account holding a Google and an Apple
    // refresh token, encrypted the way Better Auth stores them.
    async function seed(
      prefix: string,
      name: string,
      opts: { google?: boolean; createdAt?: number } = {},
    ) {
      const id = `${prefix}-${name}`;
      const at = opts.createdAt ?? now.getTime() - 30 * DAY;
      await db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at,login_confirmed_at,invited_era) VALUES(?,?,?,0,?,?,NULL,0)",
        )
        .bind(id, name, `${id}@example.test`, at, at)
        .run();
      await db
        .prepare(
          "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id,email_confirmed) VALUES(?,?,?,?,?,?,0)",
        )
        .bind(`${id}-s`, at + DAY, `${id}-token`, at, at, id)
        .run();
      const idToken = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(BUNDLE_ID)
        .sign(new TextEncoder().encode("test-only-not-verified"));
      await db.batch([
        ...(opts.google === false
          ? []
          : [
              db
                .prepare(
                  "INSERT INTO account(id,account_id,provider_id,user_id,refresh_token,access_token,created_at,updated_at) VALUES(?,?,'google',?,?,?,?,?)",
                )
                .bind(
                  `${id}-google`,
                  `${id}-google-sub`,
                  id,
                  await encrypted(`${id}-google-refresh`),
                  await encrypted(`${id}-google-access`),
                  at,
                  at,
                ),
            ]),
        db
          .prepare(
            "INSERT INTO account(id,account_id,provider_id,user_id,refresh_token,id_token,created_at,updated_at) VALUES(?,?,'apple',?,?,?,?,?)",
          )
          .bind(
            `${id}-apple`,
            `${id}-apple-sub`,
            id,
            await encrypted(`${id}-apple-refresh`),
            await encrypted(idToken),
            at,
            at,
          ),
      ]);
      return id;
    }
    function intercept() {
      const google: string[] = [];
      const apple: Record<string, string>[] = [];
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          const form = new URLSearchParams(String(init?.body ?? ""));
          if (url === "https://oauth2.googleapis.com/revoke")
            google.push(form.get("token") ?? "");
          else if (url === "https://appleid.apple.com/auth/revoke")
            apple.push({
              client_id: form.get("client_id") ?? "",
              token: form.get("token") ?? "",
              token_type_hint: form.get("token_type_hint") ?? "",
            });
          else return new Response(null, { status: 404 });
          return new Response(null, { status: 200 });
        });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const logged = (event: string, provider: string) =>
        warn.mock.calls.some(
          ([line]) => line === JSON.stringify({ event, provider }),
        );
      return {
        google,
        apple,
        logged,
        restore() {
          fetchMock.mockRestore();
          warn.mockRestore();
        },
      };
    }
    const exists = async (id: string) =>
      (await db.prepare("SELECT 1 FROM user WHERE id=?").bind(id).first()) !==
      null;
    const cleanup = (prefix: string) =>
      db.prepare("DELETE FROM user WHERE id LIKE ?").bind(`${prefix}%`).run();

    it("revokes the Google and Apple tokens of a deleted account", async () => {
      const { cleanupUnconfirmedUsers } = await import(
        "../apps/server/src/jobs"
      );
      const prefix = `rv-gone-${op()}`;
      const id = await seed(prefix, "gone");
      const seen = intercept();
      try {
        await cleanupUnconfirmedUsers(env(await appleSecrets()), now);
        expect(await exists(id)).toBe(false);
        expect(seen.google).toContain(`${id}-google-refresh`);
        expect(seen.google).not.toContain(`${id}-google-access`);
        expect(seen.apple).toContainEqual({
          client_id: BUNDLE_ID,
          token: `${id}-apple-refresh`,
          token_type_hint: "refresh_token",
        });
        expect(seen.logged("token_revoke_failed", "google")).toBe(false);
        expect(seen.logged("token_revoke_failed", "apple")).toBe(false);
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("revokes nothing for an account the cleanup keeps", async () => {
      const { cleanupUnconfirmedUsers } = await import(
        "../apps/server/src/jobs"
      );
      const prefix = `rv-kept-${op()}`;
      const confirmed = await seed(prefix, "confirmed");
      await db
        .prepare("UPDATE session SET email_confirmed=1 WHERE id=?")
        .bind(`${confirmed}-s`)
        .run();
      const suspended = await seed(prefix, "suspended");
      await db
        .prepare("UPDATE user SET suspended_at=? WHERE id=?")
        .bind(now.getTime() - 20 * DAY, suspended)
        .run();
      const seen = intercept();
      try {
        await cleanupUnconfirmedUsers(env(await appleSecrets()), now);
        for (const kept of [confirmed, suspended]) {
          expect(await exists(kept), kept).toBe(true);
          expect(seen.google.filter((token) => token.startsWith(kept))).toEqual(
            [],
          );
          expect(
            seen.apple.filter(({ token }) => token.startsWith(kept)),
          ).toEqual([]);
        }
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("keeps, and revokes nothing for, an account confirmed after it was picked", async () => {
      const { cleanupUnconfirmedUsers } = await import(
        "../apps/server/src/jobs"
      );
      const prefix = `rv-race-${op()}`;
      const id = await seed(prefix, "confirming");
      // The login code is confirmed between reading the candidates and the
      // delete.
      const racing = {
        prepare(query: string) {
          const statement = db.prepare(query);
          if (!query.startsWith("DELETE FROM user")) return statement;
          return {
            bind: (...values: unknown[]) => {
              const bound = statement.bind(...values);
              return {
                all: async () => {
                  await db
                    .prepare("UPDATE session SET email_confirmed=1 WHERE id=?")
                    .bind(`${id}-s`)
                    .run();
                  return bound.all();
                },
              };
            },
          };
        },
      } as unknown as D1Database;
      const seen = intercept();
      try {
        await cleanupUnconfirmedUsers(
          { ...env(await appleSecrets()), DB: racing },
          now,
        );
        expect(await exists(id)).toBe(true);
        expect(seen.google.filter((token) => token.startsWith(id))).toEqual([]);
        expect(seen.apple.filter(({ token }) => token.startsWith(id))).toEqual(
          [],
        );
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("caps the revoke fetches per run and leaves the rest for the next run", async () => {
      const { cleanupUnconfirmedUsers, CLEANUP_REVOKE_FETCH_BUDGET } =
        await import("../apps/server/src/jobs");
      const prefix = `rv-cap-${op()}`;
      // Ten Apple-only accounts, oldest first, then a newer one without
      // tokens. An Apple revoke can try three client IDs.
      const holders: string[] = [];
      for (let index = 0; index < 10; index++)
        holders.push(
          await seed(prefix, `apple-${index}`, {
            google: false,
            createdAt: now.getTime() - 30 * DAY + index * 1000,
          }),
        );
      const plain = `${prefix}-plain`;
      const at = now.getTime() - 8 * DAY;
      await db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at,login_confirmed_at,invited_era) VALUES(?,?,?,0,?,?,NULL,0)",
        )
        .bind(plain, "plain", `${plain}@example.test`, at, at)
        .run();
      const perRun = Math.floor(CLEANUP_REVOKE_FETCH_BUDGET / 3);
      expect(perRun).toBeGreaterThan(0);
      expect(perRun).toBeLessThan(holders.length);
      const seen = intercept();
      try {
        const secrets = await appleSecrets();
        await cleanupUnconfirmedUsers(env(secrets), now);
        const first = holders.slice(0, perRun);
        const deferred = holders.slice(perRun);
        for (const id of first) expect(await exists(id), id).toBe(false);
        for (const id of deferred) expect(await exists(id), id).toBe(true);
        // A candidate without tokens costs nothing and is always deleted.
        expect(await exists(plain)).toBe(false);
        expect(seen.apple.map(({ token }) => token).sort()).toEqual(
          first.map((id) => `${id}-apple-refresh`).sort(),
        );
        seen.apple.length = 0;
        await cleanupUnconfirmedUsers(env(secrets), now);
        for (const id of holders) expect(await exists(id), id).toBe(false);
        expect(seen.apple.map(({ token }) => token).sort()).toEqual(
          deferred.map((id) => `${id}-apple-refresh`).sort(),
        );
        expect(seen.google).toEqual([]);
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("keeps an account whose token was stored again after the read, for the next run", async () => {
      const { cleanupUnconfirmedUsers } = await import(
        "../apps/server/src/jobs"
      );
      const prefix = `rv-race-${op()}`;
      const raced = await seed(prefix, "raced");
      const other = await seed(prefix, "other", {
        createdAt: now.getTime() - 29 * DAY,
      });
      const fresh = await encrypted(`${raced}-apple-refresh-2`);
      // A sign-in or native-token call stores a new Apple token between the
      // token read and the delete.
      const racingDb = {
        prepare: (query: string) => {
          const statement = db.prepare(query);
          if (!query.startsWith("DELETE FROM user")) return statement;
          return {
            bind: (...values: unknown[]) => ({
              all: async <T>() => {
                await db
                  .prepare(
                    "UPDATE account SET refresh_token=? WHERE user_id=? AND provider_id='apple'",
                  )
                  .bind(fresh, raced)
                  .run();
                return statement.bind(...values).all<T>();
              },
            }),
          };
        },
      } as unknown as D1Database;
      const seen = intercept();
      try {
        const secrets = await appleSecrets();
        await cleanupUnconfirmedUsers({ ...env(secrets), DB: racingDb }, now);
        expect(await exists(raced)).toBe(true);
        expect(await exists(other)).toBe(false);
        expect(seen.apple.map(({ token }) => token)).toEqual([
          `${other}-apple-refresh`,
        ]);
        expect(seen.google).toEqual([`${other}-google-refresh`]);
        // The next run reads the new token and revokes that one.
        seen.apple.length = 0;
        seen.google.length = 0;
        await cleanupUnconfirmedUsers(env(secrets), now);
        expect(await exists(raced)).toBe(false);
        expect(seen.apple.map(({ token }) => token)).toEqual([
          `${raced}-apple-refresh-2`,
        ]);
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("skips an account that alone exceeds the revoke budget, without holding back newer ones", async () => {
      const { cleanupUnconfirmedUsers, CLEANUP_REVOKE_FETCH_BUDGET } =
        await import("../apps/server/src/jobs");
      const prefix = `rv-big-${op()}`;
      const big = await seed(prefix, "big", {
        createdAt: now.getTime() - 30 * DAY,
      });
      // More Google tokens than the whole budget allows.
      for (let index = 0; index < CLEANUP_REVOKE_FETCH_BUDGET; index++)
        await db
          .prepare(
            "INSERT INTO account(id,account_id,provider_id,user_id,refresh_token,created_at,updated_at) VALUES(?,?,'google',?,?,?,?)",
          )
          .bind(
            `${big}-g${index}`,
            `${big}-g${index}-sub`,
            big,
            await encrypted(`${big}-g${index}-refresh`),
            now.getTime(),
            now.getTime(),
          )
          .run();
      const newer = await seed(prefix, "newer", {
        createdAt: now.getTime() - 29 * DAY,
      });
      const seen = intercept();
      try {
        await cleanupUnconfirmedUsers(env(await appleSecrets()), now);
        expect(await exists(big)).toBe(true);
        expect(await exists(newer)).toBe(false);
        expect(console.warn).toHaveBeenCalledWith(
          JSON.stringify({ event: "cleanup_revoke_oversized", count: 1 }),
        );
        expect(seen.google).toEqual([`${newer}-google-refresh`]);
        expect(seen.apple.map(({ token }) => token)).toEqual([
          `${newer}-apple-refresh`,
        ]);
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
    it("still deletes, and logs the skipped Apple revoke, without the Apple secrets", async () => {
      const { cleanupUnconfirmedUsers } = await import(
        "../apps/server/src/jobs"
      );
      const prefix = `rv-skip-${op()}`;
      const id = await seed(prefix, "gone");
      const seen = intercept();
      try {
        await cleanupUnconfirmedUsers(env(), now);
        expect(await exists(id)).toBe(false);
        expect(seen.google).toContain(`${id}-google-refresh`);
        expect(seen.apple).toEqual([]);
        expect(seen.logged("token_revoke_skipped", "apple")).toBe(true);
      } finally {
        seen.restore();
        await cleanup(prefix);
      }
    });
  });
});

describe("weekly backup failures", () => {
  it("keeps a full daily cleanup invocation within the free D1 statement budget", async () => {
    const { dailyMaintenance } = await import("../apps/server/src/jobs");
    const prefix = `cleanup-${op()}`;
    for (let index = 0; index < 15; index++)
      await db
        .prepare(
          "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,'project-web','demo-owner','old.pdf','application/pdf',1,?,'synthetic',0,'2020-01-01T00:00:00.000Z')",
        )
        .bind(`${prefix}-file-${index}`, `${prefix}/file-${index}`)
        .run();
    for (let index = 0; index < 5; index++)
      await db
        .prepare(
          "INSERT INTO profile_avatars(id,user_id,mime,size,object_key,hash,ready,created_at) VALUES(?,'demo-owner','image/png',1,?,'synthetic',0,'2020-01-01T00:00:00.000Z')",
        )
        .bind(`${prefix}-avatar-${index}`, `${prefix}/avatar-${index}`)
        .run();
    let queries = 0;
    const count = (amount = 1) => {
      queries += amount;
      if (queries > 50) throw new Error("D1 statement budget exceeded");
    };
    const statements = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    const limitedDb = {
      prepare(query: string) {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
          const wrapped = {
            bind: (...values: unknown[]) => wrap(statement.bind(...values)),
            all: <T>() => {
              count();
              return statement.all<T>();
            },
            first: <T>() => {
              count();
              return statement.first<T>();
            },
            run: () => {
              count();
              return statement.run();
            },
          } as D1PreparedStatement;
          statements.set(wrapped, statement);
          return wrapped;
        };
        return wrap(db.prepare(query));
      },
      batch(batch: D1PreparedStatement[]) {
        count(batch.length);
        return db.batch(
          batch.map((statement) => statements.get(statement) ?? statement),
        );
      },
    } as D1Database;
    try {
      await expect(
        dailyMaintenance({
          DB: limitedDb,
          FILES: await mf.getR2Bucket("FILES"),
          // With login codes on, the unconfirmed-account step runs too and
          // must fit in the same budget.
          AUTH_EMAIL_ENABLED: "true",
        } as unknown as import("../packages/api/src/context").Env),
      ).resolves.toBeUndefined();
      expect(queries).toBeLessThanOrEqual(50);
      expect(queries).toBeGreaterThan(40);
    } finally {
      await db
        .prepare("DELETE FROM attachments WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
      await db
        .prepare("DELETE FROM profile_avatars WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
    }
  });
  it("runs daily cleanup without export credentials or external API calls", async () => {
    const { dailyMaintenance } = await import("../apps/server/src/jobs");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(
        new Error("Daily maintenance must not call external backup APIs"),
      );
    try {
      await expect(
        dailyMaintenance({
          DB: db,
          FILES: await mf.getR2Bucket("FILES"),
        } as unknown as import("../packages/api/src/context").Env),
      ).resolves.toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("keeps existing SQL copies when export authorization fails", async () => {
    const { weeklyBackup } = await import("../apps/server/src/jobs");
    const bucket = await mf.getR2Bucket("BACKUPS");
    const before = (await bucket.list({ prefix: "daily/" })).objects.map(
      (object) => object.key,
    );
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response("private API error body", { status: 401 }),
      );
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        weeklyBackup({
          BACKUPS: bucket,
          BACKUP_API_TOKEN: "test-only-placeholder",
          CLOUDFLARE_ACCOUNT_ID: "test-account",
          D1_DATABASE_ID: "test-db",
        } as unknown as import("../packages/api/src/context").Env),
      ).rejects.toThrow("WeeklyBackupFailed:BackupExportHTTP401");
      expect(
        (await bucket.list({ prefix: "daily/" })).objects.map(
          (object) => object.key,
        ),
      ).toEqual(before);
      expect(logs.mock.calls).toEqual([
        [
          JSON.stringify({
            event: "backup_export_rejected",
            status: 401,
            codes: [],
          }),
        ],
        [
          JSON.stringify({
            event: "backup_authorization_check",
            tokenHttpStatus: 401,
            tokenVerified: false,
            tokenStatus: "unknown",
            tokenWindowValid: null,
            databaseHttpStatus: 401,
            databaseReadable: null,
            diagnosticFailure: "token",
            tokenFailureReason: "invalid_response",
            databaseFailureReason: "invalid_response",
          }),
        ],
        [
          JSON.stringify({
            event: "backup_failed",
            cause: "BackupExportHTTP401",
          }),
        ],
      ]);
    } finally {
      fetchMock.mockRestore();
      logs.mockRestore();
    }
  });

  it("logs only numeric Cloudflare rejection codes without exposing private messages", async () => {
    const { weeklyBackup } = await import("../apps/server/src/jobs");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json(
          {
            errors: [
              { code: 10000, message: "private-token-or-signed-url" },
              { code: "private-token-or-signed-url" },
              null,
              { code: -1 },
              { code: 10001.5 },
            ],
          },
          { status: 403 },
        ),
      );
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        weeklyBackup({
          BACKUP_API_TOKEN: "test-only-placeholder",
          CLOUDFLARE_ACCOUNT_ID: "test-account",
          D1_DATABASE_ID: "test-db",
        } as unknown as import("../packages/api/src/context").Env),
      ).rejects.toThrow("WeeklyBackupFailed:BackupExportHTTP403");
      expect(logs.mock.calls).toEqual([
        [
          JSON.stringify({
            event: "backup_export_rejected",
            status: 403,
            codes: [10000],
          }),
        ],
        [
          JSON.stringify({
            event: "backup_authorization_check",
            tokenHttpStatus: 403,
            tokenVerified: false,
            tokenStatus: "unknown",
            tokenWindowValid: null,
            databaseHttpStatus: 403,
            databaseReadable: false,
            diagnosticFailure: null,
            tokenFailureReason: null,
            databaseFailureReason: null,
          }),
        ],
        [
          JSON.stringify({
            event: "backup_failed",
            cause: "BackupExportHTTP403",
          }),
        ],
      ]);
    } finally {
      fetchMock.mockRestore();
      logs.mockRestore();
    }
  });

  it.each([
    {
      name: "valid token and DB read access",
      tokenCode: 200,
      status: "active",
      bounds: {},
      dbCode: 200,
      window: true,
      failure: null,
    },
    {
      name: "valid token with denied DB access",
      tokenCode: 200,
      status: "active",
      bounds: {},
      dbCode: 403,
      window: true,
      failure: null,
    },
    {
      name: "invalid token",
      tokenCode: 401,
      status: "unknown",
      bounds: {},
      dbCode: 401,
      window: null,
      failure: null,
    },
    {
      name: "disabled token",
      tokenCode: 200,
      status: "disabled",
      bounds: {},
      dbCode: 401,
      window: true,
      failure: null,
    },
    {
      name: "not yet valid token",
      tokenCode: 200,
      status: "active",
      bounds: { not_before: "9999-01-01T00:00:00Z" },
      dbCode: 401,
      window: false,
      failure: null,
    },
    {
      name: "expired token window",
      tokenCode: 200,
      status: "active",
      bounds: { expires_on: "2000-01-01T00:00:00Z" },
      dbCode: 401,
      window: false,
      failure: null,
    },
    {
      name: "malformed token window",
      tokenCode: 200,
      status: "active",
      bounds: { expires_on: "private-invalid-date" },
      dbCode: 200,
      window: null,
      failure: null,
    },
    {
      name: "token diagnostic network failure",
      tokenCode: null,
      status: "unknown",
      bounds: {},
      dbCode: 200,
      window: null,
      failure: "token",
    },
    {
      name: "DB diagnostic network failure",
      tokenCode: 200,
      status: "active",
      bounds: {},
      dbCode: null,
      window: true,
      failure: "database",
    },
    {
      name: "token verification timeout with working DB access",
      tokenCode: null,
      status: "unknown",
      bounds: {},
      dbCode: 200,
      window: null,
      failure: "token",
      tokenFailure: "timeout",
    },
    {
      name: "token verification redirect with working DB access",
      tokenCode: null,
      status: "unknown",
      bounds: {},
      dbCode: 200,
      window: null,
      failure: "token",
      tokenFailure: "redirect_rejected",
    },
    {
      name: "token verification subrequest limit with working DB access",
      tokenCode: null,
      status: "unknown",
      bounds: {},
      dbCode: 200,
      window: null,
      failure: "token",
      tokenFailure: "subrequest_limit",
    },
  ])(
    "distinguishes $name without changing the export failure or exposing credentials",
    async ({
      tokenCode,
      status,
      bounds,
      dbCode,
      window,
      failure,
      tokenFailure,
    }) => {
      const { weeklyBackup } = await import("../apps/server/src/jobs");
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          expect(new Headers(init?.headers).get("Authorization")).toBe(
            "Bearer test-only-placeholder",
          );
          const url = String(input);
          if (url.endsWith("/export"))
            return Response.json(
              { errors: [{ code: 10000, message: "private-token-message" }] },
              { status: 401 },
            );
          expect(init?.redirect).toBe("manual");
          expect(init?.signal).toBeInstanceOf(AbortSignal);
          if (url.endsWith("/user/tokens/verify")) {
            if (tokenCode === null) {
              const error = new Error(
                tokenFailure === "redirect_rejected"
                  ? "private-secret redirect rejected"
                  : tokenFailure === "subrequest_limit"
                    ? "Too many subrequests: private-secret"
                    : "private-token-or-network-message",
              );
              if (tokenFailure === "timeout") error.name = "TimeoutError";
              throw error;
            }
            return Response.json(
              {
                success: tokenCode === 200,
                ...(tokenCode === 200
                  ? { result: { id: "private-token-id", status, ...bounds } }
                  : {}),
              },
              { status: tokenCode },
            );
          }
          expect(url).toBe(
            "https://api.cloudflare.com/client/v4/accounts/test-account/d1/database/test-db?fields=uuid",
          );
          if (dbCode === null)
            throw new Error("private-token-or-database-message");
          return Response.json(
            {
              success: dbCode === 200,
              result: { uuid: "test-db", name: "private-db-name" },
            },
            { status: dbCode },
          );
        });
      const logs = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await expect(
          weeklyBackup({
            BACKUP_API_TOKEN: "test-only-placeholder",
            CLOUDFLARE_ACCOUNT_ID: "test-account",
            D1_DATABASE_ID: "test-db",
          } as unknown as import("../packages/api/src/context").Env),
        ).rejects.toThrow("WeeklyBackupFailed:BackupExportHTTP401");
        expect(JSON.parse(logs.mock.calls[1][0])).toEqual({
          event: "backup_authorization_check",
          tokenHttpStatus: tokenCode,
          tokenVerified: tokenCode === 200,
          tokenStatus: status,
          tokenWindowValid: window,
          databaseHttpStatus: dbCode,
          databaseReadable: dbCode === null ? null : dbCode === 200,
          diagnosticFailure: failure,
          tokenFailureReason:
            tokenCode === null ? (tokenFailure ?? "request_failed") : null,
          databaseFailureReason: dbCode === null ? "request_failed" : null,
        });
        expect(fetchMock).toHaveBeenCalledTimes(3);
        const serialized = JSON.stringify(logs.mock.calls);
        expect(serialized).not.toContain("private-");
        expect(serialized).not.toContain("test-only-placeholder");
        expect(logs.mock.calls[2]).toEqual([
          JSON.stringify({
            event: "backup_failed",
            cause: "BackupExportHTTP401",
          }),
        ]);
      } finally {
        fetchMock.mockRestore();
        logs.mockRestore();
      }
    },
  );

  it("does not prune copies after a failed R2 write or expose its error message", async () => {
    const { weeklyBackup } = await import("../apps/server/src/jobs");
    const sensitive =
      "https://backup.example.test/export.sql?secret=test-value";
    const put = vi.fn(async () => {
      throw new Error(sensitive);
    });
    const list = vi.fn(),
      remove = vi.fn();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).includes("api.cloudflare.com")
          ? Response.json({
              success: true,
              result: {
                status: "complete",
                result: { signed_url: sensitive },
              },
            })
          : new Response("-- test SQL"),
      );
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        weeklyBackup({
          BACKUPS: { put, list, delete: remove },
          BACKUP_API_TOKEN: "test-only-placeholder",
          CLOUDFLARE_ACCOUNT_ID: "test-account",
          D1_DATABASE_ID: "test-db",
        } as unknown as import("../packages/api/src/context").Env),
      ).rejects.toThrow(/^WeeklyBackupFailed:UnknownError$/);
      expect(put).toHaveBeenCalledOnce();
      expect(list).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(logs.mock.calls).toEqual([
        [JSON.stringify({ event: "backup_failed", cause: "UnknownError" })],
      ]);
    } finally {
      fetchMock.mockRestore();
      logs.mockRestore();
    }
  });
});

describe("mobile authorization and delivery", () => {
  const token = "ExpoPushToken[1234567890123456789012]";
  const installationId = "eb15f759-767d-4861-9a46-1ee10e28e359";

  it("validates push tokens and only lets the owner unregister an installation", async () => {
    await expect(
      owner.push.register({
        installationId,
        token: "bad",
        platform: "android",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await owner.push.register({ installationId, token, platform: "android" });
    await expect(
      outsider.push.register({
        installationId,
        token: "ExpoPushToken[anotherdevice1234567890]",
        platform: "android",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      outsider.push.register({
        installationId: crypto.randomUUID(),
        token,
        platform: "android",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await outsider.push.unregister({ installationId });
    expect(
      (
        await db
          .prepare("SELECT user_id AS userId FROM push_devices WHERE id=?")
          .bind(installationId)
          .first<{ userId: string }>()
      )?.userId,
    ).toBe("demo-owner");
    await owner.push.register({ installationId, token, platform: "android" });
    expect(
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM push_devices WHERE id=?")
          .bind(installationId)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
  });

  it("reclaims a device ID only after the previous user's session has expired", async () => {
    const { registerPush } = await import("../packages/api/src/mobile");
    const id = crypto.randomUUID();
    const staleSession = crypto.randomUUID();
    const oldToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    const newToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    await db
      .prepare(
        "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        staleSession,
        Date.now() - 60_000,
        crypto.randomUUID(),
        Date.now() - 120_000,
        Date.now() - 120_000,
        "demo-owner",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO push_devices(id,user_id,session_id,token,platform,registered_at) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        id,
        "demo-owner",
        staleSession,
        oldToken,
        "android",
        new Date().toISOString(),
      )
      .run();
    try {
      await registerPush(
        {
          env: { DB: db },
          user: { id: "demo-member" },
          sessionId: crypto.randomUUID(),
        } as import("../packages/api/src/context").Context,
        { installationId: id, token: newToken, platform: "android" },
      );
      expect(
        await db
          .prepare(
            "SELECT user_id AS userId,token FROM push_devices WHERE id=?",
          )
          .bind(id)
          .first(),
      ).toMatchObject({ userId: "demo-member", token: newToken });
    } finally {
      await db.prepare("DELETE FROM push_devices WHERE id=?").bind(id).run();
      await db
        .prepare("DELETE FROM session WHERE id=?")
        .bind(staleSession)
        .run();
    }
  });

  it("does not send to a push token replaced between selection and claiming", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const id = crypto.randomUUID();
    const oldToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    const newToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    await owner.push.register({
      installationId: id,
      token: oldToken,
      platform: "android",
    });
    const now = new Date();
    const notificationId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,'demo-owner','project-web','mention','token rotation',?,?)",
      )
      .bind(notificationId, notificationId, now.toISOString())
      .run();
    let replaced = false;
    const racingDb = {
      prepare(query: string) {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => wrap(statement.bind(...values)),
            first: <T>() => statement.first<T>(),
            run: () => statement.run(),
            all: async <T>() => {
              const result = await statement.all<T>();
              if (query.includes("p.token,n.kind,d.attempts") && !replaced) {
                replaced = true;
                await owner.push.register({
                  installationId: id,
                  token: newToken,
                  platform: "android",
                });
              }
              return result;
            },
          }) as D1PreparedStatement;
        return wrap(db.prepare(query));
      },
    } as D1Database;
    const env = {
      DB: racingDb,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    const sent: Array<{ to: string; data: { notificationId: string } }> = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/send")) {
          const messages = JSON.parse(String(init?.body)) as typeof sent;
          sent.push(...messages);
          return Response.json({
            data: messages.map(() => ({
              status: "ok",
              id: crypto.randomUUID(),
            })),
          });
        }
        if (String(input).endsWith("/push/getReceipts"))
          return Response.json({ data: {} });
        throw new Error("Unexpected push endpoint");
      });
    try {
      await dispatchPush(env, now);
      expect(replaced).toBe(true);
      expect(sent.map((message) => message.to)).not.toContain(oldToken);
      expect(
        await db
          .prepare(
            "SELECT state,attempts FROM push_deliveries WHERE notification_id=? AND device_id=?",
          )
          .bind(notificationId, id)
          .first(),
      ).toMatchObject({ state: "pending", attempts: 0 });
      await dispatchPush(env, new Date(now.getTime() + 60_000));
      expect(
        sent.filter(
          (message) =>
            message.to === newToken &&
            message.data.notificationId === notificationId,
        ),
      ).toHaveLength(1);
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId: id });
      await db
        .prepare("DELETE FROM notifications WHERE id=?")
        .bind(notificationId)
        .run();
    }
  });

  it("filters widget content by current project membership and rejects foreign settings", async () => {
    await expect(
      outsider.widgets.configure({
        slot: 1,
        kind: "project",
        projectId: "project-web",
        assignee: "all",
        period: "all",
        priority: "all",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await owner.widgets.configure({
      slot: 1,
      kind: "project",
      projectId: "project-web",
      assignee: "all",
      period: "all",
      priority: "all",
    });
    const before = await owner.widgets.read();
    // A project widget without a selected project covers every project the user belongs to.
    expect(before.slots[2]).toMatchObject({
      kind: "project",
      projectId: null,
      title: "すべてのプロジェクト",
    });
    expect(
      before.slots[2].tasks.some((task) => task.id === "task-secret"),
    ).toBe(false);
    expect(
      before.slots[0].tasks.some((task) => task.id === "task-secret"),
    ).toBe(false);
    expect(before.slots[0].tasks.length).toBeGreaterThan(0);
    await db
      .prepare("DELETE FROM project_members WHERE project_id=? AND user_id=?")
      .bind("project-web", "demo-owner")
      .run();
    try {
      const after = await owner.widgets.read();
      expect(after.slots[0]).toMatchObject({
        accessRevoked: true,
        projectId: null,
        tasks: [],
      });
      expect(after.slots[0].title).toBe("プロジェクトを選択");
    } finally {
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?)",
        )
        .bind("project-web", "demo-owner", "admin")
        .run();
    }
  });

  it("issues a widget key to a local development account", async () => {
    const { key } = await owner.widgets.issueKey({
      installationId: crypto.randomUUID(),
      platform: "android",
    });
    const response = await mf.dispatchFetch(
      "http://localhost/api/native/widget/content?slots=2",
      { headers: { Authorization: `Bearer ${key}` } },
    );
    expect(response.status).toBe(200);
    // Without a key the development fallback account does not apply here.
    expect(
      (
        await mf.dispatchFetch(
          "http://localhost/api/native/widget/content?slots=2",
        )
      ).status,
    ).toBe(401);
  });

  it("lists only tasks without a deadline for the undated period and keeps calendars dated", async () => {
    const now = new Date().toISOString();
    await db
      .prepare(
        "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) VALUES('widget-undated','project-web','Undated widget task','todo','medium','demo-owner',NULL,?,?),('widget-dated','project-web','Dated widget task','todo','medium','demo-owner',?,?,?)",
      )
      .bind(now, now, tokyoDate(), now, now)
      .run();
    try {
      await owner.widgets.configure({
        slot: 3,
        kind: "project",
        projectId: null,
        assignee: "me",
        period: "none",
        priority: "all",
      });
      const slot = (await owner.widgets.read()).slots[2];
      expect(slot.tasks.some((task) => task.id === "widget-undated")).toBe(
        true,
      );
      expect(slot.tasks.some((task) => task.id === "widget-dated")).toBe(false);
      expect(
        slot.tasks.every((task) => task.dueDate === null && !task.dueAt),
      ).toBe(true);
      await expect(
        owner.widgets.configure({
          slot: 2,
          kind: "calendar",
          projectId: null,
          assignee: "all",
          period: "none",
          priority: "all",
        }),
      ).rejects.toBeDefined();
    } finally {
      await db
        .prepare(
          "DELETE FROM tasks WHERE id IN ('widget-undated','widget-dated')",
        )
        .run();
      await owner.widgets.configure({
        slot: 3,
        kind: "project",
        projectId: null,
        assignee: "me",
        period: "week",
        priority: "all",
      });
    }
  });

  it("orders list widgets by the chosen sort, keeps calendars on deadline order and returns up to 50 tasks", async () => {
    const now = Date.now();
    const rows = [
      // id, priority, due date, updated offset (ms)
      ["widget-sort-a", "low", "2026-12-01", 3000],
      ["widget-sort-b", "urgent", "2026-12-20", 1000],
      ["widget-sort-c", "high", null, 2000],
    ] as const;
    for (const [id, priority, due, offset] of rows)
      await db
        .prepare(
          "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) VALUES(?,?,?,'todo',?,?,?,?,?)",
        )
        .bind(
          id,
          "project-web",
          id,
          priority,
          "demo-owner",
          due,
          new Date(now).toISOString(),
          new Date(now + offset).toISOString(),
        )
        .run();
    const order = async (sort: "due" | "priority" | "updated") => {
      await owner.widgets.configure({
        slot: 3,
        kind: "project",
        projectId: "project-web",
        assignee: "me",
        period: "all",
        priority: "all",
        sort,
      });
      const slot = (await owner.widgets.read()).slots[2];
      expect(slot.sort).toBe(sort);
      return slot.tasks
        .map((task) => task.id)
        .filter((id) => id.startsWith("widget-sort-"));
    };
    try {
      expect(await order("due")).toEqual([
        "widget-sort-a",
        "widget-sort-b",
        "widget-sort-c",
      ]);
      expect(await order("priority")).toEqual([
        "widget-sort-b",
        "widget-sort-c",
        "widget-sort-a",
      ]);
      expect(await order("updated")).toEqual([
        "widget-sort-a",
        "widget-sort-c",
        "widget-sort-b",
      ]);
      // A calendar never stores a list order, even when one is sent.
      await owner.widgets.configure({
        slot: 2,
        kind: "calendar",
        projectId: null,
        assignee: "all",
        period: "month",
        priority: "all",
        sort: "priority",
      });
      expect((await owner.widgets.read()).slots[1].sort).toBe("due");
      await db
        .prepare(
          "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<60) INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,created_at,updated_at) SELECT 'widget-many-' || i,'project-web','Many','todo','medium','demo-owner',?,? FROM n",
        )
        .bind(new Date(now).toISOString(), new Date(now).toISOString())
        .run();
      const many = (await owner.widgets.read()).slots[2];
      expect(many.tasks).toHaveLength(50);
    } finally {
      await db
        .prepare(
          "DELETE FROM tasks WHERE id LIKE 'widget-sort-%' OR id LIKE 'widget-many-%'",
        )
        .run();
      await owner.widgets.configure({
        slot: 3,
        kind: "project",
        projectId: null,
        assignee: "me",
        period: "week",
        priority: "all",
        sort: "due",
      });
      await owner.widgets.configure({
        slot: 2,
        kind: "calendar",
        projectId: null,
        assignee: "me",
        period: "month",
        priority: "all",
        sort: "due",
      });
    }
  });

  it("saves a custom widget name, trims it and falls back to the kind title when cleared", async () => {
    const base = {
      slot: 4,
      kind: "mine" as const,
      projectId: null,
      assignee: "me" as const,
      period: "week" as const,
      priority: "all" as const,
      sort: "due" as const,
    };
    try {
      await owner.widgets.configure({ ...base, name: "  今週やること  " });
      const named = (await owner.widgets.read()).slots[3];
      expect(named.name).toBe("今週やること");
      expect(named.title).toBe("今週やること");
      await expect(
        owner.widgets.configure({ ...base, name: "あ".repeat(31) }),
      ).rejects.toThrow();
      await owner.widgets.configure({ ...base, name: "   " });
      const cleared = (await owner.widgets.read()).slots[3];
      expect(cleared.name).toBeNull();
      expect(cleared.title).toBe("自分のタスク");
    } finally {
      await owner.widgets.configure({
        ...base,
        kind: "project",
        name: null,
      });
    }
  });

  it("lists only the user's own memos, newest first, in a memo widget", async () => {
    const insert = db.prepare(
      "INSERT INTO personal_notes(id,user_id,title,body,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    );
    await db.batch([
      insert.bind(
        "widget-note-old",
        "demo-owner",
        "古いメモ",
        "",
        "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z",
      ),
      insert.bind(
        "widget-note-new",
        "demo-owner",
        "新しいメモ",
        "一行目\n二行目",
        "2026-01-02T00:00:00Z",
        "2099-01-02T00:00:00Z",
      ),
      insert.bind(
        "widget-note-other",
        "demo-member",
        "他人のメモ",
        "",
        "2026-01-03T00:00:00Z",
        "2099-01-03T00:00:00Z",
      ),
    ]);
    try {
      // Task filters sent with a memo widget are dropped.
      await owner.widgets.configure({
        slot: 4,
        kind: "notes",
        projectId: "project-web",
        assignee: "all",
        period: "today",
        priority: "high",
        sort: "due",
      });
      const memo = (await owner.widgets.read()).slots[3];
      expect(memo).toMatchObject({
        kind: "notes",
        projectId: null,
        assignee: "me",
        period: "all",
        priority: "all",
        sort: "updated",
        title: "メモ",
        accessRevoked: false,
        tasks: [],
        addButton: false,
      });
      const ids = memo.notes.map((note) => note.id);
      expect(ids[0]).toBe("widget-note-new");
      expect(ids).toContain("widget-note-old");
      expect(ids).not.toContain("widget-note-other");
      expect(memo.notes[0].preview).toBe("一行目 二行目");
      expect((await owner.widgets.read()).slots[2].notes).toEqual([]);
      const memoBase = {
        slot: 4,
        kind: "notes" as const,
        projectId: null,
        assignee: "me" as const,
        period: "all" as const,
        priority: "all" as const,
        sort: "updated" as const,
      };
      await owner.widgets.configure({ ...memoBase, addButton: true });
      expect((await owner.widgets.read()).slots[3].addButton).toBe(true);
      // The add button belongs to memo widgets only.
      await owner.widgets.configure({
        ...memoBase,
        kind: "mine",
        addButton: true,
      });
      expect((await owner.widgets.read()).slots[3].addButton).toBe(false);
    } finally {
      await owner.widgets.configure({
        slot: 4,
        kind: "project",
        projectId: null,
        assignee: "me",
        period: "week",
        priority: "all",
        sort: "due",
      });
      await db
        .prepare("DELETE FROM personal_notes WHERE id LIKE 'widget-note-%'")
        .run();
    }
  });

  it("counts all calendar tasks even when the visible list is limited", async () => {
    const date = tokyoDate();
    await db
      .prepare(
        "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<25) INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) SELECT 'widget-count-' || n,'project-web','Calendar test','todo','medium','demo-owner',?,?,? FROM numbers",
      )
      .bind(date, new Date().toISOString(), new Date().toISOString())
      .run();
    try {
      const calendar = (await owner.widgets.read()).slots[1];
      expect(calendar.tasks).toHaveLength(20);
      expect(calendar.days.find((item) => item.date === date)?.count).toBe(27);
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE id LIKE 'widget-count-%'")
        .run();
    }
  });

  it("counts the whole selected month, including its past and final dates and completed tasks, within membership and filters", async () => {
    const today = tokyoDate();
    const month = today.slice(0, 7);
    const [year, number] = month.split("-").map(Number);
    const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
    const timedLast = new Date(
      Date.UTC(year, number - 1, Number(last.slice(-2)) - 1, 15, 30),
    ).toISOString();
    await owner.widgets.configure({
      slot: 2,
      kind: "calendar",
      projectId: "project-web",
      assignee: "me",
      period: "month",
      priority: "high",
    });
    const before = (await owner.widgets.read()).slots[1];
    const definitions = [
      [
        "first",
        "project-web",
        "todo",
        "high",
        "demo-owner",
        `${month}-01`,
        null,
      ],
      ["last", "project-web", "todo", "high", "demo-owner", null, timedLast],
      ["done", "project-web", "done", "high", "demo-owner", last, null],
      ["priority", "project-web", "todo", "low", "demo-owner", last, null],
      ["assignee", "project-web", "todo", "high", "demo-member", last, null],
      ["foreign", "project-private", "todo", "high", "demo-owner", last, null],
      [
        "outside",
        "project-web",
        "todo",
        "high",
        "demo-owner",
        new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10),
        null,
      ],
    ];
    const createdAt = new Date().toISOString();
    try {
      await db.batch(
        definitions.map(
          ([name, project, status, priority, assignee, dueDate, dueAt]) =>
            db
              .prepare(
                "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,due_at,created_at,updated_at) VALUES(?,?,'Widget month regression',?,?,?,?,?,?,?)",
              )
              .bind(
                `widget-month-${name}`,
                project,
                status,
                priority,
                assignee,
                dueDate,
                dueAt,
                createdAt,
                createdAt,
              ),
        ),
      );
      const after = (await owner.widgets.read()).slots[1];
      // The final date also counts the completed task.
      for (const [date, added] of [
        [`${month}-01`, 1],
        [last, 2],
      ] as const) {
        const baseline =
          before.days.find((day) => day.date === date)?.count ?? 0;
        expect(after.days.find((day) => day.date === date)?.count).toBe(
          baseline + added,
        );
      }
      expect(after.days.every((day) => day.date.startsWith(month))).toBe(true);
      expect(after.tasks.some((task) => task.id === "widget-month-first")).toBe(
        true,
      );
      expect(after.tasks.some((task) => task.id === "widget-month-last")).toBe(
        true,
      );
      expect(
        after.tasks.some((task) => task.id === "widget-month-foreign"),
      ).toBe(false);
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE id LIKE 'widget-month-%'")
        .run();
    }
  });

  it("keeps timed calendar tasks inside every selected filter", async () => {
    const date = tokyoDate();
    await owner.widgets.configure({
      slot: 2,
      kind: "calendar",
      projectId: "project-web",
      assignee: "me",
      period: "today",
      priority: "high",
    });
    const before = (await owner.widgets.read()).slots[1];
    const unrelatedId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_at,created_at,updated_at) VALUES(?,?,'Unrelated timed task','done','low','demo-member',?,?,?)",
      )
      .bind(
        unrelatedId,
        "project-brand",
        `${date}T03:00:00.000Z`,
        new Date().toISOString(),
        new Date().toISOString(),
      )
      .run();
    try {
      const after = (await owner.widgets.read()).slots[1];
      expect(after.tasks.map((task) => task.id)).toEqual(
        before.tasks.map((task) => task.id),
      );
      expect(after.days).toEqual(before.days);
    } finally {
      await db.prepare("DELETE FROM tasks WHERE id=?").bind(unrelatedId).run();
    }
  });

  it("navigates any calendar month and paginates that day's authorized tasks, including completed ones", async () => {
    await owner.widgets.configure({
      slot: 2,
      kind: "calendar",
      projectId: "project-web",
      assignee: "me",
      period: "month",
      priority: "high",
    });
    const date = "2027-02-28",
      updatedAt = "2026-10-10T12:00:00.000Z";
    const query = (path: string, user = "demo-owner") =>
      mf.dispatchFetch(`http://localhost/api/native/widgets/2/${path}`, {
        headers: { Cookie: `taskroom_dev=${user}` },
      });
    try {
      await db
        .prepare(
          "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<55) INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) SELECT 'interactive-day-' || i,'project-web','Day test','todo','high','demo-owner',?,?,? FROM n",
        )
        .bind(date, updatedAt, updatedAt)
        .run();
      await db.batch([
        db
          .prepare(
            "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) VALUES('interactive-day-foreign','project-private','Private test','todo','high','demo-owner',?,?,?)",
          )
          .bind(date, updatedAt, updatedAt),
        db
          .prepare(
            "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_at,created_at,updated_at) VALUES('interactive-day-timed','project-web','Timed test','todo','high','demo-owner','2027-02-27T15:01:00Z',?,?)",
          )
          .bind(updatedAt, updatedAt),
        db
          .prepare(
            "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,due_date,created_at,updated_at) VALUES('interactive-day-done','project-web','Done test','done','high','demo-owner',?,?,?)",
          )
          .bind(date, updatedAt, updatedAt),
      ]);
      const calendar = await query("calendar?month=2027-02");
      expect(calendar.status).toBe(200);
      expect(await calendar.json()).toMatchObject({
        month: "2027-02",
        days: [{ date, count: 57 }],
      });
      const first = (await (await query(`day?date=${date}`)).json()) as {
        tasks: Array<{ id: string }>;
        nextCursor: { updatedAt: string; id: string };
      };
      expect(first.tasks).toHaveLength(50);
      expect(first.nextCursor).toBeTruthy();
      const second = (await (
        await query(`day?date=${date}&${new URLSearchParams(first.nextCursor)}`)
      ).json()) as { tasks: Array<{ id: string }>; nextCursor: unknown };
      expect(second.tasks).toHaveLength(7);
      expect(second.nextCursor).toBeNull();
      const offset = {
        ...first.nextCursor,
        updatedAt: "2026-10-10T21:00:00.000+09:00",
      };
      const samePage = await query(
        `day?date=${date}&${new URLSearchParams(offset)}`,
      );
      expect(samePage.status).toBe(200);
      expect(await samePage.json()).toEqual(second);
      expect(
        new Set([...first.tasks, ...second.tasks].map((task) => task.id)).size,
      ).toBe(57);
      const listed = [...first.tasks, ...second.tasks].map((task) => task.id);
      expect(listed).toContain("interactive-day-done");
      expect(listed).not.toContain("interactive-day-foreign");
      expect((await query(`day?date=${date}`, "demo-outsider")).status).toBe(
        200,
      );
      expect((await query(`day?date=${date}`, "logged-out")).status).toBe(401);
      expect((await query("calendar?month=2027-13")).status).toBe(400);
      expect((await query("day?date=2027-02-29")).status).toBe(400);
      expect((await query(`day?date=${date}&id=missing`)).status).toBe(400);
      await db
        .prepare(
          "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-owner'",
        )
        .run();
      expect((await query("calendar?month=2027-02")).status).toBe(403);
      expect((await query(`day?date=${date}`)).status).toBe(403);
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE id LIKE 'interactive-day-%'")
        .run();
      await db
        .prepare(
          "INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES('project-web','demo-owner','admin')",
        )
        .run();
    }
  });

  it("returns start-to-deadline ranges for calendar bars within the widget's scope", async () => {
    await owner.widgets.configure({
      slot: 2,
      kind: "calendar",
      projectId: "project-web",
      assignee: "me",
      period: "today",
      priority: "all",
    });
    const month = tokyoDate().slice(0, 7);
    const now = new Date().toISOString();
    const insert = (
      id: string,
      project: string,
      status: string,
      start: [string | null, string | null],
      due: [string | null, string | null],
    ) =>
      db
        .prepare(
          "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,start_date,start_at,due_date,due_at,created_at,updated_at) VALUES(?,?,'Range test',?,'medium','demo-owner',?,?,?,?,?,?)",
        )
        .bind(id, project, status, ...start, ...due, now, now);
    try {
      await db.batch([
        insert(
          "widget-range-span",
          "project-web",
          "todo",
          ["2027-03-05", null],
          ["2027-03-10", null],
        ),
        // A timed start late on the 1st in UTC is the 2nd in Tokyo.
        insert(
          "widget-range-timed",
          "project-web",
          "done",
          [null, "2027-03-01T16:00:00Z"],
          ["2027-03-04", null],
        ),
        insert(
          "widget-range-into",
          "project-web",
          "todo",
          ["2027-02-25", null],
          ["2027-03-02", null],
        ),
        insert(
          "widget-range-single",
          "project-web",
          "todo",
          ["2027-03-08", null],
          ["2027-03-08", null],
        ),
        insert(
          "widget-range-foreign",
          "project-private",
          "todo",
          ["2027-03-05", null],
          ["2027-03-10", null],
        ),
        insert(
          "widget-range-later",
          "project-web",
          "todo",
          ["2027-04-01", null],
          ["2027-04-03", null],
        ),
        insert(
          "widget-range-now",
          "project-web",
          "todo",
          [`${month}-01`, null],
          [`${month}-02`, null],
        ),
      ]);
      const response = await mf.dispatchFetch(
        "http://localhost/api/native/widgets/2/calendar?month=2027-03",
        { headers: { Cookie: "taskroom_dev=demo-owner" } },
      );
      const body = (await response.json()) as {
        ranges: Array<{
          id: string;
          start: string;
          end: string;
          done: boolean;
        }>;
      };
      expect(body.ranges).toEqual([
        {
          id: "widget-range-into",
          start: "2027-02-25",
          end: "2027-03-02",
          done: false,
        },
        {
          id: "widget-range-timed",
          start: "2027-03-02",
          end: "2027-03-04",
          done: true,
        },
        {
          id: "widget-range-span",
          start: "2027-03-05",
          end: "2027-03-10",
          done: false,
        },
      ]);
      // The current month's bars ignore the slot's deadline period, like month navigation.
      const calendar = (await owner.widgets.read()).slots[1];
      expect(calendar.ranges.map((range) => range.id)).toContain(
        "widget-range-now",
      );
      expect((await owner.widgets.read()).slots[0].ranges ?? []).toEqual([]);
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE id LIKE 'widget-range-%'")
        .run();
      await owner.widgets.configure({
        slot: 2,
        kind: "calendar",
        projectId: null,
        assignee: "me",
        period: "month",
        priority: "all",
      });
    }
  });

  it("preserves task fields and attachments when the widget sends a completion and rejects a stale version", async () => {
    const created = await owner.tasks.create({
      ...defaults,
      title: "Widget completion",
      projectId: "project-web",
      operationId: op(),
      dueDate: "2027-02-28",
      assigneeId: "demo-owner",
    });
    const read = await owner.tasks.get({ id: created.id });
    const { task, attachments } = read;
    const input = {
      ...defaults,
      ...task,
      id: task.id,
      version: task.version,
      status: "done" as const,
      attachmentIds: attachments.map((item) => item.id),
      operationId: op(),
    };
    const response = await mf.dispatchFetch(
      "http://localhost/api/rpc/tasks/update",
      {
        method: "POST",
        headers: {
          Cookie: "taskroom_dev=demo-owner",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ json: input }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      json: { id: task.id, version: task.version + 1 },
    });
    const after = (await owner.tasks.get({ id: task.id })).task;
    expect(after).toMatchObject({
      title: task.title,
      description: task.description,
      dueDate: task.dueDate,
      assigneeId: task.assigneeId,
      status: "done",
    });
    expect(after.completedAt).toBeTruthy();
    await expect(
      owner.tasks.update({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await owner.tasks.delete({
      id: task.id,
      version: after.version,
      operationId: op(),
    });
  });

  it("queues one generic push per notification and device and checks receipts", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    await owner.push.register({ installationId, token, platform: "android" });
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    const now = new Date();
    const notificationId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
      )
      .bind(
        notificationId,
        "demo-owner",
        "project-web",
        "secret message",
        `test-mobile:${notificationId}`,
        now.toISOString(),
      )
      .run();
    const sent: unknown[] = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/send")) {
          const messages = JSON.parse(String(init?.body)) as unknown[];
          sent.push(...messages);
          const tickets = messages.map(() => ({
            status: "ok",
            id: crypto.randomUUID(),
          }));
          return Response.json({
            data: tickets.length === 1 ? tickets[0] : tickets,
          });
        }
        if (String(input).endsWith("/push/getReceipts")) {
          const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
          return Response.json({
            data: Object.fromEntries(ids.map((id) => [id, { status: "ok" }])),
          });
        }
        throw new Error("Unexpected push endpoint");
      });
    try {
      await dispatchPush(env, now);
      await dispatchPush(env, new Date(now.getTime() + 16 * 60_000));
      const matching = sent.filter((item) =>
        JSON.stringify(item).includes(notificationId),
      );
      expect(matching).toHaveLength(1);
      expect(JSON.stringify(matching[0])).not.toContain("secret message");
      expect(
        (
          await db
            .prepare(
              "SELECT state FROM push_deliveries WHERE notification_id=? AND device_id=?",
            )
            .bind(notificationId, installationId)
            .first<{ state: string }>()
        )?.state,
      ).toBe("done");
      await db
        .prepare("DELETE FROM project_members WHERE project_id=? AND user_id=?")
        .bind("project-web", "demo-owner")
        .run();
      const blockedId = crypto.randomUUID();
      try {
        await db
          .prepare(
            "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'due',?,?,?)",
          )
          .bind(
            blockedId,
            "demo-owner",
            "project-web",
            "secret",
            `test-mobile:${blockedId}`,
            new Date(now.getTime() + 17 * 60_000).toISOString(),
          )
          .run();
        await dispatchPush(env, new Date(now.getTime() + 18 * 60_000));
        expect(
          sent.some((item) => JSON.stringify(item).includes(blockedId)),
        ).toBe(false);
      } finally {
        await db
          .prepare(
            "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?)",
          )
          .bind("project-web", "demo-owner", "admin")
          .run();
      }
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId });
    }
  });

  it("rotates missing receipts so later deliveries are checked before expiry", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    const deviceId = crypto.randomUUID();
    const deviceToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    const now = new Date();
    await owner.push.register({
      installationId: deviceId,
      token: deviceToken,
      platform: "android",
    });
    const notificationIds: string[] = [];
    const receiptIds: string[] = [];
    for (let index = 0; index < 6; index++) {
      const notificationId = crypto.randomUUID();
      const receiptId = crypto.randomUUID();
      const sentAt = new Date(now.getTime() - (20 - index / 2) * 60_000);
      notificationIds.push(notificationId);
      receiptIds.push(receiptId);
      await db
        .prepare(
          "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
        )
        .bind(
          notificationId,
          "demo-owner",
          "project-web",
          "receipt test",
          `test-mobile:${notificationId}`,
          sentAt.toISOString(),
        )
        .run();
      await db
        .prepare(
          "INSERT INTO push_deliveries(notification_id,device_id,state,attempts,next_attempt_at,receipt_id,updated_at) VALUES(?,?,'awaiting',1,?,?,?)",
        )
        .bind(
          notificationId,
          deviceId,
          new Date(now.getTime() + 24 * 3600_000).toISOString(),
          receiptId,
          sentAt.toISOString(),
        )
        .run();
    }
    const polled: string[][] = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (!String(input).endsWith("/push/getReceipts"))
          throw new Error("Unexpected push endpoint");
        const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
        polled.push(ids);
        return Response.json({
          data: Object.fromEntries(
            ids
              .filter((id) => id === receiptIds[5])
              .map((id) => [id, { status: "ok" }]),
          ),
        });
      });
    try {
      await dispatchPush(env, now);
      await dispatchPush(env, new Date(now.getTime() + 60_000));
      expect(polled).toEqual([receiptIds.slice(0, 4), receiptIds.slice(4)]);
      expect(
        (
          await db
            .prepare(
              "SELECT state FROM push_deliveries WHERE notification_id=? AND device_id=?",
            )
            .bind(notificationIds[5], deviceId)
            .first<{ state: string }>()
        )?.state,
      ).toBe("done");
      expect(
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS count FROM push_deliveries WHERE device_id=? AND state='awaiting'",
            )
            .bind(deviceId)
            .first<{ count: number }>()
        )?.count,
      ).toBe(5);
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId: deviceId });
      for (const id of notificationIds)
        await db.prepare("DELETE FROM notifications WHERE id=?").bind(id).run();
    }
  });

  it("does not send a pending push after its notification is a day old", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const deviceId = crypto.randomUUID();
    const deviceToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
    await owner.push.register({
      installationId: deviceId,
      token: deviceToken,
      platform: "android",
    });
    const notificationId = crypto.randomUUID();
    const oldTime = new Date(Date.now() - 25 * 3600_000).toISOString();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
      )
      .bind(
        notificationId,
        "demo-owner",
        "project-web",
        "old notification",
        `test-mobile:${notificationId}`,
        oldTime,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO push_deliveries(notification_id,device_id,state,attempts,next_attempt_at,updated_at) VALUES(?,?,'pending',0,?,?)",
      )
      .bind(notificationId, deviceId, oldTime, oldTime)
      .run();
    const sent: string[] = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/getReceipts"))
          return Response.json({ data: {} });
        const messages = JSON.parse(String(init?.body)) as Array<{
          data: { notificationId: string };
        }>;
        sent.push(...messages.map((item) => item.data.notificationId));
        return Response.json({
          data: messages.map(() => ({ status: "ok", id: crypto.randomUUID() })),
        });
      });
    try {
      await dispatchPush({
        DB: db,
        APP_ENV: "development",
      } as import("../packages/api/src/context").Env);
      expect(sent).not.toContain(notificationId);
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId: deviceId });
      await db
        .prepare("DELETE FROM notifications WHERE id=?")
        .bind(notificationId)
        .run();
    }
  });

  it("does not resend a push when Expo may have accepted an interrupted request", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    await owner.push.register({ installationId, token, platform: "android" });
    const now = new Date();
    const notificationId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
      )
      .bind(
        notificationId,
        "demo-owner",
        "project-web",
        "not for push",
        `test-mobile:${notificationId}`,
        now.toISOString(),
      )
      .run();
    let attempts = 0;
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempts++;
      throw new Error("connection dropped after send");
    });
    try {
      await dispatchPush(env, now);
      await dispatchPush(env, new Date(now.getTime() + 11 * 60_000));
      expect(attempts).toBe(1);
      expect(
        (
          await db
            .prepare(
              "SELECT state FROM push_deliveries WHERE notification_id=? AND device_id=?",
            )
            .bind(notificationId, installationId)
            .first<{ state: string }>()
        )?.state,
      ).toBe("failed");
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId });
    }
  });

  it("retries an explicitly rejected Expo rate limit response", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    await owner.push.register({ installationId, token, platform: "android" });
    const now = new Date();
    const notificationId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
      )
      .bind(
        notificationId,
        "demo-owner",
        "project-web",
        "rate-limit test",
        `test-mobile:${notificationId}`,
        now.toISOString(),
      )
      .run();
    let attempts = 0;
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/getReceipts")) {
          const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
          return Response.json({
            data: Object.fromEntries(ids.map((id) => [id, { status: "ok" }])),
          });
        }
        if (!String(input).endsWith("/push/send"))
          throw new Error("Unexpected push endpoint");
        attempts++;
        if (attempts === 1)
          return new Response("rate limited", { status: 429 });
        const messages = JSON.parse(String(init?.body)) as unknown[];
        const tickets = messages.map(() => ({
          status: "ok",
          id: crypto.randomUUID(),
        }));
        return Response.json({
          data: tickets.length === 1 ? tickets[0] : tickets,
        });
      });
    try {
      await dispatchPush(env, now);
      expect(
        await db
          .prepare(
            "SELECT state,attempts FROM push_deliveries WHERE notification_id=? AND device_id=?",
          )
          .bind(notificationId, installationId)
          .first<{ state: string; attempts: number }>(),
      ).toMatchObject({ state: "pending", attempts: 1 });
      await dispatchPush(env, new Date(now.getTime() + 3 * 60_000));
      expect(attempts).toBe(2);
      expect(
        (
          await db
            .prepare(
              "SELECT state FROM push_deliveries WHERE notification_id=? AND device_id=?",
            )
            .bind(notificationId, installationId)
            .first<{ state: string }>()
        )?.state,
      ).toBe("awaiting");
    } finally {
      mock.mockRestore();
      await owner.push.unregister({ installationId });
    }
  });

  it("keeps a newer device token when an older receipt is rejected", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    const id = crypto.randomUUID();
    const oldToken = "ExpoPushToken[oldtoken12345678901234]";
    const newToken = "ExpoPushToken[newtoken12345678901234]";
    await owner.push.register({
      installationId: id,
      token: oldToken,
      platform: "android",
    });
    const now = new Date(Date.now() + 1000);
    const notificationId = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?)",
      )
      .bind(
        notificationId,
        "demo-owner",
        "project-web",
        "old token test",
        `test-mobile:${notificationId}`,
        new Date().toISOString(),
      )
      .run();
    let targetReceiptId = "";
    let targetReceiptPolls = 0;
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/send")) {
          const messages = JSON.parse(String(init?.body)) as Array<{
            data: { notificationId: string };
          }>;
          return Response.json({
            data: messages.map((message) => {
              const id = crypto.randomUUID();
              if (message.data.notificationId === notificationId)
                targetReceiptId = id;
              return { status: "ok", id };
            }),
          });
        }
        if (String(input).endsWith("/push/getReceipts")) {
          const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
          return Response.json({
            data: Object.fromEntries(
              ids.flatMap((receivedId) => {
                if (receivedId !== targetReceiptId)
                  return [[receivedId, { status: "ok" }]];
                targetReceiptPolls++;
                return targetReceiptPolls === 1
                  ? []
                  : [
                      [
                        receivedId,
                        {
                          status: "error",
                          details: { error: "DeviceNotRegistered" },
                        },
                      ],
                    ];
              }),
            ),
          });
        }
        throw new Error("Unexpected push endpoint");
      });
    const env = {
      DB: db,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    try {
      await dispatchPush(env, now);
      await owner.push.register({
        installationId: id,
        token: newToken,
        platform: "android",
      });
      await db
        .prepare("UPDATE push_devices SET registered_at=? WHERE id=?")
        .bind(new Date(now.getTime() + 1000).toISOString(), id)
        .run();
      await dispatchPush(env, new Date(now.getTime() + 16 * 60_000));
      await dispatchPush(env, new Date(now.getTime() + 32 * 60_000));
      expect(targetReceiptPolls).toBe(2);
      expect(
        await db
          .prepare("SELECT token FROM push_devices WHERE id=?")
          .bind(id)
          .first(),
      ).toMatchObject({ token: newToken });
      expect(
        (
          await db
            .prepare(
              "SELECT state FROM push_deliveries WHERE notification_id=? AND device_id=?",
            )
            .bind(notificationId, id)
            .first<{ state: string }>()
        )?.state,
      ).toBe("failed");
    } finally {
      mock.mockRestore();
      await db
        .prepare("DELETE FROM notifications WHERE id=?")
        .bind(notificationId)
        .run();
      await owner.push.unregister({ installationId: id });
    }
  });

  it("drains a push burst without exceeding the free D1 query budget", async () => {
    const { dispatchPush } = await import("../apps/server/src/push");
    await owner.push.register({ installationId, token, platform: "android" });
    const now = new Date();
    const prefix = `burst-${crypto.randomUUID()}-`;
    for (let index = 0; index < 30; index++)
      await db
        .prepare(
          "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?,'demo-owner','project-web','mention','burst',?,?)",
        )
        .bind(`${prefix}${index}`, `${prefix}${index}`, now.toISOString())
        .run();

    let queries = 0;
    const limitedDb = {
      prepare(query: string) {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...values: unknown[]) => wrap(statement.bind(...values)),
            first: async <T>() => {
              if (++queries > 50) throw new Error("D1 query budget exceeded");
              return statement.first<T>();
            },
            all: async <T>() => {
              if (++queries > 50) throw new Error("D1 query budget exceeded");
              return statement.all<T>();
            },
            run: async () => {
              if (++queries > 50) throw new Error("D1 query budget exceeded");
              return statement.run();
            },
          }) as D1PreparedStatement;
        return wrap(db.prepare(query));
      },
    } as D1Database;
    const env = {
      DB: limitedDb,
      APP_ENV: "development",
    } as import("../packages/api/src/context").Env;
    let burstSent = 0;
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (String(input).endsWith("/push/send")) {
          const messages = JSON.parse(String(init?.body)) as Array<{
            data: { notificationId: string };
          }>;
          burstSent += messages.filter((message) =>
            message.data.notificationId.startsWith(prefix),
          ).length;
          return Response.json({
            data: messages.map(() => ({
              status: "ok",
              id: crypto.randomUUID(),
            })),
          });
        }
        return Response.json({ data: {} });
      });
    try {
      for (let minute = 0; minute < 5 && burstSent < 30; minute++) {
        queries = 0;
        await dispatchPush(env, new Date(now.getTime() + minute * 60_000));
        expect(queries).toBeLessThanOrEqual(50);
      }
      expect(burstSent).toBe(30);
      expect(
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM push_deliveries WHERE notification_id LIKE ? AND state='awaiting'",
            )
            .bind(`${prefix}%`)
            .first<{ n: number }>()
        )?.n,
      ).toBe(30);
    } finally {
      mock.mockRestore();
      await db
        .prepare("DELETE FROM notifications WHERE id LIKE ?")
        .bind(`${prefix}%`)
        .run();
      await owner.push.unregister({ installationId });
    }
  });
});

describe("moving a task to another project", () => {
  async function fileProject(id: string) {
    return (
      await db
        .prepare("SELECT project_id AS projectId FROM attachments WHERE id=?")
        .bind(id)
        .first<{ projectId: string }>()
    )?.projectId;
  }
  async function download(id: string) {
    return mf.dispatchFetch(`http://localhost/api/files/${id}`, {
      headers: { Cookie: "taskroom_dev=demo-owner" },
    });
  }

  it("moves the task with its own attachments and keeps the operation replayable", async () => {
    const fileId = op();
    expect((await upload(fileId)).status).toBe(200);
    const created = await owner.tasks.create({
      ...defaults,
      title: "移動するタスク",
      projectId: "project-web",
      assigneeId: "demo-member",
      attachmentIds: [fileId],
      completionNotificationsEnabled: true,
      operationId: op(),
    });
    const input = {
      ...defaults,
      title: "移動するタスク",
      assigneeId: "demo-member",
      attachmentIds: [fileId],
      id: created.id,
      version: 1,
      projectId: "project-brand",
      operationId: op(),
    };
    const moved = await owner.tasks.update(input);
    expect(moved.version).toBe(2);
    // A lost response is retried with the same operation: same result, no new copies.
    expect(await owner.tasks.update(input)).toEqual(moved);
    const { task, attachments } = await owner.tasks.get({ id: created.id });
    expect(task.projectId).toBe("project-brand");
    expect(attachments.map((file) => file.id)).toEqual([fileId]);
    expect(await fileProject(fileId)).toBe("project-brand");
    expect((await download(fileId)).status).toBe(200);
    const preference = await db
      .prepare(
        "SELECT project_id AS projectId,enabled FROM task_completion_preferences WHERE task_id=?",
      )
      .bind(created.id)
      .first<{ projectId: string; enabled: number }>();
    expect(preference).toEqual({ projectId: "project-brand", enabled: 1 });
  });

  it("copies an attachment the chat post still uses and leaves the post as it was", async () => {
    const fileId = op();
    expect((await upload(fileId)).status).toBe(200);
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "移動するタスクの元の投稿",
      attachmentIds: [fileId],
      operationId: op(),
    });
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
      operationId: op(),
    });
    const input = {
      ...defaults,
      attachmentIds: [fileId],
      id: created.id,
      version: 1,
      projectId: "project-team",
      operationId: op(),
    };
    const moved = await owner.tasks.update(input);
    // A retry after a lost response replays even though the shared file stayed behind.
    expect(await owner.tasks.update(input)).toEqual(moved);
    const { task, attachments } = await owner.tasks.get({ id: created.id });
    expect(task.projectId).toBe("project-team");
    // The post's project keeps the post: the task no longer points at it.
    expect(task.sourceMessageId).toBeNull();
    expect(attachments).toHaveLength(1);
    const copy = attachments[0]?.id ?? "";
    expect(copy).not.toBe(fileId);
    expect(await fileProject(copy)).toBe("project-team");
    expect(await fileProject(fileId)).toBe("project-web");
    expect(await (await download(copy)).text()).toBe(
      await (await download(fileId)).text(),
    );
    const post = (await owner.snapshot()).attachments.filter(
      (file) => file.id === fileId,
    );
    expect(post.map((file) => file.targetType)).toEqual(["message"]);
  });

  it("removes the copies of a move that loses to another edit", async () => {
    const fileId = op();
    expect((await upload(fileId)).status).toBe(200);
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "競合する移動の元の投稿",
      attachmentIds: [fileId],
      operationId: op(),
    });
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
      operationId: op(),
    });
    await member.tasks.update({
      ...defaults,
      title: "先に保存された変更",
      attachmentIds: [fileId],
      id: created.id,
      version: 1,
      operationId: op(),
    });
    const count = async () =>
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS count FROM attachments WHERE project_id='project-brand' AND hash=(SELECT hash FROM attachments WHERE id=?)",
          )
          .bind(fileId)
          .first<{ count: number }>()
      )?.count;
    const before = await count();
    await expect(
      owner.tasks.update({
        ...defaults,
        attachmentIds: [fileId],
        id: created.id,
        version: 1,
        projectId: "project-brand",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await count()).toBe(before);
    // The removed copy's object was deleted at once, so nothing stays queued.
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS count FROM file_deletions WHERE object_key LIKE 'projects/project-brand/%'",
        )
        .first<{ count: number }>(),
    ).toEqual({ count: 0 });
  });

  it("leaves the recurring series behind and drops completion settings of people outside the new project", async () => {
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      dueDate: "2026-12-01",
      recurrence: { unit: "week", interval: 1, advanceDays: 0 },
      operationId: op(),
    });
    const before = await owner.tasks.get({ id: created.id });
    expect(before.task.recurringTaskId).not.toBeNull();
    await db
      .prepare(
        "INSERT OR IGNORE INTO task_completion_preferences(user_id,task_id,project_id,enabled,version,updated_at) VALUES('demo-member',?,'project-web',1,1,?)",
      )
      .bind(created.id, new Date().toISOString())
      .run();
    const solo = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "定期タスクの移動先",
      description: "",
      color: "#62866b",
      operationId: op(),
    });
    await owner.tasks.update({
      ...defaults,
      dueDate: "2026-12-01",
      id: created.id,
      version: before.task.version,
      projectId: solo.id,
      operationId: op(),
    });
    const after = await owner.tasks.get({ id: created.id });
    expect(after.task.recurringTaskId).toBeNull();
    expect(after.task.recurringOccurrence).toBeNull();
    // The series itself stays in the old project.
    expect(
      await db
        .prepare(
          "SELECT project_id AS projectId FROM recurring_tasks WHERE id=?",
        )
        .bind(before.task.recurringTaskId)
        .first<{ projectId: string }>(),
    ).toEqual({ projectId: "project-web" });
    const preferences = await db
      .prepare(
        "SELECT user_id AS userId,project_id AS projectId FROM task_completion_preferences WHERE task_id=?",
      )
      .bind(created.id)
      .all<{ userId: string; projectId: string }>();
    expect(preferences.results.every((row) => row.projectId === solo.id)).toBe(
      true,
    );
    expect(
      preferences.results.some((row) => row.userId === "demo-member"),
    ).toBe(false);
  });

  it("refuses a move when the new project's host has no room for the files", async () => {
    const hosted = await member.projects.create({
      workspaceId: "workspace-main",
      name: "容量の少ないホスト",
      description: "",
      color: "#62866b",
      operationId: op(),
    });
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','member')",
      )
      .bind(hosted.id)
      .run();
    await db
      .prepare(
        "INSERT INTO storage_limits(user_id,bytes,updated_at) VALUES('demo-member',1,?) ON CONFLICT(user_id) DO UPDATE SET bytes=1",
      )
      .bind(new Date().toISOString())
      .run();
    try {
      const fileId = op();
      expect((await upload(fileId)).status).toBe(200);
      const created = await owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        attachmentIds: [fileId],
        operationId: op(),
      });
      await expect(
        owner.tasks.update({
          ...defaults,
          attachmentIds: [fileId],
          id: created.id,
          version: 1,
          projectId: hosted.id,
          operationId: op(),
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
          "移動先のプロジェクトのホストの添付の容量が上限に達しているため、移動できません",
      });
      expect((await owner.tasks.get({ id: created.id })).task.projectId).toBe(
        "project-web",
      );
      expect(await fileProject(fileId)).toBe("project-web");
      // A post's file is copied only after the moved ones are known to fit.
      const shared = op();
      expect((await upload(shared)).status).toBe(200);
      const message = await owner.messages.create({
        projectId: "project-web",
        body: "容量テストの元の投稿",
        attachmentIds: [shared],
        operationId: op(),
      });
      const fromPost = await owner.tasks.create({
        ...defaults,
        projectId: "project-web",
        sourceMessageId: message.id,
        operationId: op(),
      });
      const own = op();
      expect((await upload(own)).status).toBe(200);
      await expect(
        owner.tasks.update({
          ...defaults,
          attachmentIds: [shared, own],
          id: fromPost.id,
          version: 1,
          projectId: hosted.id,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await db
          .prepare(
            "SELECT COUNT(*) AS count FROM attachments WHERE project_id=?",
          )
          .bind(hosted.id)
          .first<{ count: number }>(),
      ).toEqual({ count: 0 });
    } finally {
      await db
        .prepare("DELETE FROM storage_limits WHERE user_id='demo-member'")
        .run();
    }
  });

  it("says when the new project has no host to hold the files", async () => {
    const hostless = `project-hostless-${op().slice(0, 8)}`;
    await db
      .prepare(
        "INSERT INTO projects(id,workspace_id,name,description,color,created_at) VALUES(?,'workspace-main','ホスト未定',''," +
          "'#62866b',?)",
      )
      .bind(hostless, new Date().toISOString())
      .run();
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','member')",
      )
      .bind(hostless)
      .run();
    const fileId = op();
    expect((await upload(fileId)).status).toBe(200);
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      attachmentIds: [fileId],
      operationId: op(),
    });
    await expect(
      owner.tasks.update({
        ...defaults,
        attachmentIds: [fileId],
        id: created.id,
        version: 1,
        projectId: hostless,
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "移動先のプロジェクトはホストが決まっていないため、添付ファイルを移せません",
    });
  });

  it("refuses a project the user is not in and an assignee who is not in it", async () => {
    const created = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      assigneeId: "demo-member",
      operationId: op(),
    });
    await expect(
      owner.tasks.update({
        ...defaults,
        id: created.id,
        version: 1,
        projectId: "project-private",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const solo = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "移動先テスト",
      description: "",
      color: "#62866b",
      operationId: op(),
    });
    await expect(
      owner.tasks.update({
        ...defaults,
        assigneeId: "demo-member",
        id: created.id,
        version: 1,
        projectId: solo.id,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Without the assignee the same move works.
    await owner.tasks.update({
      ...defaults,
      id: created.id,
      version: 1,
      projectId: solo.id,
      operationId: op(),
    });
    expect((await owner.tasks.get({ id: created.id })).task.projectId).toBe(
      solo.id,
    );
    await expect(member.tasks.get({ id: created.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("task drafts", () => {
  const fields = {
    title: "あとで仕上げるタスク",
    description: "メモ",
    status: "todo" as const,
    priority: "high" as const,
    assigneeId: "demo-member",
    startDate: "",
    startTime: "",
    dueDate: "2026-12-01",
    dueTime: "18:00",
    recurrence: null,
    completionNotificationsEnabled: null,
  };

  it("keeps a draft per person across devices and lets only its owner change it", async () => {
    const saved = await owner.drafts.save({
      projectId: "project-web",
      fields,
      operationId: op(),
    });
    expect(saved.version).toBe(1);
    expect((await owner.drafts.list()).drafts[0]).toMatchObject({
      id: saved.id,
      projectId: "project-web",
      fields,
    });
    expect(
      (await member.drafts.list()).drafts.some((d) => d.id === saved.id),
    ).toBe(false);
    await expect(
      member.drafts.save({
        id: saved.id,
        version: 1,
        projectId: null,
        fields,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const updated = await owner.drafts.save({
      id: saved.id,
      version: 1,
      projectId: "project-brand",
      fields: { ...fields, title: "書き直したタイトル" },
      operationId: op(),
    });
    expect(updated).toMatchObject({
      version: 2,
      projectId: "project-brand",
      fields: { title: "書き直したタイトル" },
    });
    // A save based on the older version loses to the newer one.
    await expect(
      owner.drafts.save({
        id: saved.id,
        version: 1,
        projectId: null,
        fields,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // Deleting with an older version loses to the newer one too.
    await expect(
      owner.drafts.delete({ id: saved.id, version: 1, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const removal = { id: saved.id, version: 2, operationId: op() };
    await owner.drafts.delete(removal);
    // A lost response retried with the same operation replays the deletion.
    expect(await owner.drafts.delete(removal)).toEqual({ deleted: true });
    expect(
      (await owner.drafts.list()).drafts.some((d) => d.id === saved.id),
    ).toBe(false);
  });

  it("refuses a draft id without its version, and a version without an id", async () => {
    const saved = await owner.drafts.save({
      projectId: null,
      fields,
      operationId: op(),
    });
    for (const input of [{ id: saved.id }, { version: saved.version }])
      await expect(
        owner.drafts.save({
          ...input,
          projectId: null,
          fields,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (await owner.drafts.list()).drafts.filter((d) => d.id === saved.id),
    ).toHaveLength(1);
    await owner.drafts.delete({
      id: saved.id,
      version: saved.version,
      operationId: op(),
    });
  });

  it("keeps incomplete input but rejects malformed fields", async () => {
    const partial = await owner.drafts.save({
      projectId: null,
      fields: { ...fields, title: "", dueDate: "2026-12-01", dueTime: "" },
      operationId: op(),
    });
    expect(partial.fields.title).toBe("");
    await expect(
      owner.drafts.save({
        projectId: null,
        fields: { ...fields, dueTime: "6pm" },
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await owner.drafts.delete({
      id: partial.id,
      version: 1,
      operationId: op(),
    });
    // The longest description still fits once escaped as JSON.
    const escaped = await owner.drafts.save({
      projectId: null,
      fields: { ...fields, description: '"\n'.repeat(5000) },
      operationId: op(),
    });
    expect(escaped.fields.description).toHaveLength(10000);
    await owner.drafts.delete({
      id: escaped.id,
      version: 1,
      operationId: op(),
    });
  });

  it("holds at most the draft limit and replays a creation already counted", async () => {
    const { drafts: existing } = await outsider.drafts.list();
    const created: { id: string; version: number }[] = [];
    let last: {
      projectId: null;
      fields: typeof fields;
      operationId: string;
    } | null = null;
    try {
      for (let index = existing.length; index < 50; index++) {
        last = { projectId: null, fields, operationId: op() };
        created.push(await outsider.drafts.save(last));
      }
      await expect(
        outsider.drafts.save({ projectId: null, fields, operationId: op() }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      // The last creation, retried with its operation, still returns its draft.
      if (last)
        expect((await outsider.drafts.save(last)).id).toBe(created.at(-1)?.id);
    } finally {
      for (const draft of created)
        await outsider.drafts.delete({
          id: draft.id,
          version: draft.version,
          operationId: op(),
        });
    }
  });

  it("answers NOT_FOUND to a replayed creation whose draft is gone, and a new operation saves it", async () => {
    const input = { projectId: null, fields, operationId: op() };
    const draft = await outsider.drafts.save(input);
    await outsider.drafts.delete({
      id: draft.id,
      version: draft.version,
      operationId: op(),
    });
    const error = await outsider.drafts.save(input).catch((cause) => cause);
    expect(error).toMatchObject({ code: "NOT_FOUND" });
    expect(draftSaveFailure(error, false)).toBe("retry");
    const again = await outsider.drafts.save({ ...input, operationId: op() });
    expect(again.id).not.toBe(draft.id);
    await outsider.drafts.delete({
      id: again.id,
      version: again.version,
      operationId: op(),
    });
  });

  it("keeps a draft's project only while its owner is in it, and lets only the owner fetch it", async () => {
    // A project the person is not in is stored as none.
    const elsewhere = await outsider.drafts.save({
      projectId: "project-web",
      fields,
      operationId: op(),
    });
    expect(elsewhere.projectId).toBeNull();
    const project = `draft-project-${crypto.randomUUID()}`;
    await db
      .prepare(
        "INSERT INTO projects(id,workspace_id,name,color,created_at) VALUES(?,'workspace-main','下書きの検証','#123456',?)",
      )
      .bind(project, new Date().toISOString())
      .run();
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','member')",
      )
      .bind(project)
      .run();
    const draft = await owner.drafts.save({
      projectId: project,
      fields,
      operationId: op(),
    });
    expect(draft.projectId).toBe(project);
    expect(await owner.drafts.get({ id: draft.id })).toMatchObject({
      id: draft.id,
      projectId: project,
    });
    // Someone else's draft is not found, as if it did not exist.
    await expect(member.drafts.get({ id: draft.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // Leaving the project hides it from the draft.
    await db
      .prepare("DELETE FROM project_members WHERE project_id=?")
      .bind(project)
      .run();
    expect((await owner.drafts.get({ id: draft.id })).projectId).toBeNull();
    // Deleting the project keeps the draft and clears its project.
    await db.prepare("DELETE FROM projects WHERE id=?").bind(project).run();
    expect(
      await db
        .prepare("SELECT project_id AS projectId FROM task_drafts WHERE id=?")
        .bind(draft.id)
        .first(),
    ).toEqual({ projectId: null });
    for (const [client, saved] of [
      [outsider, elsewhere],
      [owner, draft],
    ] as const)
      await client.drafts.delete({
        id: saved.id,
        version: saved.version,
        operationId: op(),
      });
  });

  it("answers the draft limit, not a conflict, when saves race for the last place", async () => {
    const { drafts: existing } = await outsider.drafts.list();
    const created: { id: string; version: number }[] = [];
    try {
      for (let index = existing.length; index < 49; index++)
        created.push(
          await outsider.drafts.save({
            projectId: null,
            fields,
            operationId: op(),
          }),
        );
      const results = await Promise.allSettled(
        [op(), op(), op()].map((operationId) =>
          outsider.drafts.save({ projectId: null, fields, operationId }),
        ),
      );
      for (const result of results)
        if (result.status === "fulfilled") created.push(result.value);
        else expect(result.reason).toMatchObject({ code: "BAD_REQUEST" });
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    } finally {
      for (const draft of created)
        await outsider.drafts.delete({
          id: draft.id,
          version: draft.version,
          operationId: op(),
        });
    }
  });

  it("removes the draft when the task made from it is created", async () => {
    const draft = await owner.drafts.save({
      projectId: "project-web",
      fields,
      operationId: op(),
    });
    const input = {
      ...defaults,
      title: fields.title,
      projectId: "project-web",
      draftId: draft.id,
      operationId: op(),
    };
    const created = await owner.tasks.create(input);
    expect(
      (await owner.drafts.list()).drafts.some((d) => d.id === draft.id),
    ).toBe(false);
    // A retried creation replays without needing the draft again.
    expect((await owner.tasks.create(input)).id).toBe(created.id);
  });

  it("uses up the draft even when the chat post already became a task", async () => {
    const message = await owner.messages.create({
      projectId: "project-web",
      body: "先に別の端末でタスクにした投稿",
      mentions: [],
      attachmentIds: [],
      operationId: op(),
    });
    const first = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
      operationId: op(),
    });
    const draft = await owner.drafts.save({
      projectId: "project-web",
      fields,
      operationId: op(),
    });
    const reused = await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      sourceMessageId: message.id,
      draftId: draft.id,
      operationId: op(),
    });
    expect(reused).toMatchObject({ id: first.id, reused: true });
    expect(
      (await owner.drafts.list()).drafts.some((d) => d.id === draft.id),
    ).toBe(false);
  });

  it("never removes someone else's draft named on a creation", async () => {
    const draft = await member.drafts.save({
      projectId: "project-web",
      fields,
      operationId: op(),
    });
    await owner.tasks.create({
      ...defaults,
      projectId: "project-web",
      draftId: draft.id,
      operationId: op(),
    });
    expect(
      (await member.drafts.list()).drafts.some((d) => d.id === draft.id),
    ).toBe(true);
    await member.drafts.delete({
      id: draft.id,
      version: 1,
      operationId: op(),
    });
  });
});
