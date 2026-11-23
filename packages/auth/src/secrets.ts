import type { SecretConfig } from "better-auth/crypto";

// Secret rotation without losing stored data.
//
// BETTER_AUTH_SECRETS (optional) uses Better Auth's own format,
// "<version>:<secret>[,<version>:<secret>...]", current key first. When it is
// set, every signature (Better Auth's cookies and state, and the app's own
// HMACs below) uses the current key, so anything signed with an older key
// stops verifying. BETTER_AUTH_SECRET then only decrypts OAuth tokens that
// were stored before the first rotation (bare-hex payloads); tokens stored
// after it carry a "$ba$<version>$" envelope and are decrypted with that
// version. Without BETTER_AUTH_SECRETS, BETTER_AUTH_SECRET does everything,
// as before.
export interface SecretEnv {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_SECRETS?: string;
}
export interface VersionedSecret {
  version: number;
  value: string;
}

const MIN_SECRET_LENGTH = 32;

// Empty when unset. Null when set but malformed (a blank value included,
// which Better Auth's own BETTER_AUTH_SECRETS reading also rejects), so
// callers fail closed instead of silently signing with the old key.
function parseSecrets(raw: string | undefined): VersionedSecret[] | null {
  if (raw === undefined) return [];
  if (raw.trim() === "") return null;
  const seen = new Set<number>();
  const secrets: VersionedSecret[] = [];
  for (const entry of raw.split(",")) {
    const colon = entry.indexOf(":");
    if (colon === -1) return null;
    const versionText = entry.slice(0, colon).trim();
    const value = entry.slice(colon + 1).trim();
    if (!/^\d+$/.test(versionText)) return null;
    const version = Number(versionText);
    if (seen.has(version) || value.length < MIN_SECRET_LENGTH) return null;
    seen.add(version);
    secrets.push({ version, value });
  }
  return secrets;
}

// Whether the configured secrets can be used at all.
export function authSecretReady(env: Partial<SecretEnv>): boolean {
  if (
    !env.BETTER_AUTH_SECRET ||
    env.BETTER_AUTH_SECRET.length < MIN_SECRET_LENGTH
  )
    return false;
  return parseSecrets(env.BETTER_AUTH_SECRETS) !== null;
}

// The versioned secrets for Better Auth's `secrets` option, or undefined when
// no rotation has happened.
export function rotatedSecrets(env: SecretEnv): VersionedSecret[] | undefined {
  const secrets = parseSecrets(env.BETTER_AUTH_SECRETS);
  if (secrets === null) throw new Error("BETTER_AUTH_SECRETS is malformed");
  return secrets.length ? secrets : undefined;
}

// The key every new signature and HMAC uses.
export function signingSecret(env: SecretEnv): string {
  return rotatedSecrets(env)?.[0]?.value ?? env.BETTER_AUTH_SECRET;
}

// The key for symmetricEncrypt / symmetricDecrypt, matching what Better Auth
// uses for account.encryptOAuthTokens.
export function tokenKey(env: SecretEnv): string | SecretConfig {
  const secrets = rotatedSecrets(env);
  const current = secrets?.[0];
  if (!secrets || !current) return env.BETTER_AUTH_SECRET;
  return {
    keys: new Map(secrets.map(({ version, value }) => [version, value])),
    currentVersion: current.version,
    legacySecret: env.BETTER_AUTH_SECRET,
  };
}
