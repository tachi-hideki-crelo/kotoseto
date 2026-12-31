import { ORPCError, onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { closeDueBilling, resyncBilling } from "@taskroom/api/billing";
import type { Env } from "@taskroom/api/context";
import { dispatchDueCalendars } from "@taskroom/api/google-calendar";
import { readWidgets } from "@taskroom/api/mobile";
import { parseNativeRelease } from "@taskroom/api/native-release";
import { appRouter } from "@taskroom/api/routers/index";
import { member } from "@taskroom/api/services";
import {
  readWidgetCalendar,
  readWidgetDay,
  widgetCalendarInput,
  widgetDayInput,
} from "@taskroom/api/widget-calendar";
import {
  completeWidgetTask,
  revokeWidgetKey,
  widgetCompletionSchema,
  widgetRefreshMinutes,
  widgetSlotsInput,
} from "@taskroom/api/widget-key";
import {
  appleClientSecret,
  appleReady,
  authSecretReady,
  createAuth,
  SUSPENDED_MESSAGE,
} from "@taskroom/auth";
import { storeNativeAppleToken } from "@taskroom/auth/apple";
import { emailReady } from "@taskroom/auth/email";
import {
  confirmationStatus,
  logConfirmation,
  sendLoginConfirmation,
  verifyLoginConfirmation,
} from "@taskroom/auth/login-confirmation";
import { createDb } from "@taskroom/db";
import { idSchema, planLimitErrorData } from "@taskroom/shared";
import { APIError } from "better-auth/api";
import { Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ZodError, z } from "zod";
import { cleanupDeletedFiles } from "./file-deletions";
import { download, upload } from "./files";
import { dailyMaintenance, reminders, weeklyBackup } from "./jobs";
import { downloadNativeApk } from "./native-apk";
import { downloadAvatar, uploadAvatar } from "./profile-avatars";
import { dispatchPush } from "./push";
import { generateRecurringTasks } from "./recurring";
import { revenueCatWebhook } from "./revenuecat-webhook";
import {
  contextFor,
  DEV_USER_IDS,
  isLocal,
  rateLimit,
  validOrigin,
  widgetContextFor,
} from "./security";

export { SyncRoom } from "./sync";

// Apple's web sign-in (responseMode form_post) posts its result from Apple's
// page: Origin is Apple's, or "null" when the browser hides it. Only that one
// POST skips the origin check; Better Auth answers it with nothing but a
// redirect to the GET callback, where its state cookie and PKCE checks apply.
// The rate limit and body limit still apply. A missing Origin is judged by
// validOrigin as everywhere else. Apple always posts an HTML form, so any
// other content type keeps the origin check.
const APPLE_FORM_POST_ORIGINS = ["https://appleid.apple.com", "null"];
function appleFormPost(request: Request, path: string, env: Env) {
  return (
    request.method === "POST" &&
    path === "/api/auth/callback/apple" &&
    appleReady(env) &&
    APPLE_FORM_POST_ORIGINS.includes(request.headers.get("Origin") ?? "") &&
    request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() ===
      "application/x-www-form-urlencoded"
  );
}

// RevenueCat posts from its own servers, all from a few addresses. Only that
// one POST skips the origin check and the rate limit; it reads nothing before
// its Authorization header matches, and caps its own body.
function revenueCatPost(request: Request, path: string) {
  return request.method === "POST" && path === "/api/webhooks/revenuecat";
}

let appleSecretFailureLoggedAt = Number.NEGATIVE_INFINITY;

const app = new Hono<{ Bindings: Env }>();
app.use("*", async (c, next) => {
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  await next();
});
app.use("/api/*", async (c, next) => {
  // 検索エンジンは画面の表示に必要なAPI呼び出しを robots.txt で禁止されると、画面がエラー表示になる。
  // robots.txt では許可し、APIの応答自体をインデックス対象から外す。
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  const publicApkHead =
    c.req.method === "HEAD" && c.req.path.startsWith("/api/native/apk/");
  const protectedRequest =
    ((c.req.method !== "GET" && !publicApkHead) ||
      Boolean(c.req.header("Upgrade"))) &&
    !revenueCatPost(c.req.raw, c.req.path);
  if (
    protectedRequest &&
    !appleFormPost(c.req.raw, c.req.path, c.env) &&
    !validOrigin(c.req.raw, c.env)
  )
    return c.json({ message: "許可されていない送信元です" }, 403);
  if (protectedRequest) {
    const syncHandshake =
      c.req.method === "GET" &&
      c.req.path === "/api/sync" &&
      c.req.header("Upgrade")?.toLowerCase() === "websocket";
    await rateLimit(
      c.req.raw,
      c.env,
      undefined,
      syncHandshake ? "sync-ip" : "requests",
    );
  }
  await next();
});
// Keep the larger bounded payload exclusive to layout saves; all other RPC
// limits stay intact.
const layoutBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) =>
    c.json({ message: "送信データのサイズが上限を超えています" }, 413),
});
const rpcBodyLimit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) =>
    c.json({ message: "送信データのサイズが上限を超えています" }, 413),
});
app.use("/api/rpc/*", (c, next) =>
  (c.req.path === "/api/rpc/layout/save" ? layoutBodyLimit : rpcBodyLimit)(
    c,
    next,
  ),
);
app.use("/api/auth/*", bodyLimit({ maxSize: 32 * 1024 }));
app.get("/api/config", (c) =>
  c.json({
    local: isLocal(c.req.raw, c.env),
    googleReady: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
    appleReady: appleReady(c.env),
    emailReady: emailReady(c.env),
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
  }),
);
app.post("/api/webhooks/revenuecat", async (c) => {
  const response = await revenueCatWebhook(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  // Returned as it is, the response would lose the headers set above.
  return c.newResponse(response.body, response);
});
app.post("/api/dev/session", async (c) => {
  if (!isLocal(c.req.raw, c.env)) return c.json({ message: "Not found" }, 404);
  const body = await c.req.json<{ userId: string }>();
  if (![...DEV_USER_IDS, "logged-out"].includes(body.userId))
    return c.json({ message: "Invalid user" }, 400);
  c.header(
    "Set-Cookie",
    `taskroom_dev=${body.userId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
  );
  return c.json({ success: true });
});
app.get("/api/native/release", (c) => {
  const release = parseNativeRelease(c.env.ANDROID_RELEASE);
  // v1/v2 APKs have an Expo-only or outdated direct-download validator.
  // Only offer direct downloads to clients built with the verified v3 policy.
  return c.json({
    release:
      c.req.query("v") === "3" ||
      release?.downloadUrl.startsWith("https://expo.dev/")
        ? release
        : null,
  });
});
app.on(["GET", "HEAD"], "/api/native/apk/:version/:file", (c) =>
  downloadNativeApk(c.req.raw, c.env),
);
app.get("/api/native/widgets/:slot/calendar", async (c) => {
  const context = await contextFor(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  await rateLimit(c.req.raw, c.env);
  const input = widgetCalendarInput.parse({
    slot: c.req.param("slot"),
    month: c.req.query("month"),
  });
  return c.json(await readWidgetCalendar(context, input));
});
app.get("/api/native/widgets/:slot/day", async (c) => {
  const context = await contextFor(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  await rateLimit(c.req.raw, c.env);
  const updatedAt = c.req.query("updatedAt"),
    id = c.req.query("id");
  const input = widgetDayInput.parse({
    slot: c.req.param("slot"),
    date: c.req.query("date"),
    ...(updatedAt || id ? { cursor: { updatedAt, id } } : {}),
  });
  return c.json(await readWidgetDay(context, input));
});
// What the home screen widget asks for by itself, with its own key.
const widgetContext = (c: HonoContext<{ Bindings: Env }>) =>
  widgetContextFor(c.req.raw, c.env, (p) => c.executionCtx.waitUntil(p));
app.get("/api/native/widget/content", async (c) => {
  const { context } = await widgetContext(c);
  const slots = widgetSlotsInput.parse(c.req.query("slots"));
  return c.json({
    ...(await readWidgets(context, slots)),
    refreshAfterMinutes: widgetRefreshMinutes(c.env),
  });
});
app.get("/api/native/widget/calendar", async (c) => {
  const { context } = await widgetContext(c);
  const input = widgetCalendarInput.parse({
    slot: c.req.query("slot"),
    month: c.req.query("month"),
  });
  return c.json(await readWidgetCalendar(context, input));
});
app.post(
  "/api/native/widget/complete",
  bodyLimit({
    maxSize: 1024,
    onError: (c) =>
      c.json({ message: "送信データのサイズが上限を超えています" }, 413),
  }),
  async (c) => {
    const { context } = await widgetContext(c);
    const input = widgetCompletionSchema.parse(await c.req.json());
    return c.json(await completeWidgetTask(context, input));
  },
);
// The app gives the key up on sign out, also when its login has expired.
app.delete("/api/native/widget/key", async (c) => {
  const { keyId } = await widgetContext(c);
  await revokeWidgetKey(c.env, keyId);
  return c.json({ success: true });
});
app.on(["GET", "POST"], "/api/auth/confirmation/:action", async (c) => {
  if (c.req.method === "GET") await rateLimit(c.req.raw, c.env);
  if (!authSecretReady(c.env))
    return c.json({ message: "ログインの接続設定が必要です" }, 503);
  const auth = createAuth(c.env, createDb(c.env));
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    logConfirmation(c.req.param("action"), "no_session");
    return c.json({ message: "ログインをやり直してください。" }, 401);
  }
  // A session that slipped in around a suspension cannot send or check codes.
  const suspended = await c.env.DB.prepare(
    "SELECT 1 FROM user WHERE id=? AND suspended_at IS NOT NULL",
  )
    .bind(session.user.id)
    .first();
  if (suspended) return c.json({ message: SUSPENDED_MESSAGE }, 403);
  const identity = {
    sessionId: session.session.id,
    userId: session.user.id,
    email: session.user.email,
  };
  const action = c.req.param("action");
  if (action === "status" && c.req.method === "GET")
    return c.json(await confirmationStatus(c.env, identity));
  if (action === "send" && c.req.method === "POST")
    return c.json(await sendLoginConfirmation(c.env, identity));
  if (action === "verify" && c.req.method === "POST") {
    const { code } = z
      .object({ code: z.string().regex(/^\d{6}$/) })
      .strict()
      .parse(await c.req.json());
    return c.json(await verifyLoginConfirmation(c.env, identity, code));
  }
  return c.json({ message: "Not found" }, 404);
});
app.post("/api/auth/apple/native-token", async (c) => {
  if (!appleReady(c.env)) return c.json({ message: "Not found" }, 404);
  if (!authSecretReady(c.env))
    return c.json({ message: "ログインの接続設定が必要です" }, 503);
  const session = await createAuth(c.env, createDb(c.env)).api.getSession({
    headers: c.req.raw.headers,
  });
  if (!session)
    return c.json({ message: "ログインをやり直してください。" }, 401);
  // A session that slipped in around a suspension or deletion stores nothing.
  // Unconfirmed sessions are accepted on purpose, so email_confirmed is not checked.
  const active = await c.env.DB.prepare(
    "SELECT 1 FROM user WHERE id=? AND deleted_at IS NULL AND suspended_at IS NULL",
  )
    .bind(session.user.id)
    .first();
  if (!active)
    return c.json({ message: "ログインをやり直してください。" }, 401);
  const body = z
    .object({ authorizationCode: z.string().min(1).max(2048) })
    .strict()
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ message: "Bad request" }, 400);
  try {
    const outcome = await storeNativeAppleToken(
      c.env,
      session.user.id,
      body.data.authorizationCode,
    );
    if (outcome === "mismatch")
      return c.json({ message: "Apple のアカウントが一致しません。" }, 409);
  } catch {
    // Any failure (Apple refusal, timeout, network) is "Apple refused". Never
    // log the error: it may hold token material.
    console.error(JSON.stringify({ event: "apple_token_exchange_failed" }));
    return c.json({ message: "Apple との通信に失敗しました。" }, 502);
  }
  return c.body(null, 204);
});
app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  if (!authSecretReady(c.env))
    return c.json({ message: "ログインの接続設定が必要です" }, 503);
  let secret: string | undefined;
  if (appleReady(c.env))
    try {
      secret = await appleClientSecret(c.env, c.env.APPLE_SERVICE_ID);
    } catch {
      // A bad key must not take down every auth route; Apple code exchange
      // fails on its own. Never log the error: it may hold key material.
      // Every auth request lands here while the key is bad, so log at most
      // once a minute per isolate.
      if (Date.now() - appleSecretFailureLoggedAt >= 60_000) {
        appleSecretFailureLoggedAt = Date.now();
        console.error(JSON.stringify({ event: "apple_client_secret_failed" }));
      }
    }
  return createAuth(c.env, createDb(c.env), {
    appleClientSecret: secret,
  }).handler(c.req.raw);
});
const rpc = new RPCHandler(appRouter, {
  interceptors: [
    onError((error) => {
      if (!(error instanceof ORPCError))
        console.error(
          JSON.stringify({
            event: "rpc_unexpected_error",
            type: error instanceof Error ? error.name : "UnknownError",
          }),
        );
    }),
  ],
});
app.post("/api/profile/avatar", async (c) =>
  c.json(
    await uploadAvatar(
      await contextFor(c.req.raw, c.env, (p) => c.executionCtx.waitUntil(p)),
    ),
  ),
);
app.get("/api/profile/avatars/:id", async (c) =>
  downloadAvatar(
    await contextFor(c.req.raw, c.env, (p) => c.executionCtx.waitUntil(p)),
    z.uuid().parse(c.req.param("id")),
  ),
);
app.all("/api/rpc/*", async (c) => {
  const context = await contextFor(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  const result = await rpc.handle(c.req.raw, { prefix: "/api/rpc", context });
  // Returned as it is, the response would lose the headers set above.
  return result.matched
    ? c.newResponse(result.response.body, result.response)
    : c.json({ message: "Not found" }, 404);
});
app.post("/api/files/:projectId", async (c) => {
  const context = await contextFor(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  return c.json(
    await upload(context, idSchema.parse(c.req.param("projectId"))),
  );
});
app.get("/api/files/:id", async (c) =>
  download(
    await contextFor(c.req.raw, c.env, (p) => c.executionCtx.waitUntil(p)),
    idSchema.parse(c.req.param("id")),
  ),
);
app.get("/api/sync", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
    return c.json({ message: "WebSocket required" }, 400);
  const context = await contextFor(c.req.raw, c.env, (p) =>
    c.executionCtx.waitUntil(p),
  );
  const projectId = c.req.query("projectId");
  if (projectId) await member(context, idSchema.parse(projectId));
  const scope = projectId ?? `user:${context.user.id}`;
  await rateLimit(c.req.raw, c.env, `${context.user.id}:${scope}`, "sync-user");
  const headers = new Headers({
    Upgrade: "websocket",
    "X-User-Id": context.user.id,
    "X-Session-Id": context.sessionId,
  });
  if (projectId) headers.set("X-Project-Id", projectId);
  return c.env.SYNC.get(c.env.SYNC.idFromName(scope)).fetch(
    "https://sync.internal/connect",
    { headers },
  );
});
app.get("/api/health", (c) => c.json({ ok: true }));
app.all("/api/*", (c) => c.json({ message: "Not found" }, 404));
app.get("*", (c) =>
  c.env.ASSETS
    ? c.env.ASSETS.fetch(c.req.raw)
    : c.text("Kotoseto API. Open http://127.0.0.1:5173"),
);
app.onError((error, c) => {
  if (error instanceof APIError)
    return Response.json(
      { message: error.body?.message ?? "認証を完了できませんでした。" },
      { status: error.statusCode, headers: { "Cache-Control": "no-store" } },
    );
  if (error instanceof ZodError || error instanceof SyntaxError)
    return c.json({ message: "入力形式を確認してください" }, 400);
  if (error instanceof ORPCError) {
    // Only the plan limit's data is for the client; other errors keep theirs.
    const data = planLimitErrorData(error);
    return Response.json(
      { code: error.code, message: error.message, ...(data && { data }) },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error(JSON.stringify({ event: "request_failed", type: error.name }));
  return c.json(
    { message: "処理を完了できませんでした。再試行してください。" },
    500,
  );
});
export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: Env,
    context: ExecutionContext,
  ) {
    // A Cloudflare administrator can request one recovery run without a public endpoint.
    // Only this exact UTC minute is eligible; leaving an expired setting cannot repeat it.
    const recoveryAt = env.BACKUP_RECOVERY_AT;
    const recoveryStart = Date.parse(recoveryAt ?? "");
    const recoverBackup =
      controller.cron === "* * * * *" &&
      Number.isFinite(recoveryStart) &&
      new Date(recoveryStart).toISOString() === recoveryAt &&
      recoveryStart % 60000 === 0 &&
      controller.scheduledTime >= recoveryStart &&
      controller.scheduledTime < recoveryStart + 60000;
    const job =
      controller.cron === "*/5 * * * *"
        ? Promise.allSettled([
            generateRecurringTasks(env, new Date(controller.scheduledTime)),
            cleanupDeletedFiles(env),
            resyncBilling(
              env,
              (p) => context.waitUntil(p),
              new Date(controller.scheduledTime),
            ),
            closeDueBilling(env, new Date(controller.scheduledTime)),
          ]).then((results) => {
            if (results.some((result) => result.status === "rejected"))
              throw new Error("RecurringOrFileCleanupFailed");
          })
        : controller.cron === "0 18 * * *"
          ? dailyMaintenance(env)
          : controller.cron === "0 19 * * SAT"
            ? weeklyBackup(env)
            : Promise.allSettled([
                reminders(env),
                dispatchPush(env),
                dispatchDueCalendars(env),
                ...(recoverBackup ? [weeklyBackup(env)] : []),
              ]).then((results) => {
                if (results.some((result) => result.status === "rejected"))
                  throw new Error(
                    recoverBackup
                      ? "BackupRecoveryOrReminderFailed"
                      : "ReminderOrPushFailed",
                  );
              });
    context.waitUntil(
      job.catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: "scheduled_job_failed",
            job: controller.cron,
            type: error instanceof Error ? error.message : "UnknownError",
          }),
        );
        throw error;
      }),
    );
  },
};
