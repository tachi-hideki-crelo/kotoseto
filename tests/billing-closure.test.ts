import { readdir, readFile } from "node:fs/promises";
import type { Env } from "@taskroom/api/context";
import { Miniflare } from "miniflare";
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
import {
  closeBilling,
  closeDueBilling,
  closureStatement,
} from "../packages/api/src/billing";
import {
  cancelSubscription,
  deleteCustomer,
  RevenueCatError,
} from "../packages/api/src/revenuecat";
import { setPlus, startPlanWorker } from "./helpers/plan-worker";
import { fakeRevenueCat, rcSubscription } from "./helpers/revenuecat";

const MINUTE = 60_000;
const DAY = 86_400_000;
const USER = "demo-outsider";
const SECRET = "Bearer test-only-webhook-secret";
const vars = {
  REVENUECAT_PROJECT_ID: "proj-test",
  REVENUECAT_SECRET_KEY: "test-only-revenuecat-key",
  REVENUECAT_WEBHOOK_SECRET: SECRET,
};
const NOW = Date.parse("2026-12-28T00:00:00.000Z");
const at = (ms: number) => new Date(NOW + ms);

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
let revenueCat: ReturnType<typeof fakeRevenueCat>;
beforeAll(async () => {
  worker = await startPlanWorker({
    vars,
    outbound: (request) => revenueCat.handle(request),
  });
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
});
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM billing_closures"),
    db.prepare("DELETE FROM subscriptions"),
    // A deleted user row is only anonymized, so it can be put back.
    db
      .prepare(
        "UPDATE user SET deleted_at=NULL,name='別チームのユーザー',email='outsider@example.test',email_verified=1 WHERE id=?",
      )
      .bind(USER),
    db
      .prepare(
        "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) VALUES('workspace-private',?)",
      )
      .bind(USER),
  ]);
  revenueCat = fakeRevenueCat();
});
afterEach(() => {
  vi.restoreAllMocks();
  revenueCat.restore();
});

type Closure = {
  user_id: string;
  created_at: string;
  attempts: number;
  next_attempt_at: string;
};
const env = (over: Partial<Env> = {}) => ({ DB: db, ...vars, ...over }) as Env;
const closures = async () =>
  (
    await db
      .prepare("SELECT * FROM billing_closures ORDER BY user_id")
      .all<Closure>()
  ).results;
const left = () =>
  db.prepare("UPDATE user SET deleted_at=? WHERE id=?").bind(NOW, USER).run();
const pending = (userId: string, now = NOW) =>
  closureStatement(env(), userId, new Date(now)).run();
const requests = () =>
  revenueCat.calls.map(
    ({ method, url }) =>
      `${method} ${decodeURIComponent(new URL(url).pathname).replace("/v2/projects/proj-test", "")}`,
  );
const changes = () => requests().filter((name) => !name.startsWith("GET"));
const leave = (from = worker) =>
  from.client(USER).account.delete({
    decisions: [],
    confirmation: "退会する",
    operationId: crypto.randomUUID(),
  });
const notify = () =>
  worker.mf.dispatchFetch("http://localhost/api/webhooks/revenuecat", {
    method: "POST",
    headers: { Authorization: SECRET, "Content-Type": "application/json" },
    body: JSON.stringify({
      event: {
        type: "INITIAL_PURCHASE",
        app_user_id: USER,
        environment: "PRODUCTION",
      },
    }),
  });
const mute = () => ({
  warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
  error: vi.spyOn(console, "error").mockImplementation(() => {}),
});

