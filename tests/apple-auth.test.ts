import {
  decodeJwt,
  decodeProtectedHeader,
  importSPKI,
  jwtVerify,
  SignJWT,
} from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  APPLE_BUNDLE_ID,
  appleClientSecret,
  appleReady,
  appleTokenAudience,
  exchangeAppleCode,
  revokeAppleToken,
  storeNativeAppleToken,
} from "../packages/auth/src/apple";

const base64 = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));
let privatePem = "";
let publicPem = "";
let counter = 0;
const config = () => ({
  APPLE_TEAM_ID: "TEAM123456",
  // A distinct key ID per test keeps the module-level secret cache isolated.
  APPLE_KEY_ID: `KEY${++counter}`,
  APPLE_PRIVATE_KEY: privatePem,
  APPLE_SERVICE_ID: "dev.crelo.service",
});

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const wrap = (label: string, body: ArrayBuffer) =>
    `-----BEGIN ${label}-----\n${base64(body)
      .match(/.{1,64}/g)
      ?.join("\n")}\n-----END ${label}-----`;
  privatePem = wrap(
    "PRIVATE KEY",
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  publicPem = wrap(
    "PUBLIC KEY",
    await crypto.subtle.exportKey("spki", pair.publicKey),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("appleReady", () => {
  it("requires all four values", () => {
    expect(appleReady(config())).toBe(true);
    for (const key of Object.keys(config()) as (keyof ReturnType<
      typeof config
    >)[]) {
      expect(appleReady({ ...config(), [key]: undefined })).toBe(false);
      expect(appleReady({ ...config(), [key]: "  " })).toBe(false);
    }
  });
});

describe("appleClientSecret", () => {
  it("signs an ES256 JWT with the Apple claims", async () => {
    const env = config();
    const jwt = await appleClientSecret(env, "client.a", 1_000_000);
    expect(decodeProtectedHeader(jwt)).toMatchObject({
      alg: "ES256",
      kid: env.APPLE_KEY_ID,
    });
    const { payload } = await jwtVerify(
      jwt,
      await importSPKI(publicPem, "ES256"),
      {
        currentDate: new Date(1_000_000 * 1000 + 1000),
      },
    );
    expect(payload).toMatchObject({
      iss: env.APPLE_TEAM_ID,
      aud: "https://appleid.apple.com",
      sub: "client.a",
    });
    expect(payload.exp! - payload.iat!).toBe(3600);
  });

  it("caches per client ID and renews near expiry", async () => {
    const env = config();
    const first = await appleClientSecret(env, "client.a", 2_000_000);
    expect(await appleClientSecret(env, "client.a", 2_000_000 + 1800)).toBe(
      first,
    );
    expect(await appleClientSecret(env, "client.a", 2_000_000 + 3550)).not.toBe(
      first,
    );
    const other = await appleClientSecret(env, "client.b", 2_000_000);
    expect(decodeJwt(other).sub).toBe("client.b");
    expect(other).not.toBe(first);
  });

  it("does not serve a cached secret after the private key is replaced", async () => {
    const env = config();
    const first = await appleClientSecret(env, "client.a", 2_500_000);
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const wrap = (label: string, body: ArrayBuffer) =>
      `-----BEGIN ${label}-----\n${base64(body)
        .match(/.{1,64}/g)
        ?.join("\n")}\n-----END ${label}-----`;
    const newPrivate = wrap(
      "PRIVATE KEY",
      await crypto.subtle.exportKey("pkcs8", pair.privateKey),
    );
    const newPublic = wrap(
      "PUBLIC KEY",
      await crypto.subtle.exportKey("spki", pair.publicKey),
    );
    const second = await appleClientSecret(
      { ...env, APPLE_PRIVATE_KEY: newPrivate },
      "client.a",
      2_500_000 + 10,
    );
    expect(second).not.toBe(first);
    await jwtVerify(second, await importSPKI(newPublic, "ES256"), {
      currentDate: new Date(2_500_000 * 1000 + 11_000),
    });
  });

  it("accepts a key written with literal \\n sequences", async () => {
    const env = {
      ...config(),
      APPLE_PRIVATE_KEY: privatePem.replaceAll("\n", "\\n"),
    };
    const jwt = await appleClientSecret(env, "client.a", 3_000_000);
    await jwtVerify(jwt, await importSPKI(publicPem, "ES256"), {
      currentDate: new Date(3_000_000 * 1000 + 1000),
    });
  });
});

const idToken = (claims: Record<string, unknown>) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode("x".repeat(32)));

describe("exchangeAppleCode", () => {
  it("posts the code and returns the tokens", async () => {
    const env = config();
    const token = await idToken({ sub: "apple-sub-1", aud: APPLE_BUNDLE_ID });
    const fetchMock = vi.fn(async () =>
      Response.json({ refresh_token: "r1", id_token: token }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await exchangeAppleCode(env, "code-1");
    expect(result).toEqual({
      refreshToken: "r1",
      idToken: token,
      sub: "apple-sub-1",
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://appleid.apple.com/auth/token");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    const body = new URLSearchParams(init.body as string);
    expect(body.get("client_id")).toBe(APPLE_BUNDLE_ID);
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-1");
    expect(decodeJwt(body.get("client_secret")!).sub).toBe(APPLE_BUNDLE_ID);
  });

  it("rejects on a 400 reply or a missing field", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    );
    await expect(exchangeAppleCode(config(), "c")).rejects.toThrow(
      "AppleExchangeFailed",
    );
    vi.stubGlobal("fetch", async () => Response.json({ id_token: "x.y.z" }));
    await expect(exchangeAppleCode(config(), "c")).rejects.toThrow(
      "AppleExchangeFailed",
    );
  });
});

describe("revokeAppleToken", () => {
  const input = {
    token: "t1",
    hint: "refresh_token" as const,
    clientId: "client.a",
  };
  it("posts the revoke form", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await revokeAppleToken(config(), input);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://appleid.apple.com/auth/revoke");
    expect(init.redirect).toBe("manual");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("client_id")).toBe("client.a");
    expect(body.get("token")).toBe("t1");
    expect(body.get("token_type_hint")).toBe("refresh_token");
    expect(decodeJwt(body.get("client_secret")!).sub).toBe("client.a");
  });
  it("rejects on a 400 reply", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
    await expect(revokeAppleToken(config(), input)).rejects.toThrow(
      "RevokeRejected",
    );
  });
});

