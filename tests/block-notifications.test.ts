import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { dispatchPush } from "../apps/server/src/push";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import type { Env } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  type RecurrenceRule,
  recurrenceDates,
  tokyoDate,
} from "../packages/shared/src/index";

const op = () => crypto.randomUUID();
let mf: Miniflare, db: D1Database, env: Env;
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
const owner = client("demo-owner");
const member = client("demo-member");
const outsider = client("demo-outsider");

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
      BETTER_AUTH_SECRET: "local-only-block-notification-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
    outboundService: async () => new RuntimeResponse(null, { status: 404 }),
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  env = (await mf.getBindings()) as unknown as Env;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((text) => text.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((text) => text.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

const OWNER_DEVICE = crypto.randomUUID();
const ownerToken = `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`;
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM user_blocks"),
    db.prepare("DELETE FROM recurring_tasks"),
    db.prepare("DELETE FROM push_deliveries"),
    db.prepare("DELETE FROM notifications"),
  ]);
  await owner.push.register({
    installationId: OWNER_DEVICE,
    token: ownerToken,
    platform: "ios",
  });
});
afterEach(async () => {
  await owner.push.unregister({ installationId: OWNER_DEVICE });
});

// A fresh project hosted by the owner; the member and the outsider both join,
// so the blocked author (member) and an unblocked author (outsider) can be
// compared in the same room.
async function project() {
  const { id } = await owner.projects.create({
    workspaceId: "workspace-main",
    name: "ブロック通知テスト",
    color: "#8b74c8",
    operationId: op(),
  });
  await db.batch([
    db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      )
      .bind(id),
    db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-outsider','member')",
      )
      .bind(id),
  ]);
  return id;
}
const blockMember = () =>
  owner.blocks.add({ userId: "demo-member", operationId: op() });
const taskFields = (projectId: string, assigneeId: string | null) => ({
  title: "ブロックのタスク",
  description: "",
  status: "todo" as const,
  priority: "medium" as const,
  assigneeId,
  dueDate: "2026-12-31",
  dueAt: null,
  startDate: null,
  startAt: null,
  attachmentIds: [],
  projectId,
});
const note = async (projectId: string, kind: string, userId = "demo-owner") =>
  (
    await db
      .prepare(
        "SELECT id,actor_id AS actorId FROM notifications WHERE project_id=? AND kind=? AND user_id=?",
      )
      .bind(projectId, kind, userId)
      .all<{ id: string; actorId: string | null }>()
  ).results;
const post = (user: AppRouterClient, projectId: string, mentions: string[]) =>
  user.messages.create({
    projectId,
    body: "確認をお願いします",
    mentions,
    attachmentIds: [],
    operationId: op(),
  });
// Push is derived from unread notification rows, so a dropped row means no
// delivery. Run the dispatcher with a stubbed Expo endpoint and count them.
async function deliveries() {
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      if (String(input).endsWith("/push/send")) {
        const messages = JSON.parse(String(init?.body)) as unknown[];
        return Response.json({
          data: messages.map(() => ({ status: "ok", id: crypto.randomUUID() })),
        });
      }
      return Response.json({ data: {} });
    });
  try {
    await dispatchPush(env, new Date());
  } finally {
    mock.mockRestore();
  }
  return (
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM push_deliveries WHERE device_id=?")
        .bind(OWNER_DEVICE)
        .first<{ n: number }>()
    )?.n ?? 0
  );
}