describe("退会", () => {
  it("Web の契約を解約し、1 日後に確かめてから、利用者を消して表を空にする", async () => {
    await setPlus(db, USER, { source: "revenuecat" });
    revenueCat.set(USER, [rcSubscription({ id: "web" })]);
    expect(await leave()).toEqual({ deleted: true });
    await vi.waitFor(() =>
      expect(changes()).toEqual(["POST /subscriptions/web/actions/cancel"]),
    );
    const created = await vi.waitFor(async () => {
      const [row] = await closures();
      const start = Date.parse(row.created_at);
      expect(row).toMatchObject({
        user_id: USER,
        attempts: 0,
        next_attempt_at: new Date(start + DAY).toISOString(),
      });
      return start;
    });
    expect(await closeDueBilling(env(), new Date(created + DAY - 1))).toBe(0);
    expect(changes()).toHaveLength(1);
    expect(await closeDueBilling(env(), new Date(created + DAY))).toBe(1);
    expect(await closures()).toEqual([]);
    expect(changes().slice(1)).toEqual([`DELETE /customers/${USER}`]);
  });

  it("買った直後で行が無い人も解約する", async () => {
    revenueCat.set(USER, [rcSubscription({ id: "new" })]);
    await leave();
    await vi.waitFor(() =>
      expect(changes()).toContain("POST /subscriptions/new/actions/cancel"),
    );
  });

  it("RevenueCat の応答を待たずに終わり、Cron は 5 分後まで手を出さない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    const release = revenueCat.hold();
    const before = Date.now();
    expect(await leave()).toEqual({ deleted: true });
    const [row] = await closures();
    const created = Date.parse(row.created_at);
    expect(created).toBeGreaterThanOrEqual(before);
    expect(row).toMatchObject({
      attempts: 0,
      next_attempt_at: new Date(created + 5 * MINUTE).toISOString(),
    });
    expect(await closeDueBilling(env(), new Date())).toBe(0);
    release();
    await vi.waitFor(() => expect(changes()).toHaveLength(1));
  });

  it("解約できなくても退会は成功し、5 分後の Cron で終わる", async () => {
    revenueCat.set(USER, [rcSubscription({ id: "web" })]);
    revenueCat.fail(500, /cancel$/);
    expect(await leave()).toEqual({ deleted: true });
    const row = await vi.waitFor(async () => {
      const [saved] = await closures();
      expect(saved.attempts).toBe(1);
      return saved;
    });
    expect(changes()).toEqual(["POST /subscriptions/web/actions/cancel"]);
    revenueCat.fail(null);
    const due = Date.parse(row.next_attempt_at);
    expect(due - Date.parse(row.created_at)).toBeGreaterThanOrEqual(5 * MINUTE);
    expect(await closeDueBilling(env(), new Date(due))).toBe(1);
    expect(changes().slice(1)).toEqual([
      "POST /subscriptions/web/actions/cancel",
    ]);
    expect(await closures()).toMatchObject([{ attempts: 0 }]);
  });

  it("退会のバッチが失敗したら、解約を呼ばず、表にも残さない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await db
      .prepare(
        `CREATE TRIGGER fail_closing_deletion BEFORE UPDATE OF deleted_at ON user WHEN NEW.id='${USER}' BEGIN SELECT RAISE(ABORT,'stop'); END`,
      )
      .run();
    try {
      await expect(leave()).rejects.toThrow();
    } finally {
      await db.prepare("DROP TRIGGER fail_closing_deletion").run();
    }
    expect(revenueCat.calls).toHaveLength(0);
    expect(await closures()).toEqual([]);
  });

  it("鍵が無ければ、表が無くても退会でき、何も問い合わせない", async () => {
    const other = await startPlanWorker({
      outbound: (request) => revenueCat.handle(request),
    });
    try {
      await other.db.prepare("DROP TABLE billing_closures").run();
      expect(await leave(other)).toEqual({ deleted: true });
      expect(revenueCat.calls).toHaveLength(0);
    } finally {
      await other.dispose();
    }
  });

  it("退会のあとに届いた知らせで、もう一度解約する", async () => {
    await leave();
    await vi.waitFor(async () => {
      const [row] = await closures();
      expect(Date.parse(row.next_attempt_at)).toBeGreaterThan(
        Date.now() + DAY / 2,
      );
    });
    // Both must be reset by the event.
    await db
      .prepare("UPDATE billing_closures SET created_at=?,attempts=3")
      .bind(at(-2 * DAY).toISOString())
      .run();
    revenueCat.calls.length = 0;
    revenueCat.set(USER, [rcSubscription({ id: "late" })]);
    const before = new Date().toISOString();
    expect((await notify()).status).toBe(200);
    expect(revenueCat.calls).toHaveLength(0);
    const [row] = await closures();
    expect(row.created_at >= before).toBe(true);
    expect(row).toMatchObject({
      attempts: 0,
      next_attempt_at: row.created_at,
    });
    expect(
      (await db.prepare("SELECT * FROM subscriptions").all()).results,
    ).toEqual([]);
    expect(await closeDueBilling(env())).toBe(1);
    expect(changes()).toEqual(["POST /subscriptions/late/actions/cancel"]);
  });

  it("退会していない人の知らせでは、表に入れない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    expect((await notify()).status).toBe(200);
    expect(await closures()).toEqual([]);
    expect(changes()).toEqual([]);
  });
});

