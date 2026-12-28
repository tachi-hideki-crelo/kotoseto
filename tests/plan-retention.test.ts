import { readFile } from "node:fs/promises";
import type { Env } from "@taskroom/api/context";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanupCompletedTasks,
  maintenanceErrorCode,
} from "../apps/server/src/jobs";
import { dispatchPush } from "../apps/server/src/push";
import {
  expiredTasks,
  mailRetentionNotices,
  RETENTION_GRACE_DAYS,
  RETENTION_WARNING_DAYS,
  realCompletionSql,
  reconcileRetention,
} from "../apps/server/src/retention";
import { reserveMail } from "../packages/auth/src/email";
import {
  addUsers,
  clearPlus,
  setPlus,
  startPlanWorker,
} from "./helpers/plan-worker";

const DAY = 86_400_000;
const start = new Date("2027-07-15T18:00:00.000Z");
const day = (n: number, ms = 0) => new Date(start.getTime() + n * DAY + ms);
const op = () => crypto.randomUUID();
// A command of the manual, so that what is tested is what the operator runs.
const fromManual = async (command: RegExp) =>
  command.exec(await readFile("docs/OPERATIONS.md", "utf8"))?.[1] ?? "";

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
beforeAll(async () => {
  worker = await startPlanWorker();
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
});
beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db.batch([
    db.prepare("DELETE FROM notifications"),
    db.prepare("DELETE FROM attachment_links"),
    db.prepare("DELETE FROM tasks"),
    db.prepare("DELETE FROM subscriptions"),
    db.prepare("DELETE FROM push_devices"),
    db.prepare(
      "UPDATE projects SET retention_tier='free',retention_grace_until=NULL,retention_mail=NULL,retention_mail_failed_at=NULL,retention_warned_at=NULL",
    ),
  ]);
  return () => vi.restoreAllMocks();
});

const on = (database = db) =>
  ({ DB: database, PLAN_LIMITS_ENABLED: "true" }) as Env;
const off = () => ({ DB: db }) as Env;
const clean = (now: Date, env = on()) => cleanupCompletedTasks(env, now);

const addTask = (
  id: string,
  completed: string | null,
  {
    project = "project-web",
    status = "done",
    updated = completed ?? "2020-01-01T00:00:00.000Z",
  } = {},
) =>
  db
    .prepare(
      "INSERT INTO tasks(id,project_id,title,description,status,priority,created_at,updated_at,completed_at) VALUES(?,?,?,'',?,'none',?,?,?)",
    )
    .bind(id, project, id, status, updated, updated, completed)
    .run();
const taskIds = async () =>
  (
    await db.prepare("SELECT id FROM tasks ORDER BY id").all<{ id: string }>()
  ).results.map((row) => row.id);
const retention = (id = "project-web") =>
  db
    .prepare(
      "SELECT retention_tier AS tier,retention_grace_until AS until,retention_mail AS mail,retention_warned_at AS warned FROM projects WHERE id=?",
    )
    .bind(id)
    .first();
const plusTier = (id = "project-web", until: string | null = null) =>
  db
    .prepare(
      "UPDATE projects SET retention_tier='plus',retention_grace_until=? WHERE id=?",
    )
    .bind(until, id)
    .run();
type Notice = {
  user: string;
  key: string;
  title: string;
  createdAt: string;
};
const notices = async (project = "project-web") =>
  (
    await db
      .prepare(
        "SELECT user_id AS user,event_key AS key,title,created_at AS createdAt FROM notifications WHERE kind='retention' AND project_id=? ORDER BY created_at,user_id,event_key",
      )
      .bind(project)
      .all<Notice>()
  ).results;
const stage = (list: Notice[], name: "start" | "soon") =>
  list.filter((notice) => notice.key.startsWith(`retention:${name}:`));

