import { APIError } from "better-auth/api";
import { z } from "zod";

// Same header as TURNSTILE_HEADER in @taskroom/shared, which the clients send.
export const TURNSTILE_HEADER = "x-turnstile-token";
export const TURNSTILE_ACTION = "signup";
const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const resultSchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  "error-codes": z.array(z.string()).optional(),
});

export function turnstileEnabled(env: {
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}) {
  return !!(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}

// Email sign-ups must pass a Turnstile challenge served from APP_ORIGIN (the
// web form, or the page the native app shows in a WebView). Fails closed: an
// unreachable or malformed siteverify response rejects the sign-up.
export async function verifyTurnstile(
  env: { TURNSTILE_SECRET_KEY?: string; APP_ORIGIN: string },
  token: string | null | undefined,
  remoteIP: string | null | undefined,
) {
  if (!token || token.length > 2048)
    throw new APIError("BAD_REQUEST", {
      message:
        "ロボットではないことの確認を済ませてから登録してください。確認が表示されない場合は、アプリを最新の版に更新してください。",
    });
  let result: z.infer<typeof resultSchema>;
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET_KEY,
        response: token,
        ...(remoteIP ? { remoteip: remoteIP } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("TurnstileUnavailable");
    result = resultSchema.parse(await response.json());
  } catch {
    console.error(JSON.stringify({ event: "turnstile_unavailable" }));
    throw new APIError("SERVICE_UNAVAILABLE", {
      message:
        "ロボットではないことの確認ができませんでした。時間をおいてもう一度お試しください。",
    });
  }
  if (
    !result.success ||
    result.action !== TURNSTILE_ACTION ||
    result.hostname !== new URL(env.APP_ORIGIN).hostname
  ) {
    console.warn(
      JSON.stringify({
        event: "turnstile_rejected",
        codes: (result["error-codes"] ?? []).slice(0, 5),
      }),
    );
    throw new APIError("FORBIDDEN", {
      message:
        "ロボットではないことの確認が切れたか、通りませんでした。もう一度確認してから登録してください。",
    });
  }
}
