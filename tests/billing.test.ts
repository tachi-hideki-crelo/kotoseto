import type { Env } from "@taskroom/api/context";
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
import { syncBilling } from "../packages/api/src/billing";
import {
  billingReady,
  listSubscriptions,
  RevenueCatError,
} from "../packages/api/src/revenuecat";
import { addUsers, setPlus, startPlanWorker } from "./helpers/plan-worker";
import {
  fakeRevenueCat,
  rcEntitlements,
  rcSubscription,
} from "./helpers/revenuecat";

const DAY = 86_400_000;
const USER = "demo-owner";
const KEY = "test-only-revenuecat-key";

let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
let revenueCat: ReturnType<typeof fakeRevenueCat>;
let published: string[];
beforeAll(async () => {
  worker = await startPlanWorker();
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
});
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM subscriptions"),
    db.prepare(
      "UPDATE projects SET retention_tier='free',retention_grace_until=NULL,retention_mail=NULL,retention_mail_failed_at=NULL,retention_warned_at=NULL",
    ),
  ]);
  published = [];
  revenueCat = fakeRevenueCat();
});
afterEach(() => {
  vi.restoreAllMocks();
  revenueCat.restore();
});

const env = (over: Partial<Env> = {}) =>
  ({
    DB: db,
    PLAN_LIMITS_ENABLED: "true",
    REVENUECAT_PROJECT_ID: "proj-test",
    REVENUECAT_SECRET_KEY: KEY,
    SYNC: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async () => {
          published.push(name);
          return new Response();
        },
      }),
    } as unknown as DurableObjectNamespace,
    ...over,
  }) as Env;
async function sync(userId = USER, over: Partial<Env> = {}) {
  const pending: Promise<unknown>[] = [];
  const plus = await syncBilling(env(over), userId, (p) => pending.push(p));
  await Promise.all(pending);
  return plus;
}
const row = (userId = USER, source = "revenuecat") =>
  db
    .prepare("SELECT * FROM subscriptions WHERE user_id=? AND source=?")
    .bind(userId, source)
    .first<Record<string, unknown>>();
const iso = (ms: number) => new Date(ms).toISOString();
const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error) => (error instanceof RevenueCatError ? error.reason : error),
  );

