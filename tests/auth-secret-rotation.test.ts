import { readdir, readFile } from "node:fs/promises";
import {
  makeSignature,
  symmetricDecrypt,
  symmetricEncrypt,
} from "better-auth/crypto";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { plainToken } from "../packages/api/src/account";
import {
  authSecretReady,
  rotatedSecrets,
  signingSecret,
  tokenKey,
} from "../packages/auth/src/secrets";

const OLD = "test-only-old-auth-secret-not-used-in-any-deployment";
const NEW = "test-only-new-auth-secret-not-used-in-any-deployment";
const origin = "https://taskroom.example.test";
const rotated = { BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: `2:${NEW}` };

describe("auth secret configuration", () => {
  it("keeps using BETTER_AUTH_SECRET for everything until a rotation", () => {
    const env = { BETTER_AUTH_SECRET: OLD };
    expect(authSecretReady(env)).toBe(true);
    expect(rotatedSecrets(env)).toBeUndefined();
    expect(signingSecret(env)).toBe(OLD);
    expect(tokenKey(env)).toBe(OLD);
    expect(rotatedSecrets({ ...env, BETTER_AUTH_SECRETS: " " })).toBe(
      undefined,
    );
  });

  it("signs with the first rotated secret and keeps the old one for decryption", () => {
    expect(authSecretReady(rotated)).toBe(true);
    expect(rotatedSecrets(rotated)).toEqual([{ version: 2, value: NEW }]);
    expect(signingSecret(rotated)).toBe(NEW);
    expect(tokenKey(rotated)).toEqual({
      keys: new Map([[2, NEW]]),
      currentVersion: 2,
      legacySecret: OLD,
    });
    const twice = {
      BETTER_AUTH_SECRET: OLD,
      BETTER_AUTH_SECRETS: `3:${"n".repeat(40)}, 2:${NEW}`,
    };
    expect(signingSecret(twice)).toBe("n".repeat(40));
  });

  it.each([
    NEW,
    `x:${NEW}`,
    "2:too-short",
    `2:${NEW},2:${"n".repeat(40)}`,
    `2:${NEW},`,
  ])("fails closed on a malformed BETTER_AUTH_SECRETS (%s)", (value) => {
    const env = { BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: value };
    expect(authSecretReady(env)).toBe(false);
    expect(() => signingSecret(env)).toThrow("BETTER_AUTH_SECRETS");
  });

  it("refuses a short BETTER_AUTH_SECRET even after a rotation", () => {
    expect(
      authSecretReady({ BETTER_AUTH_SECRET: "short", BETTER_AUTH_SECRETS: "" }),
    ).toBe(false);
    expect(authSecretReady({ ...rotated, BETTER_AUTH_SECRET: "short" })).toBe(
      false,
    );
  });

  it("decrypts tokens stored before the rotation and envelopes new ones", async () => {
    const before = await symmetricEncrypt({ key: OLD, data: "refresh-old" });
    expect(
      await symmetricDecrypt({ key: tokenKey(rotated), data: before }),
    ).toBe("refresh-old");
    const after = await symmetricEncrypt({
      key: tokenKey(rotated),
      data: "refresh-new",
    });
    expect(after.startsWith("$ba$2$")).toBe(true);
    expect(
      await symmetricDecrypt({ key: tokenKey(rotated), data: after }),
    ).toBe("refresh-new");
    // The old key alone cannot read what the new key wrote.
    await expect(
      symmetricDecrypt({ key: OLD, data: after.slice("$ba$2$".length) }),
    ).rejects.toThrow();
  });
});

describe("stored OAuth tokens read for revocation", () => {
  it("reads plain, pre-rotation and post-rotation tokens", async () => {
    const before = await symmetricEncrypt({ key: OLD, data: "refresh-old" });
    const after = await symmetricEncrypt({
      key: tokenKey(rotated),
      data: "refresh-new",
    });
    expect(await plainToken({ BETTER_AUTH_SECRET: OLD }, before)).toBe(
      "refresh-old",
    );
    expect(await plainToken(rotated, before)).toBe("refresh-old");
    expect(await plainToken(rotated, after)).toBe("refresh-new");
    // Rows from before encryption was turned on are used as they are.
    expect(await plainToken(rotated, "ya29.plain-token")).toBe(
      "ya29.plain-token",
    );
  });
});

describe("Better Auth after a secret rotation", () => {
  let mf: Miniflare, db: D1Database;
  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(''); } };",
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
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

  async function auth(secrets: Record<string, string>) {
    const { createAuth } = await import("../packages/auth/src/index");
    const { createDb } = await import("../packages/db/src/index");
    const env = {
      DB: db,
      APP_ENV: "production",
      APP_ORIGIN: origin,
      BETTER_AUTH_SECRET: OLD,
      ...secrets,
    };
    return createAuth(env, createDb(env as never));
  }
  async function sessionCookie(token: string, secret: string) {
    const signed = `${token}.${await makeSignature(token, secret)}`;
    return `__Secure-better-auth.session_token=${encodeURIComponent(signed)}`;
  }

  it("signs with the new key and still decrypts tokens Better Auth stored with the old one", async () => {
    const context = await (await auth(rotated)).$context;
    expect(context.secret).toBe(NEW);
    const before = await symmetricEncrypt({ key: OLD, data: "google-refresh" });
    expect(
      await symmetricDecrypt({ key: context.secretConfig, data: before }),
    ).toBe("google-refresh");
  });

  it("stops accepting session cookies signed with the old key", async () => {
    const token = crypto.randomUUID();
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO session(id,expires_at,token,updated_at,user_id) VALUES(?,?,?,?,?)",
      )
      .bind(crypto.randomUUID(), now + 86_400_000, token, now, "demo-owner")
      .run();
    const oldCookie = await sessionCookie(token, OLD);
    const newCookie = await sessionCookie(token, NEW);
    const get = async (secrets: Record<string, string>, cookie: string) =>
      (await auth(secrets)).api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });

    expect((await get({}, oldCookie))?.user.id).toBe("demo-owner");
    expect(await get(rotated, oldCookie)).toBeNull();
    expect((await get(rotated, newCookie))?.user.id).toBe("demo-owner");
  });
});
