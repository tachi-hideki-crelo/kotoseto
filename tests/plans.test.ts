import { ORPCError } from "@orpc/server";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CountedLimit,
  planLimitError,
  planLimitSql,
  planLimitsEnabled,
  planSql,
  plusOnlySql,
  readPlan,
} from "../packages/api/src/plan";
import { DEFAULT_LAYOUT } from "../packages/shared/src/index";
import {
  PLAN_LIMITS,
  planLimitErrorData,
  retentionCutoff,
} from "../packages/shared/src/plans";
import {
  addUsers,
  clearPlus,
  setPlus,
  startPlanWorker,
} from "./helpers/plan-worker";

const on = { PLAN_LIMITS_ENABLED: "true" } as never;
const off = {} as never;
const limits: CountedLimit[] = [
  "projects",
  "members",
  "storageBytes",
  "recurring",
  "widgets",
  "views",
];

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
beforeAll(async () => {
  worker = await startPlanWorker();
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
});

const planOf = (user: string | null, now?: Date) =>
  db
    .prepare(`SELECT ${planSql("?", now)} AS plan`)
    .bind(user)
    .first<{ plan: string }>();
const numberOf = async (query: string, user: string | null) =>
  (await db.prepare(`SELECT ${query} AS n`).bind(user).first<{ n: number }>())
    ?.n;

describe("planSql", () => {
  it.each([
    ["行が無い", null, "free"],
    ["有効・期限なし", { active: 1, expiresAt: null }, "plus"],
    ["期限が先", { active: 1, expiresAt: "2999-01-01T00:00:00.000Z" }, "plus"],
    [
      "期限が過ぎた",
      { active: 1, expiresAt: "2020-01-01T00:00:00.000Z" },
      "free",
    ],
    ["無効", { active: 0, expiresAt: null }, "free"],
  ] as const)("%s", async (_name, row, expected) => {
    if (row) await setPlus(db, "demo-owner", row);
    expect((await planOf("demo-owner"))?.plan).toBe(expected);
    expect(await readPlan({ DB: db } as never, "demo-owner")).toBe(expected);
    await clearPlus(db, "demo-owner");
  });

  it("他の人の購入は影響せず、利用者が無ければフリー", async () => {
    await setPlus(db, "demo-member");
    expect((await planOf("demo-owner"))?.plan).toBe("free");
    expect((await planOf(null))?.plan).toBe("free");
    expect(await readPlan({ DB: db } as never, null)).toBe("free");
    await clearPlus(db, "demo-member");
  });

  it("手で付けたプラスは、revenuecat の行が無効でも残る", async () => {
    await setPlus(db, "demo-owner", { source: "manual" });
    await setPlus(db, "demo-owner", { source: "revenuecat", active: 0 });
    expect((await planOf("demo-owner"))?.plan).toBe("plus");
    await clearPlus(db, "demo-owner");
  });

  it("now を渡すと、その時刻で期限を判定する", async () => {
    await setPlus(db, "demo-owner", { expiresAt: "2027-01-01T00:00:00.000Z" });
    const at = (now: string) => planOf("demo-owner", new Date(now));
    expect((await at("2026-12-31T23:59:59.999Z"))?.plan).toBe("plus");
    expect((await at("2027-01-01T00:00:00.000Z"))?.plan).toBe("free");
    await clearPlus(db, "demo-owner");
  });

  const now = new Date("2027-02-01T00:00:00.000Z");
  const DAY = 86400000;
  const daysBefore = (from: Date, days: number, ms = 0) =>
    new Date(from.getTime() - days * DAY + ms).toISOString();

  it.each([
    ["16 日前より 1ms 後", 1, daysBefore(now, 16, 1), "plus"],
    ["ちょうど 16 日前", 1, daysBefore(now, 16), "free"],
    ["無効で期限が先", 0, daysBefore(now, -1), "free"],
  ] as const)(
    "RevenueCat の行は、期限から 16 日までプラス（%s）",
    async (_name, active, expiresAt, expected) => {
      await setPlus(db, "demo-owner", {
        source: "revenuecat",
        active,
        expiresAt,
      });
      expect((await planOf("demo-owner", now))?.plan).toBe(expected);
      await clearPlus(db, "demo-owner");
    },
  );

  it("手で付けたプラスは、期限ちょうどで終わる", async () => {
    await setPlus(db, "demo-owner", { expiresAt: now.toISOString() });
    expect((await planOf("demo-owner", now))?.plan).toBe("free");
    await clearPlus(db, "demo-owner");
  });

  it("now を渡さなくても、RevenueCat の行だけに余裕がある", async () => {
    const at = async (source: "manual" | "revenuecat", days: number) => {
      await setPlus(db, "demo-owner", {
        source,
        expiresAt: daysBefore(new Date(), days),
      });
      const plan = (await planOf("demo-owner"))?.plan;
      await clearPlus(db, "demo-owner");
      return plan;
    };
    expect(await at("revenuecat", 15)).toBe("plus");
    expect(await at("revenuecat", 17)).toBe("free");
    expect(await at("manual", 15)).toBe("free");
  });

  it("列を指定した式は、外側の行の利用者を見る", async () => {
    await setPlus(db, "demo-owner");
    const { results } = await db
      .prepare(
        `SELECT id, ${planSql("projects.host_id")} AS plan FROM projects WHERE id IN ('project-web','project-private') ORDER BY id`,
      )
      .all();
    expect(results).toEqual([
      { id: "project-private", plan: "free" },
      { id: "project-web", plan: "plus" },
    ]);
    await clearPlus(db, "demo-owner");
  });
});

