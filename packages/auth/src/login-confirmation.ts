import { APIError } from "better-auth/api";
import { codeDigest, type EmailConfig, sendAuthEmail } from "./email";

export interface ConfirmationIdentity {
  sessionId: string;
  userId: string;
  email: string;
}
export const CONFIRMATION_WINDOW = 15 * 60_000;
// Outcome-only log so a stuck login can be traced without codes, ids or addresses.
export function logConfirmation(action: string, outcome: string) {
  console.warn(JSON.stringify({ event: "auth_confirmation", action, outcome }));
}
async function sessionStatus(env: EmailConfig, identity: ConfirmationIdentity) {
  const row = await env.DB.prepare(
    "SELECT email_confirmed AS confirmed FROM session WHERE id=? AND user_id=? AND expires_at>? AND (email_confirmed=1 OR created_at>?)",
  )
    .bind(
      identity.sessionId,
      identity.userId,
      Date.now(),
      Date.now() - CONFIRMATION_WINDOW,
    )
    .first<{ confirmed: number }>();
  if (!row)
    throw new APIError("UNAUTHORIZED", {
      message: "ログインをやり直してください。",
    });
  return row.confirmed === 1;
}
export async function confirmationStatus(
  env: EmailConfig,
  identity: ConfirmationIdentity,
) {
  const confirmed = await sessionStatus(env, identity);
  const row = await env.DB.prepare(
    "SELECT sent_at AS sentAt, delivered FROM login_confirmation_challenges WHERE session_id=?",
  )
    .bind(identity.sessionId)
    .first<{ sentAt: number; delivered: number }>();
  const [name, domain] = identity.email.split("@");
  return {
    required: !confirmed,
    email: `${name?.slice(0, 2)}***@${domain}`,
    delivered: row?.delivered === 1,
    retryAfter: row
      ? Math.max(0, Math.ceil((row.sentAt + 60_000 - Date.now()) / 1000))
      : 0,
  };
}
function randomCode() {
  const values = new Uint32Array(1);
  do {
    crypto.getRandomValues(values);
  } while (values[0] >= 4_294_000_000);
  return String(values[0] % 1_000_000).padStart(6, "0");
}
// Accounts can be created anonymously (email) or cheaply (Google, which marks
// the email verified), so a code draws from the capped sign-up pool until the
// account is a returning one: verified, and either older than a day or holding
// a session that already passed a code. Returning users keep the login reserve.
export async function confirmationPool(
  env: Pick<EmailConfig, "DB">,
  userId: string,
  now: number,
): Promise<"login" | "signup"> {
  const returning = await env.DB.prepare(
    "SELECT 1 FROM user u WHERE u.id=? AND u.email_verified=1 AND (u.created_at<=? OR EXISTS(SELECT 1 FROM session s WHERE s.user_id=u.id AND s.email_confirmed=1))",
  )
    .bind(userId, now - 86_400_000)
    .first();
  return returning ? "login" : "signup";
}
export async function sendLoginConfirmation(
  env: EmailConfig,
  identity: ConfirmationIdentity,
) {
  const status = await confirmationStatus(env, identity);
  if (!status.required || status.retryAfter > 0) {
    logConfirmation(
      "send",
      status.required ? "skipped_cooldown" : "skipped_confirmed",
    );
    return { ...status, sent: false };
  }
  const previous = await env.DB.prepare(
    "SELECT nonce,code_hash AS hash,attempts,expires_at AS expiresAt FROM login_confirmation_challenges WHERE session_id=? AND delivered=1",
  )
    .bind(identity.sessionId)
    .first<{
      nonce: string;
      hash: string;
      attempts: number;
      expiresAt: number;
    }>();
  const now = Date.now(),
    nonce = crypto.randomUUID(),
    code = randomCode();
  const hash = await codeDigest(
    env.BETTER_AUTH_SECRET,
    `${identity.sessionId}:${nonce}:${code}`,
  );
  const pool = await confirmationPool(env, identity.userId, now);
  const reserved =
    await env.DB.prepare(`INSERT INTO login_confirmation_challenges(session_id,nonce,code_hash,attempts,delivered,sent_at,expires_at)
    SELECT ?,?,?,0,0,?,? WHERE EXISTS(SELECT 1 FROM session WHERE id=? AND user_id=? AND email_confirmed=0 AND expires_at>? AND created_at>?)
    ON CONFLICT(session_id) DO UPDATE SET nonce=excluded.nonce,code_hash=excluded.code_hash,attempts=0,delivered=0,sent_at=excluded.sent_at,expires_at=excluded.expires_at WHERE login_confirmation_challenges.sent_at<=? RETURNING nonce`)
      .bind(
        identity.sessionId,
        nonce,
        hash,
        now,
        now + 300_000,
        identity.sessionId,
        identity.userId,
        now,
        now - CONFIRMATION_WINDOW,
        now - 60_000,
      )
      .first<{ nonce: string }>();
  if (!reserved) {
    logConfirmation("send", "skipped_ineligible");
    return { ...(await confirmationStatus(env, identity)), sent: false };
  }
  try {
    await sendAuthEmail(env, {
      email: identity.email,
      purpose: "confirmation",
      code,
      id: nonce,
      pool,
    });
  } catch (cause) {
    logConfirmation(
      "send",
      cause instanceof APIError ? `failed_${cause.statusCode}` : "failed",
    );
    // The new code was never delivered. Put the previous one back so the mail
    // already in the user's inbox keeps working; the cooldown still applies.
    if (previous && previous.expiresAt > Date.now() && previous.attempts < 5)
      await env.DB.prepare(
        "UPDATE login_confirmation_challenges SET nonce=?,code_hash=?,attempts=?,delivered=1,expires_at=? WHERE session_id=? AND nonce=?",
      )
        .bind(
          previous.nonce,
          previous.hash,
          previous.attempts,
          previous.expiresAt,
          identity.sessionId,
          nonce,
        )
        .run();
    throw cause;
  }
  await env.DB.prepare(
    "UPDATE login_confirmation_challenges SET delivered=1 WHERE session_id=? AND nonce=?",
  )
    .bind(identity.sessionId, nonce)
    .run();
  logConfirmation("send", "sent");
  return { ...(await confirmationStatus(env, identity)), sent: true };
}
function equalDigest(a: string, b: string) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++)
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
export async function verifyLoginConfirmation(
  env: EmailConfig,
  identity: ConfirmationIdentity,
  code: string,
) {
  let alreadyConfirmed: boolean;
  try {
    alreadyConfirmed = await sessionStatus(env, identity);
  } catch (cause) {
    logConfirmation("verify", "session_invalid");
    throw cause;
  }
  if (alreadyConfirmed) return { confirmed: true };
  const now = Date.now();
  const row = await env.DB.prepare(
    `UPDATE login_confirmation_challenges SET attempts=attempts+1 WHERE session_id=? AND attempts<5 AND delivered=1 AND expires_at>? AND EXISTS(SELECT 1 FROM session WHERE id=? AND user_id=? AND email_confirmed=0 AND expires_at>? AND created_at>?) RETURNING nonce,code_hash AS hash`,
  )
    .bind(
      identity.sessionId,
      now,
      identity.sessionId,
      identity.userId,
      now,
      now - CONFIRMATION_WINDOW,
    )
    .first<{ nonce: string; hash: string }>();
  const invalid = () =>
    new APIError("BAD_REQUEST", {
      message:
        "コードが違うか、有効期限・入力回数の上限を過ぎています。新しいコードを送信してください。",
    });
  if (!row) {
    logConfirmation("verify", "no_open_challenge");
    throw invalid();
  }
  const actual = await codeDigest(
    env.BETTER_AUTH_SECRET,
    `${identity.sessionId}:${row.nonce}:${code}`,
  );
  if (!equalDigest(actual, row.hash)) {
    logConfirmation("verify", "mismatch");
    throw invalid();
  }
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE session SET email_confirmed=1 WHERE id=? AND user_id=? AND expires_at>? AND created_at>? AND email_confirmed=0 AND EXISTS(SELECT 1 FROM login_confirmation_challenges WHERE session_id=? AND nonce=? AND delivered=1 AND expires_at>? AND attempts<=5)`,
    ).bind(
      identity.sessionId,
      identity.userId,
      now,
      now - CONFIRMATION_WINDOW,
      identity.sessionId,
      row.nonce,
      now,
    ),
    env.DB.prepare(
      `UPDATE user SET email_verified=1 WHERE id=? AND EXISTS(SELECT 1 FROM session JOIN login_confirmation_challenges c ON c.session_id=session.id WHERE session.id=? AND session.user_id=user.id AND session.email_confirmed=1 AND c.nonce=?)`,
    ).bind(identity.userId, identity.sessionId, row.nonce),
    env.DB.prepare(
      "DELETE FROM login_confirmation_challenges WHERE session_id=? AND nonce=? AND EXISTS(SELECT 1 FROM session WHERE id=? AND email_confirmed=1)",
    ).bind(identity.sessionId, row.nonce, identity.sessionId),
  ]);
  if (!result[0].meta.changes && !(await sessionStatus(env, identity)))
    throw invalid();
  logConfirmation("verify", "confirmed");
  return { confirmed: true };
}