describe("closeBilling", () => {
  beforeEach(left);

  it("自動で更新されるか、支払いをやり直している Web の契約だけを、環境によらず解約する", async () => {
    revenueCat.set(USER, [
      rcSubscription({ id: "trial", status: "trialing" }),
      rcSubscription({ id: "sandbox", environment: "sandbox" }),
      rcSubscription({
        id: "retry",
        status: "in_billing_retry",
        gives_access: false,
      }),
      rcSubscription({
        id: "retry-stopped",
        status: "in_billing_retry",
        gives_access: false,
        auto_renewal_status: "will_not_renew",
      }),
      rcSubscription({
        id: "grace-stopped",
        status: "in_grace_period",
        auto_renewal_status: "will_not_renew",
      }),
      rcSubscription({ id: "ended", status: "expired" }),
      rcSubscription({ id: "stopped", auto_renewal_status: "will_not_renew" }),
      rcSubscription({ id: "apple", store: "app_store" }),
      rcSubscription({ id: "google", store: "play_store" }),
      rcSubscription({ id: "other", store: "stripe" }),
    ]);
    await pending(USER);
    await closeBilling(env(), USER, at(0));
    expect(changes().sort()).toEqual([
      "POST /subscriptions/grace-stopped/actions/cancel",
      "POST /subscriptions/retry-stopped/actions/cancel",
      "POST /subscriptions/retry/actions/cancel",
      "POST /subscriptions/sandbox/actions/cancel",
      "POST /subscriptions/trial/actions/cancel",
    ]);
  });

  it("支払いをやり直している契約は、1 日後にもう一度解約してから、利用者と行を消す", async () => {
    revenueCat.set(USER, [
      rcSubscription({
        id: "retry",
        status: "in_billing_retry",
        gives_access: false,
        auto_renewal_status: "will_not_renew",
      }),
    ]);
    await pending(USER);
    await closeBilling(env(), USER, at(0));
    expect(await closures()).toMatchObject([{ attempts: 0 }]);
    await closeBilling(env(), USER, at(DAY));
    expect(changes()).toEqual([
      "POST /subscriptions/retry/actions/cancel",
      "POST /subscriptions/retry/actions/cancel",
      `DELETE /customers/${USER}`,
    ]);
    expect(await closures()).toEqual([]);
  });

  it("App Store の契約だけなら、解約を呼ばずに利用者を消す", async () => {
    revenueCat.set(USER, [rcSubscription({ store: "app_store" })]);
    await pending(USER);
    await closeBilling(env(), USER, at(0));
    expect(changes()).toEqual([]);
    await closeBilling(env(), USER, at(DAY));
    expect(changes()).toEqual([`DELETE /customers/${USER}`]);
  });

  it("初めの解約が一覧を読んだあとに成立した購入も、次に解約してから利用者を消す", async () => {
    const early = rcSubscription({ id: "early" });
    revenueCat.set(USER, [early]);
    await pending(USER);
    const release = revenueCat.hold();
    const closing = closeBilling(env(), USER, at(0));
    // Both lists, of production and of sandbox, have been read.
    await vi.waitFor(() => expect(revenueCat.calls).toHaveLength(2));
    revenueCat.set(USER, [early, rcSubscription({ id: "late" })]);
    release();
    await closing;
    expect(changes()).toEqual(["POST /subscriptions/early/actions/cancel"]);
    await closeBilling(env(), USER, at(DAY));
    expect(changes().slice(1)).toEqual([
      "POST /subscriptions/late/actions/cancel",
      `DELETE /customers/${USER}`,
    ]);
    expect(await closures()).toEqual([]);
  });

  it("1 つの解約に失敗しても残りを解約し、利用者は消さず、次は失敗した分だけを解約する", async () => {
    mute();
    revenueCat.set(USER, [
      rcSubscription({ id: "a" }),
      rcSubscription({ id: "b" }),
    ]);
    revenueCat.fail(500, /\/a\/actions\/cancel$/);
    await pending(USER);
    await closeBilling(env(), USER, at(DAY));
    expect(changes().sort()).toEqual([
      "POST /subscriptions/a/actions/cancel",
      "POST /subscriptions/b/actions/cancel",
    ]);
    expect(await closures()).toMatchObject([{ attempts: 1 }]);
    revenueCat.fail(null);
    revenueCat.calls.length = 0;
    await closeBilling(env(), USER, at(DAY + 5 * MINUTE));
    expect(changes()).toEqual([
      "POST /subscriptions/a/actions/cancel",
      `DELETE /customers/${USER}`,
    ]);
    expect(await closures()).toEqual([]);
  });

  it("解約が済んで利用者を消せなかったときは、消すところだけをやり直す", async () => {
    mute();
    revenueCat.set(USER, [rcSubscription()]);
    revenueCat.fail(500, /^DELETE/);
    await pending(USER);
    await closeBilling(env(), USER, at(DAY));
    expect(await closures()).toMatchObject([
      { attempts: 1, next_attempt_at: at(DAY + 5 * MINUTE).toISOString() },
    ]);
    revenueCat.fail(null);
    revenueCat.calls.length = 0;
    await closeBilling(env(), USER, at(DAY + 5 * MINUTE));
    expect(changes()).toEqual([`DELETE /customers/${USER}`]);
    expect(await closures()).toEqual([]);
  });

  it("RevenueCat が知らない人は、1 日たつまで残し、そのあと表から消す", async () => {
    await pending(USER);
    await closeBilling(env(), USER, at(DAY - 1));
    expect(await closures()).toMatchObject([
      { attempts: 0, next_attempt_at: at(DAY).toISOString() },
    ]);
    await closeBilling(env(), USER, at(DAY));
    expect(await closures()).toEqual([]);
    expect(changes()).toEqual([]);
  });

  it("失敗するたびに、次を 5 分から 24 時間まで延ばす", async () => {
    const { warn, error } = mute();
    revenueCat.fail(429);
    await pending(USER);
    const waits: number[] = [];
    let now = NOW;
    for (let i = 0; i < 11; i++) {
      await closeBilling(env(), USER, new Date(now));
      const [row] = await closures();
      expect(row.attempts).toBe(i + 1);
      const next = Date.parse(row.next_attempt_at);
      waits.push((next - now) / MINUTE);
      now = next;
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440]);
    expect(warn.mock.calls).toEqual(
      Array(11).fill([
        JSON.stringify({
          event: "billing_closure_failed",
          reason: "rate_limited",
        }),
      ]),
    );
    expect(error.mock.calls).toEqual(
      [10, 11].map((attempts) => [
        JSON.stringify({ event: "billing_closure_stuck", attempts }),
      ]),
    );
  });

  it.each([
    ["成功", null],
    ["失敗", 500],
  ])("途中で届いた知らせの分は、%sしても残す", async (_name, failure) => {
    mute();
    revenueCat.set(USER, [rcSubscription()]);
    if (failure) revenueCat.fail(failure);
    await pending(USER, NOW - DAY);
    const release = revenueCat.hold();
    const closing = closeBilling(env(), USER, at(0));
    await vi.waitFor(() => expect(revenueCat.calls.length).toBeGreaterThan(0));
    await pending(USER, NOW + 1);
    const renewed = await closures();
    release();
    await closing;
    expect(await closures()).toEqual(renewed);
    expect(renewed).toMatchObject([
      { attempts: 0, next_attempt_at: at(1).toISOString() },
    ]);
  });

  it("退会していない人は、表にあっても何もせず、行も変えない", async () => {
    await db
      .prepare("UPDATE user SET deleted_at=NULL WHERE id=?")
      .bind(USER)
      .run();
    revenueCat.set(USER, [rcSubscription()]);
    await pending(USER);
    const before = await closures();
    await closeBilling(env(), USER, at(DAY));
    expect(revenueCat.calls).toHaveLength(0);
    expect(await closures()).toEqual(before);
  });

  it("利用者の行ごと消えた人も、解約して終わる", async () => {
    revenueCat.set("gone", [rcSubscription({ id: "web" })]);
    await pending("gone");
    await closeBilling(env(), "gone", at(DAY));
    expect(changes()).toEqual([
      "POST /subscriptions/web/actions/cancel",
      "DELETE /customers/gone",
    ]);
    expect(await closures()).toEqual([]);
  });

  it("表に無い人には、何もしない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await closeBilling(env(), USER);
    expect(revenueCat.calls).toHaveLength(0);
  });
});

