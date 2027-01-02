import { readFile } from "node:fs/promises";
import type { Env } from "@taskroom/api/context";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanupCompletedTasks } from "../apps/server/src/jobs";
import { RETENTION_GRACE_DAYS } from "../apps/server/src/retention";
import { setPlus, startPlanWorker } from "./helpers/plan-worker";

// The commands an operator runs around a restore, read from the manual itself:
// the first time they matter is the worst time to find a mistake in them.
let commands: string[];
let release: string;
const command = (start: string) => {
  const found = commands.filter((sql) => sql.startsWith(start));
  expect(found, start).toHaveLength(1);
  return found[0];
};

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
beforeAll(async () => {
  const manual = await readFile("docs/OPERATIONS.md", "utf8");
  const section = manual
    .split("\n### バックアップ\n")[1]
    .split("\n### 管理者アカウント\n")[0];
  release =
    /--command "(UPDATE projects SET retention_tier=[^"]+)"/.exec(
      manual,
    )?.[1] ?? "";
  commands = [
    ...section.matchAll(/d1 execute taskroom --remote .*--command "(.+)"$/gm),
  ].map(([, sql]) => sql);
  worker = await startPlanWorker();
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
});

const run = (sql: string) => db.prepare(sql).run();
const rows = async (sql: string) =>
  (await db.prepare(sql).all<Record<string, unknown>>()).results;
const closures = () =>
  rows("SELECT user_id,attempts,known FROM billing_closures ORDER BY user_id");
const subscriptions = () =>
  rows("SELECT * FROM subscriptions ORDER BY user_id,source");

beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const table of ["billing_closures", "subscriptions", "operations"])
    await run(`DELETE FROM ${table}`);
  await run("UPDATE user SET deleted_at=NULL");
  return () => vi.restoreAllMocks();
});

const capture = async (start: string) =>
  (await db.prepare(command(start)).first<{ list: string | null }>())?.list ??
  null;
const captureAll = async () => [
  await capture("SELECT group_concat('('||quote(id)||')')"),
  await capture("SELECT group_concat('('||quote(user_id)||','||known"),
  await capture("SELECT group_concat('('||quote(user_id)||','||quote(source)"),
];
const fill = (sql: string, lists: (string | null)[]) =>
  sql.replace(/<(\d)で控えたもの>/g, (_all, n) => {
    const list = lists[Number(n) - 1];
    expect(list).not.toBeNull();
    return list ?? "";
  });
const addClosure = (user: string, attempts: number, known: number) =>
  run(
    `INSERT INTO billing_closures(user_id,created_at,attempts,next_attempt_at,known) VALUES('${user}','2027-01-01T00:00:00.000Z',${attempts},'2027-01-01T00:00:00.000Z',${known})`,
  );
const left = (user: string) =>
  run(
    `INSERT INTO operations(id,user_id,kind,fingerprint,result,created_at) VALUES('delete-${user}','${user}','account.delete','','{}','2027-01-01T00:00:00.000Z')`,
  );

it("控えた解約待ちとプラスの記録だけが戻り、バックアップの古い行は残らない", async () => {
  await left("demo-leaver");
  // Left before an earlier restore, which took the operation away.
  await run(
    "UPDATE user SET deleted_at=1 WHERE id IN ('demo-leaver','demo-member')",
  );
  await addClosure("demo-leaver", 3, 1);
  await db
    .prepare(
      "INSERT INTO subscriptions(user_id,source,active,expires_at,trial,store,will_renew,updated_at,notice) VALUES('demo-owner','revenuecat',1,'2027-08-01T00:00:00.000Z',1,'stripe',1,'2027-07-01T00:00:00.000Z','payment'),('demo-outsider','manual',1,NULL,0,NULL,0,'2027-07-02T00:00:00.000Z',NULL),('demo-leaver','revenuecat',1,NULL,0,NULL,0,'x',NULL)",
    )
    .run();
  const lists = await captureAll();
  const [owner, outsider] = (await subscriptions()).filter(
    (row) => row.user_id !== "demo-leaver",
  );

  // What the backup brings back: a closing finished since, an older state of a
  // purchase, and a Plus by hand that was taken away since.
  await run("DELETE FROM billing_closures");
  await run("DELETE FROM subscriptions");
  await addClosure("demo-member", 9, 1);
  await setPlus(db, "demo-owner", { source: "revenuecat", active: 0 });
  await setPlus(db, "demo-owner");
  await run(
    "UPDATE user SET deleted_at=1 WHERE id IN ('demo-leaver','demo-member')",
  );

  await run(command("DELETE FROM billing_closures"));
  await run(command("DELETE FROM subscriptions"));
  await run(
    fill(
      command(
        "INSERT INTO billing_closures(user_id,created_at,next_attempt_at) ",
      ),
      lists,
    ),
  );
  await run(
    fill(
      command(
        "INSERT INTO billing_closures(user_id,created_at,next_attempt_at,known)",
      ),
      lists,
    ),
  );
  await run(fill(command("INSERT INTO subscriptions"), lists));

  expect(await closures()).toEqual([
    { user_id: "demo-leaver", attempts: 0, known: 1 },
    { user_id: "demo-member", attempts: 0, known: 0 },
  ]);
  // Not the row of somebody who has left.
  expect(await subscriptions()).toEqual(
    [owner, outsider].sort((a, b) =>
      String(a.user_id).localeCompare(String(b.user_id)),
    ),
  );
});

