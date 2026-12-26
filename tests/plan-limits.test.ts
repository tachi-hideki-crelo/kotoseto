import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import type { Context, Env } from "../packages/api/src/context";
import {
  acceptInvitation,
  createInvitation,
  createProject,
} from "../packages/api/src/projects";
import { createTask } from "../packages/api/src/services";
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
  const env = {
    ...(await worker.mf.getBindings()),
    DB: held,
  } as unknown as Env;
  const background: Promise<unknown>[] = [];
  const results = await Promise.allSettled(
    users.map(async (id, index) => {
      const user = await db
        .prepare("SELECT id,name,email FROM user WHERE id=?")
        .bind(id)
        .first<{ id: string; name: string; email: string }>();
      if (!user) throw new Error(`Unknown user ${id}`);
      return call(
        {
          env,
          db: {} as Context["db"],
          user: { ...user, image: null },
          request: new Request("http://localhost"),
          local: true,
          sessionId: "race",
          waitUntil: (promise) => background.push(promise),
        },
        index,
      );
    }),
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
    const self = await refusedUpload("project-web");
    expect(self).toMatchObject({
      data: { planLimit: "storage", upgrade: "self" },
    });
    expect(self).toMatchObject({ code: "FORBIDDEN" });
    expect((self as { message: string }).message).toMatch(
      /^添付の容量が上限（.+）に達しています。不要な添付を削除してください$/,
    );
    expect(await refusedUpload("project-web", "demo-member")).toEqual({
      ...HOST_FULL,
      data: { planLimit: "storage", upgrade: "host" },
    });
    await setPlus(db, "demo-owner");
    await fillStorage("project-web", 9 * GIB);
    expect(await refusedUpload("project-web")).toMatchObject({
      data: { planLimit: "storage", upgrade: "none" },
    });
  });

  it("storage_limits の行で止まるときも、ホストの実際のプランを返す", async () => {
    await setStorageRow("demo-owner", 50);
    expect(await refusedUpload("project-web")).toMatchObject({
      data: { planLimit: "storage", upgrade: "self" },
    });
    await setPlus(db, "demo-owner");
    expect(await refusedUpload("project-web")).toMatchObject({
      data: { planLimit: "storage", upgrade: "none" },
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
