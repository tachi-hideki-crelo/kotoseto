import { readdir, readFile } from "node:fs/promises";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let mf: Miniflare, db: D1Database;
const origin = "https://taskroom.example.test";
const password = "test-only-password-42";
const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// What the mocked siteverify answers for each token the tests send.
const answers: Record<string, unknown> = {
  good: { success: true, hostname: "taskroom.example.test", action: "signup" },
  rejected: { success: false, "error-codes": ["invalid-input-response"] },
  "other-host": { success: true, hostname: "evil.example", action: "signup" },
  "other-action": {
    success: true,
    hostname: "taskroom.example.test",
    action: "login",
  },
};
const verified: { secret: string; response: string; remoteip?: string }[] = [];
let siteverifyDown = false,
  requestNumber = 0;
const unique = () => `${crypto.randomUUID()}@example.test`;
function signUp(token?: string, ip?: string) {
  return mf.dispatchFetch(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip ?? `198.51.100.${(++requestNumber % 250) + 1}`,
      ...(token ? { "x-turnstile-token": token } : {}),
    },
    body: JSON.stringify({ name: "確認テスト", email: unique(), password }),
  });
}

beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "production",
      APP_ORIGIN: origin,
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      OWNER_EMAIL: "owner@example.test",
      RESEND_API_KEY: "test-only-mail-key",
      AUTH_MAIL_FROM: "auth@example.test",
      AUTH_EMAIL_ENABLED: "true",
      TURNSTILE_SITE_KEY: "test-only-site-key",
      TURNSTILE_SECRET_KEY: "test-only-turnstile-secret",
    },
    outboundService: async (request: {
      url: string;
      json(): Promise<unknown>;
    }) => {
      if (request.url === siteverify) {
        if (siteverifyDown)
          return new RuntimeResponse("unavailable", { status: 503 });
        const body = (await request.json()) as (typeof verified)[number];
        verified.push(body);
        return new RuntimeResponse(
          JSON.stringify(answers[body.response] ?? { success: false }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected external request");
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const name of (await readdir("packages/db/migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${name}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("Turnstile on email sign-up", () => {
  it("publishes the site key to the clients", async () => {
    const config = (await (
      await mf.dispatchFetch(`${origin}/api/config`)
    ).json()) as { turnstileSiteKey: string | null };
    expect(config.turnstileSiteKey).toBe("test-only-site-key");
  });
  it("creates the account when siteverify accepts the token for this origin", async () => {
    verified.length = 0;
    const response = await signUp("good", "203.0.113.31");
    expect(response.status, await response.clone().text()).toBe(200);
    expect(verified).toEqual([
      {
        secret: "test-only-turnstile-secret",
        response: "good",
        remoteip: "203.0.113.31",
      },
    ]);
  });
  it.each([
    [
      undefined,
      400,
      "ロボットではないことの確認を済ませてから登録してください。",
    ],
    [
      "rejected",
      403,
      "ロボットではないことの確認が切れたか、通りませんでした。",
    ],
    [
      "other-host",
      403,
      "ロボットではないことの確認が切れたか、通りませんでした。",
    ],
    [
      "other-action",
      403,
      "ロボットではないことの確認が切れたか、通りませんでした。",
    ],
  ])(
    "rejects token %s without creating an account",
    async (token, status, message) => {
      const before = await db
        .prepare("SELECT COUNT(*) AS n FROM user")
        .first<{ n: number }>();
      const response = await signUp(token);
      expect(response.status).toBe(status);
      expect(await response.text()).toContain(message);
      expect(
        await db
          .prepare("SELECT COUNT(*) AS n FROM user")
          .first<{ n: number }>(),
      ).toEqual(before);
    },
  );
  it("fails closed when siteverify is unreachable", async () => {
    siteverifyDown = true;
    try {
      const response = await signUp("good");
      expect(response.status).toBe(503);
      expect(await response.text()).toContain(
        "ロボットではないことの確認ができませんでした。",
      );
    } finally {
      siteverifyDown = false;
    }
  });
  it("checks the per-IP rate limit before calling siteverify", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 5; i++) await signUp("rejected", ip);
    verified.length = 0;
    expect((await signUp("good", ip)).status).toBe(429);
    expect(verified).toEqual([]);
  });
});

describe("Turnstile with only one key", () => {
  it.each([{ TURNSTILE_SITE_KEY: "site" }, { TURNSTILE_SECRET_KEY: "secret" }])(
    "refuses sign-ups instead of skipping the check (%o)",
    async (keys) => {
      const { turnstileEnabled, verifyTurnstile } = await import(
        "../packages/auth/src/turnstile"
      );
      expect(turnstileEnabled(keys)).toBe(true);
      await expect(
        verifyTurnstile({ ...keys, APP_ORIGIN: origin }, "good", null),
      ).rejects.toThrow("ただいま新規登録を受け付けられません。");
    },
  );
  it("stays off when neither key is set", async () => {
    const { turnstileEnabled } = await import("../packages/auth/src/turnstile");
    expect(turnstileEnabled({})).toBe(false);
  });
});