it("控えるものが無ければ、null と出る", async () => {
  expect(await captureAll()).toEqual([null, null, null]);
});

it("アカウントごと無くなった人だけを挙げる", async () => {
  const sql = fill(command("SELECT column1 AS user_id"), [
    null,
    null,
    "('demo-owner','manual',1,NULL,0,NULL,0,'t',NULL),('gone','revenuecat',1,NULL,0,'stripe',1,'t',NULL)",
  ]);
  expect(await rows(sql)).toEqual([{ user_id: "gone", source: "revenuecat" }]);
});

it.each([
  ["入れてある", 0],
  ["切ってあり、3 日後に入れる", 3],
])(
  "切り替えを%sときに戻しても、古い期限では消えず、30 日の猶予が付く",
  async (_name, onAfter) => {
    const day = (n: number) =>
      new Date(Date.parse("2027-07-15T18:00:00.000Z") + n * 86_400_000);
    const env = { DB: db } as Env;
    const on = { DB: db, PLAN_LIMITS_ENABLED: "true" } as Env;
    for (const table of ["notifications", "attachment_links", "tasks"])
      await run(`DELETE FROM ${table}`);
    await run(
      "INSERT INTO tasks(id,project_id,title,description,status,priority,created_at,updated_at,completed_at) SELECT 'old-'||id,id,'t','','done','none','2026-12-15T18:00:00.000Z','2026-12-15T18:00:00.000Z','2026-12-15T18:00:00.000Z' FROM projects WHERE id IN ('project-web','project-brand')",
    );
    // An old grace, warned about and over; and a project never on Plus.
    await run(
      "UPDATE projects SET retention_tier='free',retention_grace_until=NULL,retention_warned_at=NULL,retention_mail=NULL",
    );
    await run(
      "UPDATE projects SET retention_tier='plus',retention_grace_until='2027-07-10T18:00:00.000Z',retention_warned_at='2027-07-02T18:00:00.000Z',retention_mail='soon' WHERE id='project-web'",
    );
    await run(
      "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES('old','demo-owner','project-web','retention','7月10日から','retention:soon:old','2027-07-02T18:00:00.000Z')",
    );
    await run(command("UPDATE projects SET"));
    await run(command("DELETE FROM notifications"));
    expect(await rows("SELECT id FROM notifications")).toEqual([]);
    for (let n = 0; n < onAfter; n++)
      expect(await cleanupCompletedTasks(env, day(n))).toBe(0);
    expect(release).not.toBe("");
    await run(release);
    const end = onAfter + RETENTION_GRACE_DAYS;
    for (let n = onAfter; n < end; n++)
      expect(await cleanupCompletedTasks(on, day(n))).toBe(0);
    expect(await cleanupCompletedTasks(on, day(end))).toBe(2);
  },
);

it("表の無い DB につなぐと、知らせも Cron もエラーで止まり、外には何も送らない", async () => {
  const outside: string[] = [];
  const paused = await startPlanWorker({
    migrated: false,
    vars: {
      APP_ENV: "production",
      REVENUECAT_PROJECT_ID: "proj-test",
      REVENUECAT_SECRET_KEY: "test-only-revenuecat-key",
      REVENUECAT_WEBHOOK_SECRET: "test-only-webhook-secret",
    },
    outbound: async (request) => {
      outside.push(request.url);
      return Response.json({});
    },
  });
  try {
    const event = {
      type: "INITIAL_PURCHASE",
      environment: "PRODUCTION",
      app_user_id: "demo-owner",
    };
    const answer = await paused.mf.dispatchFetch(
      "http://localhost/api/webhooks/revenuecat",
      {
        method: "POST",
        headers: { Authorization: "test-only-webhook-secret" },
        body: JSON.stringify({ event }),
      },
    );
    expect(answer.status).toBe(500);
    const server = await paused.mf.getWorker();
    for (const cron of ["* * * * *", "*/5 * * * *", "0 18 * * *"])
      expect((await server.scheduled({ cron })).outcome).toBe("exception");
    expect(outside).toEqual([]);
  } finally {
    await paused.dispose();
  }
});
