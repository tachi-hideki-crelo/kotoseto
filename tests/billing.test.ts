import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
import {
  manageSubscription,
  refreshPlan,
  resyncBilling,
  syncBilling,
} from "../packages/api/src/billing";
import type { Context } from "../packages/api/src/context";
import {
  billingReady,
  listSubscriptions,
  managementUrl,
  RevenueCatError,
} from "../packages/api/src/revenuecat";
import { billingConfigFailures } from "../scripts/billing-config";
import { RECORDED } from "./fixtures/revenuecat";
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
    db.prepare("DELETE FROM request_limits"),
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
  const { plus } = await syncBilling(env(over), userId, (p) => pending.push(p));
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

  // RevenueCat puts the end of the grace in place of the end of the period.
  const inGrace = (over: Record<string, unknown> = {}) =>
    rcSubscription({
      status: "in_grace_period",
      current_period_ends_at: Date.now() + 14 * DAY,
      pending_payment: true,
      ...over,
    });

  it("支払いの猶予中はプラスのままで、失敗を書く。払えたら消える", async () => {
    revenueCat.set(USER, [inGrace()]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({
      active: 1,
      trial: 0,
      notice: "payment",
    });
    revenueCat.set(USER, [rcSubscription()]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ active: 1, notice: null });
  });

  it("猶予中に解約した契約は、支払いの失敗と書かない", async () => {
    revenueCat.set(USER, [inGrace({ auto_renewal_status: "will_not_renew" })]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ active: 1, notice: null });
  });

  it("猶予が切れてプラスが終わったら、失敗の印を消す", async () => {
    revenueCat.set(USER, [inGrace()]);
    await sync();
    revenueCat.set(USER, [
      rcSubscription({
        status: "in_billing_retry",
        gives_access: false,
        entitlements: rcEntitlements(),
      }),
    ]);
    expect(await sync()).toBe(false);
    expect(await row()).toMatchObject({ active: 0, notice: null });
  });

  const cancelled = { auto_renewal_status: "will_not_renew" };
  const retry = {
    status: "in_billing_retry",
    gives_access: false,
    entitlements: rcEntitlements(),
  };
  it.each([
    ["どちらも更新する", {}, {}, "contracts"],
    ["長い方だけを解約した", {}, cancelled, "contracts"],
    ["短い方だけを解約した", cancelled, {}, null],
    ["片方の支払いをやり直している", {}, retry, "contracts"],
    ["両方を解約した", cancelled, cancelled, null],
    [
      "短い方を猶予中に解約した",
      { status: "in_grace_period", ...cancelled },
      {},
      null,
    ],
    ["片方が終わった", {}, { status: "expired", gives_access: false }, null],
    ["片方が App Store", {}, { store: "app_store" }, null],
  ])("Web の契約が 2 つで、%s", async (_name, one, other, notice) => {
    revenueCat.set(USER, [
      rcSubscription(one),
      rcSubscription({
        current_period_ends_at: Date.now() + 300 * DAY,
        ...other,
      }),
    ]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ active: 1, notice });
  });

  it.each([
    ["先", false],
    ["あと", true],
  ])(
    "終わりが同じ 2 つのうち、%s に返る方を解約しても、更新する方を書いて知らせる",
    async (_name, last) => {
      const current_period_ends_at = Date.now() + 20 * DAY;
      const both = [
        rcSubscription({ current_period_ends_at, ...cancelled }),
        rcSubscription({ current_period_ends_at }),
      ];
      revenueCat.set(USER, last ? both.reverse() : both);
      expect(await sync()).toBe(true);
      expect(await row()).toMatchObject({
        active: 1,
        will_renew: 1,
        notice: "contracts",
      });
    },
  );

  it("さらに長い App Store の契約があっても、Web の長い方だけの解約を書く", async () => {
    revenueCat.set(USER, [
      rcSubscription(),
      rcSubscription({
        current_period_ends_at: Date.now() + 300 * DAY,
        ...cancelled,
      }),
      rcSubscription({
        store: "app_store",
        current_period_ends_at: Date.now() + 360 * DAY,
      }),
    ]);
    expect(await sync()).toBe(true);
    expect(await row()).toMatchObject({ active: 1, notice: "contracts" });
  });

  it("プラスが終わっていても、2 つの支払いをやり直していれば書く", async () => {
    revenueCat.set(USER, [rcSubscription(retry), rcSubscription(retry)]);
    expect(await sync()).toBe(false);
    expect(await row()).toMatchObject({ active: 0, notice: "contracts" });
    revenueCat.set(USER, [rcSubscription(retry)]);
    expect(await sync()).toBe(false);
    expect(await row()).toMatchObject({ active: 0, notice: null });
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
    ["stripe", null],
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
    const first = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: first });
    try {
      revenueCat.set(USER, [rcSubscription()]);
      await sync();
      const before = await row();
      revenueCat.set(USER, [
        rcSubscription({ gives_access: false, status: "expired" }),
      ]);
      vi.setSystemTime(first + 1000);
      expect(await sync()).toBe(false);
      expect(await row()).toEqual({
        ...before,
        active: 0,
        updated_at: iso(first + 1000),
      });
      expect(published).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("契約が無ければ active=0 と書き、RevenueCat が知らない人の行は作らない", async () => {
    revenueCat.set(USER, null);
    expect(await sync()).toBe(false);
    expect(await row()).toBeNull();
    expect(published).toEqual([]);
    revenueCat.set(USER, []);
    expect(await sync()).toBe(false);
    expect(await row()).toMatchObject({ active: 0, expires_at: null });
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
    expect(await row()).toMatchObject({ active: 0 });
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
    for (const id of [gone, "unknown/../user?x=1"])
      for (const subscriptions of [[rcSubscription()], []]) {
        revenueCat.set(id, subscriptions);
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

  it("終わった行だけなら、404 は確かめた時刻だけを変える", async () => {
    revenueCat.set(USER, [rcSubscription(retry), rcSubscription(retry)]);
    await sync();
    const before = await row();
    expect(before).toMatchObject({ active: 0, notice: "contracts" });
    revenueCat.set(USER, null);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 1000 });
    try {
      expect(await sync()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const after = await row();
    expect(after).toEqual({ ...before, updated_at: after?.updated_at });
    expect(after?.updated_at).not.toBe(before?.updated_at);
  });

  it("expectCustomer を付けると、行が無くても 404 を投げる", async () => {
    revenueCat.set(USER, null);
    expect(await sync()).toBe(false);
    const expecting = syncBilling(env(), USER, () => {}, {
      expectCustomer: true,
    });
    expect(await reasonOf(expecting)).toBe("unexpected");
    expect(await row()).toBeNull();
  });

  // Starts a sync whose answer is held back, runs another one to its end after
  // RevenueCat has changed, and only then lets the first one finish.
  async function overtaken(
    older: ReturnType<typeof rcSubscription>[] | null,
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

  it("古い「知らない人」は、新しい行の確認の時刻を戻さない", async () => {
    await setPlus(db, USER, { source: "revenuecat", active: 0 });
    const { after } = await overtaken(null, []);
    expect(await row()).toEqual(after);
  });

  it.each([
    ["行があるとき", true],
    ["まだ行が無いとき", false],
  ])(
    "古い「契約あり」は、終わった契約もプロジェクトの保存も戻さない（%s）",
    async (_name, exists) => {
      if (exists) await setPlus(db, USER, { source: "revenuecat" });
      const { after, plus } = await overtaken([rcSubscription()], []);
      expect(plus).toBe(false);
      expect(after).toMatchObject({ active: 0 });
      expect(await row()).toEqual(after);
      const plusProjects = await db
        .prepare("SELECT id FROM projects WHERE retention_tier='plus'")
        .all();
      expect(plusProjects.results).toEqual([]);
    },
  );

  // Which of the two is newer cannot be told. A Plus lost by mistake would not
  // come back by itself; one kept by mistake ends with the next check.
  it.each([
    ["契約なしがあと", [[rcSubscription()], []]],
    ["契約ありがあと", [[], [rcSubscription()]]],
  ])(
    "同じミリ秒に始めた問い合わせでは、プラスが残る（%s）",
    async (_name, answers) => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      try {
        for (const subscriptions of answers) {
          revenueCat.set(USER, subscriptions);
          await sync();
        }
        expect(await row()).toMatchObject({ active: 1 });
      } finally {
        vi.useRealTimers();
      }
    },
  );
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

  it.each([
    ["trialing", true, "will_renew", 1798480669387],
    ["active", true, "will_renew", 1798480669387],
    ["cancelled", true, "will_not_renew", 1798480669387],
    ["changing", true, "will_change_product", 1798480669387],
    ["grace", true, "will_renew", 1798480849387],
    ["retrying", false, "will_renew", 1798480849387],
    ["expired", false, "will_not_renew", 1798480669387],
  ] as const)(
    "本物の応答を読める: %s",
    async (name, access, autoRenewal, endsAt) => {
      const recorded = RECORDED[name];
      revenueCat.fail({
        body: {
          items: [recorded],
          next_page: null,
          object: "list",
          url: "https://api.revenuecat.com/v2/projects/proj-test/customers/demo-owner/subscriptions",
        },
      });
      expect(await listSubscriptions(env(), USER)).toEqual([
        {
          id: "sub-test",
          store: "rc_billing",
          givesAccess: access,
          plus: access,
          status: recorded.status,
          autoRenewal,
          endsAt,
        },
      ]);
    },
  );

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

  it("next_page の欄が無くても読める", async () => {
    revenueCat.fail({
      body: {
        items: [
          rcSubscription({
            entitlements: { items: rcEntitlements("plus").items },
          }),
        ],
      },
    });
    expect(await listSubscriptions(env(), USER)).toMatchObject([
      { plus: true },
    ]);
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

describe("期限を過ぎた契約の見直し", () => {
  const HOUR = 3_600_000;
  // Not a fixed date: syncBilling stamps the real time, and a row from the
  // future would not be overwritten.
  const NOW = Date.now();
  // A purchase the cron is due to check, unless a test says otherwise.
  async function seed(
    userId: string,
    over: {
      source?: "manual" | "revenuecat";
      active?: 0 | 1;
      expiresAt?: number | null;
      updatedAt?: number;
    } = {},
  ) {
    const {
      source = "revenuecat",
      active = 1,
      expiresAt = NOW - HOUR,
      updatedAt = NOW - 2 * HOUR,
    } = over;
    await db
      .prepare(
        "INSERT INTO subscriptions(user_id,source,active,expires_at,updated_at) VALUES(?,?,?,?,?)",
      )
      .bind(
        userId,
        source,
        active,
        expiresAt === null ? null : iso(expiresAt),
        iso(updatedAt),
      )
      .run();
  }
  async function resync(over: Partial<Env> = {}) {
    const pending: Promise<unknown>[] = [];
    try {
      return await resyncBilling(
        env(over),
        (p) => pending.push(p),
        new Date(NOW),
      );
    } finally {
      await Promise.all(pending);
    }
  }
  const asked = () =>
    revenueCat.calls.map((call) =>
      decodeURIComponent(new URL(call.url).pathname.split("/")[5] ?? ""),
    );

  it("更新した人は新しい期限になり、終わった人は active=0 になる", async () => {
    const endsAt = Date.now() + 30 * DAY;
    await seed("demo-owner");
    await seed("demo-member");
    revenueCat.set("demo-owner", [
      rcSubscription({ current_period_ends_at: endsAt }),
    ]);
    revenueCat.set("demo-member", []);
    expect(await resync()).toBe(2);
    expect(await row("demo-owner")).toMatchObject({
      active: 1,
      expires_at: iso(endsAt),
    });
    expect(await row("demo-member")).toMatchObject({
      active: 0,
      expires_at: iso(NOW - HOUR),
    });
    expect(published.sort()).toEqual(["user:demo-member", "user:demo-owner"]);
  });

  it.each([
    ["1 時間以内に確かめた", { updatedAt: NOW - HOUR + 1 }],
    ["期限が 16 日以上前の", { expiresAt: NOW - 16 * DAY }],
    ["期限前の", { expiresAt: NOW + 1 }],
    ["期限の無い", { expiresAt: null }],
    [
      "期限前で、1 日以内に確かめた",
      { expiresAt: NOW + 1, updatedAt: NOW - DAY + 1 },
    ],
    [
      "期限が無く、1 日以内に確かめた",
      { expiresAt: null, updatedAt: NOW - DAY + 1 },
    ],
    [
      "終わって 1 日以内に確かめた",
      { active: 0 as const, updatedAt: NOW - DAY + 1 },
    ],
    [
      "終わって 60 日たった",
      {
        active: 0 as const,
        expiresAt: NOW - 60 * DAY,
        updatedAt: NOW - 9 * DAY,
      },
    ],
    [
      "有効のまま期限から 60 日たった",
      { expiresAt: NOW - 60 * DAY, updatedAt: NOW - 60 * DAY },
    ],
    [
      "契約したことの無い",
      { active: 0 as const, expiresAt: null, updatedAt: NOW - 9 * DAY },
    ],
    ["手で付けた", { source: "manual" as const, updatedAt: NOW - 2 * DAY }],
  ])("%s行は呼ばない", async (_name, over) => {
    await seed(USER, over);
    expect(await resync()).toBe(0);
    expect(revenueCat.calls).toHaveLength(0);
  });

  it.each([
    ["ちょうど 1 時間前に確かめた", { updatedAt: NOW - HOUR }],
    ["期限がちょうど今の", { expiresAt: NOW }],
    ["期限が 16 日より少し後の", { expiresAt: NOW - 16 * DAY + 1 }],
    [
      "期限前で、ちょうど 1 日前に確かめた",
      { expiresAt: NOW + 1, updatedAt: NOW - DAY },
    ],
    [
      "期限が無く、ちょうど 1 日前に確かめた",
      { expiresAt: null, updatedAt: NOW - DAY },
    ],
    [
      "終わって 60 日たっていない",
      {
        active: 0 as const,
        expiresAt: NOW - 60 * DAY + 1,
        updatedAt: NOW - DAY,
      },
    ],
    [
      "期限より前に終わった",
      { active: 0 as const, expiresAt: NOW + 300 * DAY, updatedAt: NOW - DAY },
    ],
    [
      "有効のまま期限から 16 日を過ぎた",
      { expiresAt: NOW - 16 * DAY, updatedAt: NOW - DAY },
    ],
  ])("%s行は呼ぶ", async (_name, over) => {
    await seed(USER, over);
    revenueCat.set(USER, []);
    expect(await resync()).toBe(1);
    expect(asked()).toEqual([USER]);
  });

  it("退会した人は呼ばない", async () => {
    const [gone] = await addUsers(db, "project-web", 1);
    await db
      .prepare("UPDATE user SET deleted_at=? WHERE id=?")
      .bind(Date.now(), gone)
      .run();
    await seed(gone);
    expect(await resync()).toBe(0);
    expect(revenueCat.calls).toHaveLength(0);
  });

  it("RevenueCat が知らない終わった契約は、確かめた時刻だけを進め、次は呼ばない", async () => {
    await seed(USER, { active: 0, updatedAt: NOW - DAY });
    const before = await row();
    revenueCat.set(USER, null);
    expect(await resync()).toBe(1);
    const after = await row();
    expect(after).toEqual({ ...before, updated_at: expect.any(String) });
    expect(String(after?.updated_at) >= iso(NOW)).toBe(true);
    expect(await resync()).toBe(0);
    expect(published).toEqual([]);
  });

  it("返金の知らせが届かなくても、期限の前にプラスを終える", async () => {
    await seed(USER, { expiresAt: NOW + 300 * DAY, updatedAt: NOW - DAY });
    revenueCat.set(USER, [
      rcSubscription({ gives_access: false, status: "expired" }),
    ]);
    expect(await resync()).toBe(1);
    expect(await row()).toMatchObject({ active: 0 });
  });

  it("終わったあとに契約し直した知らせが届かなくても、プラスに戻す", async () => {
    await seed(USER, {
      active: 0,
      expiresAt: NOW - 20 * DAY,
      updatedAt: NOW - DAY,
    });
    revenueCat.set(USER, [rcSubscription()]);
    expect(await resync()).toBe(1);
    expect(await row()).toMatchObject({ active: 1 });
  });

  // overdue: past the end and still Plus only by the slack.
  it.each([
    ["どちらも多いときは 8 人と 2 人", 12, 12, 8],
    ["期限を過ぎた人が少ないときは、全員と残りの枠", 3, 12, 3],
    ["ほかの人が少ないときは、残りの枠を期限を過ぎた人に", 12, 1, 9],
  ])(
    "期限を過ぎた人を優先し、ほかの人の枠も残す（%s）",
    async (_name, overdue, others, expected) => {
      const ids = await addUsers(db, "project-web", overdue + others);
      for (const [i, id] of ids.entries()) {
        await seed(
          id,
          i < overdue ? {} : { expiresAt: NOW + DAY, updatedAt: NOW - 9 * DAY },
        );
        revenueCat.set(id, []);
      }
      expect(await resync()).toBe(10);
      const first = new Set(ids.slice(0, overdue));
      expect(asked().filter((id) => first.has(id))).toHaveLength(expected);
    },
  );

  it("1 回に見直すのは 10 人まで", async () => {
    const ids = await addUsers(db, "project-web", 11);
    for (const id of ids) {
      await seed(id);
      revenueCat.set(id, []);
    }
    expect(await resync()).toBe(10);
    expect(new Set(asked()).size).toBe(10);
    const left = await Promise.all(ids.map((id) => row(id)));
    expect(left.filter((r) => r?.active === 1)).toHaveLength(1);
  });

  it("失敗し続ける 10 人がいても、ほかの人の番が来る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = (await addUsers(db, "project-web", 11)).sort();
    const healthy = failing.pop() as string;
    // Last in every fixed order, by age or as stored: only chance gets here.
    for (const id of failing) await seed(id, { updatedAt: NOW - 3 * HOUR });
    await seed(healthy);
    revenueCat.set(healthy, []);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      new Request(input, init).url.includes(`/customers/${healthy}/`)
        ? real(input, init)
        : Promise.resolve(new Response(null, { status: 500 })),
    );
    // Missed by chance all 200 times: (1/11)^200.
    for (let run = 0; run < 200; run++) {
      await resync().catch(() => {});
      if ((await row(healthy))?.active === 0) break;
    }
    expect(await row(healthy)).toMatchObject({ active: 0 });
  });

  it("1 人が失敗しても次の人は直し、原因だけを記録して投げる", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      new Request(input, init).url.includes("/customers/demo-owner/")
        ? Promise.resolve(new Response(null, { status: 500 }))
        : real(input, init),
    );
    await seed("demo-owner", { updatedAt: NOW - 3 * HOUR });
    await seed("demo-member");
    revenueCat.set("demo-member", []);
    const before = await row("demo-owner");
    await expect(resync()).rejects.toThrow("BillingResyncFailed");
    // Unchanged, so it is tried again on the next run.
    expect(await row("demo-owner")).toEqual(before);
    expect(await row("demo-member")).toMatchObject({ active: 0 });
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "billing_resync_failed",
          failed: 1,
          reasons: ["unexpected"],
        }),
      ],
    ]);
  });

  it("同じ原因は 1 回だけ記録する", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await seed("demo-owner");
    await seed("demo-member");
    revenueCat.fail(429);
    await expect(resync()).rejects.toThrow("BillingResyncFailed");
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "billing_resync_failed",
          failed: 2,
          reasons: ["rate_limited"],
        }),
      ],
    ]);
  });

  it("設定が足りなければ何もしない", async () => {
    await seed(USER);
    expect(await resync({ REVENUECAT_SECRET_KEY: undefined })).toBe(0);
    expect(revenueCat.calls).toHaveLength(0);
  });
});

