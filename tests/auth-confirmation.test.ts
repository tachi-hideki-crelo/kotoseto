import { readdir, readFile } from "node:fs/promises";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { codeDigest } from "../packages/auth/src/email";
import { GOOGLE_CALENDAR_SCOPES } from "../packages/shared/src/google-calendar";

let mf: Miniflare, db: D1Database;
const origin = "https://taskroom.example.test";
const password = "test-only-password-42";
const mail = new Map<string, { text: string; id: string | null }>();
let mailFailure = false,
  mailRedirect = false,
  requestNumber = 0;
const unique = () => `${crypto.randomUUID()}@example.test`;
async function request(
  path: string,
  body?: Record<string, unknown>,
  cookie = "",
  headers: Record<string, string> = {},
) {
  return mf.dispatchFetch(`${origin}/api${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
}
function cookies(response: { headers: { getSetCookie(): string[] } }) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}
async function invite(email: string) {
  await db
    .prepare(
      "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,created_at) VALUES(?,'project-web',?,?,?,?)",
    )
    .bind(
      crypto.randomUUID(),
      email,
      crypto.randomUUID(),
      new Date(Date.now() + 86_400_000).toISOString(),
      new Date().toISOString(),
    )
    .run();
}
async function signup(email = unique(), extra: Record<string, unknown> = {}) {
  await invite(email);
  const response = await request("/auth/sign-up/email", {
    name: "確認テスト",
    email,
    password,
    ...extra,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return {
    email,
    cookie: cookies(response),
    user: ((await response.json()) as { user: { id: string } }).user,
  };
}
async function send(user: { email: string; cookie: string }) {
  const response = await request("/auth/confirmation/send", {}, user.cookie);
  expect(response.status, await response.clone().text()).toBe(200);
  const code = mail.get(user.email)?.text.match(/確認コードは (\d{6})/)?.[1];
  expect(code).toMatch(/^\d{6}$/);
  return code as string;
}
async function sessionId(cookie: string) {
  const response = await request("/auth/get-session", undefined, cookie);
  return ((await response.json()) as { session: { id: string } }).session.id;
}
async function allowResend(email: string, session: string) {
  await db
    .prepare(
      "UPDATE login_confirmation_challenges SET sent_at=sent_at-61000 WHERE session_id=?",
    )
    .bind(session)
    .run();
  // Advance only the fixture's rate window; the real limiter is tested below.
  await db
    .prepare(
      "DELETE FROM request_limits WHERE key LIKE 'mail:recipient:%:minute:%'",
    )
    .run();
  mail.delete(email);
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
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-only-google-secret",
      RESEND_API_KEY: "test-only-mail-key",
      AUTH_MAIL_FROM: "auth@example.test",
      AUTH_EMAIL_ENABLED: "true",
    },
    outboundService: async (request: {
      url: string;
      json(): Promise<unknown>;
      headers: { get(key: string): string | null };
    }) => {
      if (request.url === "https://api.resend.com/emails") {
        if (mailRedirect)
          return new RuntimeResponse(null, {
            status: 307,
            headers: { Location: "https://untrusted.example.test/mail" },
          });
        const data = (await request.json()) as { to: string[]; text: string };
        if (mailFailure)
          return new RuntimeResponse("provider details must stay private", {
            status: 503,
          });
        mail.set(data.to[0], {
          text: data.text,
          id: request.headers.get("Idempotency-Key"),
        });
        return new RuntimeResponse(
          JSON.stringify({ id: crypto.randomUUID() }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (request.url === "https://oauth2.googleapis.com/token") {
        const token = `${[
          JSON.stringify({ alg: "RS256", typ: "JWT" }),
          JSON.stringify({
            sub: "test-google-owner",
            email: "owner@example.test",
            email_verified: true,
            name: "Google owner",
            picture: "https://example.test/avatar.png",
            aud: "test-client-id",
            iss: "https://accounts.google.com",
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
          }),
        ]
          .map((value) => Buffer.from(value).toString("base64url"))
          .join(".")}.test-signature`;
        return new RuntimeResponse(
          JSON.stringify({
            access_token: "test-only-access-token",
            id_token: token,
            token_type: "Bearer",
            expires_in: 3600,
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected external auth request");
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

describe("registration and login email confirmation in Workers", () => {
  it.each(["true", "TRUE", ""])(
    "never bypasses email confirmation when an enabled provider is misconfigured (%s)",
    async (flag) => {
      const { createAuth } = await import("../packages/auth/src/index");
      const { createDb } = await import("../packages/db/src/index");
      const env = {
        DB: db,
        APP_ENV: "production",
        APP_ORIGIN: origin,
        BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
        AUTH_EMAIL_ENABLED: flag,
      };
      const auth = createAuth(env, createDb(env));
      expect(auth.options.emailAndPassword?.enabled).toBe(false);
      const session = await (await auth.$context).internalAdapter.createSession(
        "demo-owner",
      );
      expect(
        await db
          .prepare(
            "SELECT email_confirmed AS confirmed FROM session WHERE id=?",
          )
          .bind(session.id)
          .first(),
      ).toEqual({ confirmed: 0 });
    },
  );
  it("does not expose database details or password/token material when session lookup fails", async () => {
    const user = await signup();
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    const fake = {
      prepare: (query: string) => {
        if (query.includes('from "session"'))
          throw new Error("private-password-hash and private-session-token");
        return db.prepare(query);
      },
    } as unknown as D1Database;
    const env = {
      DB: fake,
      APP_ENV: "production",
      APP_ORIGIN: origin,
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
    };
    const logger = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const auth = createAuth(env, createDb(env));
      const response = await auth.handler(
        new Request(`${origin}/api/auth/get-session`, {
          headers: { Cookie: user.cookie },
        }),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("private-");
      const logs = JSON.stringify(logger.mock.calls);
      expect(logs).toContain("auth_library_event");
      expect(logs).not.toContain("private-");
    } finally {
      logger.mockRestore();
    }
  });
  it("allows registration without an invitation and validates password/name on the server", async () => {
    const open = await request("/auth/sign-up/email", {
      email: unique(),
      name: "Test",
      password,
    });
    expect(open.status).toBe(200);
    const email = unique();
    expect(
      (
        await request("/auth/sign-up/email", {
          email,
          name: "Test",
          password,
          image: "file:///private/data.png",
        })
      ).status,
    ).toBe(400);
    expect(
      (await request("/auth/sign-up/email", { email, name: " ", password }))
        .status,
    ).toBe(400);
    expect(
      (
        await request("/auth/sign-up/email", {
          email,
          name: "Test",
          password: "short",
        })
      ).status,
    ).toBe(400);
    expect(
      await db.prepare("SELECT id FROM user WHERE email=?").bind(email).first(),
    ).toBeNull();
  });
  it("rate-limits /sign-up/email to 5 per 10 minutes per IP", async () => {
    const headers = { "CF-Connecting-IP": "203.0.113.200" };
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++)
      statuses.push(
        (
          await request(
            "/auth/sign-up/email",
            { email: unique(), name: "Limit", password },
            undefined,
            headers,
          )
        ).status,
      );
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
  it("caps email sign-ups per UTC day, charging only requests that create an account", async () => {
    const key = `signup:service:day:${Math.floor(Date.now() / 86_400_000)}`;
    const setCount = (count: number) =>
      db
        .prepare(
          "INSERT INTO request_limits(key,count,expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count",
        )
        .bind(key, count, Date.now() + 2 * 86_400_000)
        .run();
    const counter = async () =>
      (
        await db
          .prepare("SELECT count FROM request_limits WHERE key=?")
          .bind(key)
          .first<{ count: number }>()
      )?.count;
    try {
      await setCount(50);
      const email = unique();
      const full = await request(
        "/auth/sign-up/email",
        { email, name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.210" },
      );
      expect(full.status).toBe(429);
      expect(await full.text()).toContain(
        "本日の新規登録の受付が上限に達しました。日本時間の午前9時以降にもう一度お試しください。",
      );
      expect(
        await db
          .prepare("SELECT id FROM user WHERE email=?")
          .bind(email)
          .first(),
      ).toBeNull();
      await setCount(10);
      const malformed = await request(
        "/auth/sign-up/email",
        { email: "not-an-email", name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.211" },
      );
      expect(malformed.status).toBe(400);
      expect(await counter()).toBe(10);
      const registered = unique();
      await invite(registered);
      expect(
        (
          await request(
            "/auth/sign-up/email",
            { email: registered, name: "Cap", password },
            undefined,
            { "CF-Connecting-IP": "203.0.113.213" },
          )
        ).status,
      ).toBe(200);
      expect(await counter()).toBe(11);
      // Requests that fail after validation never create an account, so they
      // do not consume the cap either.
      const duplicate = await request(
        "/auth/sign-up/email",
        { email: registered, name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.214" },
      );
      expect(duplicate.status).not.toBe(429);
      const short = await request(
        "/auth/sign-up/email",
        { email: unique(), name: "Cap", password: "short" },
        undefined,
        { "CF-Connecting-IP": "203.0.113.215" },
      );
      expect(short.status).toBe(400);
      expect(await counter()).toBe(11);
      // Two concurrent sign-ups for the same new address create one account,
      // so only that one is counted.
      const racing = unique();
      const raced = await Promise.all(
        ["203.0.113.216", "203.0.113.217"].map((ip) =>
          request(
            "/auth/sign-up/email",
            { email: racing, name: "Cap", password },
            undefined,
            { "CF-Connecting-IP": ip },
          ),
        ),
      );
      expect(raced.filter((res) => res.status === 200)).toHaveLength(1);
      expect(await counter()).toBe(12);
      await setCount(11);
      await setCount(10);
      const open = await request(
        "/auth/sign-up/email",
        { email, name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.212" },
      );
      expect(open.status).toBe(200);
      expect(await counter()).toBe(11);
      // The cap is a hard limit: the 50th account is accepted, the 51st is
      // refused, and the count never goes past 50.
      await setCount(49);
      const last = await request(
        "/auth/sign-up/email",
        { email: unique(), name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.218" },
      );
      expect(last.status).toBe(200);
      const over = await request(
        "/auth/sign-up/email",
        { email: unique(), name: "Cap", password },
        undefined,
        { "CF-Connecting-IP": "203.0.113.219" },
      );
      expect(over.status).toBe(429);
      expect(await counter()).toBe(50);
      // Two different addresses at once with one slot left: exactly one wins.
      await setCount(49);
      const pair = await Promise.all(
        ["203.0.113.222", "203.0.113.223"].map((ip) =>
          request(
            "/auth/sign-up/email",
            { email: unique(), name: "Cap", password },
            undefined,
            { "CF-Connecting-IP": ip },
          ),
        ),
      );
      expect(pair.map((res) => res.status).sort()).toEqual([200, 429]);
      expect(await counter()).toBe(50);
      // The slot and the address reservation are taken together in one D1
      // batch: a refused request leaves no reservation behind, and an address
      // holds a reservation only if it was counted.
      const addressKey = async (email: string) =>
        `signup:address:${Math.floor(Date.now() / 86_400_000)}:${await codeDigest(
          "test-only-auth-secret-not-used-in-any-deployment",
          email,
        )}`;
      const reservation = async (email: string) =>
        db
          .prepare("SELECT count FROM request_limits WHERE key=?")
          .bind(await addressKey(email))
          .first();
      const refused = unique();
      expect(
        (
          await request(
            "/auth/sign-up/email",
            { email: refused, name: "Cap", password },
            undefined,
            { "CF-Connecting-IP": "203.0.113.220" },
          )
        ).status,
      ).toBe(429);
      expect(await reservation(refused)).toBeNull();
      expect(await counter()).toBe(50);
      // An address that already holds a counted reservation (a retry after the
      // account insert failed) goes through without being counted again, even
      // when the day is full.
      const retried = unique();
      await db
        .prepare(
          "INSERT INTO request_limits(key,count,expires_at) VALUES(?,1,?)",
        )
        .bind(await addressKey(retried), Date.now() + 86_400_000)
        .run();
      expect(
        (
          await request(
            "/auth/sign-up/email",
            { email: retried, name: "Cap", password },
            undefined,
            { "CF-Connecting-IP": "203.0.113.221" },
          )
        ).status,
      ).toBe(200);
      expect(await counter()).toBe(50);
    } finally {
      await db
        .prepare("DELETE FROM request_limits WHERE key=?")
        .bind(key)
        .run();
    }
  });
  it("cannot inject a confirmed session; denies task data, files, widgets, sync and account edits before the code", async () => {
    const user = await signup(undefined, {
      emailConfirmed: true,
      emailVerified: true,
    });
    const sid = await sessionId(user.cookie);
    expect(
      await (await request("/auth/get-session", undefined, user.cookie)).json(),
    ).toMatchObject({ session: { emailConfirmed: false } });
    expect(
      await db
        .prepare("SELECT email_confirmed AS confirmed FROM session WHERE id=?")
        .bind(sid)
        .first(),
    ).toEqual({ confirmed: 0 });
    for (const path of [
      "/rpc/snapshot",
      "/files/unknown",
      "/native/widgets/1/calendar?month=2026-10",
    ])
      expect(
        (
          await request(
            path,
            path === "/rpc/snapshot"
              ? { json: { platform: "web" } }
              : undefined,
            user.cookie,
          )
        ).status,
      ).toBe(401);
    expect(
      (await request("/sync", undefined, user.cookie, { Upgrade: "websocket" }))
        .status,
    ).toBe(401);
    expect(
      (await request("/auth/update-user", { name: "changed" }, user.cookie))
        .status,
    ).toBe(403);
    expect(
      (
        await request(
          "/auth/change-password",
          { newPassword: password, currentPassword: password },
          user.cookie,
        )
      ).status,
    ).toBe(403);
    const status = await (
      await request("/auth/confirmation/status", undefined, user.cookie)
    ).json();
    expect(status).toMatchObject({
      required: true,
      delivered: false,
      retryAfter: 0,
    });
    expect(JSON.stringify(status)).not.toContain(user.email);
  });
  it("requires the emailed code, stores only its keyed digest, verifies registration and allows only one account", async () => {
    const user = await signup();
    const code = await send(user);
    const stored = await db
      .prepare("SELECT * FROM login_confirmation_challenges WHERE session_id=?")
      .bind(await sessionId(user.cookie))
      .first();
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(
      JSON.stringify(
        await (
          await request("/auth/confirmation/status", undefined, user.cookie)
        ).json(),
      ),
    ).not.toContain(code);
    expect(
      (await request("/auth/confirmation/verify", { code: "x" }, user.cookie))
        .status,
    ).toBe(400);
    expect(
      (
        await request(
          "/auth/confirmation/verify",
          { code: code === "000000" ? "111111" : "000000" },
          user.cookie,
        )
      ).status,
    ).toBe(400);
    expect(
      (await request("/rpc/snapshot", { json: {} }, user.cookie)).status,
    ).toBe(401);
    expect(
      (await request("/auth/confirmation/verify", { code }, user.cookie))
        .status,
    ).toBe(200);
    expect(
      (await request("/auth/confirmation/status", undefined, user.cookie))
        .status,
    ).toBe(200);
    expect(
      await (await request("/auth/get-session", undefined, user.cookie)).json(),
    ).toMatchObject({ session: { emailConfirmed: true } });
    expect(
      await db
        .prepare("SELECT email_verified AS verified FROM user WHERE id=?")
        .bind(user.user.id)
        .first(),
    ).toEqual({ verified: 1 });
    expect(
      (await request("/auth/update-user", { name: "確認済み" }, user.cookie))
        .status,
    ).toBe(200);
    expect(
      (await request("/rpc/snapshot", { json: {} }, user.cookie)).status,
    ).not.toBe(401);
    expect(
      (await request("/auth/confirmation/verify", { code }, user.cookie))
        .status,
    ).toBe(200);
    expect((await request("/auth/confirmation/verify", { code })).status).toBe(
      401,
    );
  });
  it("requires confirmation again on each password login and never accepts an old session's code", async () => {
    const user = await signup();
    const code = await send(user);
    await request("/auth/confirmation/verify", { code }, user.cookie);
    await request("/auth/sign-out", {}, user.cookie);
    const login = await request("/auth/sign-in/email", {
      email: user.email,
      password,
    });
    expect(login.status).toBe(200);
    const cookie = cookies(login);
    expect(
      await (
        await request("/auth/confirmation/status", undefined, cookie)
      ).json(),
    ).toMatchObject({ required: true });
    expect(
      (await request("/auth/confirmation/verify", { code }, cookie)).status,
    ).toBe(400);
    expect(
      (
        await request("/auth/sign-in/email", {
          email: user.email,
          password: "wrong-password-123",
        })
      ).status,
    ).toBe(401);
  });
  it("applies the same code gate after a real Google OAuth callback", async () => {
    const start = await request("/auth/sign-in/social", {
      provider: "google",
      callbackURL: `${origin}/`,
    });
    expect(start.status).toBe(200);
    const value = (await start.json()) as { url: string };
    const state = new URL(value.url).searchParams.get("state");
    const callback = await request(
      `/auth/callback/google?code=test-code&state=${encodeURIComponent(state ?? "")}`,
      undefined,
      cookies(start),
    );
    expect(callback.status, await callback.clone().text()).toBe(302);
    const cookie = cookies(callback);
    expect(cookie).toContain("session_token");
    expect(
      await (
        await request("/auth/confirmation/status", undefined, cookie)
      ).json(),
    ).toMatchObject({ required: true });
    expect((await request("/rpc/snapshot", { json: {} }, cookie)).status).toBe(
      401,
    );
    const code = await send({ email: "owner@example.test", cookie });
    expect(
      (await request("/auth/confirmation/verify", { code }, cookie)).status,
    ).toBe(200);
    expect(
      (await request("/rpc/snapshot", { json: {} }, cookie)).status,
    ).not.toBe(401);
  });
  it("locks five wrong attempts, rejects an expired code and rotates old codes on resend", async () => {
    const user = await signup();
    const original = await send(user);
    const sid = await sessionId(user.cookie);
    const wrong = original === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++)
      expect(
        (
          await request(
            "/auth/confirmation/verify",
            { code: wrong },
            user.cookie,
          )
        ).status,
      ).toBe(400);
    expect(
      (
        await request(
          "/auth/confirmation/verify",
          { code: original },
          user.cookie,
        )
      ).status,
    ).toBe(400);
    await allowResend(user.email, sid);
    const current = await send(user);
    if (current !== original)
      expect(
        (
          await request(
            "/auth/confirmation/verify",
            { code: original },
            user.cookie,
          )
        ).status,
      ).toBe(400);
    await db
      .prepare(
        "UPDATE login_confirmation_challenges SET expires_at=? WHERE session_id=?",
      )
      .bind(Date.now() - 1, sid)
      .run();
    expect(
      (
        await request(
          "/auth/confirmation/verify",
          { code: current },
          user.cookie,
        )
      ).status,
    ).toBe(400);
  });
  it("does not accept an undelivered code, hides provider details, and recovers after resend", async () => {
    const user = await signup();
    mailFailure = true;
    try {
      const failed = await request("/auth/confirmation/send", {}, user.cookie);
      expect(failed.status).toBe(503);
      expect(await failed.text()).not.toContain("provider details");
      expect(
        await db
          .prepare(
            "SELECT delivered FROM login_confirmation_challenges WHERE session_id=?",
          )
          .bind(await sessionId(user.cookie))
          .first(),
      ).toEqual({ delivered: 0 });
    } finally {
      mailFailure = false;
    }
    await allowResend(user.email, await sessionId(user.cookie));
    const code = await send(user);
    expect(
      (await request("/auth/confirmation/verify", { code }, user.cookie))
        .status,
    ).toBe(200);
  });
  it("reports whether a mail was actually sent and keeps the cooldown honest", async () => {
    const user = await signup();
    const first = await request("/auth/confirmation/send", {}, user.cookie);
    expect(await first.json()).toMatchObject({ delivered: true, sent: true });
    const sid = await sessionId(user.cookie);
    const delivered = mail.get(user.email);
    const again = await request("/auth/confirmation/send", {}, user.cookie);
    const skipped = (await again.json()) as {
      sent: boolean;
      retryAfter: number;
    };
    expect(skipped.sent).toBe(false);
    expect(skipped.retryAfter).toBeGreaterThan(0);
    expect(mail.get(user.email)).toBe(delivered);
    await allowResend(user.email, sid);
    const resent = await request("/auth/confirmation/send", {}, user.cookie);
    expect(await resent.json()).toMatchObject({ sent: true });
  });
  it("keeps the previous valid code usable when a resend fails to deliver", async () => {
    const user = await signup();
    const original = await send(user);
    const sid = await sessionId(user.cookie);
    await allowResend(user.email, sid);
    mailFailure = true;
    try {
      const failed = await request("/auth/confirmation/send", {}, user.cookie);
      expect(failed.status).toBe(503);
    } finally {
      mailFailure = false;
    }
    const row = await db
      .prepare(
        "SELECT delivered, sent_at AS sentAt FROM login_confirmation_challenges WHERE session_id=?",
      )
      .bind(sid)
      .first<{ delivered: number; sentAt: number }>();
    expect(row?.delivered).toBe(1);
    // The resend cooldown still applies to the failed attempt.
    expect(Date.now() - (row?.sentAt ?? 0)).toBeLessThan(10_000);
    expect(
      (
        await request(
          "/auth/confirmation/verify",
          { code: original },
          user.cookie,
        )
      ).status,
    ).toBe(200);
  });
  it("rejects expired first-factor sessions even if Better Auth renews their expiry", async () => {
    const user = await signup();
    const code = await send(user);
    const sid = await sessionId(user.cookie);
    await db
      .prepare("UPDATE session SET created_at=? WHERE id=?")
      .bind(Date.now() - 16 * 60_000, sid)
      .run();
    expect(
      (await request("/auth/confirmation/verify", { code }, user.cookie))
        .status,
    ).toBe(401);
    expect(
      (await request("/auth/confirmation/status", undefined, user.cookie))
        .status,
    ).toBe(401);
  });
  it("keeps one challenge under repeated sends and enforces per-recipient throttling across sessions", async () => {
    const user = await signup();
    const sends = await Promise.all(
      Array.from({ length: 4 }, () =>
        request("/auth/confirmation/send", {}, user.cookie),
      ),
    );
    expect(sends.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(
      (
        await db
          .prepare(
            "SELECT * FROM login_confirmation_challenges WHERE session_id=?",
          )
          .bind(await sessionId(user.cookie))
          .all()
      ).results,
    ).toHaveLength(1);
    const login = await request("/auth/sign-in/email", {
      email: user.email,
      password,
    });
    expect(
      (await request("/auth/confirmation/send", {}, cookies(login))).status,
    ).toBe(429);
  });
  it("keeps API responses out of search indexes without blocking crawlers from rendering the app", async () => {
    const response = await request("/health");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    // Crawlers must be able to call the API anonymously; otherwise the login screen renders as an error.
    const robots = await readFile("apps/web/public/robots.txt", "utf8");
    expect(robots).not.toMatch(/Disallow:\s*\/api/i);
  });
  it("uses secure cookies, blocks cross-site requests and unsafe reset redirects", async () => {
    const user = await signup();
    expect(user.cookie).toContain("__Secure-better-auth.session_token");
    expect(
      (
        await request("/auth/confirmation/send", {}, user.cookie, {
          Origin: "https://foreign.example.test",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("/auth/request-password-reset", {
          email: user.email,
          redirectTo: "https://foreign.example.test/reset",
        })
      ).status,
    ).toBe(403);
    expect(
      (await request("/auth/verify-email?token=forged", undefined, user.cookie))
        .status,
    ).toBe(404);
  });
  it("sends a password recovery link and does not authenticate a reset session without the login code", async () => {
    const user = await signup();
    const reset = await request("/auth/request-password-reset", {
      email: user.email,
      redirectTo: `${origin}/reset-password`,
    });
    expect(reset.status).toBe(200);
    const link = mail.get(user.email)?.text.match(/https:\/\/\S+/)?.[0];
    expect(link).toBeTruthy();
    const destination = new URL(link as string);
    expect(destination.pathname).toBe("/reset-password");
    expect(destination.search).toBe("");
    const token = new URLSearchParams(destination.hash.slice(1)).get("token");
    expect(token).toBeTruthy();
    expect(
      (
        await request("/auth/reset-password", {
          token,
          newPassword: "new-test-password-42",
        })
      ).status,
    ).toBe(200);
    expect(
      (await request("/auth/confirmation/status", undefined, user.cookie))
        .status,
    ).toBe(401);
    const login = await request("/auth/sign-in/email", {
      email: user.email,
      password: "new-test-password-42",
    });
    expect(login.status).toBe(200);
    expect(
      await (
        await request("/auth/confirmation/status", undefined, cookies(login))
      ).json(),
    ).toMatchObject({ required: true });
    expect(
      (await request("/auth/reset-password", { token, newPassword: password }))
        .status,
    ).toBe(400);
  });
  it("never follows a mail redirect or marks that code delivered", async () => {
    const user = await signup();
    mailRedirect = true;
    try {
      expect(
        (await request("/auth/confirmation/send", {}, user.cookie)).status,
      ).toBe(503);
      expect(mail.has(user.email)).toBe(false);
      expect(
        await db
          .prepare(
            "SELECT delivered FROM login_confirmation_challenges WHERE session_id=?",
          )
          .bind(await sessionId(user.cookie))
          .first(),
      ).toEqual({ delivered: 0 });
    } finally {
      mailRedirect = false;
    }
  });
  it("caps service mail below the free daily quota without granting access", async () => {
    const user = await signup();
    const key = `mail:service:day:${Math.floor(Date.now() / 86_400_000)}`;
    const row = await db
      .prepare("SELECT count FROM request_limits WHERE key=?")
      .bind(key)
      .first<{ count: number }>();
    await db
      .prepare("UPDATE request_limits SET count=90 WHERE key=?")
      .bind(key)
      .run();
    try {
      expect(
        (await request("/auth/confirmation/send", {}, user.cookie)).status,
      ).toBe(429);
      expect(mail.has(user.email)).toBe(false);
      expect(
        (await request("/rpc/snapshot", { json: {} }, user.cookie)).status,
      ).toBe(401);
    } finally {
      await db
        .prepare("UPDATE request_limits SET count=? WHERE key=?")
        .bind(row?.count ?? 0, key)
        .run();
    }
  });
  it("requests incremental Calendar consent only after login confirmation and preserves safe web/native callbacks", async () => {
    const user = await signup();
    const body = {
      provider: "google",
      scopes: [...GOOGLE_CALENDAR_SCOPES],
      callbackURL: origin + "/?settings=google-calendar",
      disableRedirect: true,
      additionalParams: {
        access_type: "offline",
        prompt: "consent select_account",
      },
    };
    expect((await request("/auth/link-social", body, user.cookie)).status).toBe(
      403,
    );
    const code = await send(user);
    expect(
      (await request("/auth/confirmation/verify", { code }, user.cookie))
        .status,
    ).toBe(200);
    for (const callbackURL of [
      body.callbackURL,
      "kotoseto://google-calendar",
    ]) {
      const response = await request(
        "/auth/link-social",
        { ...body, callbackURL },
        user.cookie,
      );
      expect(response.status).toBe(200);
      const url = new URL(((await response.json()) as { url: string }).url);
      expect(url.origin).toBe("https://accounts.google.com");
      expect(
        [...new Set(url.searchParams.get("scope")?.split(" "))].sort(),
      ).toEqual(
        ["openid", "email", "profile", ...GOOGLE_CALENDAR_SCOPES].sort(),
      );
      expect(url.searchParams.get("access_type")).toBe("offline");
      expect(url.searchParams.get("prompt")).toBe("consent select_account");
      expect(url.searchParams.get("state")).toBeTruthy();
      expect(url.searchParams.get("code_challenge")).toBeTruthy();
      expect(url.searchParams.get("redirect_uri")).toBe(
        origin + "/api/auth/callback/google",
      );
    }
    expect(
      (
        await request(
          "/auth/link-social",
          { ...body, callbackURL: "https://untrusted.example.test/" },
          user.cookie,
        )
      ).status,
    ).toBe(403);
  });
});

describe("confirmation mail pool choice", () => {
  const user = async (
    id: string,
    verified: number,
    createdAt: number,
    loginConfirmedAt: number | null,
  ) =>
    db
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,created_at,updated_at,login_confirmed_at) VALUES(?,?,?,?,?,?,?)",
      )
      .bind(
        id,
        id,
        `${id}@example.test`,
        verified,
        createdAt,
        createdAt,
        loginConfirmedAt,
      )
      .run();
  it("uses the login pool only for accounts that have passed a code before", async () => {
    const { confirmationPool } = await import(
      "../packages/auth/src/login-confirmation"
    );
    const now = Date.now();
    const env = { DB: db } as never;
    // A provider-verified account that never passed a code stays in the
    // sign-up pool however old it is.
    await user("pool-new-google", 1, now, null);
    await user("pool-aged-google", 1, now - 3 * 86_400_000, null);
    await user("pool-returning", 1, now - 2 * 86_400_000, now - 86_400_000);
    expect(await confirmationPool(env, "pool-new-google")).toBe("signup");
    expect(await confirmationPool(env, "pool-aged-google")).toBe("signup");
    expect(await confirmationPool(env, "pool-returning")).toBe("login");
    // Accounts from the invitation-only era are not anonymous sign-ups, so
    // their first code after the migration does not use the sign-up pool.
    await user("pool-invited-era", 1, now - 3 * 86_400_000, null);
    await db
      .prepare("UPDATE user SET invited_era=1 WHERE id='pool-invited-era'")
      .run();
    expect(await confirmationPool(env, "pool-invited-era")).toBe("login");
  });
  it("records the first passed code on the account", async () => {
    const before = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM user WHERE login_confirmed_at IS NOT NULL",
      )
      .first<{ n: number }>();
    const account = await signup();
    expect(
      (
        await db
          .prepare("SELECT login_confirmed_at AS at FROM user WHERE email=?")
          .bind(account.email)
          .first<{ at: number | null }>()
      )?.at,
    ).toBeNull();
    const code = await send(account);
    await request("/auth/confirmation/verify", { code }, account.cookie);
    expect(
      (
        await db
          .prepare("SELECT login_confirmed_at AS at FROM user WHERE email=?")
          .bind(account.email)
          .first<{ at: number | null }>()
      )?.at,
    ).toBeGreaterThan(0);
    expect(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS n FROM user WHERE login_confirmed_at IS NOT NULL",
          )
          .first<{ n: number }>()
      )?.n,
    ).toBe((before?.n ?? 0) + 1);
  });
});

describe("shared mail quota pools", () => {
  // Fixed future days keep these counters apart from the HTTP tests above.
  const at = (day: number, minute = 0) =>
    Date.UTC(2031, 0, day, 3) + minute * 60_000;
  const env = () => ({ DB: db, BETTER_AUTH_SECRET: "test-only-pool-secret" });
  const dayCount = async (prefix: string, now: number) =>
    (
      await db
        .prepare("SELECT count FROM request_limits WHERE key=?")
        .bind(`${prefix}:${Math.floor(now / 86_400_000)}`)
        .first<{ count: number }>()
    )?.count ?? 0;
  const limited = { status: "TOO_MANY_REQUESTS" };
  it("keeps login codes sendable after the sign-up pool is exhausted without burning global quota", async () => {
    const { reserveMail } = await import("../packages/auth/src/email");
    const now = at(1);
    for (let i = 0; i < 30; i++)
      await reserveMail(env(), `pool-signup-${i}@example.test`, now, "signup");
    await expect(
      reserveMail(env(), "pool-signup-30@example.test", now, "signup"),
    ).rejects.toMatchObject(limited);
    expect(await dayCount("mail:service:day", now)).toBe(30);
    await expect(
      reserveMail(env(), "pool-login@example.test", now, "login"),
    ).resolves.toBeUndefined();
    expect(await dayCount("mail:service:day", now)).toBe(31);
  });
  it("caps password reset at 15 and invitation mail at 25 per day", async () => {
    const { reserveMail } = await import("../packages/auth/src/email");
    for (const [pool, cap, day] of [
      ["reset", 15, 2],
      ["invitation", 25, 3],
    ] as const) {
      const now = at(day);
      for (let i = 0; i < cap; i++)
        await reserveMail(env(), `pool-${pool}-${i}@example.test`, now, pool);
      await expect(
        reserveMail(env(), `pool-${pool}-${cap}@example.test`, now, pool),
      ).rejects.toMatchObject(limited);
      expect(await dayCount(`mail:pool:${pool}:day`, now)).toBe(cap);
      expect(await dayCount("mail:service:day", now)).toBe(cap);
    }
  });
  it("does not charge the recipient's limits for a send its pool rejected", async () => {
    const { reserveMail } = await import("../packages/auth/src/email");
    const now = at(6);
    for (let i = 0; i < 30; i++)
      await reserveMail(
        env(),
        `refund-signup-${i}@example.test`,
        now,
        "signup",
      );
    const email = "refund-target@example.test";
    for (let i = 0; i < 6; i++)
      await expect(
        reserveMail(env(), email, now, "signup"),
      ).rejects.toMatchObject(limited);
    await expect(
      reserveMail(env(), email, now, "login"),
    ).resolves.toBeUndefined();
  });
  it("reserves at least 20 daily sends for verified users' login codes", async () => {
    const { reserveMail } = await import("../packages/auth/src/email");
    const now = at(4);
    for (const [pool, cap] of [
      ["signup", 30],
      ["reset", 15],
      ["invitation", 25],
    ] as const)
      for (let i = 0; i <= cap; i++)
        await reserveMail(
          env(),
          `reserve-${pool}-${i}@example.test`,
          now,
          pool,
        ).catch(() => undefined);
    expect(await dayCount("mail:service:day", now)).toBe(70);
    for (let i = 0; i < 20; i++)
      await reserveMail(env(), `reserve-login-${i}@example.test`, now, "login");
    await expect(
      reserveMail(env(), "reserve-login-20@example.test", now, "login"),
    ).rejects.toMatchObject(limited);
  });
  it("still applies the per-recipient minute and hour limits", async () => {
    const { reserveMail } = await import("../packages/auth/src/email");
    const email = "pool-recipient@example.test";
    await reserveMail(env(), email, at(5), "login");
    await expect(
      reserveMail(env(), email, at(5), "login"),
    ).rejects.toMatchObject(limited);
    for (let minute = 1; minute < 5; minute++)
      await reserveMail(env(), email, at(5, minute), "signup");
    await expect(
      reserveMail(env(), email, at(5, 5), "reset"),
    ).rejects.toMatchObject(limited);
  });
  it("charges unverified users' codes to the sign-up pool, verified users' codes to the login pool and resets to the reset pool", async () => {
    const now = Date.now();
    const pool = (name: string) => dayCount(`mail:pool:${name}:day`, now);
    const user = await signup();
    const before = await pool("signup");
    const code = await send(user);
    expect(await pool("signup")).toBe(before + 1);
    await request("/auth/confirmation/verify", { code }, user.cookie);
    const login = await request("/auth/sign-in/email", {
      email: user.email,
      password,
    });
    mail.delete(user.email);
    await db
      .prepare(
        "DELETE FROM request_limits WHERE key LIKE 'mail:recipient:%:minute:%'",
      )
      .run();
    const service = await dayCount("mail:service:day", now);
    await send({ email: user.email, cookie: cookies(login) });
    expect(await pool("signup")).toBe(before + 1);
    expect(await pool("login")).toBe(0);
    expect(await dayCount("mail:service:day", now)).toBe(service + 1);
    const resets = await pool("reset");
    await db
      .prepare(
        "DELETE FROM request_limits WHERE key LIKE 'mail:recipient:%:minute:%'",
      )
      .run();
    expect(
      (
        await request("/auth/request-password-reset", {
          email: user.email,
          redirectTo: `${origin}/reset-password`,
        })
      ).status,
    ).toBe(200);
    expect(await pool("reset")).toBe(resets + 1);
  });
});