describe("closeDueBilling", () => {
  it("11 人いれば、待っている順に 10 人ずつ", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `gone-${i}`);
    for (const [i, id] of ids.entries()) await pending(id, NOW - DAY - i);
    expect(await closeDueBilling(env(), at(0))).toBe(10);
    expect(await closures()).toMatchObject([{ user_id: "gone-0" }]);
    expect(await closeDueBilling(env(), at(0))).toBe(1);
    expect(await closures()).toEqual([]);
  });

  it("退会していない人は飛ばし、10 人の枠にも数えない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    // The longest waiting, so it would be the first of the ten.
    await pending(USER, NOW - 2 * DAY);
    const [before] = await closures();
    for (let i = 0; i < 10; i++) await pending(`gone-${i}`, NOW - DAY);
    expect(await closeDueBilling(env(), at(0))).toBe(10);
    expect(await closures()).toEqual([before]);
    expect(changes()).toEqual([]);
    expect(
      requests().filter((name) => name.includes(`/customers/${USER}/`)),
    ).toEqual([]);
  });

  it("1 人が失敗しても、ほかの人は終わる", async () => {
    const { warn } = mute();
    for (const id of ["gone-a", "gone-b", "gone-c"]) {
      revenueCat.set(id, [rcSubscription({ id: `sub-${id}` })]);
      await pending(id, NOW - DAY);
    }
    revenueCat.fail({ body: { secret: "gone-b" } }, /gone-b\/subscriptions$/);
    expect(await closeDueBilling(env(), at(0))).toBe(3);
    expect(await closures()).toMatchObject([
      { user_id: "gone-b", attempts: 1 },
    ]);
    expect(changes()).toHaveLength(4);
    expect(warn.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "billing_closure_failed",
          reason: "unexpected",
        }),
      ],
    ]);
  });

  it("表に書けない人がいても、ほかの人を終えてから投げる", async () => {
    for (const id of ["gone-a", "gone-b"]) await pending(id, NOW - DAY);
    await db
      .prepare(
        "CREATE TRIGGER fail_closing BEFORE DELETE ON billing_closures WHEN OLD.user_id='gone-a' BEGIN SELECT RAISE(ABORT,'stop'); END",
      )
      .run();
    try {
      await expect(closeDueBilling(env(), at(0))).rejects.toThrow(
        /^BillingClosureFailed$/,
      );
    } finally {
      await db.prepare("DROP TRIGGER fail_closing").run();
    }
    expect(await closures()).toMatchObject([{ user_id: "gone-a" }]);
  });

  it.each(["REVENUECAT_PROJECT_ID", "REVENUECAT_SECRET_KEY"])(
    "%s が無ければ、表も読まない",
    async (name) => {
      const DB = {
        prepare() {
          throw new Error("D1 must not be read");
        },
      } as unknown as D1Database;
      const unset = env({ DB, [name]: undefined });
      expect(await closeDueBilling(unset, at(0))).toBe(0);
      await closeBilling(unset, USER, at(0));
      expect(revenueCat.calls).toHaveLength(0);
    },
  );
});