describe("上限の SQL", () => {
  it.each(limits)("%s はプランの値を返す", async (limit) => {
    const query = planLimitSql(on, limit, "?");
    const value = (plan: "free" | "plus") =>
      PLAN_LIMITS[plan][limit] ?? 1000000000;
    expect(await numberOf(query, "demo-owner")).toBe(value("free"));
    await setPlus(db, "demo-owner");
    expect(await numberOf(query, "demo-owner")).toBe(value("plus"));
    await clearPlus(db, "demo-owner");
  });

  it("カレンダー連携はプラスだけ", async () => {
    const query = plusOnlySql(on, "?");
    expect(await numberOf(query, "demo-owner")).toBe(0);
    await setPlus(db, "demo-owner");
    expect(await numberOf(query, "demo-owner")).toBe(1);
    await clearPlus(db, "demo-owner");
  });

  // A second "?" (or none) would shift every later bind of the caller.
  it.each([
    ["入", on],
    ["切", off],
  ])("利用者の式をちょうど 1 回だけ埋め込む（%s）", (_name, env) => {
    const count = (query: string) => query.split("?").length - 1;
    for (const limit of limits)
      expect(count(planLimitSql(env, limit, "?"))).toBe(1);
    expect(count(plusOnlySql(env, "?"))).toBe(1);
    expect(count(planSql("?"))).toBe(1);
    expect(count(planSql("?", new Date()))).toBe(1);
  });

  it("切っている間は subscriptions の表が無くても動き、今の上限を返す", async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('plan test')}}",
      d1Databases: ["DB"],
    });
    try {
      const bare = (await mf.getD1Database("DB")) as unknown as D1Database;
      const row = await bare
        .prepare(
          `SELECT ${limits.map((limit) => `${planLimitSql(off, limit, "?")} AS ${limit}`).join(",")}, ${plusOnlySql(off, "?")} AS calendar`,
        )
        .bind(...limits.map(() => "x"), null)
        .first();
      expect(row).toEqual({
        projects: 1000000000,
        members: 1000000000,
        storageBytes: 1073741824,
        recurring: 1000000000,
        widgets: 4,
        views: 12,
        calendar: 1,
      });
    } finally {
      await mf.dispose();
    }
  });
});

it("切り替えは文字列の true だけで入る", () => {
  expect(planLimitsEnabled({ PLAN_LIMITS_ENABLED: "true" })).toBe(true);
  for (const value of [undefined, "", "false", "1", "TRUE"])
    expect(planLimitsEnabled({ PLAN_LIMITS_ENABLED: value })).toBe(false);
});

it.each([
  ["free", true, "self"],
  ["free", false, "host"],
  ["plus", true, "none"],
  ["plus", false, "none"],
] as const)("planLimitError(%s, %s) は %s を案内する", (plan, owner, up) => {
  const error = planLimitError({
    kind: "projects",
    message: "上限です",
    plan,
    owner,
  });
  expect(error).toBeInstanceOf(ORPCError);
  expect(error.code).toBe("FORBIDDEN");
  expect(error.message).toBe("上限です");
  expect(planLimitErrorData(error)).toEqual({
    planLimit: "projects",
    upgrade: up,
  });
});

it("planLimitErrorData は別のエラーを無視する", () => {
  for (const error of [
    null,
    undefined,
    "x",
    new Error("x"),
    { data: { planLimit: "unknown", upgrade: "self" } },
    { data: { planLimit: "views" } },
  ])
    expect(planLimitErrorData(error)).toBeNull();
});

it.each([
  ["2027-08-31T03:00:00.000Z", 6, "2027-02-28T03:00:00.000Z"],
  ["2028-08-31T03:00:00.000Z", 6, "2028-02-29T03:00:00.000Z"],
  ["2027-07-15T18:00:00.000Z", 6, "2027-01-15T18:00:00.000Z"],
  ["2027-07-15T18:00:00.000Z", 36, "2024-07-15T18:00:00.000Z"],
  // Already August 31 in Japan, so the last day of February applies.
  ["2027-08-30T15:00:00.000Z", 6, "2027-02-27T15:00:00.000Z"],
])("retentionCutoff(%s, %i)", (now, months, expected) => {
  expect(retentionCutoff(new Date(now), months)).toBe(expected);
});

