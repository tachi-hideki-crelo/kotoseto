import { readdir, readFile } from "node:fs/promises";
import { symmetricDecrypt } from "better-auth/crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const origin = "https://taskroom.example.test";
const bundleId = "dev.crelo.kotoseto";
const servicesId = "dev.crelo.service";
const kid = "test-apple-key";
let mf: Miniflare, mfOff: Miniflare, db: D1Database;
let signer: CryptoKey;
let jwks = "";
let requestNumber = 0;
// What the intercepted Apple /auth/token answers next; null means HTTP 400.
let tokenReply: { refresh_token: string; id_token: string } | null = null;
let tokenRequests = 0;
// Forms posted to the intercepted Apple /auth/revoke, which always answers 200.
const revokeRequests: Record<string, string>[] = [];
const unique = () => `${crypto.randomUUID()}@example.test`;
const base64 = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function hex(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
async function idToken(
  claims: {
    sub: string;
    email?: string;
    emailVerified?: boolean;
    aud?: string;
  },
  nonce: string,
) {
  return new SignJWT({
    email: claims.email,
    email_verified: claims.emailVerified ?? true,
    nonce: await hex(nonce),
  })
    .setProtectedHeader({ alg: "RS256", kid })
    .setIssuer("https://appleid.apple.com")
    .setAudience(claims.aud ?? bundleId)
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(signer);
}
async function appleSignIn(
  claims: Parameters<typeof idToken>[0],
  user?: Record<string, unknown>,
  server = mf,
) {
  const nonce = crypto.randomUUID();
  return server.dispatchFetch(`${origin}/api/auth/sign-in/social`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
    },
    body: JSON.stringify({
      provider: "apple",
      idToken: { token: await idToken(claims, nonce), nonce, user },
    }),
    redirect: "manual",
  });
}
const userOf = async (response: Response | { json(): Promise<unknown> }) =>
  ((await response.json()) as { user: { id: string; name: string } }).user;
const row = <T>(sql: string, ...values: unknown[]) =>
  db
    .prepare(sql)
    .bind(...values)
    .first<T>();

