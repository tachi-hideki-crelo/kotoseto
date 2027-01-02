import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import type { Context, Env } from "../packages/api/src/context";
import { usableWidgetSlots } from "../packages/api/src/mobile";
import {
  acceptInvitation,
  createInvitation,
  createProject,
} from "../packages/api/src/projects";
import { createTask } from "../packages/api/src/services";
import { DEFAULT_LAYOUT } from "../packages/shared/src/index";
import {
  type PlanLimitKind,
  planLimitErrorData,
} from "../packages/shared/src/plans";
import {
  addUsers,
  clearPlus,
  setPlus,
  startPlanWorker,
} from "./helpers/plan-worker";

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
const op = () => crypto.randomUUID();

async function expectLimit(
  promise: Promise<unknown>,
  kind: PlanLimitKind,
  upgrade: "self" | "host" | "none",
) {
  const error = await promise.then(
    () => {
      throw new Error(`Expected the ${kind} limit`);
    },
    (error: unknown) => error,
  );
  expect(error).toMatchObject({ code: "FORBIDDEN" });
  expect(planLimitErrorData(error)).toEqual({ planLimit: kind, upgrade });
}

const projectInput = () => ({
  workspaceId: "workspace-main",
  name: "上限の確認",
  description: "",
  color: "#6686b0",
  operationId: op(),
});
const create = (user: string) =>
  worker.client(user).projects.create(projectInput());
const invite = (email: string, operationId = op()) =>
  worker
    .client()
    .invitations.create({ projectId: "project-web", email, operationId });
const tokenOf = (invitation: { url: string }) =>
  new URL(invitation.url).hash.slice("#invite=".length);
const accept = (
  user: string,
  invitation: { url: string },
  operationId = op(),
) =>
  worker
    .client(user)
    .invitations.accept({ token: tokenOf(invitation), operationId });