const WEB_KEY = "rcb_test_only_web_key";
const rpcVars = {
  REVENUECAT_PROJECT_ID: "proj-test",
  REVENUECAT_SECRET_KEY: KEY,
  REVENUECAT_WEB_KEY: WEB_KEY,
};

describe("購入のページの API", () => {
  let api: Awaited<ReturnType<typeof startPlanWorker>>;
  let remote: D1Database;
  beforeAll(async () => {
    api = await startPlanWorker({
      vars: rpcVars,
      // The fake of the test that is running.
      outbound: (request) => revenueCat.handle(request),
    });
    remote = api.db;
  });
  afterAll(async () => {
    await api?.dispose();
  });
  beforeEach(async () => {
    await remote.batch([
      remote.prepare("DELETE FROM subscriptions"),
      remote.prepare("DELETE FROM request_limits"),
    ]);
  });
  const messageOf = (code: string, message?: string) =>
    expect.objectContaining({ code, ...(message && { message }) });
  const RETRY =
    "購入の状態を確認できませんでした。時間をおいて再試行してください。";

  it("checkout は本人の ID とメール、公開の鍵、今のプランを返す", async () => {
    const owner = await remote
      .prepare("SELECT email FROM user WHERE id=?")
      .bind(USER)
      .first<{ email: string }>();
    const expected = {
      userId: USER,
      email: owner?.email,
      key: WEB_KEY,
      plan: "free",
    };
    expect(await api.client().plan.checkout()).toEqual(expected);
    await setPlus(remote, USER);
    expect(await api.client().plan.checkout()).toEqual({
      ...expected,
      plan: "plus",
    });
  });

  it.each([
    ["切り替えが切れている", { enabled: false, vars: rpcVars }],
    ["公開の鍵が無い", { vars: { ...rpcVars, REVENUECAT_WEB_KEY: "" } }],
    ["秘密の鍵が無い", { vars: { ...rpcVars, REVENUECAT_SECRET_KEY: "" } }],
    [
      "プロジェクトの ID が無い",
      { vars: { ...rpcVars, REVENUECAT_PROJECT_ID: "" } },
    ],
  ])("%sと checkout は null で、canBuy は false", async (_name, options) => {
    const other = await startPlanWorker(options);
    try {
      expect(await other.client().plan.checkout()).toBeNull();
      const status = await other.client().plan.status();
      expect(status?.canBuy ?? false).toBe(false);
    } finally {
      await other.dispose();
    }
  });

  it("鍵が無いときの refresh と manage は、問い合わせも数えもしない", async () => {
    const other = await startPlanWorker({
      outbound: (request) => revenueCat.handle(request),
    });
    try {
      await setPlus(other.db, USER);
      expect(await other.client().plan.refresh()).toEqual({
        plan: "plus",
        unpaid: false,
      });
      await expect(other.client().plan.manage()).rejects.toEqual(
        messageOf(
          "NOT_FOUND",
          "Web で購入した契約が見つかりません。すでに終了している可能性があります。",
        ),
      );
      expect(revenueCat.calls).toHaveLength(0);
      expect(
        await other.db
          .prepare("SELECT key FROM request_limits WHERE key LIKE 'billing:%'")
          .first(),
      ).toBeNull();
    } finally {
      await other.dispose();
    }
  });

  it("refresh で、買った直後の状態がすぐプラスになる", async () => {
    revenueCat.set(USER, null);
    const refresh = () => api.client().plan.refresh();
    expect(await refresh()).toEqual({ plan: "free", unpaid: false });
    revenueCat.set(USER, [rcSubscription()]);
    expect(await refresh()).toEqual({ plan: "plus", unpaid: false });
    expect(await api.client().plan.status()).toMatchObject({
      plan: "plus",
      store: "web",
      canBuy: false,
    });
  });

  // A renewal that failed: no access while the payment is tried again, and so
  // no entitlement.
  const retrying = (over: Record<string, unknown> = {}) =>
    rcSubscription({
      status: "in_billing_retry",
      gives_access: false,
      entitlements: rcEntitlements(),
      ...over,
    });

  it("支払いをやり直している Web の契約があれば、refresh はフリーで unpaid にする", async () => {
    revenueCat.set(USER, [retrying()]);
    expect(await api.client().plan.refresh()).toEqual({
      plan: "free",
      unpaid: true,
    });
    expect(revenueCat.calls).toHaveLength(1);
  });

  it("ほかでプラスなら unpaid にしない", async () => {
    await setPlus(remote, USER);
    revenueCat.set(USER, [retrying()]);
    expect(await api.client().plan.refresh()).toEqual({
      plan: "plus",
      unpaid: false,
    });
  });

  it.each([
    ["終わった契約", { status: "expired" }],
    ["App Store の契約", { store: "app_store" }],
    ["Google Play の契約", { store: "play_store" }],
    ["Stripe の契約", { store: "stripe" }],
  ])("%sでは unpaid にしない", async (_name, over) => {
    revenueCat.set(USER, [retrying(over)]);
    expect(await api.client().plan.refresh()).toEqual({
      plan: "free",
      unpaid: false,
    });
  });

  it("manage は、支払いをやり直している契約のうち、先に終わるものを返す", async () => {
    revenueCat.set(USER, [
      retrying({ id: "older", current_period_ends_at: Date.now() - 2 * DAY }),
      retrying({ id: "later", current_period_ends_at: Date.now() - DAY }),
      retrying({ id: "apple", store: "app_store" }),
    ]);
    expect(await api.client().plan.manage()).toEqual({
      url: "https://billing.revenuecat.com/older?token=test-only",
    });
  });

  it.each([
    ["やり直し中を、解約した契約より先に", { id: "retry" }],
    ["更新する契約を、解約した契約より先に", { id: "short" }],
  ])("manage は、%s開く", async (_name, { id }) => {
    revenueCat.set(USER, [
      rcSubscription({
        id: "cancelled",
        auto_renewal_status: "will_not_renew",
        current_period_ends_at: Date.now() + 300 * DAY,
      }),
      id === "retry" ? retrying({ id }) : rcSubscription({ id }),
    ]);
    expect(await api.client().plan.manage()).toEqual({
      url: `https://billing.revenuecat.com/${id}?token=test-only`,
    });
  });

  it("manage は、更新する契約を、猶予中に解約した契約より先に開く", async () => {
    revenueCat.set(USER, [
      rcSubscription({
        id: "grace",
        status: "in_grace_period",
        auto_renewal_status: "will_not_renew",
      }),
      rcSubscription({
        id: "renewing",
        current_period_ends_at: Date.now() + 300 * DAY,
      }),
    ]);
    expect(await api.client().plan.manage()).toEqual({
      url: "https://billing.revenuecat.com/renewing?token=test-only",
    });
  });

  it("manage は、どれも解約してあれば、最後に終わる契約を開く", async () => {
    const cancelled = { auto_renewal_status: "will_not_renew" };
    revenueCat.set(USER, [
      rcSubscription({ id: "short", ...cancelled }),
      rcSubscription({
        id: "long",
        current_period_ends_at: Date.now() + 300 * DAY,
        ...cancelled,
      }),
    ]);
    expect(await api.client().plan.manage()).toEqual({
      url: "https://billing.revenuecat.com/long?token=test-only",
    });
  });

  const context = (id: string) =>
    ({
      env: env(),
      user: { id },
      waitUntil: () => {},
    }) as unknown as Context;

  it("残り 1 回に同時に来ても、1 件だけが通る", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      revenueCat.set(USER, [rcSubscription()]);
      for (let i = 0; i < 9; i++) await refreshPlan(context(USER));
      const asked = revenueCat.calls.length;
      const results = await Promise.allSettled(
        [refreshPlan, refreshPlan, refreshPlan, refreshPlan].map((call) =>
          call(context(USER)),
        ),
      );
      const refused = results.filter((r) => r.status === "rejected");
      expect(refused.map(({ reason }) => reason)).toEqual(
        Array(3).fill(messageOf("TOO_MANY_REQUESTS")),
      );
      expect(revenueCat.calls).toHaveLength(asked + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refresh と manage は、合わせて 1 分に 10 回まで", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      revenueCat.set(USER, [rcSubscription()]);
      for (let i = 0; i < 5; i++) {
        await refreshPlan(context(USER));
        await manageSubscription(context(USER));
      }
      const asked = revenueCat.calls.length;
      for (const call of [refreshPlan, manageSubscription])
        await expect(call(context(USER))).rejects.toEqual(
          messageOf("TOO_MANY_REQUESTS"),
        );
      expect(revenueCat.calls).toHaveLength(asked);
      // Counted per user, and again in the next minute.
      revenueCat.set("demo-member", []);
      await refreshPlan(context("demo-member"));
      vi.setSystemTime(Date.now() + 60_000);
      await refreshPlan(context(USER));
      await manageSubscription(context(USER));
    } finally {
      vi.useRealTimers();
    }
  });

  // What everybody together has used of this minute, once anyone has asked.
  const others = "WHERE key NOT LIKE 'billing:%'";
  const sharedCount = async () =>
    (
      await db
        .prepare(`SELECT count FROM request_limits ${others}`)
        .first<{ count: number }>()
    )?.count;
  const useShared = async (count: number) => {
    await refreshPlan(context("first"));
    await db
      .prepare(`UPDATE request_limits SET count=? ${others}`)
      .bind(count)
      .run();
    revenueCat.calls.length = 0;
  };

  it("別々の人が同時に呼んでも、全員で 1 分に 240 回まで", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      await useShared(235);
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) => refreshPlan(context(`user-${i}`))),
      );
      const refused = results.filter((r) => r.status === "rejected");
      expect(refused.map(({ reason }) => reason)).toEqual(
        Array(7).fill(
          messageOf(
            "TOO_MANY_REQUESTS",
            "購入の状態の確認が続いています。1分ほど待って再試行してください。",
          ),
        ),
      );
      expect(revenueCat.calls).toHaveLength(5);
      vi.setSystemTime(Date.now() + 60_000);
      await refreshPlan(context("user-0"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("全員の回数では、manage を 2 回と数える", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      revenueCat.set(USER, [rcSubscription()]);
      await useShared(237);
      await manageSubscription(context(USER));
      expect(await sharedCount()).toBe(239);
      await expect(manageSubscription(context(USER))).rejects.toEqual(
        messageOf("TOO_MANY_REQUESTS"),
      );
      expect(revenueCat.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("自分の上限を超えた人は、全員の回数を使わない", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      for (let i = 0; i < 10; i++) await refreshPlan(context(USER));
      expect(await sharedCount()).toBe(10);
      await expect(refreshPlan(context(USER))).rejects.toEqual(
        messageOf("TOO_MANY_REQUESTS"),
      );
      expect(await sharedCount()).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["refresh", refreshPlan],
    ["manage", manageSubscription],
  ])("%s の失敗は、決まった名前と原因だけを記録する", async (_name, call) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    revenueCat.fail(500);
    await expect(call(context(USER))).rejects.toEqual(
      messageOf("SERVICE_UNAVAILABLE", RETRY),
    );
    expect(error.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "billing_request_failed",
          reason: "unexpected",
        }),
      ],
    ]);
  });

  it("manage は、更新する Web の契約のうち、先に終わるものの URL を返し、保存しない", async () => {
    revenueCat.set(USER, [
      rcSubscription({ id: "short" }),
      rcSubscription({
        id: "long",
        current_period_ends_at: Date.now() + 300 * DAY,
      }),
      rcSubscription({
        id: "apple",
        store: "app_store",
        current_period_ends_at: null,
      }),
      rcSubscription({ id: "ended", gives_access: false }),
    ]);
    await setPlus(remote, USER, { source: "revenuecat" });
    const saved = () =>
      remote.prepare("SELECT * FROM subscriptions").all<object>();
    const { results: before } = await saved();
    expect(await api.client().plan.manage()).toEqual({
      url: "https://billing.revenuecat.com/short?token=test-only",
    });
    expect((await saved()).results).toEqual(before);
  });

  it.each([
    ["App Store の契約だけ", [rcSubscription({ store: "app_store" })]],
    ["終わった Web の契約だけ", [rcSubscription({ gives_access: false })]],
    [
      "支払いをやり直している App Store の契約だけ",
      [
        rcSubscription({
          store: "app_store",
          status: "in_billing_retry",
          gives_access: false,
        }),
      ],
    ],
    ["知らない人", null],
  ])("%sなら manage は 404", async (_name, subscriptions) => {
    revenueCat.set(USER, subscriptions);
    await expect(api.client().plan.manage()).rejects.toEqual(
      messageOf(
        "NOT_FOUND",
        "Web で購入した契約が見つかりません。すでに終了している可能性があります。",
      ),
    );
  });

  it.each(["refresh", "manage"] as const)(
    "%s は、RevenueCat の失敗をやり直せるエラーにする",
    async (name) => {
      revenueCat.fail(500);
      await expect(api.client().plan[name]()).rejects.toEqual(
        messageOf("SERVICE_UNAVAILABLE", RETRY),
      );
    },
  );

  it("管理の URL を含む応答を、保存させない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    const response = await api.mf.dispatchFetch(
      "http://localhost/api/rpc/plan/manage",
      {
        method: "POST",
        headers: {
          Cookie: `taskroom_dev=${USER}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    );
    expect(await response.text()).toContain("https://billing.revenuecat.com/");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("status は、買ったプラスの知らせることを返す", async () => {
    const notice = async () => (await api.client().plan.status())?.notice;
    await setPlus(remote, USER, { source: "revenuecat" });
    expect(await notice()).toBeNull();
    for (const value of ["payment", "contracts"]) {
      await remote
        .prepare("UPDATE subscriptions SET notice=? WHERE user_id=?")
        .bind(value, USER)
        .run();
      expect(await notice()).toBe(value);
    }
    // Beside one added by hand that lasts longer, too.
    await setPlus(remote, USER);
    expect(await notice()).toBe("contracts");
    // Two being retried go on charging after Plus has ended.
    await remote
      .prepare("DELETE FROM subscriptions WHERE source='manual'")
      .run();
    const endedDaysAgo = (days: number) =>
      remote
        .prepare(
          "UPDATE subscriptions SET active=0,store='stripe',expires_at=? WHERE user_id=?",
        )
        .bind(new Date(Date.now() - days * DAY).toISOString(), USER)
        .run();
    await endedDaysAgo(59);
    expect(await notice()).toBe("contracts");
    // Nothing is retried any more, and nothing may have read RevenueCat since.
    await endedDaysAgo(61);
    expect(await notice()).toBeNull();
  });

  it("status の store と canBuy", async () => {
    const status = async () => {
      const { plan, store, canBuy } = (await api.client().plan.status()) ?? {};
      return { plan, store, canBuy };
    };
    expect(await status()).toEqual({
      plan: "free",
      store: null,
      canBuy: true,
    });
    await setPlus(remote, USER);
    const manual = { plan: "plus", store: null, canBuy: false };
    expect(await status()).toEqual(manual);
    await setPlus(remote, USER, { source: "revenuecat" });
    for (const [saved, store] of [
      ["stripe", "web"],
      ["app_store", "app_store"],
      ["play_store", "play_store"],
      [null, null],
    ]) {
      await remote
        .prepare(
          "UPDATE subscriptions SET store=? WHERE user_id=? AND source='revenuecat'",
        )
        .bind(saved, USER)
        .run();
      // The manual row lasts as long; the way to cancel is still offered.
      expect(await status()).toEqual({ ...manual, store });
    }
    await remote
      .prepare(
        "UPDATE subscriptions SET active=0,store='stripe' WHERE source='revenuecat'",
      )
      .run();
    expect(await status()).toEqual(manual);
  });

  it("支払いをやり直している間は、フリーでも、手のプラスがあっても manageOnWeb にする", async () => {
    const manageOnWeb = async () =>
      (await api.client().plan.status())?.manageOnWeb;
    const refresh = () => api.client().plan.refresh();
    expect(await manageOnWeb()).toBe(false);
    const ended = { current_period_ends_at: Date.now() - 15 * DAY };
    // Within the grace, then after it.
    revenueCat.set(USER, [rcSubscription(ended)]);
    await refresh();
    expect(await manageOnWeb()).toBe(true);
    revenueCat.set(USER, [retrying(ended)]);
    expect(await refresh()).toEqual({ plan: "free", unpaid: true });
    expect(await api.client().plan.status()).toMatchObject({
      plan: "free",
      store: null,
      manageOnWeb: true,
    });
    await setPlus(remote, USER);
    expect(await manageOnWeb()).toBe(true);
  });

  it.each([
    ["使える", {}],
    [
      "支払いをやり直している",
      {
        status: "in_billing_retry",
        gives_access: false,
        entitlements: rcEntitlements(),
      },
    ],
  ])(
    "より長い App Store の契約があっても、%s Web の契約の解約の入り口を残す",
    async (_name, over) => {
      const end = Date.now() + 300 * DAY;
      revenueCat.set(USER, [
        rcSubscription(over),
        rcSubscription({
          id: "apple",
          store: "app_store",
          current_period_ends_at: end,
        }),
      ]);
      await api.client().plan.refresh();
      expect(await api.client().plan.status()).toMatchObject({
        plan: "plus",
        expiresAt: iso(end),
        store: "web",
        manageOnWeb: true,
      });
    },
  );

  it("行が無い人でも、支払いのやり直し中なら解約の入り口を出し、見直しの対象に残す", async () => {
    const end = Date.now() - 15 * DAY;
    revenueCat.set(USER, [
      rcSubscription({ status: "expired", gives_access: false }),
      retrying({ current_period_ends_at: end }),
    ]);
    expect(await api.client().plan.refresh()).toEqual({
      plan: "free",
      unpaid: true,
    });
    expect(await api.client().plan.status()).toMatchObject({
      plan: "free",
      manageOnWeb: true,
    });
    // An end is what keeps an ended row in the recheck.
    expect(
      await remote
        .prepare("SELECT active,store,expires_at FROM subscriptions")
        .first(),
    ).toEqual({ active: 0, store: "stripe", expires_at: iso(end) });
  });

  it.each([
    ["App Store の契約", "app_store", 1, 1, false],
    ["終わったばかりの Web の契約", "stripe", 0, -59, true],
    ["とうに終わった Web の契約", "stripe", 0, -61, false],
    ["一度も買っていない人", null, 0, null, false],
  ] as const)(
    "%sの manageOnWeb",
    async (_name, store, active, days, expected) => {
      await setPlus(remote, USER, {
        source: "revenuecat",
        active,
        expiresAt: days === null ? null : iso(Date.now() + days * DAY),
      });
      await remote
        .prepare("UPDATE subscriptions SET store=?")
        .bind(store)
        .run();
      expect((await api.client().plan.status())?.manageOnWeb).toBe(expected);
    },
  );
});

describe("管理の URL の確認", () => {
  it.each([
    ["URL が無い", null],
    ["https でない", "http://billing.example.test/manage"],
    ["URL でない", "manage"],
  ])("%s応答は unexpected にする", async (_name, management_url) => {
    revenueCat.fail({ body: { management_url } });
    expect(await reasonOf(managementUrl(env(), "sub-1"))).toBe("unexpected");
  });

  it("知らない契約は unexpected にする", async () => {
    expect(await reasonOf(managementUrl(env(), "a/b"))).toBe("unexpected");
    expect(revenueCat.calls[0].url).toBe(
      "https://api.revenuecat.com/v2/projects/proj-test/subscriptions/a%2Fb/authenticated_management_url",
    );
  });
});

describe("公開の前の確認", () => {
  const selling = {
    PLAN_LIMITS_ENABLED: "true",
    REVENUECAT_PROJECT_ID: "proj-test",
    REVENUECAT_WEB_KEY: WEB_KEY,
    REVENUECAT_ENVIRONMENT: "production",
  };
  it.each([
    [
      "切り替えを切ってあり、本番の鍵がある",
      { ...selling, PLAN_LIMITS_ENABLED: "false" },
    ],
    ["切り替えを切ってあり、値が無い", { PLAN_LIMITS_ENABLED: "false" }],
    ["切り替えを入れ、値が揃っている", selling],
    [
      "切り替えを入れ、販売だけを止めている",
      { ...selling, REVENUECAT_WEB_KEY: "" },
    ],
  ])("%sなら公開できる", (_name, vars) => {
    expect(billingConfigFailures(vars)).toEqual([]);
  });

  it.each([
    ["sandbox の鍵", { REVENUECAT_WEB_KEY: "rcb_sb_test_only" }],
    ["sandbox の環境", { REVENUECAT_ENVIRONMENT: "sandbox" }],
  ])("%sは公開を止める", (_name, vars) => {
    expect(
      billingConfigFailures({ PLAN_LIMITS_ENABLED: "false", ...vars }),
    ).toHaveLength(1);
  });

  it.each([
    ["REVENUECAT_PROJECT_ID", undefined],
    ["REVENUECAT_PROJECT_ID", ""],
    ["REVENUECAT_PROJECT_ID", " "],
    ["REVENUECAT_PROJECT_ID", "proj-test "],
    ["REVENUECAT_PROJECT_ID", "<プロジェクトのID>"],
    ["REVENUECAT_WEB_KEY", undefined],
    ["REVENUECAT_WEB_KEY", " "],
    ["REVENUECAT_WEB_KEY", "<Webの公開の鍵>"],
    ["REVENUECAT_WEB_KEY", `${WEB_KEY}\n`],
    ["REVENUECAT_ENVIRONMENT", undefined],
    ["REVENUECAT_ENVIRONMENT", ""],
    ["REVENUECAT_ENVIRONMENT", "Production"],
  ])(
    "切り替えを入れるとき、%s が %j なら公開を止め、その名前だけを伝える",
    (name, value) => {
      const failures = billingConfigFailures({ ...selling, [name]: value });
      expect(failures).toHaveLength(1);
      expect(failures[0].match(/REVENUECAT_\w+/g)).toEqual([name]);
    },
  );

  it.each([undefined, "", "True", "true "])(
    "切り替えの値が %j なら公開を止める",
    (value) => {
      const failures = billingConfigFailures({
        ...selling,
        PLAN_LIMITS_ENABLED: value,
      });
      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain("PLAN_LIMITS_ENABLED");
    },
  );

  // The file itself: a name its schema does not list never reaches the check.
  describe("preflight", () => {
    let folder: string;
    const preflight = async (vars: Record<string, string>) => {
      const config = JSON.parse(
        await readFile("apps/server/wrangler.jsonc", "utf8"),
      );
      const others = Object.entries(config.vars).filter(
        ([name]) => !/^(REVENUECAT|PLAN)_/.test(name),
      );
      await writeFile(
        join(folder, "apps/server/wrangler.jsonc"),
        JSON.stringify({
          ...config,
          vars: { ...Object.fromEntries(others), ...vars },
        }),
      );
      return spawnSync("bun", [join(folder, "scripts/preflight.ts")], {
        encoding: "utf8",
      });
    };
    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "preflight-"));
      await mkdir(join(folder, "apps/server"), { recursive: true });
      await cp("scripts", join(folder, "scripts"), { recursive: true });
      await symlink(resolve("node_modules"), join(folder, "node_modules"));
    });
    afterAll(() => rm(folder, { recursive: true, force: true }));

    it("足りない値の名前をすべて出して止まる", async () => {
      const { status, stderr } = await preflight({
        PLAN_LIMITS_ENABLED: "true",
      });
      expect(status).toBe(1);
      for (const name of [
        "REVENUECAT_PROJECT_ID",
        "REVENUECAT_WEB_KEY",
        "REVENUECAT_ENVIRONMENT",
      ])
        expect(stderr).toContain(name);
    });

    it("値が揃っていれば通る", async () => {
      expect(await preflight(selling)).toMatchObject({ status: 0, stderr: "" });
    });
  });
});
