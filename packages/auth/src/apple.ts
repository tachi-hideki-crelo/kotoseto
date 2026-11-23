import { symmetricEncrypt } from "better-auth/crypto";
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import type { AuthConfig } from "./index";
import { tokenKey } from "./secrets";

export const APPLE_BUNDLE_ID = "dev.crelo.kotoseto";
const APPLE_ORIGIN = "https://appleid.apple.com";
const SECRET_LIFETIME = 3600;
const REUSE_MARGIN = 60;

export interface AppleConfig {
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  APPLE_SERVICE_ID?: string;
}

export function appleReady(env: AppleConfig): env is Required<AppleConfig> {
  return [
    env.APPLE_TEAM_ID,
    env.APPLE_KEY_ID,
    env.APPLE_PRIVATE_KEY,
    env.APPLE_SERVICE_ID,
  ].every((value) => typeof value === "string" && value.trim() !== "");
}

async function keyFingerprint(pem: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(pem),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const secrets = new Map<string, { jwt: string; exp: number }>();

export async function appleClientSecret(
  env: Required<AppleConfig>,
  clientId: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  // Every input of the JWT is part of the key, so replacing the private key or
  // team ID is picked up at once. The key holds only a SHA-256 fingerprint of
  // the private key, so a rotated PEM is not kept alive as a Map key.
  const fingerprint = await keyFingerprint(env.APPLE_PRIVATE_KEY);
  const cacheKey = `${env.APPLE_TEAM_ID}:${env.APPLE_KEY_ID}:${clientId}:${fingerprint}`;
  const cached = secrets.get(cacheKey);
  if (cached && cached.exp - now > REUSE_MARGIN) return cached.jwt;
  const key = await importPKCS8(
    env.APPLE_PRIVATE_KEY.replaceAll("\\n", "\n"),
    "ES256",
  );
  const exp = now + SECRET_LIFETIME;
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env.APPLE_KEY_ID })
    .setIssuer(env.APPLE_TEAM_ID)
    .setAudience(APPLE_ORIGIN)
    .setSubject(clientId)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(key);
  // Drop expired entries so replaced secrets do not pile up in the isolate.
  for (const [key, entry] of secrets) if (entry.exp <= now) secrets.delete(key);
  secrets.set(cacheKey, { jwt, exp });
  return jwt;
}

async function postForm(
  path: string,
  form: Record<string, string>,
  signal = AbortSignal.timeout(5000),
) {
  const response = await fetch(`${APPLE_ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    redirect: "manual",
    signal,
  });
  return response;
}

export async function exchangeAppleCode(
  env: Required<AppleConfig>,
  code: string,
): Promise<{ refreshToken: string; idToken: string; sub: string }> {
  const response = await postForm("/auth/token", {
    client_id: APPLE_BUNDLE_ID,
    client_secret: await appleClientSecret(env, APPLE_BUNDLE_ID),
    grant_type: "authorization_code",
    code,
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error("AppleExchangeFailed");
  }
  try {
    const data = (await response.json()) as {
      refresh_token?: unknown;
      id_token?: unknown;
    };
    if (
      typeof data.refresh_token !== "string" ||
      typeof data.id_token !== "string" ||
      !data.refresh_token ||
      !data.id_token
    )
      throw new Error();
    const { sub } = decodeJwt(data.id_token);
    if (typeof sub !== "string" || !sub) throw new Error();
    return { refreshToken: data.refresh_token, idToken: data.id_token, sub };
  } catch {
    throw new Error("AppleExchangeFailed");
  }
}

export async function revokeAppleToken(
  env: Required<AppleConfig>,
  input: {
    token: string;
    hint: "refresh_token" | "access_token";
    clientId: string;
    // Shared by a retry so both attempts stay within one time limit.
    signal?: AbortSignal;
  },
): Promise<void> {
  const response = await postForm(
    "/auth/revoke",
    {
      client_id: input.clientId,
      client_secret: await appleClientSecret(env, input.clientId),
      token: input.token,
      token_type_hint: input.hint,
    },
    input.signal,
  );
  await response.body?.cancel();
  if (response.status !== 200) throw new Error("RevokeRejected");
}

export function appleTokenAudience(idToken: string | null): string | null {
  if (!idToken) return null;
  try {
    const { aud } = decodeJwt(idToken);
    const first = Array.isArray(aud) ? aud[0] : aud;
    return typeof first === "string" && first ? first : null;
  } catch {
    return null;
  }
}

// Better Auth's ID-token sign-in keeps no refresh token, so the native app
// sends Apple's one-time authorization code here. The code is single-use and
// bound to the person's own Apple `sub`, so no extra CSRF token is needed.
export async function storeNativeAppleToken(
  env: AuthConfig & Required<AppleConfig>,
  userId: string,
  code: string,
): Promise<"stored" | "mismatch"> {
  const { refreshToken, idToken, sub } = await exchangeAppleCode(env, code);
  // A token that is not kept is revoked, best effort, with the bundle ID that
  // exchanged it: otherwise nothing could revoke it later. Log only the
  // event, never the error: it may hold token material.
  const discard = async () => {
    try {
      await revokeAppleToken(env, {
        token: refreshToken,
        hint: "refresh_token",
        clientId: APPLE_BUNDLE_ID,
      });
    } catch {
      console.warn(
        JSON.stringify({ event: "token_revoke_failed", provider: "apple" }),
      );
    }
  };
  let changes: number;
  try {
    const result = await env.DB.prepare(
      "UPDATE account SET refresh_token=?, id_token=?, updated_at=? WHERE user_id=? AND provider_id='apple' AND account_id=?",
    )
      .bind(
        await symmetricEncrypt({
          key: tokenKey(env),
          data: refreshToken,
        }),
        idToken,
        Date.now(),
        userId,
        sub,
      )
      .run();
    changes = result.meta.changes;
  } catch (error) {
    // Not stored, so it is not kept either.
    await discard();
    throw error;
  }
  if (changes > 0) return "stored";
  // The code was not this user's Apple account, so the token is not kept.
  await discard();
  return "mismatch";
}