describe("storeNativeAppleToken", () => {
  it("logs only the event when revoking a mismatched code's token fails", async () => {
    const token = await idToken({ sub: "someone-else", aud: APPLE_BUNDLE_ID });
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/auth/token")
        ? Response.json({ refresh_token: "secret-refresh", id_token: token })
        : new Response(null, { status: 400 }),
    );
    // No account row matched this user and sub.
    const DB = {
      prepare: () => ({
        bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }),
      }),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const env = {
        ...config(),
        DB,
        BETTER_AUTH_SECRET: "x".repeat(32),
      } as unknown as Parameters<typeof storeNativeAppleToken>[0];
      await expect(storeNativeAppleToken(env, "user-1", "code")).resolves.toBe(
        "mismatch",
      );
      expect(warn.mock.calls).toEqual([
        [JSON.stringify({ event: "token_revoke_failed", provider: "apple" })],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("storeNativeAppleToken when saving fails", () => {
  it("revokes the exchanged token and rethrows", async () => {
    const token = await idToken({ sub: "apple-sub-9", aud: APPLE_BUNDLE_ID });
    const revoked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/token"))
        return Response.json({
          refresh_token: "kept-nowhere",
          id_token: token,
        });
      revoked.push(new URLSearchParams(init.body as string).get("token") ?? "");
      return new Response(null, { status: 200 });
    });
    const failure = new Error("D1 unavailable");
    const DB = {
      prepare: () => ({
        bind: () => ({
          run: async () => {
            throw failure;
          },
        }),
      }),
    };
    const env = {
      ...config(),
      DB,
      BETTER_AUTH_SECRET: "x".repeat(32),
    } as unknown as Parameters<typeof storeNativeAppleToken>[0];
    await expect(storeNativeAppleToken(env, "user-1", "code")).rejects.toBe(
      failure,
    );
    expect(revoked).toEqual(["kept-nowhere"]);
  });
});

describe("appleTokenAudience", () => {
  it("reads aud, first element of an array, else null", async () => {
    expect(appleTokenAudience(await idToken({ aud: "a.b" }))).toBe("a.b");
    expect(appleTokenAudience(await idToken({ aud: ["a.b", "c"] }))).toBe(
      "a.b",
    );
    expect(appleTokenAudience(await idToken({}))).toBeNull();
    expect(appleTokenAudience(null)).toBeNull();
    expect(appleTokenAudience("garbage")).toBeNull();
  });
});