describe("plan.status", () => {
  it("フリーは、使っている量と上限を返す", async () => {
    const api = worker.client();
    expect(await api.plan.status()).toEqual({
      plan: "free",
      expiresAt: null,
      trial: false,
      willRenew: false,
      store: null,
      manageOnWeb: false,
      notice: null,
      // No keys to sell with.
      canBuy: false,
      usage: {
        projects: 3,
        recurring: 0,
        storageBytes: 0,
        storageLimitBytes: PLAN_LIMITS.free.storageBytes,
        webViews: DEFAULT_LAYOUT.views.length,
        mobileViews: DEFAULT_LAYOUT.views.length,
      },
    });
    expect((await api.snapshot({})).plan).toBe("free");
  });

  it("ビューは、保存した Web とスマホの数を別々に返す", async () => {
    const api = worker.client("demo-member");
    const loaded = await api.snapshot({});
    const [view] = loaded.layout.views;
    await api.layout.save({
      workspaceId: loaded.workspace?.id ?? "",
      platform: "mobile",
      layout: { ...loaded.layout, views: [view] },
      version: 0,
      operationId: crypto.randomUUID(),
    });
    const status = await api.plan.status();
    expect(status?.usage.webViews).toBe(DEFAULT_LAYOUT.views.length);
    expect(status?.usage.mobileViews).toBe(1);
  });

  it("定期タスクは、ホストのプロジェクトの分だけを、止めたものも数える", async () => {
    const insert = (id: string, project: string, active: 0 | 1) =>
      db
        .prepare(
          "INSERT INTO recurring_tasks(id,project_id,creator_id,template_json,unit,interval,advance_days,active,next_occurrence,next_add_date,version,created_at,updated_at) VALUES(?,?,'demo-owner','{}','day',1,0,?,1,'2999-01-01',1,'2026-01-01','2026-01-01')",
        )
        .bind(id, project, active)
        .run();
    await insert("plan-status-1", "project-web", 1);
    await insert("plan-status-2", "project-web", 0);
    await insert("plan-status-3", "project-private", 1);
    expect((await worker.client().plan.status())?.usage.recurring).toBe(2);
    await db
      .prepare("DELETE FROM recurring_tasks WHERE id LIKE 'plan-status-%'")
      .run();
  });

  it("プラスは、期限と更新の状態を返す", async () => {
    const expiresAt = "2999-01-01T00:00:00.000Z";
    await setPlus(db, "demo-owner", { source: "revenuecat", expiresAt });
    await db
      .prepare(
        "UPDATE subscriptions SET trial=1,will_renew=1 WHERE user_id='demo-owner'",
      )
      .run();
    const api = worker.client();
    expect(await api.plan.status()).toMatchObject({
      plan: "plus",
      expiresAt,
      trial: true,
      willRenew: true,
      usage: { storageLimitBytes: PLAN_LIMITS.plus.storageBytes },
    });
    expect((await api.snapshot({})).plan).toBe("plus");
    await clearPlus(db, "demo-owner");
  });

  it.each([
    [
      "期限が遅い方",
      "2998-01-01T00:00:00.000Z",
      "2999-01-01T00:00:00.000Z",
      "2999-01-01T00:00:00.000Z",
    ],
    ["期限なし", null, "2999-01-01T00:00:00.000Z", null],
    ["期限なし（逆）", "2999-01-01T00:00:00.000Z", null, null],
  ])(
    "2 つの出どころが有効なら、%sを返す",
    async (_name, manual, store, expected) => {
      await setPlus(db, "demo-owner", { source: "manual", expiresAt: manual });
      await setPlus(db, "demo-owner", {
        source: "revenuecat",
        expiresAt: store,
      });
      expect((await worker.client().plan.status())?.expiresAt).toBe(expected);
      await clearPlus(db, "demo-owner");
    },
  );

  it("期限なしでも、無効な行は選ばない", async () => {
    const expiresAt = "2999-01-01T00:00:00.000Z";
    await setPlus(db, "demo-owner", { source: "manual", active: 0 });
    await setPlus(db, "demo-owner", { source: "revenuecat", expiresAt });
    expect((await worker.client().plan.status())?.expiresAt).toBe(expiresAt);
    await clearPlus(db, "demo-owner");
  });

  it("切っている間は null で、snapshot に plan が無く、subscriptions を読まない", async () => {
    const offWorker = await startPlanWorker({ enabled: false });
    try {
      await offWorker.db.prepare("DROP TABLE subscriptions").run();
      const api = offWorker.client();
      expect(await api.plan.status()).toBeNull();
      expect(await api.snapshot({})).not.toHaveProperty("plan");
    } finally {
      await offWorker.dispose();
    }
  });
});

it("テストの補助は、メンバーの追加とアップロードができる", async () => {
  const ids = await addUsers(db, "project-web", 2);
  const members = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM project_members WHERE project_id='project-web' AND user_id IN (?,?)",
    )
    .bind(...ids)
    .first<{ n: number }>();
  expect(members?.n).toBe(2);
  expect((await worker.upload("project-web", 1000, "demo-member")).status).toBe(
    200,
  );
});