describe("購入の状態の書き込み", () => {
  it("お試し中の契約を書く", async () => {
    const endsAt = Date.now() + 14 * DAY;
    revenueCat.set(USER, [
      rcSubscription({ status: "trialing", current_period_ends_at: endsAt }),
    ]);
    const before = iso(Date.now());
    expect(await sync()).toBe(true);
    const saved = await row();
    expect(saved).toMatchObject({
      active: 1,
      trial: 1,
      will_renew: 1,
      store: "stripe",
      expires_at: iso(endsAt),
    });
    expect(String(saved?.updated_at) >= before).toBe(true);
    expect(published).toEqual([`user:${USER}`]);
  });

  it("画面への知らせが届かなくても書き、ログに利用者 ID を残さない", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    revenueCat.set(USER, [rcSubscription()]);
    const SYNC = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null, { status: 503 }) }),
    } as unknown as DurableObjectNamespace;
    expect(await sync(USER, { SYNC })).toBe(true);
    expect(await row()).toMatchObject({ active: 1 });
    expect(warn.mock.calls).toEqual([
      [JSON.stringify({ event: "sync_delivery_failed", scope: "user" })],
    ]);
  });

  it("支払いの猶予中はプラスのまま", async () => {
    revenueCat.set(USER, [
      rcSubscription({
        status: "in_grace_period",
        current_period_ends_at: Date.now() - DAY,
      }),
    ]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ active: 1, trial: 0 });
  });

  it("やめても、期限まではプラス", async () => {
    const endsAt = Date.now() + 5 * DAY;
    revenueCat.set(USER, [
      rcSubscription({
        auto_renewal_status: "will_not_renew",
        ends_at: endsAt,
      }),
    ]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({
      active: 1,
      will_renew: 0,
      expires_at: iso(endsAt),
    });
  });

  it.each(["will_change_product", "has_already_renewed"])(
    "%s は自動更新として書く",
    async (status) => {
      revenueCat.set(USER, [rcSubscription({ auto_renewal_status: status })]);
      await sync();
      expect(await row()).toMatchObject({ will_renew: 1 });
    },
  );

  it.each([
    ["rc_billing", "stripe"],
    ["stripe", "stripe"],
    ["app_store", "app_store"],
    ["play_store", "play_store"],
    ["promotional", null],
    ["constructor", null],
  ])("売り場 %s は %s と書く", async (store, saved) => {
    revenueCat.set(USER, [rcSubscription({ store, status: "new_status" })]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ store: saved });
  });

  it("契約が終わったら active だけ 0 にする", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await sync();
    const before = await row();
    revenueCat.set(USER, [
      rcSubscription({ gives_access: false, status: "expired" }),
    ]);
    expect(await sync()).toBe(false);
    expect(await row()).toEqual({
      ...before,
      active: 0,
      updated_at: expect.any(String),
    });
    expect(published).toHaveLength(2);
  });

  it("契約の無い利用者の行は作らない", async () => {
    revenueCat.set(USER, []);
    expect(await sync()).toBe(false);
    revenueCat.set(USER, null);
    expect(await sync()).toBe(false);
    expect(await row()).toBeNull();
    expect(published).toEqual([]);
  });

  it("2 つの契約があれば、長く続くほうを書く", async () => {
    const [short, long] = [Date.now() + 10 * DAY, Date.now() + 300 * DAY];
    const ending = (ms: number | null, store: string) =>
      rcSubscription({ current_period_ends_at: ms, store });
    revenueCat.set(USER, [
      ending(short, "app_store"),
      ending(long, "play_store"),
      ending(short, "app_store"),
    ]);
    await sync();
    expect(await row()).toMatchObject({
      store: "play_store",
      expires_at: iso(long),
    });
    revenueCat.set(USER, [
      ending(long, "play_store"),
      ending(null, "promotional"),
      ending(short, "app_store"),
    ]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ store: null, expires_at: null });
  });

  it("plus の付いていない契約は数えない", async () => {
    revenueCat.set(USER, [
      rcSubscription({ entitlements: rcEntitlements("other") }),
      rcSubscription({ entitlements: rcEntitlements() }),
    ]);
    expect(await sync()).toBe(false);
    expect(await row()).toBeNull();
  });

  it("手で付けたプラスは変えない", async () => {
    await setPlus(db, USER);
    const manual = await row(USER, "manual");
    revenueCat.set(USER, [rcSubscription()]);
    await sync();
    expect(await row(USER, "manual")).toEqual(manual);
    revenueCat.set(USER, []);
    // Still Plus, by the row the operator added.
    expect(await sync()).toBe(true);
    expect(await row(USER, "manual")).toEqual(manual);
    expect(await row()).toMatchObject({ active: 0 });
  });

  it("退会済みと知らない ID では行を作らない", async () => {
    const [gone] = await addUsers(db, "project-web", 1);
    await db
      .prepare("UPDATE user SET deleted_at=? WHERE id=?")
      .bind(Date.now(), gone)
      .run();
    for (const id of [gone, "unknown/../user?x=1"]) {
      revenueCat.set(id, [rcSubscription()]);
      expect(await sync(id)).toBe(false);
      expect(await row(id)).toBeNull();
    }
    expect(published).toEqual([]);
  });

  it.each([
    [401, "unauthorized"],
    [403, "unauthorized"],
    [429, "rate_limited"],
    [500, "unexpected"],
    [302, "unexpected"],
    ["timeout", "timeout"],
    [{ body: { items: "none" } }, "unexpected"],
  ] as const)("%j では投げ、行を変えない", async (how, reason) => {
    revenueCat.set(USER, [rcSubscription()]);
    await sync();
    const before = await row();
    revenueCat.fail(how);
    expect(await reasonOf(sync())).toBe(reason);
    expect(await row()).toEqual(before);
    expect(published).toHaveLength(1);
  });

  it("有効な行があるのに 404 なら投げ、行を変えない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await sync();
    const before = await row();
    revenueCat.set(USER, null);
    expect(await reasonOf(sync())).toBe("unexpected");
    expect(await row()).toEqual(before);
  });

  // Starts a sync whose answer is held back, runs another one to its end after
  // RevenueCat has changed, and only then lets the first one finish.
  async function overtaken(
    older: ReturnType<typeof rcSubscription>[],
    newer: ReturnType<typeof rcSubscription>[],
  ) {
    revenueCat.set(USER, older);
    const release = revenueCat.hold();
    const calls = revenueCat.calls.length;
    const first = sync();
    await vi.waitFor(() =>
      expect(revenueCat.calls.length).toBeGreaterThan(calls),
    );
    // The two must not start in the same millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    revenueCat.set(USER, newer);
    await sync();
    const after = await row();
    release();
    return { after, plus: await first };
  }

  it("あとから始めた問い合わせの結果が残る", async () => {
    const { after, plus } = await overtaken(
      [rcSubscription({ current_period_ends_at: Date.now() + DAY })],
      [rcSubscription({ current_period_ends_at: Date.now() + 30 * DAY })],
    );
    expect(plus).toBe(true);
    expect(await row()).toEqual(after);
    // Only the write that took effect is announced.
    expect(published).toHaveLength(1);
  });

  it("古い「契約なし」は、新しいプラスを外さない", async () => {
    await setPlus(db, USER, { source: "revenuecat", active: 0 });
    const { after, plus } = await overtaken([], [rcSubscription()]);
    expect(plus).toBe(true);
    expect(after).toMatchObject({ active: 1 });
    expect(await row()).toEqual(after);
  });

  it("古い「契約あり」は、終わった契約もプロジェクトの保存も戻さない", async () => {
    await setPlus(db, USER, { source: "revenuecat" });
    const { after, plus } = await overtaken([rcSubscription()], []);
    expect(plus).toBe(false);
    expect(after).toMatchObject({ active: 0 });
    expect(await row()).toEqual(after);
    const plusProjects = await db
      .prepare("SELECT id FROM projects WHERE retention_tier='plus'")
      .all();
    expect(plusProjects.results).toEqual([]);
  });
});

