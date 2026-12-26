import { APIError } from "better-auth/api";
import { z } from "zod";
import { signingSecret } from "./secrets";

export interface EmailConfig {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_SECRETS?: string;
  RESEND_API_KEY?: string;
  AUTH_MAIL_FROM?: string;
  AUTH_EMAIL_ENABLED?: string;
}
export function confirmationEnabled(
  env: Pick<EmailConfig, "AUTH_EMAIL_ENABLED">,
) {
  return (
    env.AUTH_EMAIL_ENABLED !== undefined && env.AUTH_EMAIL_ENABLED !== "false"
  );
}
export function emailReady(
  env: Pick<
    EmailConfig,
    "RESEND_API_KEY" | "AUTH_MAIL_FROM" | "AUTH_EMAIL_ENABLED"
  >,
) {
  return Boolean(
    env.AUTH_EMAIL_ENABLED === "true" &&
      env.RESEND_API_KEY &&
      z.email().safeParse(env.AUTH_MAIL_FROM).success,
  );
}
export async function codeDigest(secret: string, value: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
// Count reservations, including uncertain delivery, to stay below Resend Free's
// daily quota. Recipient keys contain a keyed hash rather than an address.
// Every pool except login also stops at 70 of the shared 90 (the pool caps
// 30+15+25 for the anonymous-reachable pools, 20 for operator report notices
// and 10 for retention notices only bound each pool), so at least 20 of the 90
// always remain for verified users' login codes, whatever order the other
// pools fill in.
export type MailPool =
  | "login"
  | "signup"
  | "reset"
  | "invitation"
  | "report"
  | "retention";
const POOL_CAPS: Record<MailPool, number | null> = {
  login: null,
  signup: 30,
  reset: 15,
  invitation: 25,
  // Operator notices for user reports; sent to one fixed address, so callers
  // pass perRecipient:false and only the pool and service caps apply.
  report: 20,
  // Notices to project hosts from the daily maintenance; callers pass
  // perRecipient:false.
  retention: 10,
};
// Only login may use the last 20 of the shared daily 90.
const SERVICE_CAP = 90;
const SERVICE_CEILING: Record<MailPool, number> = {
  login: SERVICE_CAP,
  signup: SERVICE_CAP - 20,
  reset: SERVICE_CAP - 20,
  invitation: SERVICE_CAP - 20,
  report: SERVICE_CAP - 20,
  retention: SERVICE_CAP - 20,
};
export async function reserveMail(
  env: EmailConfig,
  email: string,
  now: number,
  pool: MailPool,
  // suppressed: no mail goes out (the recipient blocked the sender). The same
  // limits apply, so the sender sees the same answers, but on recipient keys of
  // their own that a login code for that address never uses.
  options: { perRecipient?: boolean; suppressed?: boolean } = {},
) {
  const perRecipient = options.perRecipient !== false;
  const scope = options.suppressed ? "recipient-suppressed" : "recipient";
  const recipient = perRecipient
    ? await codeDigest(signingSecret(env), `mail:${email.toLowerCase()}`)
    : "";
  const cap = POOL_CAPS[pool];
  const limits: (readonly [string, number, number])[] = [
    ...(perRecipient
      ? ([
          [`mail:${scope}:${recipient}:minute`, 60_000, 1],
          [`mail:${scope}:${recipient}:hour`, 3_600_000, 5],
        ] as const)
      : []),
    ...(cap === null
      ? []
      : ([[`mail:pool:${pool}:day`, 86_400_000, cap]] as const)),
    ["mail:service:day", 86_400_000, SERVICE_CEILING[pool]],
  ];
  // Every limit is checked and counted in one statement: either all counts go
  // up (each one was below its limit) or none does. A refused reservation so
  // never holds a slot, not even briefly, that a concurrent login code for the
  // same recipient, or anyone's under the shared daily total, could have used.
  // (SQLite reads the whole SELECT before inserting, because it reads the
  // table it inserts into.)
  const keys = limits.map(([prefix, window, max]) => ({
    key: `${prefix}:${Math.floor(now / window)}`,
    expiresAt: now + window * 2,
    max,
  }));
  const counted = await env.DB.prepare(
    `WITH wanted(key,expires_at,max) AS (VALUES ${keys.map(() => "(?,?,?)").join(",")})
    INSERT INTO request_limits(key,count,expires_at)
    SELECT key,1,expires_at FROM wanted
    WHERE NOT EXISTS(SELECT 1 FROM wanted w LEFT JOIN request_limits r ON r.key=w.key WHERE COALESCE(r.count,0)>=w.max)
    ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING key`,
  )
    .bind(...keys.flatMap(({ key, expiresAt, max }) => [key, expiresAt, max]))
    .all<{ key: string }>();
  if (counted.results.length !== keys.length)
    throw new APIError("TOO_MANY_REQUESTS", {
      message:
        "確認メールの送信回数が上限に達しました。時間をおいて再試行してください。",
    });
}
type AuthMail = { email: string; id: string } & (
  | { purpose: "confirmation"; code: string; pool: "login" | "signup" }
  | { purpose: "reset"; url: string }
);
export async function sendAuthEmail(env: EmailConfig, data: AuthMail) {
  if (!emailReady(env))
    throw new APIError("SERVICE_UNAVAILABLE", {
      message: "確認メールの送信設定が準備中です。",
    });
  z.email().parse(data.email);
  await reserveMail(
    env,
    data.email,
    Date.now(),
    data.purpose === "confirmation" ? data.pool : "reset",
  );
  const text =
    data.purpose === "confirmation"
      ? `コトセトの確認コードは ${data.code} です。\n\n登録・ログイン画面で入力してください。有効期限は5分です。\n心当たりがない場合は、このメールを破棄してください。`
      : `コトセトのパスワードを変更するには、次のリンクを開いてください。\n\n${data.url}\n\n有効期限は15分です。心当たりがない場合は、このメールを破棄してください。`;
  await deliverEmail(env, {
    email: data.email,
    id: data.id,
    subject:
      data.purpose === "confirmation"
        ? "コトセトの確認コード"
        : "コトセトのパスワード再設定",
    text,
  });
}

// Only server-created plain text and the fixed provider endpoint are accepted.
// Callers reserve the shared free-plan quota before delivery.
export async function deliverEmail(
  env: EmailConfig,
  data: { email: string; id: string; subject: string; text: string },
) {
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": data.id,
      },
      body: JSON.stringify({
        from: `コトセト <${env.AUTH_MAIL_FROM}>`,
        to: [data.email],
        subject: data.subject,
        text: data.text,
      }),
    });
  } catch {
    console.error(
      JSON.stringify({ event: "auth_email_failed", category: "transport" }),
    );
    throw new APIError("SERVICE_UNAVAILABLE", {
      message:
        "確認メールを送信できませんでした。時間をおいて再試行してください。",
    });
  }
  if (!response.ok) {
    console.error(
      JSON.stringify({
        event: "auth_email_failed",
        category: "provider",
        status: response.status,
      }),
    );
    throw new APIError("SERVICE_UNAVAILABLE", {
      message:
        "確認メールを送信できませんでした。時間をおいて再試行してください。",
    });
  }
}