describe("notifications from blocked users", () => {
  it("records the actor on new notifications", async () => {
    const projectId = await project();
    await post(member, projectId, ["demo-owner"]);
    const rows = await note(projectId, "mention");
    expect(rows).toHaveLength(1);
    expect(rows[0].actorId).toBe("demo-member");
    expect(await deliveries()).toBe(1);
  });

  it("sends no push to a suspended user, even with a session left behind", async () => {
    const projectId = await project();
    await post(member, projectId, ["demo-owner"]);
    await db
      .prepare("UPDATE user SET suspended_at=? WHERE id='demo-owner'")
      .bind(Date.now())
      .run();
    try {
      expect(await deliveries()).toBe(0);
    } finally {
      await db
        .prepare("UPDATE user SET suspended_at=NULL WHERE id='demo-owner'")
        .run();
    }
  });

  it("drops mentions from a blocked user", async () => {
    const projectId = await project();
    await blockMember();
    await post(member, projectId, ["demo-owner"]);
    await post(outsider, projectId, ["demo-owner"]);
    const rows = await note(projectId, "mention");
    expect(rows.map((row) => row.actorId)).toEqual(["demo-outsider"]);
    expect(await deliveries()).toBe(1);
  });

  it("drops assignments from a blocked user", async () => {
    const projectId = await project();
    await blockMember();
    await member.tasks.create({
      ...taskFields(projectId, "demo-owner"),
      operationId: op(),
    });
    const { id } = await member.tasks.create({
      ...taskFields(projectId, null),
      operationId: op(),
    });
    const { task } = await member.tasks.get({ id });
    await member.tasks.update({
      ...task,
      id,
      assigneeId: "demo-owner",
      attachmentIds: [],
      operationId: op(),
    });
    expect(await note(projectId, "assignment")).toEqual([]);
    expect(await deliveries()).toBe(0);
    await outsider.tasks.create({
      ...taskFields(projectId, "demo-owner"),
      operationId: op(),
    });
    const rows = await note(projectId, "assignment");
    expect(rows.map((row) => row.actorId)).toEqual(["demo-outsider"]);
    expect(await deliveries()).toBe(1);
  });

  it("drops completion notices from a blocked user", async () => {
    const projectId = await project();
    for (const api of [owner, outsider]) {
      const { version } = await api.notifications.completionProject({
        projectId,
      });
      await api.notifications.saveCompletionProject({
        projectId,
        enabled: true,
        version,
        operationId: op(),
      });
    }
    await blockMember();
    const { id } = await member.tasks.create({
      ...taskFields(projectId, null),
      operationId: op(),
    });
    const { task } = await member.tasks.get({ id });
    await member.tasks.setStatus({
      id,
      status: "done",
      version: task.version,
      operationId: op(),
    });
    expect(await note(projectId, "completion")).toEqual([]);
    const unblocked = await note(projectId, "completion", "demo-outsider");
    expect(unblocked).toHaveLength(1);
    expect(unblocked[0].actorId).toBe("demo-member");
    expect(await deliveries()).toBe(0);
  });

  it("drops recurring assignments created by a blocked user", async () => {
    const projectId = await project();
    const rule: RecurrenceRule = { unit: "month", interval: 1, advanceDays: 1 };
    const [year, month] = tokyoDate().split("-").map(Number);
    const anchor = new Date(Date.UTC(year, month, 1))
      .toISOString()
      .slice(0, 10);
    const second = recurrenceDates({ dueDate: anchor }, rule, 1);
    if (!second) throw new Error("Missing recurrence dates");
    await blockMember();
    for (const user of [member, outsider]) {
      await user.tasks.create({
        ...taskFields(projectId, "demo-owner"),
        dueDate: anchor,
        recurrence: rule,
        operationId: op(),
      });
    }
    // Registration only creates the first task of each series (its assignment
    // notice is covered by the assignment test); drop it before the cron run.
    await db
      .prepare("DELETE FROM notifications WHERE project_id=?")
      .bind(projectId)
      .run();
    expect(
      await generateRecurringTasks(
        env,
        new Date(`${second.addDate}T00:00:00+09:00`),
      ),
    ).toBe(2);
    const rows = await note(projectId, "assignment");
    expect(rows).toHaveLength(1);
    expect(rows[0].actorId).toBe("demo-outsider");
    expect(await deliveries()).toBe(1);
  });

  it("pauses recurring tasks created by a suspended user until unsuspended", async () => {
    const projectId = await project();
    const rule: RecurrenceRule = { unit: "month", interval: 1, advanceDays: 1 };
    const [year, month] = tokyoDate().split("-").map(Number);
    const anchor = new Date(Date.UTC(year, month, 1))
      .toISOString()
      .slice(0, 10);
    const second = recurrenceDates({ dueDate: anchor }, rule, 1);
    if (!second) throw new Error("Missing recurrence dates");
    for (const user of [member, outsider]) {
      await user.tasks.create({
        ...taskFields(projectId, "demo-owner"),
        dueDate: anchor,
        recurrence: rule,
        operationId: op(),
      });
    }
    await db
      .prepare("UPDATE user SET suspended_at=? WHERE id='demo-member'")
      .bind(Date.now())
      .run();
    const at = new Date(`${second.addDate}T00:00:00+09:00`);
    try {
      // Only the outsider's series advances while the member is suspended.
      expect(await generateRecurringTasks(env, at)).toBe(1);
      await db
        .prepare("UPDATE user SET suspended_at=NULL WHERE id='demo-member'")
        .run();
      // After the suspension is lifted, the member's series catches up.
      expect(await generateRecurringTasks(env, at)).toBe(1);
    } finally {
      await db
        .prepare("UPDATE user SET suspended_at=NULL WHERE id='demo-member'")
        .run();
    }
  });

  it("drops the host transfer notice from a blocked user", async () => {
    const projectId = await project();
    await owner.projects.transferHost({
      projectId,
      userId: "demo-member",
      operationId: op(),
    });
    await blockMember();
    await member.projects.transferHost({
      projectId,
      userId: "demo-owner",
      operationId: op(),
    });
    expect(await note(projectId, "host")).toEqual([]);
    expect(await deliveries()).toBe(0);
    // An unblocked previous host still notifies the new one.
    await db
      .prepare("UPDATE projects SET host_id='demo-outsider' WHERE id=?")
      .bind(projectId)
      .run();
    await outsider.projects.transferHost({
      projectId,
      userId: "demo-owner",
      operationId: op(),
    });
    const rows = await note(projectId, "host");
    expect(rows.map((row) => row.actorId)).toEqual(["demo-outsider"]);
    expect(await deliveries()).toBe(1);
  });

  it("leaves blocked authors out of the unread count", async () => {
    const projectId = await project();
    await post(member, projectId, []);
    await post(outsider, projectId, []);
    expect((await owner.snapshot()).chatStates?.[projectId]?.unread).toBe(2);
    await blockMember();
    expect((await owner.snapshot()).chatStates?.[projectId]?.unread).toBe(1);
    await owner.blocks.remove({ userId: "demo-member", operationId: op() });
    expect((await owner.snapshot()).chatStates?.[projectId]?.unread).toBe(2);
  });
});