describe("RevenueCat への依頼", () => {
  const reasonOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "resolved",
      (error) => (error instanceof RevenueCatError ? error.reason : error),
    );

  it("解約と削除は、ID を符号化して鍵を付けて送る", async () => {
    revenueCat.set("a/b", [rcSubscription({ id: "sub/1" })]);
    await cancelSubscription(env(), "sub/1");
    await deleteCustomer(env(), "a/b");
    expect(
      revenueCat.calls.map(({ method, url, headers }) => [
        method,
        url,
        headers.get("Authorization"),
      ]),
    ).toEqual([
      [
        "POST",
        "https://api.revenuecat.com/v2/projects/proj-test/subscriptions/sub%2F1/actions/cancel",
        "Bearer test-only-revenuecat-key",
      ],
      [
        "DELETE",
        "https://api.revenuecat.com/v2/projects/proj-test/customers/a%2Fb",
        "Bearer test-only-revenuecat-key",
      ],
    ]);
  });

  it("いない利用者の削除は成功、いない契約の解約は失敗にする", async () => {
    expect(await reasonOf(deleteCustomer(env(), "gone"))).toBe("resolved");
    expect(await reasonOf(cancelSubscription(env(), "gone"))).toBe(
      "unexpected",
    );
  });

  it.each([
    [401, "unauthorized"],
    [429, "rate_limited"],
    [302, "unexpected"],
    [500, "unexpected"],
    ["timeout", "timeout"],
  ] as const)("%s は %s にする", async (how, reason) => {
    revenueCat.fail(how);
    expect(await reasonOf(cancelSubscription(env(), "web"))).toBe(reason);
    expect(await reasonOf(deleteCustomer(env(), USER))).toBe(reason);
  });
});

it("2 つのマイグレーションは、同じ表を作る", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const drizzle = (await readdir("packages/db/src/migrations")).find((name) =>
      name.endsWith("_billing_closures"),
    );
    const paths = {
      CLI: "packages/db/migrations/0030_billing_closures.sql",
      DRIZZLE: `packages/db/src/migrations/${drizzle}/migration.sql`,
    };
    const tables: unknown[] = [];
    for (const [binding, path] of Object.entries(paths)) {
      const target = await mf.getD1Database(binding);
      await target.prepare(await readFile(path, "utf8")).run();
      tables.push(
        await target
          .prepare(
            "SELECT sql FROM sqlite_master WHERE name='billing_closures'",
          )
          .first(),
      );
    }
    expect(tables[0]).not.toBeNull();
    expect(tables[1]).toEqual(tables[0]);
  } finally {
    await mf.dispose();
  }
});
