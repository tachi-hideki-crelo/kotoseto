import { ORPCError } from "@orpc/server";
import { createAuth } from "@taskroom/auth";
import { createDb } from "@taskroom/db";
import {
  type CalendarSettings,
  calendarSettingsSchema,
  GOOGLE_CALENDAR_SCOPES,
  type GoogleCalendarStatus,
  googleTaskEvent,
  type Task,
} from "@taskroom/shared";
import { getOAuth2Tokens, refreshAccessTokenRequest } from "better-auth/oauth2";
import { z } from "zod";
import type { Context, Env } from "./context";
import {
  planLimitError,
  planLimitsEnabled,
  plusOnlySql,
  readPlan,
} from "./plan";

type Connection = {
  user_id: string;
  account_id: string | null;
  calendar_id: string | null;
  calendar_tag: string;
  creation_pending: number;
  enabled: number;
  task_scope: "assigned" | "projects";
  project_ids: string;
  version: number;
  task_cursor: string | null;
  cleanup_cursor: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  next_sync_at: number;
  failure_count: number;
  lease_token: string | null;
  lease_until: number;
};
type Account = {
  id: string;
  scope: string | null;
  refresh_token: string | null;
};
type CalendarTask = Pick<
  Task,
  | "id"
  | "title"
  | "description"
  | "status"
  | "startDate"
  | "startAt"
  | "dueDate"
  | "dueAt"
> & {
  version: number;
  projectName: string;
  fingerprint: string | null;
  eventId: string | null;
  removed: number | null;
};
export const calendarErrors: Record<string, string> = {
  authorization:
    "Googleカレンダーの権限を確認できません。Googleアカウントを再連携してください。",
  unavailable:
    "Googleカレンダーに接続できませんでした。時間をおいて再試行してください。",
  quota:
    "Googleカレンダーの利用上限に達しました。時間をおいて再試行してください。",
  configuration: "同期の設定を確認してください。",
  calendar_missing:
    "連携した専用カレンダーが見つかりません。Googleカレンダー側を確認してください。",
  creation_uncertain:
    "専用カレンダーの作成結果を確認しています。時間をおいて再試行してください。",
  event_conflict:
    "連携する予定を確認できませんでした。Googleカレンダー側を確認してください。",
  task_date:
    "Googleカレンダーで扱えない期限のタスクがあります。期限を確認してください。他のタスクの同期は継続します。",
};
class CalendarFailure extends Error {
  constructor(
    readonly code: string,
    readonly knownFailure = false,
  ) {
    super(code);
  }
}
const available = (env: Env) =>
  env.GOOGLE_CALENDAR_ENABLED === "true" &&
  !!env.GOOGLE_CLIENT_ID &&
  !!env.GOOGLE_CLIENT_SECRET;