async function migrate(target: D1Database) {
  for (const name of (await readdir("packages/db/migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${name}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await target.prepare(statement).run();
}
const baseBindings = {
  APP_ENV: "production",
  APP_ORIGIN: origin,
  BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
  OWNER_EMAIL: "owner@example.test",
  RESEND_API_KEY: "test-only-mail-key",
  AUTH_MAIL_FROM: "auth@example.test",
  AUTH_EMAIL_ENABLED: "true",
};
const options = (bindings: Record<string, string>) => ({
  modules: [{ type: "ESModule" as const, path: "apps/server/dist/index.js" }],
  compatibilityDate: "2026-07-30",
  compatibilityFlags: ["nodejs_compat"],
  d1Databases: ["DB"],
  r2Buckets: ["FILES", "BACKUPS"],
  durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
  bindings: { ...baseBindings, ...bindings },
  outboundService: async (request: {
    url: string;
    text(): Promise<string>;
  }) => {
    if (request.url === "https://appleid.apple.com/auth/revoke") {
      const form = new URLSearchParams(await request.text());
      revokeRequests.push({
        client_id: form.get("client_id") ?? "",
        token: form.get("token") ?? "",
        token_type_hint: form.get("token_type_hint") ?? "",
      });
      return new RuntimeResponse(null, { status: 200 });
    }
    if (request.url === "https://appleid.apple.com/auth/token") {
      tokenRequests++;
      return tokenReply
        ? new RuntimeResponse(JSON.stringify(tokenReply), {
            headers: { "Content-Type": "application/json" },
          })
        : new RuntimeResponse('{"error":"invalid_grant"}', { status: 400 });
    }
    if (request.url === "https://appleid.apple.com/auth/keys")
      return new RuntimeResponse(jwks, {
        headers: { "Content-Type": "application/json" },
      });
    throw new Error("Unexpected external auth request");
  },
});

beforeAll(async () => {
  const rsa = await generateKeyPair("RS256", { extractable: true });
  signer = rsa.privateKey;
  jwks = JSON.stringify({
    keys: [{ ...(await exportJWK(rsa.publicKey)), kid, alg: "RS256" }],
  });
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pem = `-----BEGIN PRIVATE KEY-----\n${base64(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  )
    .match(/.{1,64}/g)
    ?.join("\n")}\n-----END PRIVATE KEY-----`;
  mf = new Miniflare(
    options({
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY1234567",
      APPLE_PRIVATE_KEY: pem,
      APPLE_SERVICE_ID: servicesId,
    }),
  );
  mfOff = new Miniflare(options({ APPLE_TEAM_ID: "TEAM123456" }));
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db);
  await migrate((await mfOff.getD1Database("DB")) as unknown as D1Database);
});
afterAll(async () => {
  await mf?.dispose();
  await mfOff?.dispose();
});

describe("Sign in with Apple", () => {
  it("reports availability and refuses Apple when a secret is missing", async () => {
    const on = await mf.dispatchFetch(`${origin}/api/config`);
    expect(((await on.json()) as { appleReady: boolean }).appleReady).toBe(
      true,
    );
    const off = await mfOff.dispatchFetch(`${origin}/api/config`);
    expect(((await off.json()) as { appleReady: boolean }).appleReady).toBe(
      false,
    );
    const refused = await appleSignIn(
      { sub: "apple-off", email: unique() },
      undefined,
      mfOff,
    );
    expect(refused.status).toBe(404);
  });

  it("names a first-time user from Apple's name, else ユーザー", async () => {
    const named = await appleSignIn(
      { sub: "apple-named", email: unique() },
      { name: { firstName: "花子", lastName: "山田" } },
    );
    expect(named.status, await named.clone().text()).toBe(200);
    expect((await userOf(named)).name).toBe("花子 山田");
    const anonymous = await appleSignIn({ sub: "apple-anon", email: unique() });
    expect(anonymous.status, await anonymous.clone().text()).toBe(200);
    expect((await userOf(anonymous)).name).toBe("ユーザー");
  });

  it("keeps the existing name when a returning user sends no name", async () => {
    const email = unique();
    const first = await appleSignIn(
      { sub: "apple-return", email },
      { name: { firstName: "太郎", lastName: "佐藤" } },
    );
    const created = await userOf(first);
    const again = await appleSignIn({ sub: "apple-return", email });
    expect(again.status, await again.clone().text()).toBe(200);
    const returned = await userOf(again);
    expect(returned.id).toBe(created.id);
    expect(returned.name).toBe("太郎 佐藤");
    expect(await row("SELECT name FROM user WHERE id=?", created.id)).toEqual({
      name: "太郎 佐藤",
    });
  });

  it("still requires the confirmation code for the new session", async () => {
    const response = await appleSignIn({ sub: "apple-gate", email: unique() });
    const user = await userOf(response);
    expect(
      await row(
        "SELECT email_confirmed AS confirmed FROM session WHERE user_id=?",
        user.id,
      ),
    ).toEqual({ confirmed: 0 });
  });

  it("links to an existing user only when both sides verified the email", async () => {
    const verified = unique();
    await db
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,1,?,?)",
      )
      .bind("link-verified", "既存", verified, Date.now(), Date.now())
      .run();
    const linked = await appleSignIn({ sub: "apple-link", email: verified });
    expect(linked.status, await linked.clone().text()).toBe(200);
    expect((await userOf(linked)).id).toBe("link-verified");
    expect(
      await row(
        "SELECT user_id FROM account WHERE provider_id='apple' AND account_id='apple-link'",
      ),
    ).toEqual({ user_id: "link-verified" });

    const unverified = unique();
    await db
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,0,?,?)",
      )
      .bind("link-unverified", "未確認", unverified, Date.now(), Date.now())
      .run();
    // Pre-takeover case: the provider verified the email, the local user did not.
    const refused = await appleSignIn({
      sub: "apple-nolink",
      email: unverified,
      emailVerified: true,
    });
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "OAUTH_LINK_ERROR",
    );
    expect(
      await row("SELECT 1 AS x FROM account WHERE account_id='apple-nolink'"),
    ).toBeNull();
    expect(
      await row("SELECT 1 AS x FROM account WHERE user_id='link-unverified'"),
    ).toBeNull();
  });

  it("refuses a suspended account and gives a deleted one a new user", async () => {
    const email = unique();
    const first = await userOf(
      await appleSignIn({ sub: "apple-suspend", email }),
    );
    await db
      .prepare("UPDATE user SET suspended_at=? WHERE id=?")
      .bind(Date.now(), first.id)
      .run();
    const refused = await appleSignIn({ sub: "apple-suspend", email });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "ACCOUNT_SUSPENDED",
    );

    // Same changes as account deletion: sign-in links removed, row anonymized.
    await db.batch([
      db.prepare("DELETE FROM account WHERE user_id=?").bind(first.id),
      db.prepare("DELETE FROM session WHERE user_id=?").bind(first.id),
      db
        .prepare(
          "UPDATE user SET name='削除済み',email=?,email_verified=0,deleted_at=? WHERE id=?",
        )
        .bind(`deleted-${first.id}@deleted.invalid`, Date.now(), first.id),
    ]);
    const fresh = await appleSignIn({ sub: "apple-suspend", email });
    expect(fresh.status, await fresh.clone().text()).toBe(200);
    expect((await userOf(fresh)).id).not.toBe(first.id);
  });

  it("still answers auth routes when the Apple private key is unusable", async () => {
    const broken = new Miniflare(
      options({
        APPLE_TEAM_ID: "TEAM123456",
        APPLE_KEY_ID: "KEYBROKEN1",
        APPLE_PRIVATE_KEY: "not a key",
        APPLE_SERVICE_ID: servicesId,
      }),
    );
    try {
      await migrate(
        (await broken.getD1Database("DB")) as unknown as D1Database,
      );
      const response = await broken.dispatchFetch(
        `${origin}/api/auth/get-session`,
        { headers: { Origin: origin } },
      );
      expect(response.status).toBe(200);
    } finally {
      await broken.dispose();
    }
  });

  it("accepts only the bundle ID as ID-token audience", async () => {
    const services = await appleSignIn({
      sub: "apple-services-aud",
      email: unique(),
      aud: servicesId,
    });
    expect(services.status).toBe(401);
  });

  it("rejects an ID token for another audience", async () => {
    const wrong = await appleSignIn({
      sub: "apple-aud",
      email: unique(),
      aud: "dev.other.app",
    });
    expect(wrong.status).toBe(401);
    expect(
      await row("SELECT 1 AS x FROM account WHERE account_id='apple-aud'"),
    ).toBeNull();
  });

  describe("web callback (form_post)", () => {
    const callback = "/api/auth/callback/apple";
    // Apple's page posts the result back cross-site, as a browser would.
    const formPost = (
      path: string,
      headers: Record<string, string>,
      body = "state=test-state&code=test-code",
      server = mf,
    ) =>
      server.dispatchFetch(`${origin}${path}`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Sec-Fetch-Site": "cross-site",
          "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
          ...headers,
        },
        body,
      });

    it("lets Apple's post through to Better Auth's redirect to the GET callback", async () => {
      for (const from of ["https://appleid.apple.com", "null"]) {
        const response = await formPost(callback, { Origin: from });
        expect(response.status, await response.clone().text()).toBe(302);
        expect(response.headers.get("location")).toBe(
          `${origin}${callback}?code=test-code&state=test-state`,
        );
      }
    });

    it("creates no session or account from a forged post without the state cookie", async () => {
      const before = tokenRequests;
      const posted = await formPost(
        callback,
        { Origin: "null" },
        "state=forged-state&code=forged-code",
      );
      expect(posted.status, await posted.clone().text()).toBe(302);
      const next = posted.headers.get("location") ?? "";
      expect(next.startsWith(`${origin}${callback}?`)).toBe(true);

      // The browser follows it as a GET, but holds no state cookie.
      const finished = await mf.dispatchFetch(next, {
        redirect: "manual",
        headers: {
          "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
        },
      });
      expect(finished.status).toBe(302);
      expect(finished.headers.get("location") ?? "").toContain("error=");
      expect(
        finished.headers
          .getSetCookie()
          .some((cookie) => cookie.includes("session_token")),
      ).toBe(false);
      expect(tokenRequests).toBe(before);
    });

    it("keeps refusing every other origin, path and unconfigured server", async () => {
      const refused = async (response: {
        status: number;
        json(): Promise<unknown>;
      }) => {
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          message: "許可されていない送信元です",
        });
      };
      await refused(
        await formPost(callback, { Origin: "https://evil.example.test" }),
      );
      // No Origin from a cross-site page stays refused, as on every path.
      await refused(await formPost(callback, {}));
      for (const path of [
        "/api/auth/callback/google",
        "/api/auth/callback/apple/",
        "/api/auth/sign-in/social",
        "/api/auth/apple/native-token",
        "/api/rpc/account/delete",
      ])
        for (const from of ["https://appleid.apple.com", "null"])
          await refused(await formPost(path, { Origin: from }));
      for (const from of ["https://appleid.apple.com", "null"])
        await refused(
          await formPost(callback, { Origin: from }, undefined, mfOff),
        );
      // Apple posts an HTML form; anything else keeps the origin check.
      for (const type of [
        "application/json",
        "text/plain",
        "multipart/form-data; boundary=x",
      ])
        await refused(
          await formPost(callback, { Origin: "null", "Content-Type": type }),
        );
    });

    it("signs in a new user through the whole code flow, still unconfirmed", async () => {
      const ip = `192.0.2.${(++requestNumber % 250) + 1}`;
      const start = await mf.dispatchFetch(
        `${origin}/api/auth/sign-in/social`,
        {
          method: "POST",
          redirect: "manual",
          headers: {
            Origin: origin,
            "Content-Type": "application/json",
            "CF-Connecting-IP": ip,
          },
          body: JSON.stringify({
            provider: "apple",
            callbackURL: `${origin}/`,
            errorCallbackURL: `${origin}/`,
          }),
        },
      );
      expect(start.status, await start.clone().text()).toBe(200);
      const authorize = new URL(((await start.json()) as { url: string }).url);
      expect(authorize.origin).toBe("https://appleid.apple.com");
      expect(authorize.searchParams.get("client_id")).toBe(servicesId);
      expect(authorize.searchParams.get("response_mode")).toBe("form_post");
      const state = authorize.searchParams.get("state") ?? "";
      expect(state).not.toBe("");
      const stateCookie = start.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");

      const sub = "apple-web-flow";
      const email = unique();
      tokenReply = {
        refresh_token: "apple-web-refresh",
        id_token: await idToken({ sub, email, aud: servicesId }, "unused"),
      };
      const before = tokenRequests;
      // Apple's form_post: no cookies (SameSite=Lax), Apple's Origin.
      const posted = await formPost(
        callback,
        { Origin: "https://appleid.apple.com" },
        new URLSearchParams({
          state,
          code: "web-code-1",
          user: JSON.stringify({
            name: { firstName: "花子", lastName: "山田" },
          }),
        }).toString(),
      );
      expect(posted.status, await posted.clone().text()).toBe(302);
      const next = posted.headers.get("location") ?? "";
      expect(next.startsWith(`${origin}${callback}?`)).toBe(true);

      // The browser follows the redirect as a top-level GET with its cookies.
      const finished = await mf.dispatchFetch(next, {
        redirect: "manual",
        headers: { Cookie: stateCookie, "CF-Connecting-IP": ip },
      });
      expect(finished.status, await finished.clone().text()).toBe(302);
      expect(finished.headers.get("location")).toBe(`${origin}/`);
      expect(tokenRequests).toBe(before + 1);

      const account = await row<{
        user_id: string;
        refresh_token: string | null;
      }>(
        "SELECT user_id, refresh_token FROM account WHERE provider_id='apple' AND account_id=?",
        sub,
      );
      expect(account).not.toBeNull();
      expect(
        await symmetricDecrypt({
          key: baseBindings.BETTER_AUTH_SECRET,
          data: account?.refresh_token ?? "",
        }),
      ).toBe("apple-web-refresh");
      expect(
        await row(
          "SELECT name, email, email_verified AS verified FROM user WHERE id=?",
          account?.user_id,
        ),
      ).toEqual({ name: "花子 山田", email, verified: 1 });
      expect(
        await row(
          "SELECT email_confirmed AS confirmed FROM session WHERE user_id=?",
          account?.user_id,
        ),
      ).toEqual({ confirmed: 0 });
    });
  });

  describe("native authorization code", () => {
    const secret = baseBindings.BETTER_AUTH_SECRET;
    const cookieOf = (response: { headers: { getSetCookie(): string[] } }) =>
      response.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
    async function signedIn(sub: string) {
      const response = await appleSignIn({ sub, email: unique() });
      expect(response.status, await response.clone().text()).toBe(200);
      return { user: await userOf(response), cookie: cookieOf(response) };
    }
    const post = (body: unknown, cookie?: string, server = mf) =>
      server.dispatchFetch(`${origin}/api/auth/apple/native-token`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      });
    const stored = (sub: string) =>
      row<{ refresh_token: string | null; id_token: string | null }>(
        "SELECT refresh_token, id_token FROM account WHERE provider_id='apple' AND account_id=?",
        sub,
      );

    it("stores an encrypted refresh token and the exchanged ID token", async () => {
      const sub = "apple-native-ok";
      const { cookie } = await signedIn(sub);
      const exchanged = await idToken({ sub }, "unused");
      tokenReply = { refresh_token: "apple-refresh-1", id_token: exchanged };
      const response = await post({ authorizationCode: "code-1" }, cookie);
      expect(response.status, await response.clone().text()).toBe(204);
      const account = await stored(sub);
      expect(account?.id_token).toBe(exchanged);
      expect(account?.refresh_token).toMatch(/^[0-9a-f]+$/);
      expect(account?.refresh_token).not.toContain("apple-refresh-1");
      expect(
        await symmetricDecrypt({
          key: secret,
          data: account?.refresh_token ?? "",
        }),
      ).toBe("apple-refresh-1");
    });

    it("stores nothing, and revokes the exchanged token, when the code belongs to another Apple account", async () => {
      const sub = "apple-native-mismatch";
      const { cookie } = await signedIn(sub);
      tokenReply = {
        refresh_token: "someone-elses",
        id_token: await idToken({ sub: "apple-other-person" }, "unused"),
      };
      const before = await stored(sub);
      const revokedBefore = revokeRequests.length;
      const response = await post({ authorizationCode: "code-2" }, cookie);
      expect(response.status).toBe(409);
      const after = await stored(sub);
      expect(after?.refresh_token).toBeNull();
      expect(after).toEqual(before);
      // The token Apple just issued for the code is not kept, so it is revoked
      // with the bundle ID that exchanged it.
      expect(revokeRequests.slice(revokedBefore)).toEqual([
        {
          client_id: "dev.crelo.kotoseto",
          token: "someone-elses",
          token_type_hint: "refresh_token",
        },
      ]);
    });

    it("answers 401 without a session and 400 for a bad body", async () => {
      const before = tokenRequests;
      expect((await post({ authorizationCode: "code-3" })).status).toBe(401);
      const { cookie } = await signedIn("apple-native-body");
      for (const body of [
        {},
        { authorizationCode: "" },
        { authorizationCode: "x".repeat(2049) },
        { authorizationCode: "ok", extra: 1 },
        { authorizationCode: 5 },
      ])
        expect((await post(body, cookie)).status).toBe(400);
      expect(tokenRequests).toBe(before);
    });

    it("answers 502 and stores nothing when Apple refuses the code", async () => {
      const sub = "apple-native-refused";
      const { cookie } = await signedIn(sub);
      tokenReply = null;
      const response = await post({ authorizationCode: "code-4" }, cookie);
      expect(response.status).toBe(502);
      expect((await stored(sub))?.refresh_token).toBeNull();
    });

    it("answers 401 and never calls Apple for a suspended user", async () => {
      const sub = "apple-native-suspended";
      const { user, cookie } = await signedIn(sub);
      await db
        .prepare("UPDATE user SET suspended_at=? WHERE id=?")
        .bind(Date.now(), user.id)
        .run();
      tokenReply = {
        refresh_token: "never-stored",
        id_token: await idToken({ sub }, "unused"),
      };
      const before = tokenRequests;
      const response = await post({ authorizationCode: "code-6" }, cookie);
      expect(response.status, await response.clone().text()).toBe(401);
      expect(await response.json()).toEqual({
        message: "ログインをやり直してください。",
      });
      expect(tokenRequests).toBe(before);
      expect((await stored(sub))?.refresh_token).toBeNull();
    });

    it("answers 404 when Apple is not configured", async () => {
      const response = await post(
        { authorizationCode: "code-5" },
        "x=1",
        mfOff,
      );
      expect(response.status).toBe(404);
    });
  });
});