async function count(query: string, ...values: string[]) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM ${query}`)
    .bind(...values)
    .first<{ count: number }>();
  return row?.count;
}
const hosted = (user: string) => count("projects WHERE host_id=?", user);
const seats = () => count("project_members WHERE project_id=?", "project-web");
const invitations = (email: string) =>
  count("invitations WHERE lower(email)=?", email);
const joinWorkspace = (user: string) =>
  db
    .prepare(
      "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) VALUES('workspace-main',?)",
    )
    .bind(user)
    .run();
const insertInvitation = (
  email: string,
  over: { expiresAt?: string; revoked?: 0 | 1 } = {},
) =>
  db
    .prepare(
      "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,created_at,revoked) VALUES(?,'project-web',?,?,?,?,?)",
    )
    .bind(
      op(),
      email,
      op(),
      over.expiresAt ?? new Date(Date.now() + 86400000).toISOString(),
      new Date().toISOString(),
      over.revoked ?? 0,
    )
    .run();

// The context of a service called directly, on a database of the test's choice.
async function serviceContext(
  id: string,
  database: D1Database,
  background: Promise<unknown>[],
): Promise<Context> {
  const user = await db
    .prepare("SELECT id,name,email FROM user WHERE id=?")
    .bind(id)
    .first<{ id: string; name: string; email: string }>();
  if (!user) throw new Error(`Unknown user ${id}`);
  return {
    env: {
      ...(await worker.mf.getBindings()),
      DB: database,
    } as unknown as Env,
    db: {} as Context["db"],
    user: { ...user, image: null },
    request: new Request("http://localhost"),
    local: true,
    sessionId: "direct",
    waitUntil: (promise) => background.push(promise),
  };
}

// Miniflare answers the client's requests one after another, so they never
// race. The services are called directly instead, and no batch runs until both
// calls have passed the check made before it: only the guard can refuse one.
async function race<T>(
  users: [string, string],
  call: (ctx: Context, index: number) => Promise<T>,
) {
  let waiting = users.length;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A call refused before its batch would leave the other one waiting for ever.
  const timer = setTimeout(release, 5000);
  const held = new Proxy(db, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (--waiting === 0) release();
          await gate;
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const background: Promise<unknown>[] = [];
  const results = await Promise.allSettled(
    users.map(async (id, index) =>
      call(await serviceContext(id, held, background), index),
    ),
  );
  clearTimeout(timer);
  if (waiting > 0)
    throw new Error(
      `${waiting} of the ${users.length} racing calls never reached the batch: ${results.map((r) => (r.status === "rejected" ? r.reason : r.status)).join(" / ")}`,
    );
  await Promise.all(background);
  expect(results.map((r) => r.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "CONFLICT" },
  });
}

async function start(enabled: boolean) {
  worker = await startPlanWorker({ enabled });
  db = worker.db;
}
afterEach(async () => {
  await worker?.dispose();
});

describe("hosted project limit", () => {
  beforeEach(() => start(true));

  it("フリーは 3 つまで。プラスは 4 つ目も作れる", async () => {
    // The seed makes demo-owner host three projects.
    await expectLimit(create("demo-owner"), "projects", "self");
    await expect(create("demo-owner")).rejects.toMatchObject({
      message: "ホストになれるプロジェクトは3つまでです",
    });
    expect(await hosted("demo-owner")).toBe(3);
    await setPlus(db, "demo-owner");
    const made = await create("demo-owner");
    expect(await count("projects WHERE id=?", made.id)).toBe(1);
    expect(await hosted("demo-owner")).toBe(4);
  });

  it("3 つ目を作った operationId の再送は、最初の結果を返す", async () => {
    await joinWorkspace("demo-newcomer");
    await create("demo-newcomer");
    await create("demo-newcomer");
    const input = projectInput();
    const newcomer = worker.client("demo-newcomer");
    const third = await newcomer.projects.create(input);
    await expect(newcomer.projects.create(input)).resolves.toEqual(third);
    expect(await hosted("demo-newcomer")).toBe(3);
  });

  it("同時に作っても 3 つを超えない", async () => {
    await joinWorkspace("demo-newcomer");
    await create("demo-newcomer");
    await create("demo-newcomer");
    await race(["demo-newcomer", "demo-newcomer"], (ctx) =>
      createProject(ctx, projectInput()),
    );
    expect(await hosted("demo-newcomer")).toBe(3);
  });
});

describe("member limit", () => {
  beforeEach(() => start(true));

  it("招待は、メンバーと返事待ちの合計で 5 人まで", async () => {
    await addUsers(db, "project-web", 2);
    await invite("a@example.test");
    await expectLimit(invite("b@example.test"), "members", "self");
    await expect(invite("b@example.test")).rejects.toMatchObject({
      message:
        "このプロジェクトの人数は5人までです（返事待ちの招待も数えます）",
    });
    expect(await invitations("a@example.test")).toBe(1);
    expect(await invitations("b@example.test")).toBe(0);
  });

  it("同じ相手への招待し直しは、1 人分と数える", async () => {
    await addUsers(db, "project-web", 2);
    await invite("a@example.test");
    await invite("A@example.test");
    expect(await invitations("a@example.test")).toBe(2);
    await expectLimit(invite("b@example.test"), "members", "self");
    expect(await invitations("b@example.test")).toBe(0);
  });

  it("2 通もらった人が 1 通で参加したら、残りの 1 通は席を取らない", async () => {
    await addUsers(db, "project-web", 1);
    const first = await invite("newcomer@example.test");
    await invite("Newcomer@example.test");
    await accept("demo-newcomer", first);
    expect(await seats()).toBe(4);
    await invite("a@example.test");
    expect(await invitations("a@example.test")).toBe(1);
    await expectLimit(invite("b@example.test"), "members", "self");
  });

  it("満員や上限を超えたプロジェクトでも、返事待ちの相手には招待し直せる", async () => {
    await addUsers(db, "project-web", 2);
    await invite("a@example.test");
    await addUsers(db, "project-web", 1);
    // Five members and one invitation: already over the limit.
    await invite("A@example.test");
    expect(await invitations("a@example.test")).toBe(2);
    await expectLimit(invite("b@example.test"), "members", "self");
    // Once it no longer waits for an answer, it holds no place.
    await db.prepare("UPDATE invitations SET revoked=1").run();
    await expectLimit(invite("a@example.test"), "members", "self");
  });

  it.each([
    ["期限切れ", "expires_at='2020-01-01T00:00:00.000Z'"],
    ["使用済み", "accepted_by='demo-newcomer'"],
    ["取り消し済み", "revoked=1"],
    ["別のプロジェクト", "project_id='project-brand'"],
  ])("%s の招待しかない相手は、満員なら招待し直せない", async (_, change) => {
    await addUsers(db, "project-web", 3);
    await insertInvitation("a@example.test");
    await invite("a@example.test");
    await db.prepare(`UPDATE invitations SET ${change}`).run();
    await expectLimit(invite("a@example.test"), "members", "self");
    expect(await invitations("a@example.test")).toBe(2);
  });

  it("招待し直す間に前の招待が取り消されたら、満員のプロジェクトには作らない", async () => {
    await addUsers(db, "project-web", 3);
    await insertInvitation("a@example.test");
    const revoking = new Proxy(db, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            await target.prepare("UPDATE invitations SET revoked=1").run();
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      createInvitation(await serviceContext("demo-owner", revoking, []), {
        projectId: "project-web",
        email: "a@example.test",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await invitations("a@example.test")).toBe(1);
  });

  it("最後の 1 枠に 2 通を同時に招待しても、1 通しか作らない", async () => {
    await addUsers(db, "project-web", 2);
    await race(["demo-owner", "demo-owner"], (ctx, index) =>
      createInvitation(ctx, {
        projectId: "project-web",
        email: `${index}@example.test`,
        operationId: op(),
      }),
    );
    expect(await count("invitations WHERE project_id=?", "project-web")).toBe(
      1,
    );
  });

  it("期限切れ・取り消し済みの招待は数えない", async () => {
    await addUsers(db, "project-web", 2);
    await insertInvitation("expired@example.test", {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await insertInvitation("revoked@example.test", { revoked: 1 });
    await invite("new@example.test");
    expect(await invitations("new@example.test")).toBe(1);
  });

  it("招待した operationId の再送は、満員になったあとでも最初の結果を返す", async () => {
    await addUsers(db, "project-web", 2);
    const operationId = op();
    const first = await invite("a@example.test", operationId);
    await addUsers(db, "project-web", 1);
    await expect(invite("a@example.test", operationId)).resolves.toMatchObject({
      id: first.id,
      url: first.url,
      mailStatus: first.mailStatus,
    });
    expect(await invitations("a@example.test")).toBe(1);
  });

  it("最後の 1 枠に 2 人が同時に参加しても、5 人を超えない", async () => {
    await addUsers(db, "project-web", 1);
    const first = await invite("newcomer@example.test");
    const second = await invite("leaver@example.test");
    await addUsers(db, "project-web", 1);
    await race(["demo-newcomer", "demo-leaver"], (ctx, index) =>
      acceptInvitation(ctx, {
        token: tokenOf(index === 0 ? first : second),
        operationId: op(),
      }),
    );
    expect(await seats()).toBe(5);
    expect(
      await count(
        "invitations WHERE project_id=? AND accepted_by IS NOT NULL",
        "project-web",
      ),
    ).toBe(1);
  });

  it("5 人目として参加した operationId の再送は、最初の結果を返す", async () => {
    await addUsers(db, "project-web", 2);
    const invitation = await invite("newcomer@example.test");
    const operationId = op();
    const first = await accept("demo-newcomer", invitation, operationId);
    await expect(
      accept("demo-newcomer", invitation, operationId),
    ).resolves.toEqual(first);
    expect(await seats()).toBe(5);
  });

  it("満員の参加は members / host で断り、招待は使われずに残る", async () => {
    await addUsers(db, "project-web", 2);
    const invitation = await invite("newcomer@example.test");
    await addUsers(db, "project-web", 1);
    await expectLimit(accept("demo-newcomer", invitation), "members", "host");
    await expectLimit(
      worker.client("demo-newcomer").invitations.acceptReceived({
        id: invitation.id,
        operationId: op(),
      }),
      "members",
      "host",
    );
    await expect(accept("demo-newcomer", invitation)).rejects.toMatchObject({
      message:
        "このプロジェクトは人数の上限に達しています。ホストに確認してください",
    });
    expect(await seats()).toBe(5);
    expect(
      await db
        .prepare("SELECT accepted_by AS acceptedBy FROM invitations WHERE id=?")
        .bind(invitation.id)
        .first(),
    ).toEqual({ acceptedBy: null });
    await setPlus(db, "demo-owner");
    await accept("demo-newcomer", invitation);
    expect(await seats()).toBe(6);
  });

  it("プラスのホストの 11 人目は members / none", async () => {
    await setPlus(db, "demo-owner");
    await addUsers(db, "project-web", 8);
    await expectLimit(invite("a@example.test"), "members", "none");
    await expect(invite("a@example.test")).rejects.toMatchObject({
      message:
        "このプロジェクトの人数は10人までです（返事待ちの招待も数えます）",
    });
    expect(await invitations("a@example.test")).toBe(0);
  });

  it("すでにメンバーの人が by-id で受けても、満員を理由に断らない", async () => {
    const invitation = await invite("member@example.test");
    await addUsers(db, "project-web", 3);
    await worker.client("demo-member").invitations.acceptReceived({
      id: invitation.id,
      operationId: op(),
    });
    expect(await seats()).toBe(5);
    expect(
      await db
        .prepare("SELECT accepted_by AS acceptedBy FROM invitations WHERE id=?")
        .bind(invitation.id)
        .first(),
    ).toEqual({ acceptedBy: "demo-member" });
  });

  it("受け取る人が 3 つホストしていても、満員のプロジェクトでも、譲渡は止まらない", async () => {
    await create("demo-member");
    await create("demo-member");
    await create("demo-member");
    await addUsers(db, "project-web", 3);
    await worker.client().projects.transferHost({
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    });
    expect(
      await db
        .prepare("SELECT host_id AS hostId FROM projects WHERE id=?")
        .bind("project-web")
        .first(),
    ).toEqual({ hostId: "demo-member" });
    expect(await hosted("demo-member")).toBe(4);
    await expectLimit(create("demo-member"), "projects", "self");
  });
});

const GIB = 1073741824;
const fillStorage = (project: string, bytes: number) =>
  db
    .prepare(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-owner','big.pdf','application/pdf',?,?,'hash',1,?)",
    )
    .bind(op(), project, bytes, `dummy/${op()}`, new Date().toISOString())
    .run();
const setStorageRow = (user: string, bytes: number) =>
  db
    .prepare(
      "INSERT OR REPLACE INTO storage_limits(user_id,bytes,updated_at) VALUES(?,?,?)",
    )
    .bind(user, bytes, new Date().toISOString())
    .run();
const setHost = (project: string, user: string | null) =>
  db
    .prepare("UPDATE projects SET host_id=? WHERE id=?")
    .bind(user, project)
    .run();
const refusedUpload = async (project: string, user = "demo-owner") => {
  const response = await worker.upload(project, 100, user);
  expect(response.status).toBe(403);
  return response.json();
};
const ownerFull = (limit: string) => ({
  code: "FORBIDDEN",
  message: `添付の容量が上限（${limit}）に達しています。不要な添付を削除してください`,
});
const HOST_FULL = {
  code: "FORBIDDEN",
  message: "このプロジェクトのホストの添付の容量が上限に達しています",
};

const fields = (projectId: string) => ({
  projectId,
  title: "定期タスク",
  description: "",
  status: "todo" as const,
  priority: "none" as const,
  assigneeId: null,
  dueDate: "2099-01-01",
  dueAt: null,
  startDate: null,
  startAt: null,
  attachmentIds: [],
  recurrence: { unit: "month" as const, interval: 1, advanceDays: 1 },
});
const repeat = (
  projectId: string,
  user = "demo-owner",
  operationId: string = op(),
) => worker.client(user).tasks.create({ ...fields(projectId), operationId });
const series = () => count("recurring_tasks");
const RECURRING_FULL = "定期タスクは3件までです（ホストのプロジェクトの合計）";

// Moves a task with its own 100 byte file from project-web to project-brand.
async function moveWithFile(webHost: string, brandHost: string) {
  const uploaded = await worker.upload("project-web", 100);
  const { id: fileId } = (await uploaded.json()) as { id: string };
  const task = {
    ...fields("project-web"),
    recurrence: null,
    attachmentIds: [fileId],
  };
  const created = await worker
    .client()
    .tasks.create({ ...task, operationId: op() });
  await setHost("project-web", webHost);
  await setHost("project-brand", brandHost);
  await fillStorage("project-brand", GIB);
  return worker.client().tasks.update({
    ...task,
    id: created.id,
    version: 1,
    projectId: "project-brand",
    operationId: op(),
  });
}
const MOVE_SELF_FULL =
  "添付の容量が上限（1GB）に達しているため、移動できません。不要な添付を削除してください";
const MOVE_HOST_FULL =
  "移動先のプロジェクトのホストの添付の容量が上限に達しているため、移動できません";

describe("storage limit", () => {
  beforeEach(() => start(true));

  it("ホストの上限はフリー 1GiB、プラス 10GiB。storage_limits の行があればそれを優先する", async () => {
    const usage = () => worker.client().storage.usage();
    expect((await usage()).limitBytes).toBe(GIB);
    await setPlus(db, "demo-owner");
    expect((await usage()).limitBytes).toBe(10 * GIB);
    await setStorageRow("demo-owner", 5000);
    expect((await usage()).limitBytes).toBe(5000);
  });

  it("上限を超えたアップロードは、403 と data を返す", async () => {
    await fillStorage("project-web", GIB - 10);
    expect(await refusedUpload("project-web")).toEqual({
      ...ownerFull("1GB"),
      data: { planLimit: "storage", upgrade: "self" },
    });
    expect(await refusedUpload("project-web", "demo-member")).toEqual({
      ...HOST_FULL,
      data: { planLimit: "storage", upgrade: "host" },
    });
    await setPlus(db, "demo-owner");
    await fillStorage("project-web", 9 * GIB);
    expect(await refusedUpload("project-web")).toEqual({
      ...ownerFull("10GB"),
      data: { planLimit: "storage", upgrade: "none" },
    });
  });

  it("storage_limits の行で止まるときは、プラスを案内しない", async () => {
    await setStorageRow("demo-owner", 50);
    for (const user of ["demo-owner", "demo-member"])
      expect(await refusedUpload("project-web", user)).toMatchObject({
        data: { planLimit: "storage", upgrade: "none" },
      });
    await setPlus(db, "demo-owner");
    expect(await refusedUpload("project-web")).toMatchObject({
      data: { planLimit: "storage", upgrade: "none" },
    });
  });

  it("storage_limits の行で止まる移動も、プラスを案内しない", async () => {
    await setStorageRow("demo-member", 50);
    const error = await moveWithFile("demo-owner", "demo-member").catch(
      (error: unknown) => error,
    );
    expect(planLimitErrorData(error)).toEqual({
      planLimit: "storage",
      upgrade: "none",
    });
  });

  it("ホストがいないプロジェクトへのアップロードは、今の文のまま data 無し", async () => {
    await setHost("project-web", null);
    expect(await refusedUpload("project-web")).toEqual({
      code: "FORBIDDEN",
      message:
        "このプロジェクトはホストが決まっていないため、添付を追加できません",
    });
  });

  it.each([
    ["demo-owner", "self", MOVE_SELF_FULL],
    ["demo-member", "host", MOVE_HOST_FULL],
  ] as const)(
    "移動先のホスト %s の容量が足りない移動は、storage / %s を返す",
    async (brandHost, upgrade, message) => {
      const webHost = brandHost === "demo-owner" ? "demo-member" : "demo-owner";
      const error = await moveWithFile(webHost, brandHost).catch(
        (error: unknown) => error,
      );
      expect(error).toMatchObject({ code: "FORBIDDEN", message });
      expect(planLimitErrorData(error)).toEqual({
        planLimit: "storage",
        upgrade,
      });
    },
  );
});

describe("recurring limit", () => {
  beforeEach(() => start(true));

  it("フリーのホストは、全プロジェクトの合計で定期タスク 3 件まで。止めたものも数える", async () => {
    await repeat("project-web");
    await repeat("project-web");
    await repeat("project-brand");
    await db
      .prepare("UPDATE recurring_tasks SET active=0 WHERE project_id=?")
      .bind("project-brand")
      .run();
    await expectLimit(repeat("project-brand"), "recurring", "self");
    await expectLimit(
      repeat("project-team", "demo-member"),
      "recurring",
      "host",
    );
    await expect(repeat("project-team")).rejects.toMatchObject({
      message: RECURRING_FULL,
    });
    expect(await series()).toBe(3);
  });

  it("3 件目を作った operationId の再送は、最初の結果を返す", async () => {
    await repeat("project-web");
    await repeat("project-web");
    const operationId = op();
    const third = await repeat("project-web", "demo-owner", operationId);
    await expect(
      repeat("project-web", "demo-owner", operationId),
    ).resolves.toEqual(third);
    expect(await series()).toBe(3);
  });

  it("最後の 1 枠に同時に 2 件作っても、3 件を超えない", async () => {
    await repeat("project-web");
    await repeat("project-web");
    await race(["demo-owner", "demo-owner"], (ctx, index) =>
      createTask(ctx, {
        ...fields(index === 0 ? "project-web" : "project-brand"),
        operationId: op(),
      }),
    );
    expect(await series()).toBe(3);
  });

  it("メモからの定期タスクも 3 件まで。3 件目の再送は、最初のタスクを返す", async () => {
    const owner = worker.client();
    const convert = async () => {
      const note = await owner.notes.create({
        title: "メモ",
        body: "本文",
        operationId: op(),
      });
      return {
        ...fields("project-web"),
        noteId: note.id,
        noteVersion: note.version,
        operationId: op(),
      };
    };
    await repeat("project-web");
    await repeat("project-web");
    const third = await convert();
    const task = await owner.notes.convert(third);
    expect((await owner.notes.convert(third)).id).toBe(task.id);
    await expectLimit(
      owner.notes.convert(await convert()),
      "recurring",
      "self",
    );
    expect(await series()).toBe(3);
  });

  it("上限を超えていても、今ある定期タスクの再開と自動追加は動く", async () => {
    await setPlus(db, "demo-owner");
    for (let i = 0; i < 5; i++) await repeat("project-web");
    await clearPlus(db, "demo-owner");
    const owner = worker.client();
    const [first] = (await owner.recurringTasks.list({})).tasks;
    await owner.recurringTasks.setActive({
      id: first.id,
      version: first.version,
      active: false,
      operationId: op(),
    });
    await owner.recurringTasks.setActive({
      id: first.id,
      version: first.version + 1,
      active: true,
      operationId: op(),
    });
    expect(
      await count("recurring_tasks WHERE id=? AND active=1", first.id),
    ).toBe(1);
    const env = (await worker.mf.getBindings()) as unknown as Env;
    expect(
      await generateRecurringTasks(env, new Date("2099-03-01T00:00:00+09:00")),
    ).toBeGreaterThan(0);
  });

  it("ホストがいないプロジェクトは、そのプロジェクトの 3 件まで", async () => {
    // The host's other series do not count against a hostless project.
    await repeat("project-brand");
    await setHost("project-web", null);
    for (let i = 0; i < 3; i++) await repeat("project-web");
    await expectLimit(repeat("project-web"), "recurring", "host");
    expect(await series()).toBe(4);
  });

  it("プラスでも、1 プロジェクト 100 件の上限は残る", async () => {
    await setPlus(db, "demo-owner");
    await db
      .prepare(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100) INSERT INTO recurring_tasks(id,project_id,creator_id,template_json,unit,interval,advance_days,active,next_occurrence,next_add_date,version,created_at,updated_at) SELECT 'hundred-'||i,'project-web','demo-owner','{}','month',1,1,0,1,NULL,1,'2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z' FROM n",
      )
      .run();
    await expect(repeat("project-web")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "定期タスクは1プロジェクトにつき100件までです",
    });
    expect(await series()).toBe(100);
  });
});

describe("hostless project members", () => {
  beforeEach(() => start(true));

  it("ホストがいないプロジェクトの 6 人目は、招待も参加も members / host", async () => {
    const invitation = await invite("newcomer@example.test");
    await addUsers(db, "project-web", 3);
    await setHost("project-web", null);
    await expectLimit(invite("a@example.test"), "members", "host");
    await expectLimit(accept("demo-newcomer", invitation), "members", "host");
    expect(await seats()).toBe(5);
  });
});

const view = (index: number) => ({
  ...DEFAULT_LAYOUT.views[0],
  id: `view-${index}`,
});
// The version each platform's stored layout is at, after `saveViews` succeeds.
const layoutVersions = { web: 0, mobile: 0 };
async function saveViews(
  count: number,
  platform: "web" | "mobile" = "web",
  theme: "system" | "dark" = "system",
) {
  await worker.client().layout.save({
    workspaceId: "workspace-main",
    platform,
    layout: {
      ...DEFAULT_LAYOUT,
      theme,
      views: Array.from({ length: count }, (_, i) => view(i)),
    },
    version: layoutVersions[platform],
    operationId: op(),
  });
  layoutVersions[platform]++;
}
const VIEWS_FULL = "ビューは4件までです";

describe("view limit", () => {
  beforeEach(async () => {
    layoutVersions.web = 0;
    layoutVersions.mobile = 0;
    await start(true);
  });

  it("フリーのビューは 4 件まで。Web とスマホを別々に数える", async () => {
    await saveViews(3);
    await saveViews(4);
    await expectLimit(saveViews(5), "views", "self");
    await expect(saveViews(5)).rejects.toMatchObject({ message: VIEWS_FULL });
    await saveViews(4, "mobile");
    await expectLimit(saveViews(5, "mobile"), "views", "self");
    await setPlus(db, "demo-owner");
    await saveViews(5);
  });

  it("6 件ある人がフリーになっても、テーマの変更と 5 件への削減は通り、7 件目は止まる", async () => {
    await setPlus(db, "demo-owner");
    await saveViews(6);
    await clearPlus(db, "demo-owner");
    await saveViews(6, "web", "dark");
    await expectLimit(saveViews(7), "views", "self");
    await saveViews(5);
    await expectLimit(saveViews(6), "views", "self");
  });
});

const slotInput = (slot: number, kind: "project" | "calendar" = "project") => ({
  slot,
  kind,
  projectId: "project-web",
  assignee: "all" as const,
  period: "all" as const,
  priority: "all" as const,
  name: "仕事",
});
const configure = (slot: number, kind?: "project" | "calendar") =>
  worker.client().widgets.configure(slotInput(slot, kind));
const widgetSlot = async (slot: number) =>
  (await worker.client().widgets.read()).slots[slot - 1];
const savedSlots = async () =>
  (await db.prepare("SELECT * FROM widget_slots ORDER BY slot").all()).results;
const addDatedTask = () =>
  db
    .prepare(
      "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,start_date,due_date,created_at,updated_at) VALUES('widget-task','project-web','期限あり','todo','none','demo-owner','2030-10-14','2030-10-15','2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z')",
    )
    .run();
const native = async (path: string) => {
  const response = await worker.mf.dispatchFetch(
    `http://localhost/api/native/widgets/${path}`,
    { headers: { Cookie: "taskroom_dev=demo-owner" } },
  );
  return { status: response.status, body: await response.json() };
};
const revokeWeb = () =>
  db
    .prepare(
      "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-owner'",
    )
    .run();