describe("プロジェクトの保存", () => {
  const retention = async () =>
    (
      await db
        .prepare(
          "SELECT host_id=? AS own,retention_tier AS tier,retention_grace_until AS until,retention_mail AS mail,retention_mail_failed_at AS failed,retention_warned_at AS warned FROM projects ORDER BY id",
        )
        .bind(USER)
        .all()
    ).results;
  const inGrace = {
    tier: "plus",
    until: "2027-01-01T00:00:00.000Z",
    mail: "start",
    failed: "2026-12-01T00:00:00.000Z",
    warned: "2026-12-20T00:00:00.000Z",
  };
  beforeEach(async () => {
    await db
      .prepare(
        "UPDATE projects SET retention_tier=?,retention_grace_until=?,retention_mail=?,retention_mail_failed_at=?,retention_warned_at=? WHERE id<>'project-brand'",
      )
      .bind(...Object.values(inGrace))
      .run();
    revenueCat.set(USER, [rcSubscription()]);
  });

  it("プラスになったら、ホストのプロジェクトの猶予を消し、保存をプラスにする", async () => {
    await sync();
    const projects = await retention();
    const own = projects.filter((p) => p.own === 1);
    const others = projects.filter((p) => p.own !== 1);
    expect(own).toHaveLength(3);
    for (const project of own)
      expect(project).toEqual({
        own: 1,
        tier: "plus",
        until: null,
        mail: null,
        failed: null,
        warned: null,
      });
    expect(others.length).toBeGreaterThan(0);
    for (const project of others) expect(project).toMatchObject(inGrace);
  });

  it("上限の切り替えが切れている間は、プロジェクトを変えない", async () => {
    const before = await retention();
    expect(await sync(USER, { PLAN_LIMITS_ENABLED: undefined })).toBe(true);
    expect(await retention()).toEqual(before);
  });
});