describe("プランごとの保存期間", () => {
  it("フリーは半年、プラスは 3 年で消える", async () => {
    // Another host's Plus must not reach project-web.
    await setPlus(db, "demo-outsider");
    await addTask("free-exact", "2027-01-15T18:00:00.000Z");
    await addTask("free-later", "2027-01-15T18:00:00.001Z");
    await addTask("free-todo", null, { status: "todo" });
    await addTask("free-reopened", "2020-01-01T00:00:00.000Z", {
      status: "in_progress",
    });
    await addTask("free-legacy", null, { updated: "2027-01-15T18:00:00.000Z" });
    const project = "project-private";
    await addTask("plus-exact", "2024-07-15T18:00:00.000Z", { project });
    await addTask("plus-later", "2024-07-15T18:00:00.001Z", { project });
    expect(await clean(start)).toBe(3);
    expect(await taskIds()).toEqual([
      "free-later",
      "free-reopened",
      "free-todo",
      "plus-later",
    ]);
  });

  // A plain text comparison would sort most of these before any cutoff.
  it.each([
    "",
    " ",
    "0",
    "0000",
    "1",
    "2020",
    "invalid",
    "2020-01-01",
    "2020-01-01 00:00:00",
    "2020-02-31T00:00:00.000Z",
    "2020-13-01T00:00:00.000Z",
    "0000-00-00T00:00:00.000Z",
    "2020-01-01T25:00:00.000Z",
    "2020-01-01T00:00:00.000Zx",
  ])(
    "完了の日時が正しくない %j は、どちらの保存期間でも消えない",
    async (value) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await setPlus(db, "demo-outsider");
      await addTask("free", value);
      await addTask("free-legacy", null, { updated: value });
      await addTask("plus", value, { project: "project-private" });
      expect(await clean(start)).toBe(0);
      expect(await taskIds()).toEqual(["free", "free-legacy", "plus"]);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it("手順書の確認のコマンドは、整理が日時を読めずに残すタスクだけを数える", async () => {
    const query = await fromManual(
      /--remote --command "(SELECT COUNT\(\*\) AS n FROM tasks [^"]+)"/,
    );
    expect(query).not.toBe("");
    await addTask("empty", "");
    await addTask("date-only", "2020-01-01");
    await addTask("legacy", null, { updated: "invalid" });
    await addTask("readable", "2020-01-01T00:00:00.000Z");
    await addTask("legacy-readable", null);
    await addTask("open", null, { status: "todo", updated: "invalid" });
    expect(await db.prepare(query).first("n")).toBe(3);
    expect(await clean(start)).toBe(2);
    expect(await taskIds()).toEqual(["date-only", "empty", "legacy", "open"]);
    expect(await db.prepare(query).first("n")).toBe(3);
  });

  it("どのミリ秒の日時も、正しい日時として扱う", async () => {
    // Guards the round trip against fractional-second rounding: a mismatch
    // would keep the task for ever.
    const row = await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<59999),t AS (SELECT printf('2026-07-31T23:59:%02d.%03dZ',i/1000,i%1000) AS completed_at,NULL AS updated_at FROM n) SELECT COUNT(*) AS n FROM t WHERE ${realCompletionSql}`,
      )
      .first<{ n: number }>();
    expect(row?.n).toBe(60000);
  });

  it("プラスを買った日の整理は、半年を過ぎたタスクを消さない", async () => {
    await addTask("seven-months", "2026-12-15T18:00:00.000Z");
    await setPlus(db, "demo-owner");
    expect(await clean(start)).toBe(0);
    expect(await taskIds()).toEqual(["seven-months"]);
    expect(await retention()).toEqual({
      tier: "plus",
      until: null,
      mail: null,
      warned: null,
    });
  });

  it("プランの反映に失敗したら、何も消さずに失敗する", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await addTask("old", "2020-01-01T00:00:00.000Z");
    await db
      .prepare("ALTER TABLE subscriptions RENAME TO subscriptions_away")
      .run();
    try {
      await expect(clean(start)).rejects.toThrow("TaskCleanupFailed");
      expect(await taskIds()).toEqual(["old"]);
      expect(JSON.stringify(errors.mock.calls)).not.toContain("subscriptions");
    } finally {
      await db
        .prepare("ALTER TABLE subscriptions_away RENAME TO subscriptions")
        .run();
    }
    expect(await clean(start)).toBe(1);
  });

  it("区分の反映と削除の間にプラスになっても、半年を過ぎたタスクは消えない", async () => {
    await addTask("old", "2026-07-15T18:00:00.000Z");
    // The first batch brings the tiers up to date, the second one deletes.
    let batches = 0;
    const racing = {
      prepare: db.prepare.bind(db),
      batch: async (statements: D1PreparedStatement[]) => {
        if (++batches === 2) await setPlus(db, "demo-owner");
        return db.batch(statements);
      },
    } as unknown as D1Database;
    expect(await clean(start, on(racing))).toBe(0);
    expect(batches).toBe(2);
    expect(await taskIds()).toEqual(["old"]);
  });

  it("対象を選んだあとに再開・完了し直したタスクは消えない", async () => {
    await addTask("expired", "2020-01-01T00:00:00.000Z");
    await addTask("reopened", "2020-01-01T00:00:00.000Z");
    await addTask("recompleted", "2020-01-01T00:00:00.000Z");
    let batches = 0;
    const database = {
      prepare: db.prepare.bind(db),
      batch: async (statements: D1PreparedStatement[]) => {
        // The first batch updates the tiers, the second deletes.
        if (++batches === 2)
          await db.batch([
            db.prepare(
              "UPDATE tasks SET status='todo',completed_at=NULL WHERE id='reopened'",
            ),
            db
              .prepare("UPDATE tasks SET completed_at=? WHERE id='recompleted'")
              .bind(start.toISOString()),
          ]);
        return db.batch(statements);
      },
    } as unknown as D1Database;
    expect(await clean(start, on(database))).toBe(1);
    expect(batches).toBe(2);
    expect(await taskIds()).toEqual(["recompleted", "reopened"]);
  });

  it("通知と添付のつながりも、消えるタスクの分だけ消える", async () => {
    await addTask("gone", "2020-01-01T00:00:00.000Z");
    await addTask("kept", "invalid");
    for (const id of ["gone", "kept"])
      await db
        .prepare(
          "INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) VALUES(?1,'demo-owner','project-web','due',?1,'t',?1,'2020-01-01T00:00:00.000Z')",
        )
        .bind(id)
        .run();
    await db.batch([
      db.prepare(
        "INSERT OR IGNORE INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('retention-file','project-web','demo-owner','a.pdf','application/pdf',1,'retention-file','h',1,'2020-01-01T00:00:00.000Z')",
      ),
      db.prepare(
        "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('retention-file','task','gone'),('retention-file','task','kept')",
      ),
    ]);
    expect(await clean(start)).toBe(1);
    const left = async (query: string) =>
      (await db.prepare(query).all<{ id: string }>()).results.map((r) => r.id);
    expect(await left("SELECT id FROM notifications")).toEqual(["kept"]);
    expect(await left("SELECT target_id AS id FROM attachment_links")).toEqual([
      "kept",
    ]);
  });

  it("2000 件を超える分は次の回に進め、backlog を警告する", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await db
      .prepare(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<2000) INSERT INTO tasks(id,project_id,title,description,status,priority,created_at,updated_at,completed_at) SELECT printf('old-%04d',i),'project-web','t','','done','none',d,d,d FROM (SELECT i,strftime('%Y-%m-%dT%H:%M:%fZ','2020-01-01','+'||i||' minutes') AS d FROM n)",
      )
      .run();
    expect(await clean(start)).toBe(2000);
    expect(JSON.stringify(warn.mock.calls)).toContain(
      "completed_task_cleanup_backlog",
    );
    // Oldest first.
    expect(await taskIds()).toEqual(["old-2000"]);
    warn.mockClear();
    expect(await clean(start)).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("消す対象は索引で探し、タスク全件を走査しない", async () => {
    const plan = async (env: Env) => {
      const { oldest, values } = expiredTasks(env, start, 2000);
      return (
        await db
          .prepare(`EXPLAIN QUERY PLAN ${oldest}`)
          .bind(...values)
          .all<{ detail: string }>()
      ).results
        .map((row) => row.detail)
        .join("\n");
    };
    const enabled = await plan(on());
    // "<expr><?" is the date range: without it, every completed task of the
    // project would be read.
    expect(enabled).toMatch(
      /SEARCH t USING .*task_history_idx \(project_id=\? AND status=\? AND <expr><\?\)/,
    );
    expect(enabled).not.toContain("SCAN t");
    const disabled = await plan(off());
    expect(disabled).toMatch(/SEARCH t USING .*task_retention_idx/);
    expect(disabled).not.toContain("SCAN t");
  });
});

describe("30 日の猶予", () => {
  it("プラスが終わると 30 日の猶予に入り、過ぎてから半年の保存になる", async () => {
    await setPlus(db, "demo-owner", { expiresAt: day(0).toISOString() });
    await addTask("two-years", "2025-07-15T18:00:00.000Z");
    expect(await clean(day(-1))).toBe(0);
    expect(await retention()).toEqual({
      tier: "plus",
      until: null,
      mail: null,
      warned: null,
    });
    expect(await clean(day(0))).toBe(0);
    const until = day(RETENTION_GRACE_DAYS).toISOString();
    expect(await retention()).toEqual({
      tier: "plus",
      until,
      mail: null,
      warned: null,
    });
    expect(await clean(day(22))).toBe(0);
    expect(await retention()).toMatchObject({
      until,
      warned: day(22).toISOString(),
    });
    await db
      .prepare(
        "UPDATE projects SET retention_mail='soon' WHERE id='project-web'",
      )
      .run();
    expect(await clean(day(29))).toBe(0);
    // The Cron may run a moment early.
    expect(await clean(day(30, -1))).toBe(0);
    expect(await taskIds()).toEqual(["two-years"]);
    expect(await retention()).toMatchObject({ tier: "plus", until });
    expect(await clean(day(30))).toBe(1);
    expect(await taskIds()).toEqual([]);
    expect(await retention()).toEqual({
      tier: "free",
      until: null,
      mail: null,
      warned: null,
    });
  });

  it("猶予の始まりと、消える 7 日以上前に、メンバー全員へ 1 回ずつ知らせる", async () => {
    await plusTier();
    const [extra] = await addUsers(db, "project-web", 1);
    const members = ["demo-member", "demo-owner", extra].sort();
    try {
      // The Cron drifts by seconds. Early on day 22 and late on day 23 is the
      // worst case: waiting for day 23 would leave less than 7 days.
      for (let n = 0; n <= 30; n++)
        await clean(day(n, n === 0 ? 0 : n % 2 ? 9_000 : -9_000));
      const list = await notices();
      expect(
        stage(list, "start")
          .map((n) => n.user)
          .sort(),
      ).toEqual(members);
      const soon = stage(list, "soon");
      expect(soon.map((n) => n.user).sort()).toEqual(members);
      expect(list).toHaveLength(6);
      for (const notice of soon)
        expect(Date.parse(notice.createdAt)).toBeLessThanOrEqual(
          day(RETENTION_GRACE_DAYS - 7).getTime(),
        );
      // 2027-08-14T18:00Z is already August 15 in Japan.
      for (const notice of list)
        expect(notice.title).toBe(
          "「Webサイト制作」で、完了から半年を過ぎたタスクは、8月15日から削除されます",
        );
      expect(list[0]).toMatchObject({
        key: `retention:start:project-web:${day(30).toISOString()}:${list[0].user}`,
        createdAt: start.toISOString(),
      });
      expect(await notices("project-private")).toEqual([]);
    } finally {
      await db
        .prepare("DELETE FROM project_members WHERE user_id=?")
        .bind(extra)
        .run();
    }
  });

  it("残りがちょうど 8 日半になったら、2 回目を知らせる", async () => {
    const until = day(RETENTION_WARNING_DAYS).toISOString();
    expect(until).toBe("2027-07-24T06:00:00.000Z");
    await plusTier("project-web", until);
    await reconcileRetention(on(), day(0, -1));
    expect(stage(await notices(), "soon")).toEqual([]);
    await reconcileRetention(on(), day(0));
    expect(stage(await notices(), "soon")).toHaveLength(2);
  });

  it("猶予の途中で参加した人には、その時点の通知を 1 件だけ送る", async () => {
    await plusTier();
    for (let n = 0; n <= 22; n++) await clean(day(n));
    const [late] = await addUsers(db, "project-web", 1);
    try {
      for (let n = 23; n < 30; n++) await clean(day(n));
      const list = await notices();
      expect(list.filter((n) => n.user === late)).toMatchObject([
        {
          key: `retention:soon:project-web:${day(30).toISOString()}:${late}`,
          createdAt: day(23).toISOString(),
        },
      ]);
      // The others still have one of each.
      expect(list).toHaveLength(5);
    } finally {
      await db
        .prepare("DELETE FROM project_members WHERE user_id=?")
        .bind(late)
        .run();
    }
  });

  it("保存期間の通知は、アプリの通知の一覧と 1 件の取得で読める", async () => {
    await plusTier();
    await reconcileRetention(on(), start);
    const member = worker.client("demo-member");
    const listed = (await member.snapshot({})).notifications.filter(
      (n) => n.kind === "retention",
    );
    expect(listed).toHaveLength(1);
    expect(
      (await member.notifications.get({ id: listed[0].id })).notification,
    ).toMatchObject({
      kind: "retention",
      projectId: "project-web",
      taskId: null,
      messageId: null,
    });
  });

  it("猶予中にプラスへ戻ると、猶予が消える。もう一度やめると、また 30 日と通知が付く", async () => {
    await plusTier();
    await addTask("two-years", "2025-07-15T18:00:00.000Z");
    await clean(day(0));
    await db
      .prepare(
        "UPDATE projects SET retention_mail='soon',retention_warned_at='2027-07-15T18:00:00.000Z' WHERE id='project-web'",
      )
      .run();
    await setPlus(db, "demo-owner");
    await clean(day(10));
    expect(await retention()).toEqual({
      tier: "plus",
      until: null,
      mail: null,
      warned: null,
    });
    await clean(day(31));
    await clearPlus(db, "demo-owner");
    await clean(day(40));
    expect(await retention()).toEqual({
      tier: "plus",
      until: day(70).toISOString(),
      mail: null,
      warned: null,
    });
    const list = stage(await notices(), "start");
    for (const user of ["demo-member", "demo-owner"])
      expect(list.filter((n) => n.user === user)).toHaveLength(2);
    expect(await taskIds()).toEqual(["two-years"]);
  });

  it("期限の日にプラスへ戻っていれば、消えない", async () => {
    await plusTier("project-web", day(0).toISOString());
    await addTask("two-years", "2025-07-15T18:00:00.000Z");
    await setPlus(db, "demo-owner");
    expect(await clean(day(0))).toBe(0);
    expect(await retention()).toEqual({
      tier: "plus",
      until: null,
      mail: null,
      warned: null,
    });
  });

  it("フリーの人への譲渡と、退会による譲渡でも、30 日の猶予が付く", async () => {
    const create = async (user: string) => {
      const { id } = await worker.client(user).projects.create({
        workspaceId: "workspace-main",
        name: "譲渡の確認",
        description: "",
        color: "#725bd4",
        operationId: op(),
      });
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
        )
        .bind(id)
        .run();
      return id;
    };
    await setPlus(db, "demo-owner");
    await setPlus(db, "demo-leaver");
    const given = await create("demo-owner");
    const left = await create("demo-leaver");
    for (const project of [given, left])
      await addTask(`old-${project}`, "2025-07-15T18:00:00.000Z", { project });
    expect(await clean(day(0))).toBe(0);

    await worker.client("demo-owner").projects.transferHost({
      projectId: given,
      userId: "demo-member",
      operationId: op(),
    });
    await worker.client("demo-leaver").account.delete({
      decisions: [
        { projectId: left, action: "transfer", userId: "demo-member" },
      ],
      confirmation: "退会する",
      operationId: op(),
    });
    expect(await clean(day(1))).toBe(0);
    for (const project of [given, left]) {
      expect(await retention(project)).toEqual({
        tier: "plus",
        until: day(31).toISOString(),
        mail: null,
        warned: null,
      });
      expect(
        stage(await notices(project), "start").map((n) => n.user),
      ).toContain("demo-member");
    }
    expect(await taskIds()).toEqual([`old-${given}`, `old-${left}`].sort());
  });

  it("整理の前に作って譲っても、30 日の猶予が付く", async () => {
    const make = async (user: string) => {
      const { id } = await worker.client(user).projects.create({
        workspaceId: "workspace-main",
        name: "整理の前の譲渡",
        description: "",
        color: "#725bd4",
        operationId: op(),
      });
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
        )
        .bind(id)
        .run();
      return id;
    };
    const transfer = (projectId: string) =>
      worker.client("demo-owner").projects.transferHost({
        projectId,
        userId: "demo-member",
        operationId: op(),
      });
    await setPlus(db, "demo-owner");
    const created = await make("demo-owner");
    expect(await retention(created)).toMatchObject({ tier: "plus" });
    // As if the host bought Plus after making it.
    const bought = await make("demo-owner");
    await db
      .prepare("UPDATE projects SET retention_tier='free' WHERE id=?")
      .bind(bought)
      .run();
    // Plus came back during a grace, and no cleanup has run since.
    const renewed = await make("demo-owner");
    await db
      .prepare(
        "UPDATE projects SET retention_grace_until=?,retention_mail='soon',retention_warned_at=? WHERE id=?",
      )
      .bind(day(1).toISOString(), day(-7).toISOString(), renewed)
      .run();
    for (const project of [created, bought, renewed]) {
      await addTask(`old-${project}`, "2025-07-15T18:00:00.000Z", { project });
      await transfer(project);
    }
    expect(await clean(day(1))).toBe(0);
    for (const project of [created, bought, renewed])
      expect(await retention(project)).toEqual({
        tier: "plus",
        until: day(31).toISOString(),
        mail: null,
        warned: null,
      });
  });

  it("フリーどうしの譲渡では、猶予の期限は変わらない", async () => {
    await plusTier("project-web", day(20).toISOString());
    await worker.client("demo-owner").projects.transferHost({
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    });
    try {
      expect(await retention()).toMatchObject({
        tier: "plus",
        until: day(20).toISOString(),
      });
    } finally {
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
        )
        .run();
    }
  });

  it("猶予の終わりにプラスの人へ譲り、次の整理の前にその人のプラスが切れても、新しく 30 日の猶予が付く", async () => {
    await addTask("old", "2025-07-15T18:00:00.000Z");
    await db
      .prepare(
        "UPDATE projects SET retention_tier='plus',retention_grace_until=?,retention_mail='soon',retention_warned_at=? WHERE id='project-web'",
      )
      .bind(day(1).toISOString(), day(-7).toISOString())
      .run();
    await setPlus(db, "demo-member");
    await worker.client("demo-owner").projects.transferHost({
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    });
    try {
      expect(await retention()).toEqual({
        tier: "plus",
        until: null,
        mail: null,
        warned: null,
      });
      await clearPlus(db, "demo-member");
      expect(await clean(day(1))).toBe(0);
      expect(await retention()).toMatchObject({
        tier: "plus",
        until: day(31).toISOString(),
      });
      expect(await taskIds()).toEqual(["old"]);
    } finally {
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
        )
        .run();
    }
  });

  it("ホストがいないプロジェクトはフリーとして扱い、猶予も付ける", async () => {
    await setPlus(db, "demo-owner");
    await db
      .prepare(
        "UPDATE projects SET host_id=NULL WHERE id IN ('project-web','project-brand')",
      )
      .run();
    try {
      await plusTier("project-web");
      await addTask("graced", "2025-07-15T18:00:00.000Z");
      await addTask("kept", "2027-01-15T18:00:00.001Z", {
        project: "project-brand",
      });
      await addTask("gone", "2027-01-15T18:00:00.000Z", {
        project: "project-brand",
      });
      expect(await clean(start)).toBe(1);
      expect(await taskIds()).toEqual(["graced", "kept"]);
      expect(await retention()).toMatchObject({
        until: day(30).toISOString(),
      });
    } finally {
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-owner' WHERE id IN ('project-web','project-brand')",
        )
        .run();
    }
  });

  it("プランの反映は、1 回のバッチだけで行う", async () => {
    // One batch() is one query against the per-invocation limit.
    const prepare = db.prepare.bind(db);
    const batch = vi.fn((statements: D1PreparedStatement[]) =>
      db.batch(statements),
    );
    await reconcileRetention(
      on({ prepare, batch } as unknown as D1Database),
      start,
    );
    expect(batch).toHaveBeenCalledTimes(1);
  });
});

// The second notice promises at least 7 days. A run that comes too late to keep
// that promise moves the deadline instead of deleting.
describe("2 回目の知らせが間に合わなかった猶予", () => {
  const until = day(RETENTION_GRACE_DAYS).toISOString();
  const moved = (now: Date) =>
    new Date(now.getTime() + RETENTION_WARNING_DAYS * DAY).toISOString();
  const runDays = async (from: number, to: number, env = on()) => {
    let deleted = 0;
    for (let n = from; n <= to; n++) deleted += await clean(day(n), env);
    return deleted;
  };
  beforeEach(async () => {
    await plusTier();
    await addTask("two-years", "2025-07-15T18:00:00.000Z");
  });

  it("予定どおりに動けば、期限は変わらず、30 日目に終わる。知らせは 1 人 2 回だけ", async () => {
    expect(await runDays(0, 29)).toBe(0);
    expect(await retention()).toMatchObject({
      until,
      warned: day(22).toISOString(),
    });
    expect(await clean(day(30))).toBe(1);
    expect(await retention()).toEqual({
      tier: "free",
      until: null,
      mail: null,
      warned: null,
    });
    await runDays(31, 45);
    const list = await notices();
    expect(stage(list, "start")).toHaveLength(2);
    expect(stage(list, "soon")).toHaveLength(2);
    expect(list).toHaveLength(4);
    for (const { key } of list) expect(key).toContain(until);
  });

  it("整理が期限をまたいで 10 日止まったら、消さずに期限を延ばし、新しい日付を知らせる", async () => {
    await runDays(0, 21);
    // The first run after the pause: the deadline passed yesterday.
    expect(await clean(day(31))).toBe(0);
    expect(await taskIds()).toEqual(["two-years"]);
    const next = moved(day(31));
    expect(await retention()).toMatchObject({
      tier: "plus",
      until: next,
      warned: day(31).toISOString(),
    });
    const soon = stage(await notices(), "soon");
    expect(soon.map((n) => n.user)).toEqual(["demo-member", "demo-owner"]);
    for (const notice of soon) {
      expect(notice.key).toContain(next);
      expect(notice.createdAt).toBe(day(31).toISOString());
      // 2027-08-24T06:00Z.
      expect(notice.title).toContain("8月24日から削除されます");
    }
    // The new deadline holds, and is not moved again.
    expect(await runDays(32, 39)).toBe(0);
    expect(await clean(day(40))).toBe(1);
    expect(await retention()).toMatchObject({ tier: "free", until: null });
    expect(await notices()).toHaveLength(4);
  });

  it("残りが 7 日を切っていたら延ばし、ちょうど 7 日なら延ばさない", async () => {
    await runDays(0, 21);
    await clean(day(23));
    expect(await retention()).toMatchObject({
      until,
      warned: day(23).toISOString(),
    });
    await db
      .prepare(
        "UPDATE projects SET retention_warned_at=NULL WHERE id='project-web'",
      )
      .run();
    await clean(day(23, 1));
    expect(await retention()).toMatchObject({
      until: moved(day(23, 1)),
      warned: day(23, 1).toISOString(),
    });
  });

  it("期限をまたいで切り、もう一度入れても、知らせずには消さない", async () => {
    await runDays(0, 10);
    expect(await runDays(11, 40, off())).toBe(0);
    expect(await clean(day(41))).toBe(0);
    expect(await retention()).toMatchObject({
      tier: "plus",
      until: moved(day(41)),
      warned: day(41).toISOString(),
    });
    expect(stage(await notices(), "soon")).toHaveLength(2);
    expect(await runDays(42, 49)).toBe(0);
    expect(await clean(day(50))).toBe(1);
  });

  it("2 回目の知らせのあとに切ったなら、もう一度入れた日に終わる", async () => {
    await runDays(0, 22);
    expect(await runDays(23, 40, off())).toBe(0);
    expect(await clean(day(41))).toBe(1);
    expect(await retention()).toMatchObject({ tier: "free", until: null });
    expect(await notices()).toHaveLength(4);
  });

  it("メンバーがいないプロジェクトの猶予も、期限で終わる", async () => {
    for (const id of ["empty-kept", "empty-late"])
      await db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,description,color,created_at,host_id,retention_tier,retention_grace_until) VALUES(?1,'workspace-main',?1,'','#000000','2027-01-01T00:00:00.000Z','demo-owner','plus',?2)",
        )
        .bind(id, id === "empty-kept" ? until : day(0).toISOString())
        .run();
    try {
      await clean(day(1));
      expect(await retention("empty-late")).toMatchObject({
        until: moved(day(1)),
      });
      await runDays(2, 10);
      expect(await retention("empty-late")).toMatchObject({ tier: "free" });
      expect(await retention("empty-kept")).toMatchObject({ until });
      await runDays(11, 30);
      expect(await retention("empty-kept")).toEqual({
        tier: "free",
        until: null,
        mail: null,
        warned: null,
      });
      expect(await notices("empty-kept")).toEqual([]);
    } finally {
      await db.prepare("DELETE FROM projects WHERE id LIKE 'empty-%'").run();
    }
  });

  it("同じ時に 2 回動いても、期限は 1 回だけ延び、知らせも増えない", async () => {
    await runDays(0, 21);
    const [first, second] = await Promise.all([clean(day(31)), clean(day(31))]);
    expect(first + second).toBe(0);
    // A run that started a little earlier but writes last changes nothing.
    await reconcileRetention(on(), day(31, -5_000));
    await reconcileRetention(on(), day(31, 5_000));
    expect(await retention()).toMatchObject({
      tier: "plus",
      until: moved(day(31)),
      warned: day(31).toISOString(),
    });
    const list = await notices();
    expect(stage(list, "start")).toHaveLength(2);
    expect(stage(list, "soon")).toHaveLength(2);
  });
});

describe("切り替え", () => {
  // Without the statement the first night deletes them: see the first test.
  it("手順書の SQL を流してから入れると、フリーの半年を過ぎたタスクは、30 日の猶予と 2 回のお知らせのあとで消える", async () => {
    const statement = await fromManual(
      /--remote --command "(UPDATE projects SET retention_tier=[^"]+)"/,
    );
    expect(statement).not.toBe("");
    await setPlus(db, "demo-outsider");
    // Its grace began the last time the switch was on, and must not start over.
    await plusTier("project-brand", day(12).toISOString());
    await addTask("free-7-months", "2026-12-15T18:00:00.000Z");
    await addTask("plus-7-months", "2026-12-15T18:00:00.000Z", {
      project: "project-private",
    });
    await db.prepare(statement).run();
    // A night may pass before the switch is on.
    expect(await clean(day(-1), off())).toBe(0);
    expect(await notices()).toEqual([]);

    for (let n = 0; n < RETENTION_GRACE_DAYS; n++)
      expect(await clean(day(n))).toBe(0);
    expect(await taskIds()).toEqual(["free-7-months", "plus-7-months"]);
    const until = day(RETENTION_GRACE_DAYS).toISOString();
    expect(await retention()).toMatchObject({ tier: "plus", until });
    const list = await notices();
    expect(list).toHaveLength(4);
    expect(stage(list, "start").map((n) => n.createdAt)).toEqual(
      Array(2).fill(day(0).toISOString()),
    );
    expect(stage(list, "soon").map((n) => n.createdAt)).toEqual(
      Array(2).fill(day(22).toISOString()),
    );
    expect(await retention("project-brand")).toMatchObject({ tier: "free" });

    expect(await clean(day(RETENTION_GRACE_DAYS))).toBe(1);
    expect(await taskIds()).toEqual(["plus-7-months"]);
    expect(await retention()).toMatchObject({ tier: "free", until: null });
    expect(await retention("project-private")).toMatchObject({
      tier: "plus",
      until: null,
    });
    expect(await notices("project-private")).toEqual([]);
  });

  it("切り替えを入れたあとに切っても、プラスのプロジェクトの 2 年前のタスクは消えない", async () => {
    await setPlus(db, "demo-outsider");
    await addTask("plus-two-years", "2025-07-15T18:00:00.000Z", {
      project: "project-private",
    });
    expect(await clean(day(0))).toBe(0);
    await addTask("free-13-months", "2026-06-15T18:00:00.000Z");
    // The recorded tier is enough, also once the purchase is gone.
    await clearPlus(db, "demo-outsider");
    expect(await clean(day(1), off())).toBe(1);
    expect(await taskIds()).toEqual(["plus-two-years"]);
  });

  it("プラスになって最初の整理より前に切っても、2 年前のタスクは消えない", async () => {
    await setPlus(db, "demo-outsider");
    // Moved in from another Plus project; no cleanup has recorded the tier.
    await addTask("moved-two-years", "2025-07-15T18:00:00.000Z", {
      project: "project-private",
    });
    await addTask("free-13-months", "2026-06-15T18:00:00.000Z");
    expect(await retention("project-private")).toMatchObject({ tier: "free" });
    expect(await clean(day(0), off())).toBe(1);
    expect(await taskIds()).toEqual(["moved-two-years"]);
    // An ended purchase protects nothing.
    await setPlus(db, "demo-outsider", { expiresAt: day(0).toISOString() });
    expect(await clean(day(1), off())).toBe(1);
  });

  it("猶予中に切ると、期限を過ぎても消えない", async () => {
    await plusTier("project-web", day(0).toISOString());
    await addTask("two-years", "2025-07-15T18:00:00.000Z");
    expect(await clean(day(5), off())).toBe(0);
    expect(await taskIds()).toEqual(["two-years"]);
  });

  it("切っている間は、今と同じく 1 年で消え、猶予も通知も付かない", async () => {
    await addTask("seven-months", "2026-12-15T18:00:00.000Z");
    await addTask("one-year", "2026-07-15T18:00:00.000Z");
    await addTask("one-year-later", "2026-07-15T18:00:00.001Z");
    await addTask("plus-one-year", "2026-07-15T18:00:00.000Z", {
      project: "project-private",
    });
    await addTask("invalid", "invalid");
    await addTask("empty", "");
    expect(await clean(start, off())).toBe(2);
    expect(await taskIds()).toEqual([
      "empty",
      "invalid",
      "one-year-later",
      "seven-months",
    ]);
    expect(
      (
        await db
          .prepare(
            "SELECT DISTINCT retention_tier AS tier,retention_grace_until AS until FROM projects",
          )
          .all()
      ).results,
    ).toEqual([{ tier: "free", until: null }]);
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM notifications WHERE kind='retention'",
        )
        .first("n"),
    ).toBe(0);
  });
});

describe("端末への通知", () => {
  let sent: { body: string; data: { notificationId: string } }[] = [];
  const env = (limits = "true") =>
    ({
      DB: db,
      APP_ENV: "development",
      PLAN_LIMITS_ENABLED: limits,
    }) as Env;
  // Each dispatch may carry several messages; returns what this one sent.
  const dispatch = async (at: string, limits?: string) => {
    sent = [];
    await dispatchPush(env(limits), new Date(at));
    return sent.map((message) => message.data.notificationId).sort();
  };
  const notify = (id: string, kind: string, createdAt: string) =>
    db
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES(?1,'demo-owner','project-web',?2,'t',?1,?3)",
      )
      .bind(id, kind, createdAt)
      .run();
  const delivery = (id: string) =>
    db
      .prepare(
        "SELECT state,attempts FROM push_deliveries WHERE notification_id=?",
      )
      .bind(id)
      .first();
  let reply: () => Response;
  beforeEach(async () => {
    reply = () =>
      Response.json({
        data: sent.map(() => ({ status: "ok", id: crypto.randomUUID() })),
      });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/push/send"))
        return Response.json({ data: {} });
      sent = JSON.parse(String(init?.body));
      return reply();
    });
    await db
      .prepare(
        "INSERT INTO push_devices(id,user_id,session_id,token,platform,registered_at) VALUES('retention-device','demo-owner','local','ExpoPushToken[retention]','ios','2027-01-01T00:00:00.000Z')",
      )
      .run();
    await plusTier("project-web", day(30).toISOString());
  });

  it("保存期間の通知は、日本時間の 9 時から 21 時の間だけ端末へ送る", async () => {
    // Created by the cleanup at 03:00 in Japan.
    await notify("retention-push", "retention", "2027-07-15T18:00:00.000Z");
    await notify("due-push", "due", "2027-07-15T18:00:00.000Z");
    expect(await dispatch("2027-07-15T18:00:00.000Z")).toEqual(["due-push"]);
    expect(await dispatch("2027-07-15T23:59:59.999Z")).toEqual([]);
    expect(await delivery("retention-push")).toBeNull();
    expect(await dispatch("2027-07-16T00:00:00.000Z")).toEqual([
      "retention-push",
    ]);
    expect(sent[0].body).toBe("完了したタスクの保存期間が変わります");
  });

  it("21 時からは送らない", async () => {
    await notify("retention-push", "retention", "2027-07-15T18:00:00.000Z");
    expect(await dispatch("2027-07-16T12:00:00.000Z")).toEqual([]);
    expect(await dispatch("2027-07-16T11:59:59.999Z")).toEqual([
      "retention-push",
    ]);
  });

  it("切り替えを切ったら、作成済みの通知も、送り直しも送らない", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await notify("queued", "retention", "2027-07-15T18:00:00.000Z");
    const ok = reply;
    reply = () => new Response("busy", { status: 429 });
    await dispatch("2027-07-16T00:00:00.000Z");
    expect(await delivery("queued")).toMatchObject({ state: "pending" });
    reply = ok;
    await notify("not-queued", "retention", "2027-07-15T18:00:00.000Z");
    await notify("due-push", "due", "2027-07-15T18:00:00.000Z");
    expect(await dispatch("2027-07-16T03:00:00.000Z", "false")).toEqual([
      "due-push",
    ]);
    expect(await delivery("queued")).toMatchObject({ state: "pending" });
    expect(await delivery("not-queued")).toBeNull();
  });

  it.each([
    ["ホストがプラスに戻ったら", () => setPlus(db, "demo-owner")],
    // As when a host on Plus hands the project over before the next cleanup.
    ["猶予が無くなったら", () => plusTier()],
  ])("%s、作成済みの通知も、送り直しも送らない", async (_, end) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await notify("queued", "retention", "2027-07-15T18:00:00.000Z");
    const ok = reply;
    reply = () => new Response("busy", { status: 429 });
    await dispatch("2027-07-16T00:00:00.000Z");
    expect(await delivery("queued")).toMatchObject({ state: "pending" });
    reply = ok;
    await end();
    await notify("not-queued", "retention", "2027-07-15T18:00:00.000Z");
    await notify("due-push", "due", "2027-07-15T18:00:00.000Z");
    expect(await dispatch("2027-07-16T03:00:00.000Z")).toEqual(["due-push"]);
    expect(await delivery("queued")).toMatchObject({ state: "pending" });
    expect(await delivery("not-queued")).toBeNull();
  });

  it("送るものを選んだあとにホストがプラスに戻っても、送らない", async () => {
    await notify("retention-push", "retention", "2027-07-15T18:00:00.000Z");
    await notify("due-push", "due", "2027-07-15T18:00:00.000Z");
    let claims = 0;
    const racing = {
      prepare: (query: string) =>
        query.includes("SET state='sending'")
          ? {
              bind: (...values: unknown[]) => ({
                first: async () => {
                  if (!claims++) await setPlus(db, "demo-owner");
                  return db
                    .prepare(query)
                    .bind(...values)
                    .first();
                },
              }),
            }
          : db.prepare(query),
    } as unknown as D1Database;
    sent = [];
    await dispatchPush(
      { ...env(), DB: racing },
      new Date("2027-07-16T00:00:00.000Z"),
    );
    expect(claims).toBe(2);
    expect(sent.map((message) => message.data.notificationId)).toEqual([
      "due-push",
    ]);
    expect(await delivery("retention-push")).toEqual({
      state: "pending",
      attempts: 0,
    });
  });

  it("送り直しも、夜には送らない", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await notify("retention-push", "retention", "2027-07-15T18:00:00.000Z");
    const ok = reply;
    reply = () => new Response("busy", { status: 429 });
    await dispatch("2027-07-16T11:59:00.000Z");
    const pending = { state: "pending", attempts: 1 };
    expect(await delivery("retention-push")).toEqual(pending);
    reply = ok;
    expect(await dispatch("2027-07-16T12:30:00.000Z")).toEqual([]);
    expect(await delivery("retention-push")).toEqual(pending);
    // The same retry inside the hours goes out.
    await db
      .prepare(
        "UPDATE push_deliveries SET next_attempt_at='2027-07-16T00:00:00.000Z'",
      )
      .run();
    expect(await dispatch("2027-07-16T11:30:00.000Z")).toEqual([
      "retention-push",
    ]);
  });
});

describe("ホストへのメール", () => {
  type Sent = { to: string[]; subject: string; text: string; key: string };
  let sent: Sent[] = [];
  let respond: (mail: Sent) => Response | Promise<Response>;
  let logged: unknown[][] = [];
  const env = (over: Record<string, unknown> = {}) =>
    ({
      DB: db,
      PLAN_LIMITS_ENABLED: "true",
      AUTH_EMAIL_ENABLED: "true",
      RESEND_API_KEY: "test-only-resend-key",
      AUTH_MAIL_FROM: "mail@example.test",
      APP_ORIGIN: "https://app.example.test",
      BETTER_AUTH_SECRET: "test-only-secret",
      ...over,
    }) as unknown as Env;
  const mail = (now: Date, value = env()) => mailRetentionNotices(value, now);
  const grace = (project: string, until: Date) =>
    plusTier(project, until.toISOString());
  const warn = (project: string) =>
    db
      .prepare("UPDATE projects SET retention_warned_at=? WHERE id=?")
      .bind(start.toISOString(), project)
      .run();
  const keyFor = async (host: string, text: string) =>
    `retention:${host}:${Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("")}`;
  const stored = async (project: string) =>
    (await retention(project))?.mail ?? null;
  const count = async (key: string) =>
    (
      await db
        .prepare(
          "SELECT COALESCE(SUM(count),0) AS n FROM request_limits WHERE key LIKE ?",
        )
        .bind(key)
        .first<{ n: number }>()
    )?.n;
  // Hosts of their own, with one project each, removed after the test.
  const extra: string[] = [];
  const addHost = async (until: Date) => {
    const id = `mail-host-${extra.length}`;
    extra.push(id);
    await db.batch([
      db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified) VALUES(?,?,?,1)",
        )
        .bind(id, "ホスト", `${id}@example.test`),
      db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,description,color,created_at,host_id,retention_tier,retention_grace_until) VALUES(?1,'workspace-main',?1,'','#000000','2027-01-01T00:00:00.000Z',?1,'plus',?2)",
        )
        .bind(id, until.toISOString()),
    ]);
    return id;
  };
  beforeEach(async () => {
    sent = [];
    respond = () => Response.json({ id: "sent" });
    logged = [];
    for (const level of ["log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation((...args) => {
        logged.push(args);
      });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input) !== "https://api.resend.com/emails")
        throw new Error("Unexpected outbound request");
      const data = {
        ...JSON.parse(String(init?.body)),
        key: new Headers(init?.headers).get("Idempotency-Key"),
      } as Sent;
      sent.push(data);
      return respond(data);
    });
    await db.prepare("DELETE FROM request_limits").run();
    return async () => {
      for (const id of extra.splice(0))
        await db.batch([
          db.prepare("DELETE FROM projects WHERE id=?").bind(id),
          db.prepare("DELETE FROM user WHERE id=?").bind(id),
        ]);
    };
  });

  it("ホストごとに 1 通にまとめ、猶予中のプロジェクトと日付を並べる", async () => {
    await grace("project-web", day(30));
    await grace("project-brand", day(20));
    await grace("project-team", day(25));
    await db
      .prepare("UPDATE projects SET name=? WHERE id='project-team'")
      .bind("チーム\r\n運営\u2028会")
      .run();
    try {
      expect(await mail(day(0))).toBe(1);
    } finally {
      await db
        .prepare(
          "UPDATE projects SET name='チーム運営' WHERE id='project-team'",
        )
        .run();
    }
    expect(sent).toEqual([
      {
        from: "コトセト <mail@example.test>",
        to: ["owner@example.test"],
        subject: "【コトセト】完了したタスクの保存期間が変わります",
        // 18:00Z is already the next day in Japan.
        text: `次のプロジェクトで、完了したタスクの保存期間が3年から半年に変わります。
完了から半年を過ぎたタスクは、書いてある日から削除されます。

・ブランドデザイン（2027年8月5日から）
・チーム 運営 会（2027年8月10日から）
・Webサイト制作（2027年8月15日から）

残しておきたい内容は、その日までに控えてください。
https://app.example.test`,
        key: await keyFor("demo-owner", sent[0]?.text),
      },
    ]);
    for (const project of ["project-web", "project-brand", "project-team"])
      expect(await stored(project)).toBe("start");
  });

  it("20 件を超える分は、件数だけを書く", async () => {
    const host = await addHost(day(10));
    const ids = Array.from({ length: 21 }, (_, i) => `mail-many-${i + 10}`);
    for (const id of ids)
      await db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,description,color,created_at,host_id,retention_tier,retention_grace_until) VALUES(?1,'workspace-main',?1,'','#000000','2027-01-01T00:00:00.000Z',?2,'plus',?3)",
        )
        .bind(id, host, day(20).toISOString())
        .run();
    try {
      expect(await mail(day(0))).toBe(1);
      const lines = sent[0].text.split("\n");
      expect(lines.filter((line) => line.startsWith("・"))).toHaveLength(20);
      expect(lines).toContain("ほか 2 件");
      for (const id of ids) expect(await stored(id)).toBe("start");
    } finally {
      await db
        .prepare("DELETE FROM projects WHERE id LIKE 'mail-many-%'")
        .run();
    }
  });

  it("始まりと 7 日前に 1 通ずつ。毎日動かしても増えない", async () => {
    await plusTier();
    for (let n = 0; n <= 30; n++) {
      await reconcileRetention(env(), day(n));
      await mail(day(n));
    }
    // The same words three weeks apart, far outside Resend's 24 hours.
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("アプリで 2 回目を知らせたら、7 日前の段階にする", async () => {
    await grace("project-web", day(RETENTION_WARNING_DAYS));
    await reconcileRetention(env(), day(0, -1));
    await mail(day(0, -1));
    expect(await stored("project-web")).toBe("start");
    // The app's notices failed today, so the deadline may still move.
    expect(await mail(day(0))).toBe(0);
    await reconcileRetention(env(), day(0));
    expect(await mail(day(0))).toBe(1);
    expect(await stored("project-web")).toBe("soon");
  });

  it("始まりのメールだけのホストには、延びた期限で 7 日前のメールを送る", async () => {
    await plusTier();
    await reconcileRetention(env(), day(0));
    await mail(day(0));
    for (let n = 31; n <= 41; n++) {
      await reconcileRetention(env(), day(n));
      await mail(day(n));
    }
    expect(sent).toHaveLength(2);
    expect(sent[0].text).toContain("・Webサイト制作（2027年8月15日から）");
    expect(sent[1].text).toContain("・Webサイト制作（2027年8月24日から）");
  });

  it("新しく猶予に入ったプロジェクトがあれば、すべてを並べて送り直す", async () => {
    await grace("project-web", day(5));
    await warn("project-web");
    expect(await mail(day(0))).toBe(1);
    await grace("project-brand", day(30));
    expect(await mail(day(1))).toBe(1);
    expect(sent[1].text).toContain("・Webサイト制作（");
    expect(sent[1].text).toContain("・ブランドデザイン（");
    // The same host and earliest deadline, but not the mail Resend has seen.
    expect(sent[1].key).toBe(await keyFor("demo-owner", sent[1].text));
    expect(sent[1].key).not.toBe(sent[0].key);
    expect(await stored("project-web")).toBe("soon");
    expect(await stored("project-brand")).toBe("start");
  });

  it("送信に失敗したら、次の日にもう一度送る", async () => {
    await grace("project-web", day(20));
    await grace("project-private", day(30));
    respond = (data) =>
      data.to[0] === "owner@example.test"
        ? new Response("busy", { status: 500 })
        : Response.json({ id: "sent" });
    // The next host is still served.
    expect(await mail(day(0))).toBe(1);
    expect(await stored("project-web")).toBeNull();
    expect(await stored("project-private")).toBe("start");
    const output = JSON.stringify(logged);
    expect(output).toContain("retention_mail_send_failed");
    for (const secret of ["example.test", "Webサイト制作", "立 秀樹"])
      expect(output).not.toContain(secret);
    respond = () => Response.json({ id: "sent" });
    expect(await mail(day(1))).toBe(1);
    expect(sent.at(-1)?.to).toEqual(["owner@example.test"]);
    // The same mail again: within 24 hours Resend drops it if the first one got
    // through.
    expect(sent.at(-1)).toEqual(
      sent.find((m) => m.to[0] === "owner@example.test"),
    );
    expect(await stored("project-web")).toBe("start");
  });

  it("送っている間に期限やホストが変わったら、送ったことにしない", async () => {
    await grace("project-web", day(20));
    await grace("project-brand", day(20));
    await grace("project-team", day(20));
    respond = async () => {
      await grace("project-web", day(21));
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-member' WHERE id='project-brand'",
        )
        .run();
      return Response.json({ id: "sent" });
    };
    try {
      expect(await mail(day(0))).toBe(1);
      expect(await stored("project-web")).toBeNull();
      expect(await stored("project-brand")).toBeNull();
      expect(await stored("project-team")).toBe("start");
    } finally {
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-owner' WHERE id='project-brand'",
        )
        .run();
    }
  });

  it.each(["start", "soon"] as const)(
    "%s のメールのあとに譲っても、新しいホストへ同じ段階のメールを送る",
    async (step) => {
      await grace("project-web", day(20));
      if (step === "soon") await warn("project-web");
      expect(await mail(day(0))).toBe(1);
      expect(await stored("project-web")).toBe(step);
      await worker.client("demo-owner").projects.transferHost({
        projectId: "project-web",
        userId: "demo-member",
        operationId: op(),
      });
      try {
        expect(await mail(day(1))).toBe(1);
        expect(sent[1].to).not.toEqual(sent[0].to);
        expect(await stored("project-web")).toBe(step);
      } finally {
        await db
          .prepare(
            "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
          )
          .run();
      }
    },
  );

  it("1 日 10 通を超えた分は、次の日に送る。ログインの確認コードの枠は減らさない", async () => {
    // Added latest deadline first, so the order cannot come from the ids.
    for (let i = 0; i < 12; i++) await addHost(day(30 - i));
    expect(await mail(day(0))).toBe(10);
    expect(sent.map((m) => m.to[0])).toEqual(
      Array.from({ length: 10 }, (_, i) => `mail-host-${11 - i}@example.test`),
    );
    expect(await count("mail:pool:retention:day:%")).toBe(10);
    expect(await count("mail:pool:login:%")).toBe(0);
    expect(await count("mail:service:day:%")).toBe(10);
    const deferred = () =>
      logged.filter(([line]) =>
        String(line).includes("retention_mail_deferred"),
      ).length;
    expect(deferred()).toBe(1);
    // The same day, the pool is used up.
    expect(await mail(day(0, 1000))).toBe(0);
    expect(sent).toHaveLength(10);
    const before = deferred();
    expect(await mail(day(1))).toBe(2);
    expect(deferred()).toBe(before);
  });

  it("先頭の 10 人への送信が失敗し続けても、11 人目に順番が回る", async () => {
    // The last one has the latest deadline, so it is behind the other ten.
    for (let i = 0; i < 11; i++) await addHost(day(20 + i));
    const last = "mail-host-10@example.test";
    respond = (data) =>
      data.to[0] === last
        ? Response.json({ id: "sent" })
        : new Response("refused", { status: 422 });
    expect(await mail(day(0))).toBe(0);
    expect(sent).toHaveLength(10);
    expect(sent.map((m) => m.to[0])).not.toContain(last);
    expect(await stored("mail-host-0")).toBeNull();
    sent = [];
    expect(await mail(day(1))).toBe(1);
    expect(sent[0].to).toEqual([last]);
    expect(await stored("mail-host-10")).toBe("start");
    // The one left out that day comes before those tried again.
    expect(sent.map((m) => m.to[0])).not.toContain("mail-host-9@example.test");
    sent = [];
    await mail(day(2));
    expect(sent[0].to).toEqual(["mail-host-9@example.test"]);
    expect(sent).toHaveLength(10);
  });

  const failed = async (project: string) =>
    (
      await db
        .prepare(
          "SELECT retention_mail_failed_at AS failed FROM projects WHERE id=?",
        )
        .bind(project)
        .first<{ failed: string | null }>()
    )?.failed;
  const refuse = async (now: Date) => {
    respond = () => new Response("refused", { status: 422 });
    expect(await mail(now)).toBe(0);
    respond = () => Response.json({ id: "sent" });
    sent = [];
  };

  it("送れたら、前の失敗は次の順番に響かない", async () => {
    const project = await addHost(day(20));
    await refuse(day(0));
    expect(await failed(project)).toBe(day(0).toISOString());
    expect(await mail(day(1))).toBe(1);
    expect(await failed(project)).toBeNull();
    // The second notice is due, next to a host with a later deadline.
    await warn(project);
    const later = await addHost(day(30));
    sent = [];
    expect(await mail(day(2))).toBe(2);
    expect(sent.map((m) => m.to[0])).toEqual([
      `${project}@example.test`,
      `${later}@example.test`,
    ]);
  });

  it.each(["猶予の終わり", "プラスへの復帰", "ホストの交代"])(
    "%sで、送信に失敗した印を消す",
    async (how) => {
      await grace("project-web", day(20));
      await refuse(day(0));
      expect(await failed("project-web")).toBe(day(0).toISOString());
      try {
        if (how === "ホストの交代")
          await worker.client("demo-owner").projects.transferHost({
            projectId: "project-web",
            userId: "demo-member",
            operationId: op(),
          });
        else {
          if (how === "プラスへの復帰") await setPlus(db, "demo-owner");
          else await warn("project-web");
          await reconcileRetention(on(), day(20));
        }
        expect(await failed("project-web")).toBeNull();
      } finally {
        await db
          .prepare(
            "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
          )
          .run();
      }
    },
  );

  it("全体の 70 通を超えては送らず、ログインの確認コードは送れる", async () => {
    await grace("project-web", day(20));
    const now = day(0);
    await db
      .prepare("INSERT INTO request_limits VALUES(?,70,?)")
      .bind(
        `mail:service:day:${Math.floor(now.getTime() / DAY)}`,
        now.getTime() + DAY,
      )
      .run();
    expect(await mail(now)).toBe(0);
    expect(sent).toEqual([]);
    expect(await stored("project-web")).toBeNull();
    await reserveMail(env(), "login@example.test", now.getTime(), "login");
  });

  it("退会済み・利用停止のホストには送らない", async () => {
    for (let i = 0; i < 10; i++) {
      const id = await addHost(day(10));
      await db
        .prepare(
          `UPDATE user SET ${i % 2 ? "deleted_at" : "suspended_at"}=1 WHERE id=?`,
        )
        .bind(id)
        .run();
    }
    await grace("project-web", day(20));
    expect(await mail(day(0))).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([["owner@example.test"]]);
  });

  it("プラスに戻ったホストには、保存の区分が古いままでも送らない", async () => {
    await grace("project-web", day(20));
    await grace("project-private", day(20));
    await setPlus(db, "demo-owner");
    // An ended purchase is no longer Plus.
    await setPlus(db, "demo-outsider", { expiresAt: day(-1).toISOString() });
    expect(await mail(day(0))).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([["outsider@example.test"]]);
    expect(await stored("project-web")).toBeNull();
  });

  it("猶予がないプロジェクトと、期限が過ぎた猶予は送らない", async () => {
    await plusTier();
    await grace("project-brand", day(0));
    expect(await mail(day(0))).toBe(0);
    expect(sent).toEqual([]);
  });

  it.each([
    { PLAN_LIMITS_ENABLED: undefined },
    { PLAN_LIMITS_ENABLED: "false" },
    { AUTH_EMAIL_ENABLED: "false" },
    { RESEND_API_KEY: undefined },
  ])("%j のときは、何も読まず、何も送らない", async (over) => {
    const prepare = vi.fn();
    expect(await mail(day(0), env({ ...over, DB: { prepare } as never }))).toBe(
      0,
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("読み込みに失敗したら、手順の失敗にする", async () => {
    const database = {
      prepare: () => {
        throw new Error("boom owner@example.test");
      },
    } as unknown as D1Database;
    const failure = await mail(day(0), env({ DB: database })).catch((e) => e);
    expect(maintenanceErrorCode(failure)).toBe("RetentionMailFailed");
    expect(JSON.stringify(logged)).not.toContain("example.test");
  });
});