function granted(scope: string | null) {
  const parts = (scope ?? "").split(/[ ,]+/);
  return GOOGLE_CALENDAR_SCOPES.every((s) => parts.includes(s));
}
async function accountFor(
  env: Env,
  userId: string,
  id?: string | null,
): Promise<Account | null> {
  const found = await env.DB.prepare(
    "SELECT id,scope,refresh_token FROM account WHERE user_id=? AND provider_id='google' ORDER BY id",
  )
    .bind(userId)
    .all<Account>();
  return (
    found.results.find(
      (a) => (!id || a.id === id) && granted(a.scope) && !!a.refresh_token,
    ) ?? null
  );
}
// The sync is a personal feature, so only the user's own plan decides.
async function planAllows(env: Env, userId: string) {
  if (!planLimitsEnabled(env)) return true;
  const row = await env.DB.prepare(`SELECT ${plusOnlySql(env, "?")} AS allowed`)
    .bind(userId)
    .first<{ allowed: number }>();
  return !!row?.allowed;
}
async function requirePlan(ctx: Context) {
  if (await planAllows(ctx.env, ctx.user.id)) return;
  throw planLimitError({
    kind: "calendar",
    message: "Googleカレンダー連携は、今のプランでは使えません",
    plan: await readPlan(ctx.env, ctx.user.id),
    owner: true,
  });
}
function parseSettings(row: Connection) {
  const parsed = calendarSettingsSchema.safeParse({
    enabled: row.enabled === 1,
    taskScope: row.task_scope,
    projectIds: JSON.parse(row.project_ids),
    version: row.version,
  });
  if (!parsed.success) throw new CalendarFailure("configuration");
  return parsed.data;
}
export async function calendarStatus(
  ctx: Context,
): Promise<GoogleCalendarStatus> {
  const empty: GoogleCalendarStatus = {
    available: available(ctx.env),
    authorized: false,
    enabled: false,
    taskScope: "assigned",
    projectIds: [],
    version: 0,
    calendarCreated: false,
    syncing: false,
    lastSyncAt: null,
    error: null,
    creationUncertain: false,
    calendarMissing: false,
    planAllowed: await planAllows(ctx.env, ctx.user.id),
  };
  if (!empty.available) return empty;
  const row = await ctx.env.DB.prepare(
    "SELECT * FROM google_calendar_connections WHERE user_id=?",
  )
    .bind(ctx.user.id)
    .first<Connection>();
  const account = await accountFor(ctx.env, ctx.user.id, row?.account_id);
  if (!row) return { ...empty, authorized: !!account };
  let settings: CalendarSettings;
  try {
    settings = parseSettings(row);
  } catch {
    return {
      ...empty,
      authorized: !!account,
      error: calendarErrors.configuration,
      version: row.version,
    };
  }
  return {
    ...empty,
    ...settings,
    authorized: !!account,
    calendarCreated: !!row.calendar_id,
    syncing: row.enabled === 1 && row.lease_until > Date.now(),
    lastSyncAt: row.last_sync_at,
    error: row.last_error
      ? (calendarErrors[row.last_error] ?? calendarErrors.unavailable)
      : null,
    creationUncertain: row.creation_pending === 1 && !row.calendar_id,
    calendarMissing: row.last_error === "calendar_missing",
  };
}
export async function saveCalendarSettings(
  ctx: Context,
  input: CalendarSettings,
) {
  if (!available(ctx.env))
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "Googleカレンダー連携の接続設定が必要です。",
    });
  await limitCalendarAction(ctx);
  const parsed = calendarSettingsSchema.parse(input);
  // Turning the sync off stays possible after the plan ends.
  if (parsed.enabled) await requirePlan(ctx);
  const settings = {
    ...parsed,
    projectIds: parsed.taskScope === "assigned" ? [] : parsed.projectIds,
  };
  const current = await ctx.env.DB.prepare(
    "SELECT account_id FROM google_calendar_connections WHERE user_id=?",
  )
    .bind(ctx.user.id)
    .first<{ account_id: string | null }>();
  const account = await accountFor(ctx.env, ctx.user.id, current?.account_id);
  if (settings.enabled && !account)
    throw new ORPCError("FORBIDDEN", { message: calendarErrors.authorization });
  if (settings.enabled && settings.projectIds.length) {
    const matched = await ctx.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM project_members WHERE user_id=? AND project_id IN (SELECT value FROM json_each(?))",
    )
      .bind(ctx.user.id, JSON.stringify(settings.projectIds))
      .first<{ count: number }>();
    if (matched?.count !== settings.projectIds.length)
      throw new ORPCError("FORBIDDEN", {
        message: "参加しているプロジェクトだけを選択してください。",
      });
  }
  const now = new Date().toISOString();
  const result =
    settings.version === 0
      ? await ctx.env.DB.prepare(
          "INSERT INTO google_calendar_connections(user_id,account_id,calendar_tag,enabled,task_scope,project_ids,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING RETURNING version",
        )
          .bind(
            ctx.user.id,
            account?.id ?? null,
            crypto.randomUUID(),
            Number(settings.enabled),
            settings.taskScope,
            JSON.stringify(settings.projectIds),
            now,
            now,
          )
          .first()
      : await ctx.env.DB.prepare(
          "UPDATE google_calendar_connections SET account_id=COALESCE(?,account_id),enabled=?,task_scope=?,project_ids=?,version=version+1,task_cursor=NULL,cleanup_cursor=NULL,next_sync_at=0,failure_count=0,last_error=NULL,updated_at=? WHERE user_id=? AND version=? RETURNING version",
        )
          .bind(
            account?.id ?? null,
            Number(settings.enabled),
            settings.taskScope,
            JSON.stringify(settings.projectIds),
            now,
            ctx.user.id,
            settings.version,
          )
          .first();
  if (!result)
    throw new ORPCError("CONFLICT", {
      message: "別の画面で設定が変更されました。読み込み直してください。",
    });
  if (settings.enabled) queueCalendarUser(ctx, ctx.user.id);
  return calendarStatus(ctx);
}
export async function requestCalendarSync(ctx: Context) {
  await limitCalendarAction(ctx);
  if (!available(ctx.env))
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "Googleカレンダー連携の接続設定が必要です。",
    });
  await requirePlan(ctx);
  const found = await ctx.env.DB.prepare(
    "UPDATE google_calendar_connections SET next_sync_at=0,failure_count=0 WHERE user_id=? AND enabled=1 AND lease_until<=? RETURNING user_id",
  )
    .bind(ctx.user.id, Date.now())
    .first();
  if (!found)
    throw new ORPCError("CONFLICT", {
      message: "同期中、または自動同期がオフです。しばらくお待ちください。",
    });
  queueCalendarUser(ctx, ctx.user.id);
  return { queued: true };
}
async function limitCalendarAction(ctx: Context) {
  const window = Math.floor(Date.now() / 60000);
  const count = await ctx.env.DB.prepare(
    "INSERT INTO request_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
  )
    .bind("calendar-action:" + ctx.user.id + ":" + window, Date.now() + 120000)
    .first<{ count: number }>();
  if (count && count.count > 6)
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message:
        "連携設定の操作が続いています。1分ほど待って再試行してください。",
    });
}
export async function restartCalendarCreation(ctx: Context, version: number) {
  if (!available(ctx.env)) throw new ORPCError("SERVICE_UNAVAILABLE");
  await limitCalendarAction(ctx);
  await requirePlan(ctx);
  const changed = await ctx.env.DB.prepare(
    "UPDATE google_calendar_connections SET calendar_tag=CASE WHEN calendar_id IS NOT NULL THEN ? ELSE calendar_tag END,calendar_id=NULL,creation_pending=0,last_error=NULL,failure_count=0,next_sync_at=0,task_cursor=NULL,cleanup_cursor=NULL,version=version+1 WHERE user_id=? AND version=? AND enabled=1 AND ((calendar_id IS NULL AND creation_pending=1) OR last_error='calendar_missing') AND lease_until<=? RETURNING user_id",
  )
    .bind(crypto.randomUUID(), ctx.user.id, version, Date.now())
    .first();
  if (!changed)
    throw new ORPCError("CONFLICT", {
      message: "同期状況が変わりました。読み込み直してください。",
    });
  queueCalendarUser(ctx, ctx.user.id);
  return calendarStatus(ctx);
}
function queueCalendarUser(ctx: Context, userId: string) {
  ctx.waitUntil(
    dispatchCalendarUser(ctx.env, userId).catch(() => {
      console.warn(JSON.stringify({ event: "calendar_sync_dispatch_failed" }));
    }),
  );
}
export async function dispatchCalendarUser(env: Env, userId: string) {
  if (!available(env)) return;
  const result = await env.SYNC.get(
    env.SYNC.idFromName("calendar:" + userId),
  ).fetch("https://sync.internal/calendar-sync", {
    method: "POST",
    headers: { "X-Calendar-User": userId },
  });
  if (!result.ok) throw new Error("CalendarSyncDispatchFailed");
}
export function queueCalendarProject(ctx: Context, projectId: string) {
  if (!available(ctx.env)) return;
  ctx.waitUntil(
    (async () => {
      const users = await ctx.env.DB.prepare(
        `SELECT c.user_id FROM google_calendar_connections c JOIN project_members p ON p.user_id=c.user_id AND p.project_id=? WHERE c.enabled=1 AND c.lease_until<=? AND c.next_sync_at<=? AND ${plusOnlySql(ctx.env, "c.user_id")}=1 LIMIT 10`,
      )
        .bind(projectId, Date.now(), Date.now())
        .all<{ user_id: string }>();
      for (const row of users.results)
        await dispatchCalendarUser(ctx.env, row.user_id);
    })().catch(() => {
      console.warn(JSON.stringify({ event: "calendar_sync_dispatch_failed" }));
    }),
  );
}
export async function dispatchDueCalendars(env: Env) {
  if (!available(env)) return;
  const due = await env.DB.prepare(
    `SELECT c.user_id FROM google_calendar_connections c WHERE c.enabled=1 AND c.next_sync_at<=? AND c.lease_until<=? AND ${plusOnlySql(env, "c.user_id")}=1 ORDER BY c.next_sync_at,c.user_id LIMIT 10`,
  )
    .bind(Date.now(), Date.now())
    .all<{ user_id: string }>();
  for (const row of due.results) await dispatchCalendarUser(env, row.user_id);
}
async function digest(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function permittedTaskSql(row: Connection, settings: CalendarSettings) {
  const projectIds =
    settings.taskScope === "projects" ? settings.projectIds : [];
  const query =
    "EXISTS(SELECT 1 FROM project_members p WHERE p.project_id=t.project_id AND p.user_id=?) AND (t.due_date IS NOT NULL OR t.due_at IS NOT NULL)" +
    (settings.taskScope === "assigned" ? " AND t.assignee_id=?" : "") +
    (projectIds.length
      ? " AND t.project_id IN (SELECT value FROM json_each(?))"
      : "");
  const values = [
    row.user_id,
    ...(settings.taskScope === "assigned" ? [row.user_id] : []),
    ...(projectIds.length ? [JSON.stringify(projectIds)] : []),
  ];
  return { query, values };
}
const taskFields =
  "t.id,t.version,t.title,t.description,t.status,t.start_date AS startDate,t.start_at AS startAt,t.due_date AS dueDate,t.due_at AS dueAt,p.name AS projectName";
export async function syncCalendarUser(env: Env, userId: string) {
  if (!available(env)) return;
  const lease = crypto.randomUUID(),
    now = Date.now();
  const row = await env.DB.prepare(
    `UPDATE google_calendar_connections AS c SET lease_token=?,lease_until=? WHERE user_id=? AND enabled=1 AND lease_until<=? AND next_sync_at<=? AND ${plusOnlySql(env, "c.user_id")}=1 RETURNING *`,
  )
    .bind(lease, now + 60000, userId, now, now)
    .first<Connection>();
  if (!row) return;
  const guard = "user_id=? AND enabled=1 AND version=? AND lease_token=?";
  const guardValues = [userId, row.version, lease];
  let exportGuard: {
    id: string;
    version: number;
    query: string;
    values: string[];
  } | null = null;
  let removalGuard: { id: string; query: string; values: string[] } | null =
    null;
  const active = async () => {
    if (
      !(await env.DB.prepare(
        "SELECT 1 FROM google_calendar_connections WHERE " +
          guard +
          (exportGuard
            ? " AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=? AND t.version=? AND " +
              exportGuard.query +
              ")"
            : "") +
          (removalGuard
            ? " AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=? AND " +
              removalGuard.query +
              ")"
            : ""),
      )
        .bind(
          ...guardValues,
          ...(exportGuard
            ? [exportGuard.id, exportGuard.version, ...exportGuard.values]
            : []),
          ...(removalGuard ? [removalGuard.id, ...removalGuard.values] : []),
        )
        .first())
    )
      throw new CalendarFailure("cancelled");
  };
  let taskCursor = row.task_cursor,
    cleanupCursor = row.cleanup_cursor,
    writes = 0;
  let invalidTasks = row.last_error === "task_date" && row.task_cursor !== null;
  const payloadFor = (task: CalendarTask) => {
    try {
      return googleTaskEvent(task, task.projectName, userId, env.APP_ORIGIN);
    } catch (cause) {
      if (
        cause instanceof RangeError ||
        (cause instanceof Error && cause.message.startsWith("CalendarTask"))
      ) {
        invalidTasks = true;
        return null;
      }
      throw cause;
    }
  };
  try {
    const deadline = Date.now() + 20000;
    const settings = parseSettings(row),
      account = await accountFor(env, userId, row.account_id);
    if (!account) throw new CalendarFailure("authorization");
    let accessToken: string;
    let refreshFailure: CalendarFailure | undefined;
    try {
      const auth = createAuth(env, createDb(env), {
        googleRefreshAccessToken: async (refreshToken) => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          try {
            const request = await refreshAccessTokenRequest({
              refreshToken,
              tokenEndpoint: "https://oauth2.googleapis.com/token",
              options: {
                clientId: env.GOOGLE_CLIENT_ID,
                clientSecret: env.GOOGLE_CLIENT_SECRET,
              },
            });
            const response = await fetch(
              "https://oauth2.googleapis.com/token",
              {
                ...request,
                method: "POST",
                redirect: "manual",
                signal: controller.signal,
              },
            );
            if (!response.ok)
              throw new CalendarFailure(
                response.status === 429
                  ? "quota"
                  : [400, 401, 403].includes(response.status)
                    ? "authorization"
                    : "unavailable",
              );
            const data = z
              .object({
                access_token: z.string().min(1).max(16384),
                expires_in: z.number().positive().max(31536000),
                refresh_token: z.string().min(1).max(16384).optional(),
                refresh_token_expires_in: z.number().positive().optional(),
                token_type: z.string().max(128).optional(),
                scope: z.string().max(16384).optional(),
                id_token: z.string().max(16384).optional(),
              })
              .parse(await response.json());
            return getOAuth2Tokens(data);
          } catch (cause) {
            // Better Auth intentionally masks provider errors. Preserve only our
            // safe classification so timeouts do not request needless relinking.
            refreshFailure =
              cause instanceof CalendarFailure
                ? cause
                : new CalendarFailure("unavailable");
            throw refreshFailure;
          } finally {
            clearTimeout(timeout);
          }
        },
      });
      const result = await auth.api.getAccessToken({
        body: { accountId: account.id, userId },
      });
      accessToken = result.accessToken;
      if (!accessToken) throw new Error("MissingToken");
    } catch {
      throw refreshFailure ?? new CalendarFailure("authorization");
    }
    const google = async (
      path: string,
      method = "GET",
      body?: unknown,
      etag?: string,
    ) => {
      await active();
      if (!path.startsWith("/") || path.startsWith("//") || path.length > 5000)
        throw new CalendarFailure("configuration");
      let response: Response;
      try {
        response = await fetch(
          "https://www.googleapis.com/calendar/v3" + path,
          {
            method,
            redirect: "manual",
            signal: AbortSignal.timeout(6000),
            headers: {
              Authorization: "Bearer " + accessToken,
              "Content-Type": "application/json",
              ...(etag ? { "If-Match": etag } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          },
        );
      } catch {
        throw new CalendarFailure("unavailable");
      }
      if (response.status === 401)
        throw new CalendarFailure("authorization", true);
      if (response.status === 403) {
        const error = z
          .object({
            error: z.object({
              errors: z.array(z.object({ reason: z.string() })).optional(),
            }),
          })
          .safeParse(await response.json().catch(() => null));
        const reasons = error.success
          ? (error.data.error.errors ?? []).map((item) => item.reason)
          : [];
        const code = reasons.some((value) =>
          [
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "dailyLimitExceeded",
            "quotaExceeded",
          ].includes(value),
        )
          ? "quota"
          : reasons.some((value) =>
                ["accessNotConfigured", "serviceDisabled"].includes(value),
              )
            ? "configuration"
            : "authorization";
        throw new CalendarFailure(code, true);
      }
      if (response.status === 429) throw new CalendarFailure("quota", true);
      if (
        response.status >= 500 ||
        (response.status >= 300 && response.status < 400)
      )
        throw new CalendarFailure("unavailable");
      return response;
    };
    if (row.calendar_id) {
      const metadata = await google(
        "/calendars/" + encodeURIComponent(row.calendar_id),
      );
      if (!metadata.ok)
        throw new CalendarFailure(
          metadata.status === 404 || metadata.status === 410
            ? "calendar_missing"
            : "unavailable",
        );
    }
    if (!row.calendar_id) {
      const description =
        "コトセトで設定したタスクの期限を自動反映します。\n" +
        env.APP_ORIGIN +
        "/?calendarLink=" +
        row.calendar_tag;
      let page: string | undefined, found: string | undefined;
      for (let count = 0; count < 5; count++) {
        const response = await google(
          "/users/me/calendarList?minAccessRole=owner&showHidden=true&maxResults=250" +
            (page ? "&pageToken=" + encodeURIComponent(page) : ""),
        );
        if (!response.ok) throw new CalendarFailure("unavailable");
        const data = z
          .object({
            items: z
              .array(
                z.object({
                  id: z.string().min(1).max(1024),
                  description: z.string().optional(),
                }),
              )
              .optional(),
            nextPageToken: z.string().max(2048).optional(),
          })
          .parse(await response.json());
        for (const entry of data.items ?? [])
          if (entry.description === description) {
            if (found && found !== entry.id)
              throw new CalendarFailure("event_conflict");
            found = entry.id;
          }
        page = data.nextPageToken;
        if (!page) break;
      }
      if (page) throw new CalendarFailure("quota");
      if (!found) {
        if (row.creation_pending)
          throw new CalendarFailure("creation_uncertain");
        const marked = await env.DB.prepare(
          "UPDATE google_calendar_connections SET creation_pending=1 WHERE " +
            guard +
            " AND creation_pending=0 RETURNING user_id",
        )
          .bind(...guardValues)
          .first();
        if (!marked) throw new CalendarFailure("cancelled");
        let response: Response;
        try {
          response = await google("/calendars", "POST", {
            summary: "コトセト",
            description,
            timeZone: "Asia/Tokyo",
          });
        } catch (cause) {
          if (cause instanceof CalendarFailure && cause.knownFailure)
            await env.DB.prepare(
              "UPDATE google_calendar_connections SET creation_pending=0 WHERE " +
                guard,
            )
              .bind(...guardValues)
              .run();
          throw cause;
        }
        if (!response.ok) {
          await env.DB.prepare(
            "UPDATE google_calendar_connections SET creation_pending=0 WHERE " +
              guard,
          )
            .bind(...guardValues)
            .run();
          throw new CalendarFailure("unavailable");
        }
        found = z
          .object({ id: z.string().min(1).max(1024) })
          .parse(await response.json()).id;
      }
      const saved = await env.DB.prepare(
        "UPDATE google_calendar_connections SET calendar_id=?,creation_pending=0 WHERE " +
          guard +
          " RETURNING user_id",
      )
        .bind(found, ...guardValues)
        .first();
      if (!saved) throw new CalendarFailure("cancelled");
      row.calendar_id = found;
    }
    const allowed = permittedTaskSql(row, settings),
      calendarPath =
        "/calendars/" + encodeURIComponent(row.calendar_id) + "/events";
    const ownedEventTag = async (response: Response, taskId: string) => {
      if (!response.ok) throw new CalendarFailure("event_conflict");
      const old = z
        .object({
          etag: z.string().min(1).max(1024),
          extendedProperties: z.object({
            private: z.object({
              kotosetoTask: z.string(),
              kotosetoOwner: z.string(),
            }),
          }),
        })
        .safeParse(await response.json());
      if (
        !old.success ||
        old.data.extendedProperties.private.kotosetoTask !== taskId ||
        old.data.extendedProperties.private.kotosetoOwner !== userId
      )
        throw new CalendarFailure("event_conflict");
      return old.data.etag;
    };
    const readEvent = async (path: string) => {
      const response = await google(path);
      // Google can return a deleted event as HTTP 200 with status=cancelled and
      // only its ID. Do not require live-event metadata for that tombstone.
      if (
        response.ok &&
        z
          .object({ status: z.literal("cancelled") })
          .safeParse(await response.clone().json()).success
      )
        return new Response(null, { status: 410 });
      return response;
    };
    const tasks = await env.DB.prepare(
      "SELECT " +
        taskFields +
        ",e.fingerprint,e.event_id AS eventId,e.removed FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN google_calendar_events e ON e.user_id=? AND e.task_id=t.id AND e.calendar_id=? WHERE " +
        allowed.query +
        " AND t.id>? ORDER BY t.id LIMIT 50",
    )
      .bind(userId, row.calendar_id, ...allowed.values, taskCursor ?? "")
      .all<CalendarTask>();
    let taskComplete = true;
    for (const task of tasks.results) {
      if (writes >= 6 || Date.now() > deadline) {
        taskComplete = false;
        break;
      }
      const body = payloadFor(task);
      if (!body) {
        taskCursor = task.id;
        continue;
      }
      const fingerprint = await digest(JSON.stringify(body));
      if (task.fingerprint !== fingerprint) {
        // Re-read authorization and content immediately before exporting task data.
        const live = await env.DB.prepare(
          "SELECT " +
            taskFields +
            " FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=? AND " +
            allowed.query,
        )
          .bind(task.id, ...allowed.values)
          .first<CalendarTask>();
        if (!live) {
          taskCursor = task.id;
          continue;
        }
        const currentBody = payloadFor(live);
        if (!currentBody) {
          taskCursor = task.id;
          continue;
        }
        exportGuard = {
          id: live.id,
          version: live.version,
          query: allowed.query,
          values: allowed.values,
        };
        // Reserve the event ID before the external write. Keep tombstones after
        // deletion: Google does not allow reusing a deleted event's ID.
        let eventId = task.eventId;
        let insert = task.fingerprint === null || task.removed === 1;
        const reserve = async () => {
          const id = "k" + crypto.randomUUID().replaceAll("-", "");
          await env.DB.prepare(
            "INSERT INTO google_calendar_events(user_id,task_id,calendar_id,event_id,fingerprint,removed) SELECT ?,?,?,?,NULL,0 WHERE EXISTS(SELECT 1 FROM google_calendar_connections WHERE " +
              guard +
              ") ON CONFLICT(user_id,task_id) DO UPDATE SET calendar_id=excluded.calendar_id,event_id=excluded.event_id,fingerprint=NULL,removed=0",
          )
            .bind(userId, task.id, row.calendar_id, id, ...guardValues)
            .run();
          return id;
        };
        if (!eventId || task.removed === 1) eventId = await reserve();
        let etag: string | undefined;
        if (!insert) {
          // A PUT may commit even when its acknowledgement is lost. Clear the
          // previous fingerprint first so an undo to that content is still synced.
          const pending = await env.DB.prepare(
            "UPDATE google_calendar_events SET fingerprint=NULL WHERE user_id=? AND task_id=? AND event_id=? AND EXISTS(SELECT 1 FROM google_calendar_connections WHERE " +
              guard +
              ") RETURNING task_id",
          )
            .bind(userId, task.id, eventId, ...guardValues)
            .first();
          if (!pending) throw new CalendarFailure("cancelled");
          const previous = await readEvent(calendarPath + "/" + eventId);
          if (previous.status === 404 || previous.status === 410) {
            eventId = await reserve();
            insert = true;
          } else etag = await ownedEventTag(previous, task.id);
        }
        let response = await google(
          insert ? calendarPath : calendarPath + "/" + eventId,
          insert ? "POST" : "PUT",
          insert ? { ...currentBody, id: eventId } : currentBody,
          etag,
        );
        if (!insert && (response.status === 404 || response.status === 410)) {
          eventId = await reserve();
          insert = true;
          response = await google(calendarPath, "POST", {
            ...currentBody,
            id: eventId,
          });
        }
        if (insert && response.status === 409) {
          const previous = await readEvent(calendarPath + "/" + eventId);
          if (previous.status === 410) {
            eventId = await reserve();
            response = await google(calendarPath, "POST", {
              ...currentBody,
              id: eventId,
            });
          } else {
            const previousTag = await ownedEventTag(previous, task.id);
            response = await google(
              calendarPath + "/" + eventId,
              "PUT",
              currentBody,
              previousTag,
            );
          }
        }
        if (!response.ok)
          throw new CalendarFailure(
            response.status === 404 || response.status === 410
              ? "calendar_missing"
              : "unavailable",
          );
        await env.DB.prepare(
          "INSERT INTO google_calendar_events(user_id,task_id,calendar_id,event_id,fingerprint) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM google_calendar_connections WHERE " +
            guard +
            ") ON CONFLICT(user_id,task_id) DO UPDATE SET calendar_id=excluded.calendar_id,event_id=excluded.event_id,fingerprint=excluded.fingerprint",
        )
          .bind(
            userId,
            task.id,
            row.calendar_id,
            eventId,
            await digest(JSON.stringify(currentBody)),
            ...guardValues,
          )
          .run();
        writes++;
      }
      exportGuard = null;
      taskCursor = task.id;
    }
    exportGuard = null;
    if (taskComplete && tasks.results.length < 50) taskCursor = null;
    const removed = await env.DB.prepare(
      "SELECT e.task_id,e.event_id,e.fingerprint FROM google_calendar_events e WHERE e.user_id=? AND e.calendar_id=? AND e.removed=0 AND e.task_id>? AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=e.task_id AND " +
        allowed.query +
        ") ORDER BY e.task_id LIMIT 50",
    )
      .bind(userId, row.calendar_id, cleanupCursor ?? "", ...allowed.values)
      .all<{ task_id: string; event_id: string; fingerprint: string | null }>();
    let cleanupComplete = true;
    for (const item of removed.results) {
      if (writes >= 6 || Date.now() > deadline) {
        cleanupComplete = false;
        break;
      }
      removalGuard = {
        id: item.task_id,
        query: allowed.query,
        values: allowed.values,
      };
      const eventPath = calendarPath + "/" + encodeURIComponent(item.event_id);
      const previous = await readEvent(eventPath);
      if (previous.status === 404 && item.fingerprint === null) {
        // A timed-out insert can commit after this GET. Keep its reservation
        // eligible for future reconciliation, while advancing past it this run.
        removalGuard = null;
        cleanupCursor = item.task_id;
        writes++;
        continue;
      }
      let response = previous;
      if (previous.status !== 404 && previous.status !== 410) {
        const etag = await ownedEventTag(previous, item.task_id);
        // A lost DELETE acknowledgement must not leave a "fully synced"
        // fingerprint: the task may re-enter the target before cleanup retries.
        const pending = await env.DB.prepare(
          "UPDATE google_calendar_events SET fingerprint=NULL WHERE user_id=? AND task_id=? AND event_id=? AND EXISTS(SELECT 1 FROM google_calendar_connections WHERE " +
            guard +
            ") RETURNING task_id",
        )
          .bind(userId, item.task_id, item.event_id, ...guardValues)
          .first();
        if (!pending) throw new CalendarFailure("cancelled");
        response = await google(eventPath, "DELETE", undefined, etag);
      }
      if (!response.ok && response.status !== 404 && response.status !== 410)
        throw new CalendarFailure("unavailable");
      await env.DB.prepare(
        "UPDATE google_calendar_events SET removed=1,fingerprint=NULL WHERE user_id=? AND task_id=? AND event_id=? AND calendar_id=?",
      )
        .bind(userId, item.task_id, item.event_id, row.calendar_id)
        .run();
      removalGuard = null;
      cleanupCursor = item.task_id;
      writes++;
    }
    if (cleanupComplete && removed.results.length < 50) cleanupCursor = null;
    await env.DB.prepare(
      "UPDATE google_calendar_connections SET task_cursor=?,cleanup_cursor=?,last_sync_at=CASE WHEN ? IS NULL AND ? IS NULL THEN ? ELSE last_sync_at END,last_error=?,failure_count=0,next_sync_at=?,lease_token=NULL,lease_until=0 WHERE " +
        guard,
    )
      .bind(
        taskCursor,
        cleanupCursor,
        taskCursor,
        cleanupCursor,
        new Date().toISOString(),
        invalidTasks ? "task_date" : null,
        Date.now() + 60000,
        ...guardValues,
      )
      .run();
  } catch (cause) {
    const code =
      cause instanceof CalendarFailure
        ? cause.code
        : cause instanceof Error && cause.message.startsWith("CalendarTask")
          ? "configuration"
          : "unavailable";
    if (code === "cancelled") {
      await env.DB.prepare(
        "UPDATE google_calendar_connections SET lease_token=NULL,lease_until=0,next_sync_at=0 WHERE " +
          guard,
      )
        .bind(...guardValues)
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE google_calendar_connections SET task_cursor=?,cleanup_cursor=?,last_error=?,failure_count=MIN(failure_count+1,8),next_sync_at=?,lease_token=NULL,lease_until=0 WHERE " +
          guard,
      )
        .bind(
          taskCursor,
          cleanupCursor,
          code,
          Date.now() +
            Math.max(
              code === "quota" ? 900000 : 60000,
              Math.min(3600000, 60000 * 2 ** Math.min(row.failure_count, 6)),
            ),
          ...guardValues,
        )
        .run();
      console.warn(
        JSON.stringify({ event: "google_calendar_sync_failed", code }),
      );
    }
  } finally {
    // Settings changes invalidate this generation, but must not let its
    // in-flight Google request overlap a new generation. Release only our lease.
    await env.DB.prepare(
      "UPDATE google_calendar_connections SET lease_token=NULL,lease_until=0 WHERE user_id=? AND lease_token=?",
    )
      .bind(userId, lease)
      .run();
  }
}