describe("RevenueCat への問い合わせ", () => {
  it("鍵を付け、時間切れを決め、転送を追わずに問い合わせる", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    revenueCat.set("a/b?c", []);
    expect(await listSubscriptions(env(), "a/b?c")).toEqual([]);
    expect(revenueCat.calls).toHaveLength(1);
    const [request] = revenueCat.calls;
    expect(request.url).toBe(
      "https://api.revenuecat.com/v2/projects/proj-test/customers/a%2Fb%3Fc/subscriptions?limit=100&environment=production",
    );
    expect(request.headers.get("Authorization")).toBe(`Bearer ${KEY}`);
    expect(request.redirect).toBe("manual");
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it("sandbox の設定では environment=sandbox で問い合わせる", async () => {
    revenueCat.set(USER, [rcSubscription({ environment: "sandbox" })]);
    expect(await sync()).toBe(false);
    expect(await sync(USER, { REVENUECAT_ENVIRONMENT: "sandbox" })).toBe(true);
    expect(
      revenueCat.calls.map((call) =>
        new URL(call.url).searchParams.get("environment"),
      ),
    ).toEqual(["production", "sandbox"]);
  });

  it("all は sandbox と production を合わせる", async () => {
    expect(await listSubscriptions(env(), USER, "all")).toBeNull();
    revenueCat.set(USER, [
      rcSubscription({ id: "live" }),
      rcSubscription({ id: "test", environment: "sandbox" }),
    ]);
    const all = await listSubscriptions(env(), USER, "all");
    expect(all?.map(({ id }) => id).sort()).toEqual(["live", "test"]);
    expect(revenueCat.calls).toHaveLength(4);
  });

  it("使う項目だけを取り出す", async () => {
    revenueCat.set(USER, [
      rcSubscription({
        id: "one",
        ends_at: 2000,
        current_period_ends_at: 1000,
        entitlements: rcEntitlements("other", "plus"),
      }),
    ]);
    expect(await listSubscriptions(env(), USER)).toEqual([
      {
        id: "one",
        store: "rc_billing",
        givesAccess: true,
        plus: true,
        status: "active",
        autoRenewal: "will_renew",
        endsAt: 2000,
      },
    ]);
  });

  const list = (over: object, item: Record<string, unknown> = {}) => ({
    items: [rcSubscription(item)],
    next_page: null,
    ...over,
  });
  it.each([
    ["続きのページ", list({ next_page: "/v2/next" })],
    [
      "entitlement の続きのページ",
      list({}, { entitlements: { ...rcEntitlements(), next_page: "/next" } }),
    ],
    ["日時にならない値", list({}, { ends_at: 8.64e15 + 1 })],
    // Written as "+010000-…", which sorts before every other date.
    ["4 桁に収まらない年", list({}, { ends_at: 253402300800000 })],
    ["文字の日時", list({}, { current_period_ends_at: "2027-01-01" })],
    ["足りない項目", list({}, { gives_access: undefined })],
  ])("%s は unexpected にする", async (_name, body) => {
    revenueCat.fail({ body });
    expect(await reasonOf(listSubscriptions(env(), USER))).toBe("unexpected");
  });

  it("JSON でない応答は unexpected、つながらないときは network にする", async () => {
    const fetching = vi.spyOn(globalThis, "fetch");
    fetching.mockResolvedValueOnce(new Response("<html>"));
    expect(await reasonOf(listSubscriptions(env(), USER))).toBe("unexpected");
    fetching.mockRejectedValueOnce(new TypeError(`failed ${USER} ${KEY}`));
    const error = await listSubscriptions(env(), USER).catch((e) => e);
    expect(error).toBeInstanceOf(RevenueCatError);
    expect(error.reason).toBe("network");
    expect(`${error.stack}${error.cause}`).not.toMatch(
      new RegExp(`${USER}|${KEY}`),
    );
  });

  it("設定が足りなければ問い合わせない", async () => {
    expect(billingReady(env())).toBe(true);
    for (const missing of [
      { REVENUECAT_PROJECT_ID: undefined },
      { REVENUECAT_SECRET_KEY: "" },
    ]) {
      expect(billingReady(env(missing))).toBe(false);
      expect(await reasonOf(listSubscriptions(env(missing), USER))).toBe(
        "unauthorized",
      );
    }
    expect(revenueCat.calls).toHaveLength(0);
  });
});