describe("widget slot limit", () => {
  beforeEach(() => start(true));

  it("フリーはスロット 3 の保存を断り、設定の行は変えない", async () => {
    await setPlus(db, "demo-owner");
    await configure(3);
    await clearPlus(db, "demo-owner");
    const before = await savedSlots();
    for (const slot of [3, 4]) {
      await expectLimit(configure(slot, "calendar"), "widgets", "self");
      await expect(configure(slot, "calendar")).rejects.toMatchObject({
        message: "この表示枠は、今のプランでは使えません",
      });
    }
    expect(await savedSlots()).toEqual(before);
    await configure(2);
  });

  it("フリーのスロット 3・4 は locked で、中身が空、題名が「プラスで使えます」。設定の値は残って返る", async () => {
    await addDatedTask();
    await setPlus(db, "demo-owner");
    await configure(3);
    await configure(4, "calendar");
    await clearPlus(db, "demo-owner");
    for (const [slot, kind] of [
      [3, "project"],
      [4, "calendar"],
    ] as const)
      expect(await widgetSlot(slot)).toMatchObject({
        locked: true,
        title: "プラスで使えます",
        kind,
        projectId: "project-web",
        name: "仕事",
        accessRevoked: false,
        addButton: false,
        tasks: [],
        days: [],
        ranges: [],
        notes: [],
      });
    expect((await widgetSlot(1)).locked).toBe(false);
    expect((await widgetSlot(2)).locked).toBe(false);
    await setPlus(db, "demo-owner");
    const open = await widgetSlot(3);
    expect(open).toMatchObject({ locked: false, title: "仕事" });
    expect(open.tasks.map((task) => task.id)).toContain("widget-task");
  });

  it("ウィジェットの鍵で読んでも、フリーのスロット 3・4 は中身が空", async () => {
    await addDatedTask();
    await setPlus(db, "demo-owner");
    await configure(3);
    await configure(4, "calendar");
    const { key } = await worker.client().widgets.issueKey({
      installationId: crypto.randomUUID(),
      platform: "android",
    });
    const read = async (path: string) => {
      const response = await worker.mf.dispatchFetch(
        `http://localhost/api/native/widget/${path}`,
        { headers: { Authorization: `Bearer ${key}` } },
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    const calendar = "calendar?slot=4&month=2030-10";
    expect(await read("content?slots=3")).toMatchObject({
      slots: [
        {
          slot: 3,
          locked: false,
          tasks: expect.arrayContaining([
            expect.objectContaining({ id: "widget-task" }),
          ]),
        },
      ],
    });
    expect(await read(calendar)).not.toMatchObject({ days: [] });
    await clearPlus(db, "demo-owner");
    expect(await read("content?slots=3,4")).toMatchObject({
      slots: [
        { slot: 3, locked: true, tasks: [] },
        { slot: 4, locked: true, days: [], ranges: [] },
      ],
    });
    expect(await read(calendar)).toMatchObject({ days: [], ranges: [] });
  });

  it("フリーのメモの表示枠は、メモも追加ボタンも返さない", async () => {
    await worker
      .client()
      .notes.create({ title: "秘密", body: "本文", operationId: op() });
    await setPlus(db, "demo-owner");
    await worker.client().widgets.configure({
      ...slotInput(3),
      kind: "notes",
      addButton: true,
    });
    await clearPlus(db, "demo-owner");
    expect(await widgetSlot(3)).toMatchObject({
      locked: true,
      addButton: false,
      notes: [],
    });
  });

  it("フリーのスロット 3 のカレンダーは、403 ではなく空で返る", async () => {
    await addDatedTask();
    await setPlus(db, "demo-owner");
    await configure(3, "calendar");
    const open = await native("3/day?date=2030-10-15");
    expect(open.body).toMatchObject({ tasks: [{ id: "widget-task" }] });
    await clearPlus(db, "demo-owner");
    const emptied = async () => {
      expect(await native("3/calendar?month=2030-10")).toEqual({
        status: 200,
        body: { slot: 3, month: "2030-10", days: [], ranges: [] },
      });
      const day = await native("3/day?date=2030-10-15");
      expect(day.status).toBe(200);
      expect(day.body).toMatchObject({ tasks: [], nextCursor: null });
    };
    await emptied();
    // Losing the saved project must not turn a locked slot into an error.
    await revokeWeb();
    await emptied();
    expect(await widgetSlot(3)).toMatchObject({
      locked: true,
      accessRevoked: false,
      projectId: "project-web",
    });
  });
});

describe("limits switched off", () => {
  beforeEach(() => start(false));

  it("切っている間は、4 つ目のプロジェクトも 6 人目の参加も今のまま通る", async () => {
    await create("demo-owner");
    expect(await hosted("demo-owner")).toBe(4);
    await addUsers(db, "project-web", 3);
    const invitation = await invite("newcomer@example.test");
    await accept("demo-newcomer", invitation);
    expect(await seats()).toBe(6);
  });

  it("切っている間は、定期タスクの 4 件目も作れる", async () => {
    for (let i = 0; i < 4; i++) await repeat("project-web");
    expect(await series()).toBe(4);
  });

  it("切っている間は、上限のためだけの読み込みをしない", async () => {
    const prepared: string[] = [];
    const recorded = new Proxy(db, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (key === "prepare") prepared.push(String(args[0]));
          return value.apply(target, args);
        };
      },
    });
    const background: Promise<unknown>[] = [];
    const ctx = await serviceContext("demo-owner", recorded, background);
    expect(await usableWidgetSlots(ctx)).toBe(4);
    expect(prepared).toEqual([]);
    await createTask(ctx, { ...fields("project-web"), operationId: op() });
    await Promise.all(background);
    expect(await series()).toBe(1);
    expect(prepared.length).toBeGreaterThan(0);
    expect(prepared.filter((query) => query.includes("host_id"))).toEqual([]);
  });

  it("切っている間は、ビューは 12 件まで、表示枠は 4 つとも使える", async () => {
    layoutVersions.web = 0;
    await saveViews(12);
    await configure(3);
    await configure(4, "calendar");
    const { slots } = await worker.client().widgets.read();
    expect(slots.map((slot) => slot.locked)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("切っている間の容量のエラーは、data を持たない", async () => {
    await setPlus(db, "demo-owner");
    expect((await worker.client().storage.usage()).limitBytes).toBe(GIB);
    await fillStorage("project-web", GIB);
    expect(await refusedUpload("project-web")).toEqual(ownerFull("1GB"));
    expect(await refusedUpload("project-web", "demo-member")).toEqual(
      HOST_FULL,
    );
  });

  it("切っている間の移動の容量のエラーも、data を持たない", async () => {
    const error = await moveWithFile("demo-member", "demo-owner").catch(
      (error: unknown) => error,
    );
    expect(error).toMatchObject({ code: "FORBIDDEN", message: MOVE_SELF_FULL });
    expect((error as { data?: unknown }).data).toBeUndefined();
  });
});
