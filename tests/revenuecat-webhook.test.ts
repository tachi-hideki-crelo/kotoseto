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
  revenueCatWebhook,
  webhookUserIds,
} from "../apps/server/src/revenuecat-webhook";
import { addUsers, startPlanWorker } from "./helpers/plan-worker";
import { fakeRevenueCat, rcSubscription } from "./helpers/revenuecat";

const DAY = 86_400_000;
const USER = "demo-owner";
const OTHER = "demo-member";
const SECRET = "Bearer test-only-webhook-secret";
const PATH = "http://localhost/api/webhooks/revenuecat";
const vars = {
  APP_ENV: "production",
  REVENUECAT_PROJECT_ID: "proj-test",
  REVENUECAT_SECRET_KEY: "test-only-revenuecat-key",
  REVENUECAT_WEBHOOK_SECRET: SECRET,
};

const revenueCat = fakeRevenueCat();
let worker: Awaited<ReturnType<typeof startPlanWorker>>;
let db: D1Database;
beforeAll(async () => {
  worker = await startPlanWorker({ vars, outbound: revenueCat.handle });
  db = worker.db;
});
afterAll(async () => {
  await worker?.dispose();
  revenueCat.restore();
});
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM subscriptions"),
    db.prepare("DELETE FROM request_limits"),
  ]);
  revenueCat.calls.length = 0;
  revenueCat.fail(null);
  revenueCat.set(USER, null);
  revenueCat.set(OTHER, null);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const payload = (event: Record<string, unknown> = {}) => ({
  api_version: "1.0",
  event: {
    type: "RENEWAL",
    id: crypto.randomUUID(),
    app_user_id: USER,
    original_app_user_id: USER,
    aliases: [USER],
    environment: "PRODUCTION",
    ...event,
  },
});
const send = (
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
) =>
  worker.mf.dispatchFetch(PATH, {
    method,
    headers: {
      Authorization: SECRET,
      "Content-Type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const rows = async () =>
  (await db.prepare("SELECT * FROM subscriptions ORDER BY user_id").all())
    .results;
const expired = () => [
  rcSubscription({
    gives_access: false,
    status: "expired",
    ends_at: Date.now() - DAY,
  }),
];

describe("RevenueCat の Webhook の認証", () => {
  it.each([
    ["違う", "Bearer wrong"],
    ["空", ""],
    ["前半だけ同じ", SECRET.slice(0, -1)],
  ])("値が%sと 401 で、RevenueCat に問い合わせない", async (_, value) => {
    revenueCat.set(USER, [rcSubscription()]);
    const response = await send(payload(), { Authorization: value });
    expect(response.status).toBe(401);
    expect(revenueCat.calls).toHaveLength(0);
    expect(await rows()).toEqual([]);
  });

  it("値が無いと 401", async () => {
    const response = await worker.mf.dispatchFetch(PATH, {
      method: "POST",
      body: JSON.stringify(payload()),
    });
    expect(response.status).toBe(401);
    expect(revenueCat.calls).toHaveLength(0);
  });

  it("Origin が無い別サイト扱いでも、別の Origin でも届く", async () => {
    for (const headers of [
      { "Sec-Fetch-Site": "cross-site" },
      { Origin: "https://evil.example" },
    ] as Record<string, string>[]) {
      const response = await send(payload({ type: "TEST" }), headers);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    }
  });

  it("ほかのパスと、ほかのメソッドは、送信元を確かめたまま", async () => {
    const cross = { "Sec-Fetch-Site": "cross-site" };
    for (const [url, method] of [
      ["http://localhost/api/webhooks/other", "POST"],
      [`${PATH}/`, "POST"],
      ["http://localhost/api/rpc/plan/get", "POST"],
      [PATH, "PUT"],
      [PATH, "DELETE"],
    ]) {
      const response = await worker.mf.dispatchFetch(url as string, {
        method,
        headers: cross,
      });
      expect([url, method, response.status]).toEqual([url, method, 403]);
    }
    expect((await worker.mf.dispatchFetch(PATH)).status).toBe(404);
  });

  it("同じ IP から 241 回送っても断らない", async () => {
    const headers = { "CF-Connecting-IP": "192.0.2.1" };
    const statuses: number[] = [];
    for (let sent = 0; sent < 241; sent += 40)
      statuses.push(
        ...(await Promise.all(
          Array.from({ length: Math.min(40, 241 - sent) }, async () => {
            const response = await send(payload({ type: "TEST" }), headers);
            await response.arrayBuffer();
            return response.status;
          }),
        )),
      );
    expect(statuses).toEqual(Array(241).fill(200));
    // A new minute would also pass, so look at the counter itself.
    expect(
      (await db.prepare("SELECT * FROM request_limits").all()).results,
    ).toEqual([]);
  });
});

describe("RevenueCat の Webhook の反映", () => {
  it("本文の期限ではなく、RevenueCat の今の状態を書く", async () => {
    const endsAt = Date.now() + 30 * DAY;
    revenueCat.set(USER, [rcSubscription({ current_period_ends_at: endsAt })]);
    const response = await send(
      payload({ expiration_at_ms: Date.now() + 365 * DAY }),
    );
    expect(response.status).toBe(200);
    expect(await rows()).toMatchObject([
      {
        user_id: USER,
        source: "revenuecat",
        active: 1,
        expires_at: new Date(endsAt).toISOString(),
      },
    ]);
  });

  it("終了のあとに古い更新が届いても、戻らない", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await send(payload());
    revenueCat.set(USER, expired());
    expect((await send(payload({ type: "EXPIRATION" }))).status).toBe(200);
    expect(await rows()).toMatchObject([{ active: 0 }]);
    const late = await send(
      payload({ type: "RENEWAL", expiration_at_ms: Date.now() + 30 * DAY }),
    );
    expect(late.status).toBe(200);
    expect(await rows()).toMatchObject([{ active: 0 }]);
  });

  it("移し替えは、渡した人と受けた人の両方を取り直す", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    await send(payload());
    revenueCat.set(USER, []);
    revenueCat.set(OTHER, [rcSubscription()]);
    const response = await send({
      api_version: "1.0",
      event: {
        type: "TRANSFER",
        id: crypto.randomUUID(),
        transferred_from: [USER],
        transferred_to: [OTHER],
        environment: "PRODUCTION",
      },
    });
    expect(response.status).toBe(200);
    expect(await rows()).toMatchObject([
      { user_id: OTHER, active: 1 },
      { user_id: USER, active: 0 },
    ]);
  });

  it("知らない ID が先に何件あっても、受けた人を取り直す", async () => {
    revenueCat.set(OTHER, [rcSubscription()]);
    const response = await send(
      payload({
        type: "TRANSFER",
        app_user_id: undefined,
        original_app_user_id: undefined,
        aliases: undefined,
        transferred_from: Array.from({ length: 30 }, (_, i) => `gone-${i}`),
        transferred_to: [OTHER],
      }),
    );
    expect(response.status).toBe(200);
    expect(revenueCat.calls).toHaveLength(1);
    expect(await rows()).toMatchObject([{ user_id: OTHER, active: 1 }]);
  });

  it("1 つの知らせに 25 人いても、全員を取り直す", async () => {
    const ids = await addUsers(db, "project-web", 25);
    for (const id of ids) revenueCat.set(id, [rcSubscription()]);
    revenueCat.set(USER, []);
    expect((await send(payload({ aliases: ids }))).status).toBe(200);
    const active = (await rows()).filter((row) => row.active === 1);
    expect(active.map((row) => row.user_id).sort()).toEqual([...ids].sort());
  });

  it.each([
    ["環境が違う", { environment: "SANDBOX" }],
    ["テスト送信", { type: "TEST" }],
    [
      "知らない ID",
      {
        app_user_id: "no-such-user",
        original_app_user_id: "$RCAnonymousID:abc",
        aliases: [],
      },
    ],
  ])("%sの知らせは、200 で何もしない", async (_, event) => {
    revenueCat.set(USER, [rcSubscription()]);
    revenueCat.set("no-such-user", [rcSubscription()]);
    expect((await send(payload(event))).status).toBe(200);
    expect(revenueCat.calls).toHaveLength(0);
    expect(await rows()).toEqual([]);
  });

  it("RevenueCat が失敗したら 500", async () => {
    revenueCat.fail(500);
    expect((await send(payload())).status).toBe(500);
    expect(await rows()).toEqual([]);
  });

  it.each([
    ["JSON でない", "not json", 400],
    ["event が無い", { api_version: "1.0" }, 400],
    ["event がオブジェクトでない", { event: "RENEWAL" }, 400],
    ["配列", [], 400],
    ["64KB を超える", payload({ padding: "x".repeat(64 * 1024) }), 413],
  ])("本文が%sと %i", async (_, body, status) => {
    expect((await send(body)).status).toBe(status);
    expect(revenueCat.calls).toHaveLength(0);
  });
});

describe("revenueCatWebhook", () => {
  const untouched = () => {
    throw new Error("D1 must not be read");
  };
  const env = (over: Partial<Env> = {}) =>
    ({
      DB: { prepare: untouched },
      ...vars,
      ...over,
    }) as unknown as Env;
  const request = (
    body: BodyInit,
    headers: Record<string, string> = { Authorization: SECRET },
  ) =>
    new Request(PATH, {
      method: "POST",
      headers,
      body,
      duplex: "half",
    } as RequestInit);
  const call = (input: Request, over: Partial<Env> = {}) =>
    revenueCatWebhook(input, env(over), () => {});
  /** With the Worker's D1, for a call that gets as far as writing. */
  const stored = () => ({
    DB: db,
    SYNC: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response() }),
    } as unknown as DurableObjectNamespace,
  });
  const failureLog = (reason: string) => [
    [JSON.stringify({ event: "revenuecat_webhook_failed", reason })],
  ];

  it.each([
    "REVENUECAT_WEBHOOK_SECRET",
    "REVENUECAT_PROJECT_ID",
    "REVENUECAT_SECRET_KEY",
  ])("%s が無いと 404 で、本文を読まない", async (name) => {
    const input = request(JSON.stringify(payload()));
    const response = await call(input, { [name]: undefined });
    expect(response.status).toBe(404);
    expect(input.bodyUsed).toBe(false);
  });

  it("認証できないと、大きな本文でも読まずに 401", async () => {
    const input = request("x".repeat(64 * 1024 + 1), {});
    expect((await call(input)).status).toBe(401);
    expect(input.bodyUsed).toBe(false);
  });

  it("Content-Length が無くても、64KB を超えたら 413", async () => {
    let pulled = 0;
    const endless = new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(16 * 1024));
      },
    });
    expect((await call(request(endless))).status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  it("環境の名前は、大文字と小文字を区別しない", async () => {
    const response = await call(
      request(JSON.stringify(payload({ environment: "production" }))),
      { REVENUECAT_ENVIRONMENT: "sandbox" },
    );
    expect(response.status).toBe(200);
  });

  it("本番の設定では、環境の書き方が違っても反映する", async () => {
    revenueCat.set(USER, [rcSubscription()]);
    const response = await call(
      request(JSON.stringify(payload({ environment: "Production" }))),
      stored(),
    );
    expect(response.status).toBe(200);
    expect(await rows()).toMatchObject([{ user_id: USER, active: 1 }]);
  });

  it("失敗のログは 1 件で、分類だけを残す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(
      request(JSON.stringify(payload({ aliases: [OTHER] }))),
    );
    expect(response.status).toBe(500);
    expect(error.mock.calls).toEqual(failureLog("unexpected"));
  });

  it("RevenueCat が知らない利用者の知らせは、500 にして記録する", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(request(JSON.stringify(payload())), stored());
    expect(response.status).toBe(500);
    expect(revenueCat.calls).toHaveLength(1);
    expect(error.mock.calls).toEqual(failureLog("unexpected"));
    expect(await rows()).toEqual([]);
  });

  it("RevenueCat が 401 なら、unauthorized を記録して 500", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    revenueCat.fail(401);
    const response = await call(request(JSON.stringify(payload())), stored());
    expect(response.status).toBe(500);
    expect(error.mock.calls).toEqual(failureLog("unauthorized"));
  });

  it("sandbox の設定では、SANDBOX の知らせを反映する", async () => {
    revenueCat.set(USER, [rcSubscription({ environment: "sandbox" })]);
    const response = await call(
      request(JSON.stringify(payload({ environment: "SANDBOX" }))),
      { ...stored(), REVENUECAT_ENVIRONMENT: "sandbox" },
    );
    expect(response.status).toBe(200);
    expect(await rows()).toMatchObject([{ user_id: USER, active: 1 }]);
  });

  it("1 人が失敗しても、残りの人は取り直して 500", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    revenueCat.set(USER, [rcSubscription({ status: 1 })]);
    revenueCat.set(OTHER, [rcSubscription()]);
    const response = await call(
      request(JSON.stringify(payload({ aliases: [USER, OTHER] }))),
      stored(),
    );
    expect(response.status).toBe(500);
    expect(await rows()).toMatchObject([{ user_id: OTHER, active: 1 }]);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("退会した人は取り直さず、解約の表に入れる", async () => {
    await db
      .prepare("UPDATE user SET deleted_at=? WHERE id=?")
      .bind(Date.now(), USER)
      .run();
    revenueCat.set(USER, [rcSubscription()]);
    expect((await send(payload())).status).toBe(200);
    expect(revenueCat.calls).toHaveLength(0);
    const waiting = async () =>
      (await db.prepare("SELECT user_id FROM billing_closures").all()).results;
    expect(await waiting()).toEqual([{ user_id: USER }]);
    // Also when the event names somebody else whose purchase cannot be read.
    await db.prepare("DELETE FROM billing_closures").run();
    revenueCat.fail(500);
    const both = await send(payload({ aliases: [OTHER, USER] }));
    expect(both.status).toBe(500);
    expect(await waiting()).toEqual([{ user_id: USER }]);
    await db.prepare("DELETE FROM billing_closures").run();
    await db
      .prepare("UPDATE user SET deleted_at=NULL WHERE id=?")
      .bind(USER)
      .run();
  });
});

describe("webhookUserIds", () => {
  it("すべての欄から集め、重複と匿名の ID を除く", () => {
    expect(
      webhookUserIds({
        app_user_id: "a",
        original_app_user_id: "$RCAnonymousID:1",
        aliases: ["a", "b"],
        transferred_from: ["c"],
        transferred_to: ["d"],
      }),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("文字でないものと空の文字は無視する", () => {
    expect(
      webhookUserIds({
        app_user_id: 1,
        original_app_user_id: "",
        aliases: "a",
        transferred_to: [null, {}, "b"],
      }),
    ).toEqual(["b"]);
    expect(webhookUserIds(null)).toEqual([]);
  });

  it("多くても切り捨てない", () => {
    const aliases = Array.from({ length: 300 }, (_, i) => `u${i}`);
    expect(webhookUserIds({ aliases })).toEqual(aliases);
  });
});
