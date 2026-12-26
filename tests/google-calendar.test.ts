import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createAuth } from "@taskroom/auth";
import { createDb } from "@taskroom/db";
import { setTokenUtil } from "better-auth/oauth2";
import {
  Miniflare,
  type Request as RuntimeRequest,
  Response as RuntimeResponse,
} from "miniflare";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Context, Env } from "../packages/api/src/context";
import {
  calendarStatus,
  dispatchCalendarUser,
  dispatchDueCalendars,
  queueCalendarProject,
  requestCalendarSync,
  restartCalendarCreation,
  saveCalendarSettings,
  syncCalendarUser,
} from "../packages/api/src/google-calendar";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { GOOGLE_CALENDAR_SCOPES } from "../packages/shared/src/google-calendar";

let mf: Miniflare, db: D1Database, env: Env;
const token = (user: string) => "fake-access-" + user;
type Calendar = {
  id: string;
  summary: string;
  description: string;
  owner: string;
  events: Map<string, Record<string, unknown>>;
  deleted: Set<string>;
};
type Call = {
  path: string;
  method: string;
  user: string;
  body: Record<string, unknown> | null;
};
const calendars = new Map<string, Calendar>(),
  calls: Call[] = [];
const inFlightRequests = new Set<Request>();
let failNext:
  | "create-lost"
  | "event-lost"
  | "event-delayed"
  | "delete-lost"
  | "put-lost"
  | "quota"
  | "quota-usage"
  | "refresh-stall"
  | "refresh-quota"
  | "refresh-revoked"
  | "refresh-redirect"
  | "redirect"
  | "unavailable"
  | null = null;
let beforeOutbound: ((call: Call) => Promise<void>) | null = null;
let delayedInsert: (() => void) | null = null;
let refreshAborted = false;
const originalFetch = globalThis.fetch;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
async function google(request: Request) {
  const url = new URL(request.url);
  if (
    url.origin === "https://oauth2.googleapis.com" &&
    url.pathname === "/token"
  ) {
    expect(request.method).toBe("POST");
    expect(request.redirect).toBe("manual");
    if (failNext === "refresh-stall") {
      failNext = null;
      await new Promise<void>((_, reject) => {
        request.signal.throwIfAborted();
        request.signal.addEventListener(
          "abort",
          () => {
            refreshAborted = true;
            reject(request.signal.reason);
          },
          { once: true },
        );
      });
    }
    if (failNext === "refresh-quota") {
      failNext = null;
      return json({}, 429);
    }
    if (failNext === "refresh-revoked") {
      failNext = null;
      return json({ error: "invalid_grant" }, 400);
    }
    if (failNext === "refresh-redirect") {
      failNext = null;
      return new Response(null, {
        status: 307,
        headers: { Location: "https://untrusted.example.test" },
      });
    }
    const data = new URLSearchParams(await request.text());
    if (!data.get("refresh_token")?.startsWith("fake-refresh-"))
      return json({}, 400);
    return json({
      access_token: token(
        data.get("refresh_token")?.slice("fake-refresh-".length) ?? "",
      ),
      token_type: "Bearer",
      expires_in: 3600,
      scope: GOOGLE_CALENDAR_SCOPES.join(" "),
    });
  }
  if (
    url.origin !== "https://www.googleapis.com" ||
    !url.pathname.startsWith("/calendar/v3/")
  )
    throw new Error("Unexpected outbound destination");
  const user =
    request.headers.get("Authorization")?.replace("Bearer fake-access-", "") ??
    "";
  if (!["demo-owner", "demo-member", "demo-outsider"].includes(user))
    return json({}, 401);
  const path = url.pathname.slice("/calendar/v3".length);
  const body =
    request.method === "GET" || request.method === "DELETE"
      ? null
      : ((await request.json()) as Record<string, unknown>);
  const call = { path, method: request.method, user, body };
  calls.push(call);
  if (beforeOutbound) await beforeOutbound(call);
  if (failNext === "redirect") {
    failNext = null;
    return new Response(null, {
      status: 307,
      headers: { Location: "https://untrusted.example.test" },
    });
  }
  if (failNext === "quota" || failNext === "quota-usage") {
    const reason =
      failNext === "quota" ? "userRateLimitExceeded" : "quotaExceeded";
    failNext = null;
    return json({ error: { errors: [{ reason }] } }, 403);
  }
  if (failNext === "unavailable") {
    failNext = null;
    return json({ private: "provider secret response" }, 503);
  }
  if (path === "/users/me/calendarList")
    return json({
      items: [...calendars.values()]
        .filter((c) => c.owner === user)
        .map(({ id, description }) => ({ id, description })),
    });
  if (path === "/calendars" && body) {
    const id = "calendar-" + crypto.randomUUID();
    calendars.set(id, {
      id,
      owner: user,
      summary: String(body.summary),
      description: String(body.description),
      events: new Map(),
      deleted: new Set(),
    });
    if (failNext === "create-lost") {
      failNext = null;
      return json({}, 503);
    }
    return json({ id });
  }
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const calendar = calendars.get(parts[1]);
  if (!calendar || calendar.owner !== user) return json({}, 404);
  if (request.method === "GET" && parts.length === 2)
    return json({ id: calendar.id, description: calendar.description });
  const id = parts[3] ?? String(body?.id);
  if (request.method === "POST" && parts.length === 3 && body) {
    if (calendar.events.has(id) || calendar.deleted.has(id))
      return json({}, 409);
    const commit = () => {
      calendar.events.set(id, {
        ...body,
        etag: '"' + crypto.randomUUID() + '"',
      });
    };
    if (failNext === "event-delayed") {
      failNext = null;
      delayedInsert = commit;
      return json({}, 503);
    }
    commit();
    if (failNext === "event-lost") {
      failNext = null;
      return json({}, 503);
    }
    return json({ id });
  }
  if (request.method === "GET")
    return calendar.events.has(id)
      ? json(calendar.events.get(id))
      : calendar.deleted.has(id)
        ? json({ id, status: "cancelled" })
        : json({}, 404);
  if (request.method === "PUT" && body) {
    if (!calendar.events.has(id)) return json({}, 410);
    if (request.headers.get("If-Match") !== calendar.events.get(id)?.etag)
      return json({}, 412);
    calendar.events.set(id, {
      ...body,
      id,
      etag: '"' + crypto.randomUUID() + '"',
    });
    if (failNext === "put-lost") {
      failNext = null;
      return json({}, 503);
    }
    return json({ id });
  }
  if (request.method === "DELETE") {
    if (
      calendar.events.has(id) &&
      request.headers.get("If-Match") !== calendar.events.get(id)?.etag
    )
      return json({}, 412);
    calendar.events.delete(id);
    calendar.deleted.add(id);
    if (failNext === "delete-lost") {
      failNext = null;
      return json({}, 503);
    }
    return new Response(null, { status: 204 });
  }
  throw new Error("Unexpected Google operation");
}
function client(
  user = "demo-owner",
  origin = "http://localhost",
): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: origin + "/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", "taskroom_dev=" + (user || "invalid-user"));
        input.headers.set("Origin", origin);
        return mf.dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
function context(user = "demo-owner"): Context {
  return {
    env,
    db: createDb(env),
    user: { id: user, name: user, email: user + "@example.test", image: null },
    request: new Request("http://localhost/api/rpc"),
    local: true,
    sessionId: "test-session",
    waitUntil: () => {},
  };
}
async function account(
  user = "demo-owner",
  scope = GOOGLE_CALENDAR_SCOPES.join(" "),
  expired = false,
) {
  const auth = (await createAuth(env, createDb(env))
    .$context) as unknown as Parameters<typeof setTokenUtil>[1];
  const access = await setTokenUtil(token(user), auth),
    refresh = await setTokenUtil("fake-refresh-" + user, auth);
  await db
    .prepare(
      "INSERT INTO account(id,account_id,provider_id,user_id,access_token,refresh_token,access_token_expires_at,scope,updated_at) VALUES(?,?,'google',?,?,?,?,?,?)",
    )
    .bind(
      "google-" + user,
      user,
      user,
      access,
      refresh,
      Date.now() + (expired ? -60000 : 3600000),
      scope,
      Date.now(),
    )
    .run();
}
async function settings(
  user = "demo-owner",
  scope: "assigned" | "projects" = "assigned",
  projects: string[] = [],
) {
  await saveCalendarSettings(context(user), {
    enabled: true,
    taskScope: scope,
    projectIds: projects,
    version: 0,
  });
}
async function task(
  id = "calendar-task",
  changes: Record<string, unknown> = {},
) {
  await db
    .prepare(
      "INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,due_date,created_at,updated_at) VALUES(?,'project-web',?,'詳細','todo','none','demo-owner','2030-10-15',?,?)",
    )
    .bind(id, id, new Date().toISOString(), new Date().toISOString())
    .run();
  for (const [key, value] of Object.entries(changes)) {
    if (
      ![
        "assignee_id",
        "project_id",
        "due_date",
        "due_at",
        "start_date",
        "start_at",
        "status",
        "title",
      ].includes(key)
    )
      throw new Error("Invalid test field");
    await db
      .prepare("UPDATE tasks SET " + key + "=?,version=version+1 WHERE id=?")
      .bind(value as string | null, id)
      .run();
  }
}
async function sync(user = "demo-owner") {
  await db
    .prepare(
      "UPDATE google_calendar_connections SET next_sync_at=0 WHERE user_id=?",
    )
    .bind(user)
    .run();
  await syncCalendarUser(env, user);
}
const events = () =>
  [...calendars.values()].flatMap((c) => [...c.events.values()]);
const connection = () =>
  db
    .prepare(
      "SELECT * FROM google_calendar_connections WHERE user_id='demo-owner'",
    )
    .first<Record<string, unknown>>();
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "test-calendar-auth-key-not-production-secret",
      GOOGLE_CLIENT_ID: "test-calendar-client",
      GOOGLE_CLIENT_SECRET: "test-calendar-secret",
      GOOGLE_CALENDAR_ENABLED: "true",
    },
    outboundService: async (request: RuntimeRequest) => {
      const r = await google(
        new Request(request.url, {
          method: request.method,
          headers: [...request.headers],
          body:
            request.method === "GET" || request.method === "HEAD"
              ? undefined
              : await request.arrayBuffer(),
        }),
      );
      return new RuntimeResponse(await r.arrayBuffer(), {
        status: r.status,
        headers: [...r.headers],
      });
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const f of (await readdir("packages/db/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort())
    for (const sql of (await readFile("packages/db/migrations/" + f, "utf8"))
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(sql).run();
  for (const sql of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
  env = {
    DB: db,
    APP_ENV: "development",
    APP_ORIGIN: "http://localhost",
    BETTER_AUTH_SECRET: "test-calendar-auth-key-not-production-secret",
    GOOGLE_CLIENT_ID: "test-calendar-client",
    GOOGLE_CLIENT_SECRET: "test-calendar-secret",
    GOOGLE_CALENDAR_ENABLED: "true",
    SYNC: {
      idFromName: () => "test-only",
      get: () => ({ fetch: async () => new Response("ok") }),
    } as unknown as DurableObjectNamespace,
  } as Env;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      // A real HTTP operation retains its Request until it settles. Undici's
      // forwarded abort controller is weakly referenced, so this mock must do
      // the same or GC can discard the abort listener before the timeout fires.
      inFlightRequests.add(req);
      try {
        return await (new URL(req.url).hostname === "127.0.0.1"
          ? originalFetch(req)
          : google(req));
      } finally {
        inFlightRequests.delete(req);
      }
    },
  );
});
beforeEach(async () => {
  beforeOutbound = null;
  delayedInsert = null;
  refreshAborted = false;
  failNext = null;
  calendars.clear();
  calls.length = 0;
  await db.batch([
    db.prepare("DELETE FROM subscriptions"),
    db.prepare("DELETE FROM google_calendar_events"),
    db.prepare("DELETE FROM google_calendar_connections"),
    db.prepare("DELETE FROM account"),
    db.prepare("DELETE FROM request_limits"),
    db.prepare("DELETE FROM tasks WHERE id LIKE 'calendar-%'"),
    db.prepare(
      "UPDATE tasks SET due_date=NULL,due_at=NULL,start_date=NULL,start_at=NULL",
    ),
    db.prepare(
      "INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES('project-web','demo-owner','admin')",
    ),
  ]);
  await account();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await mf?.dispose();
});
describe("per-user Google calendar integration", () => {
  it("reconciles an uncertain insert that commits after its task left the synchronization scope", async () => {
    await task();
    await settings();
    failNext = "event-delayed";
    await sync();
    expect(events()).toHaveLength(0);
    expect(delayedInsert).toBeTypeOf("function");
    await db
      .prepare(
        "UPDATE tasks SET due_date=NULL,version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    const pending = await db
      .prepare(
        "SELECT removed FROM google_calendar_events WHERE task_id='calendar-task'",
      )
      .first<{ removed: number }>();
    expect(pending?.removed).toBe(0);
    (delayedInsert as unknown as () => void)();
    expect(events()).toHaveLength(1);
    await sync();
    expect(events()).toHaveLength(0);
    const removed = await db
      .prepare(
        "SELECT removed FROM google_calendar_events WHERE task_id='calendar-task'",
      )
      .first<{ removed: number }>();
    expect(removed?.removed).toBe(1);
  });
  it("repairs an acknowledged-old fingerprint after a PUT committed remotely and the task was then undone", async () => {
    await task();
    await settings();
    await sync();
    await db
      .prepare(
        "UPDATE tasks SET title='変更した内容',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    failNext = "put-lost";
    await sync();
    expect(events()[0].summary).toBe("変更した内容");
    expect((await connection())?.last_error).toBe("unavailable");
    await db
      .prepare(
        "UPDATE tasks SET title='calendar-task',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(1);
    expect(events()[0].summary).toBe("calendar-task");
    expect((await calendarStatus(context())).error).toBeNull();
  });
  it("authorizes the maximum 100 selected projects in a bounded number of queries", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => "calendar-project-" + i);
    try {
      for (let i = 0; i < ids.length; i += 20)
        await db.batch(
          ids
            .slice(i, i + 20)
            .flatMap((id) => [
              db
                .prepare(
                  "INSERT INTO projects(id,workspace_id,name,color,created_at) VALUES(?,'workspace-main','選択上限の確認','#62866b','2030-01-01T00:00:00.000Z')",
                )
                .bind(id),
              db
                .prepare(
                  "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','member')",
                )
                .bind(id),
            ]),
        );
      let queries = 0;
      const bounded = new Proxy(db, {
        get(target, key) {
          if (key === "prepare")
            return (sql: string) => {
              queries++;
              return target.prepare(sql);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await expect(
        saveCalendarSettings(
          { ...context(), env: { ...env, DB: bounded } },
          { enabled: true, taskScope: "projects", projectIds: ids, version: 0 },
        ),
      ).resolves.toMatchObject({ enabled: true, projectIds: ids });
      expect(queries).toBeLessThan(15);
      await task("calendar-limit-task", { project_id: ids[99] });
      await sync();
      expect(events().map((event) => event.summary)).toEqual([
        "calendar-limit-task",
      ]);
      expect((await calendarStatus(context())).error).toBeNull();
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE id='calendar-limit-task'")
        .run();
      await db
        .prepare(
          "DELETE FROM project_members WHERE project_id LIKE 'calendar-project-%'",
        )
        .run();
      await db
        .prepare("DELETE FROM projects WHERE id LIKE 'calendar-project-%'")
        .run();
    }
  });
  it("can disable synchronization after losing project membership and additional Google grants", async () => {
    await settings("demo-owner", "projects", ["project-web"]);
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-owner'",
      )
      .run();
    await db
      .prepare(
        "UPDATE account SET scope='openid email profile' WHERE user_id='demo-owner'",
      )
      .run();
    await expect(
      saveCalendarSettings(context(), {
        enabled: false,
        taskScope: "projects",
        projectIds: [],
        version: 1,
      }),
    ).resolves.toMatchObject({ enabled: false, authorized: false });
  });
  it("recreates a re-eligible task after a DELETE committed remotely but its acknowledgement was lost", async () => {
    await task();
    await settings();
    await sync();
    await db
      .prepare(
        "UPDATE tasks SET due_date=NULL,version=version+1 WHERE id='calendar-task'",
      )
      .run();
    failNext = "delete-lost";
    await sync();
    expect(events()).toHaveLength(0);
    expect((await connection())?.last_error).toBe("unavailable");
    await db
      .prepare(
        "UPDATE tasks SET due_date='2030-10-15',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(1);
    expect((await calendarStatus(context())).error).toBeNull();
  });
  it("recovers an unacknowledged insert even when Google now returns a cancelled tombstone", async () => {
    await task("calendar-a");
    await task("calendar-z");
    await settings();
    failNext = "event-lost";
    await sync();
    const cal = [...calendars.values()][0],
      id = events()[0].id as string;
    cal.events.delete(id);
    cal.deleted.add(id);
    await sync();
    expect(events()).toHaveLength(2);
    expect((await calendarStatus(context())).error).toBeNull();
  });
  it("reports an unsupported date without blocking the remaining tasks and clears the warning after correction", async () => {
    await task("calendar-a-invalid", { due_date: "9999-12-31" });
    await task("calendar-z-valid");
    await settings();
    await sync();
    expect(events().map((e) => e.summary)).toEqual(["calendar-z-valid"]);
    expect((await connection())?.last_error).toBe("task_date");
    await db
      .prepare(
        "UPDATE tasks SET due_date='2030-10-15',version=version+1 WHERE id='calendar-a-invalid'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(2);
    expect((await calendarStatus(context())).error).toBeNull();
  });
  it("clears obsolete project selections when switching back to all personally assigned tasks", async () => {
    await task("calendar-web");
    await task("calendar-brand", { project_id: "project-brand" });
    await settings("demo-owner", "projects", ["project-web"]);
    await sync();
    expect(events()).toHaveLength(1);
    await saveCalendarSettings(context(), {
      enabled: true,
      taskScope: "assigned",
      projectIds: ["project-web"],
      version: 1,
    });
    await sync();
    expect(
      events()
        .map((e) => e.summary)
        .sort(),
    ).toEqual(["calendar-brand", "calendar-web"]);
    expect((await calendarStatus(context())).projectIds).toEqual([]);
  });
  it("prevents a delayed old Google write from overwriting a newer generation, even after lease expiry", async () => {
    await task();
    await settings();
    await sync();
    await db
      .prepare(
        "UPDATE tasks SET title='古い変更',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    let release = () => {},
      started = () => {};
    const held = new Promise<void>((r) => {
        release = r;
      }),
      ready = new Promise<void>((r) => {
        started = r;
      });
    beforeOutbound = async (call) => {
      if (call.method === "PUT") {
        beforeOutbound = null;
        started();
        await held;
      }
    };
    const old = sync();
    await ready;
    try {
      await db
        .prepare(
          "UPDATE tasks SET title='新しい変更',version=version+1 WHERE id='calendar-task'",
        )
        .run();
      await saveCalendarSettings(context(), {
        enabled: true,
        taskScope: "assigned",
        projectIds: [],
        version: 1,
      });
      const n = calls.length;
      await sync();
      expect(calls.length).toBe(n);
      // Simulate an expired/crashed invocation: If-Match still rejects the old request.
      await db
        .prepare(
          "UPDATE google_calendar_connections SET lease_until=0 WHERE user_id='demo-owner'",
        )
        .run();
      await sync();
      expect(events()[0].summary).toBe("新しい変更");
    } finally {
      release();
      await old;
    }
    await sync();
    expect(events()[0].summary).toBe("新しい変更");
    expect((await calendarStatus(context())).error).toBeNull();
  });
  it("runs the same job through the actual Durable Object and automatic save trigger", async () => {
    await task();
    await client().googleCalendar.save({
      enabled: true,
      taskScope: "assigned",
      projectIds: [],
      version: 0,
    });
    await vi.waitFor(() => expect(events()).toHaveLength(1), {
      timeout: 10000,
    });
    await vi.waitFor(
      async () =>
        expect(await calendarStatus(context())).toMatchObject({
          syncing: false,
          error: null,
          calendarCreated: true,
        }),
      { timeout: 10000 },
    );
    await db
      .prepare(
        "UPDATE google_calendar_connections SET next_sync_at=0 WHERE user_id='demo-owner'",
      )
      .run();
    await dispatchCalendarUser(
      {
        ...env,
        SYNC: (await mf.getDurableObjectNamespace(
          "SYNC",
        )) as unknown as DurableObjectNamespace,
      },
      "demo-owner",
    );
    expect(events()).toHaveLength(1);
  });
  it("rechecks membership just before exporting each task", async () => {
    await task();
    await settings();
    const real = env.DB;
    const protectedDb = new Proxy(real, {
      get(target, key) {
        if (key === "prepare")
          return (text: string) => {
            if (
              text.startsWith("SELECT 1 FROM google_calendar_connections") &&
              text.includes("t.version=?")
            )
              return new Proxy(target.prepare(text), {
                get(statement, method) {
                  if (method === "bind")
                    return (...values: unknown[]) => {
                      const bound = statement.bind(...values);
                      return new Proxy(bound, {
                        get(prepared, action) {
                          if (action === "first")
                            return async () => {
                              await real
                                .prepare(
                                  "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-owner'",
                                )
                                .run();
                              return prepared.first();
                            };
                          const value = Reflect.get(prepared, action);
                          return typeof value === "function"
                            ? value.bind(prepared)
                            : value;
                        },
                      });
                    };
                  const value = Reflect.get(statement, method);
                  return typeof value === "function"
                    ? value.bind(statement)
                    : value;
                },
              });
            return target.prepare(text);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await syncCalendarUser({ ...env, DB: protectedDb }, "demo-owner");
    expect(events()).toHaveLength(0);
    expect(calls.some((c) => c.path.endsWith("/events"))).toBe(false);
  });
  it("defaults to assigned tasks, keeps private preferences private, rejects extra fields and foreign projects", async () => {
    expect(await client().googleCalendar.status({})).toMatchObject({
      authorized: true,
      enabled: false,
      taskScope: "assigned",
      version: 0,
    });
    await client().googleCalendar.save({
      enabled: false,
      taskScope: "assigned",
      projectIds: [],
      version: 0,
    });
    expect(await client("demo-member").googleCalendar.status({})).toMatchObject(
      { authorized: false, enabled: false, version: 0 },
    );
    await expect(
      client().googleCalendar.save({
        enabled: true,
        taskScope: "projects",
        projectIds: ["project-private"],
        version: 1,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client().googleCalendar.save({
        enabled: false,
        taskScope: "assigned",
        projectIds: [],
        version: 1,
        userId: "demo-member",
      } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client().googleCalendar.save({
        enabled: false,
        taskScope: "assigned",
        projectIds: [],
        version: 0,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("rejects unverified/unauthed and cross-origin requests, and hides the internal job endpoint", async () => {
    await expect(client("").googleCalendar.status({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      client("demo-owner", "https://foreign.example.test").googleCalendar.save({
        enabled: false,
        taskScope: "assigned",
        projectIds: [],
        version: 0,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const r = await mf.dispatchFetch("http://localhost/calendar-sync", {
      method: "POST",
      headers: { "X-Calendar-User": "demo-owner" },
    });
    expect(r.status).not.toBe(200);
    expect(calls).toHaveLength(0);
  });
  it("requires both additional Google grants and an offline refresh token", async () => {
    await expect(
      saveCalendarSettings(context("demo-member"), {
        enabled: true,
        taskScope: "assigned",
        projectIds: [],
        version: 0,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db
      .prepare(
        "UPDATE account SET scope='openid email profile' WHERE user_id='demo-owner'",
      )
      .run();
    await expect(settings()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db
      .prepare(
        "UPDATE account SET scope=?,refresh_token=NULL WHERE user_id='demo-owner'",
      )
      .bind(GOOGLE_CALENDAR_SCOPES.join(" "))
      .run();
    expect(await calendarStatus(context())).toMatchObject({
      authorized: false,
    });
    expect(calls).toHaveLength(0);
  });
  it("exports assigned deadlines only, without other members' or other teams' tasks", async () => {
    await task("calendar-own");
    await task("calendar-other", { assignee_id: "demo-member" });
    await task("calendar-unassigned", { assignee_id: null });
    await task("calendar-private", { project_id: "project-private" });
    await task("calendar-no-deadline", { due_date: null });
    await settings();
    await sync();
    expect(events().map((e) => e.summary)).toEqual(["calendar-own"]);
    expect(calendars.size).toBe(1);
    expect(await calendarStatus(context())).toMatchObject({
      calendarCreated: true,
      error: null,
      syncing: false,
    });
    expect(JSON.stringify(await calendarStatus(context()))).not.toContain(
      "fake-access",
    );
  });
  it("synchronizes all selected project tasks when explicitly selected", async () => {
    await task("calendar-one");
    await task("calendar-other", { assignee_id: "demo-member" });
    await task("calendar-brand", { project_id: "project-brand" });
    await settings("demo-owner", "projects", ["project-web"]);
    await sync();
    expect(
      events()
        .map((e) => e.summary)
        .sort(),
    ).toEqual(["calendar-one", "calendar-other"]);
  });
  it("updates names, periods and completion in place and skips unchanged writes", async () => {
    await task();
    await settings();
    await sync();
    const id = events()[0].id;
    const n = calls.filter((c) => c.method !== "GET").length;
    await sync();
    expect(calls.filter((c) => c.method !== "GET").length).toBe(n);
    await db
      .prepare(
        "UPDATE tasks SET title='修正後',status='done',start_date='2030-10-10',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      id,
      summary: "✓ 修正後",
      start: { date: "2030-10-10" },
      end: { date: "2030-10-16" },
    });
  });
  it.each(["deadline", "assignee", "membership", "deletion"])(
    "removes only managed events after %s changes",
    async (kind) => {
      await task();
      await settings();
      await sync();
      const cal = [...calendars.values()][0];
      cal.events.set("unrelated-event", {
        id: "unrelated-event",
        summary: "Googleの個人予定",
      });
      if (kind === "deadline")
        await db
          .prepare(
            "UPDATE tasks SET due_date=NULL,version=version+1 WHERE id='calendar-task'",
          )
          .run();
      if (kind === "assignee")
        await db
          .prepare(
            "UPDATE tasks SET assignee_id='demo-member',version=version+1 WHERE id='calendar-task'",
          )
          .run();
      if (kind === "membership")
        await db
          .prepare(
            "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-owner'",
          )
          .run();
      if (kind === "deletion")
        await db.prepare("DELETE FROM tasks WHERE id='calendar-task'").run();
      await sync();
      expect(events()).toEqual([
        { id: "unrelated-event", summary: "Googleの個人予定" },
      ]);
    },
  );
  it("can re-add an identical task after it temporarily left the sync target", async () => {
    await task();
    await settings();
    await sync();
    const old = events()[0].id;
    await db
      .prepare(
        "UPDATE tasks SET due_date=NULL,version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(0);
    await db
      .prepare(
        "UPDATE tasks SET due_date='2030-10-15',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(1);
    expect(events()[0].id).not.toBe(old);
  });
  it("recovers an event created remotely when its response was lost, without duplicates", async () => {
    await task();
    await settings();
    await sync();
    await db
      .prepare(
        "UPDATE tasks SET title='新しい名前',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    // Start an unsynced second task, then simulate a remote commit with a lost acknowledgement.
    await task("calendar-z");
    failNext = "event-lost";
    await sync();
    expect(events().filter((e) => e.summary === "calendar-z")).toHaveLength(1);
    await sync();
    expect(events().filter((e) => e.summary === "calendar-z")).toHaveLength(1);
    expect(await calendarStatus(context())).toMatchObject({ error: null });
  });
  it("recovers uncertain calendar creation through owned metadata instead of creating twice", async () => {
    await task();
    await settings();
    failNext = "create-lost";
    await sync();
    expect(calendars.size).toBe(1);
    expect(await calendarStatus(context())).toMatchObject({
      creationUncertain: true,
    });
    await sync();
    expect(calendars.size).toBe(1);
    expect(events()).toHaveLength(1);
    expect(await calendarStatus(context())).toMatchObject({
      creationUncertain: false,
      error: null,
    });
  });
  it("refuses an unowned collision when recovering an event", async () => {
    await task();
    await settings();
    failNext = "event-lost";
    await sync();
    const cal = [...calendars.values()][0],
      id = [...cal.events.keys()][0];
    cal.events.set(id, {
      id,
      summary: "別の予定",
      extendedProperties: {
        private: { kotosetoTask: "other", kotosetoOwner: "demo-member" },
      },
    });
    await sync();
    expect(events()[0].summary).toBe("別の予定");
    expect((await connection())?.last_error).toBe("event_conflict");
  });
  it("continues large batches without losing tasks or exceeding the per-job write budget", async () => {
    for (let i = 0; i < 14; i++)
      await task("calendar-" + String(i).padStart(2, "0"));
    await settings();
    await sync();
    expect(events()).toHaveLength(6);
    expect((await connection())?.task_cursor).toBeTruthy();
    await sync();
    expect(events()).toHaveLength(12);
    await sync();
    expect(events()).toHaveLength(14);
    expect((await connection())?.task_cursor).toBeNull();
  });
  it.each(["quota", "quota-usage"] as const)(
    "backs off on %s failures and never follows a credential-bearing redirect",
    async (failure) => {
      await task();
      await settings();
      failNext = failure;
      await sync();
      const row = await connection();
      expect(row?.last_error).toBe("quota");
      expect(Number(row?.next_sync_at)).toBeGreaterThan(Date.now() + 800000);
      const count = calls.length;
      await syncCalendarUser(env, "demo-owner");
      expect(calls.length).toBe(count);
      failNext = "redirect";
      await sync();
      expect((await connection())?.last_error).toBe("unavailable");
      expect(calls.every((c) => c.path.startsWith("/"))).toBe(true);
      expect(events()).toHaveLength(0);
    },
  );
  it("refreshes encrypted expired tokens server-side", async () => {
    await db.prepare("DELETE FROM account").run();
    await account("demo-owner", GOOGLE_CALENDAR_SCOPES.join(" "), true);
    await task();
    await settings();
    await sync();
    expect(events()).toHaveLength(1);
    const stored = await db
      .prepare(
        "SELECT access_token,refresh_token FROM account WHERE user_id='demo-owner'",
      )
      .first<Record<string, string>>();
    expect(stored?.access_token).not.toBe(token("demo-owner"));
    expect(stored?.refresh_token).not.toContain("fake-refresh");
  });
  it("aborts a stalled OAuth refresh and retries without requiring new authorization", async () => {
    await db.prepare("DELETE FROM account").run();
    await account("demo-owner", GOOGLE_CALENDAR_SCOPES.join(" "), true);
    await task();
    await settings();
    failNext = "refresh-stall";
    await sync();
    expect(refreshAborted).toBe(true);
    expect(inFlightRequests.size).toBe(0);
    expect(await connection()).toMatchObject({
      last_error: "unavailable",
      lease_until: 0,
    });
    expect(calls).toHaveLength(0);
    await sync();
    expect(events()).toHaveLength(1);
    expect((await connection())?.last_error).toBeNull();
  });
  it.each([
    ["refresh-quota", "quota"],
    ["refresh-revoked", "authorization"],
    ["refresh-redirect", "unavailable"],
  ] as const)(
    "classifies %s safely without exporting tasks",
    async (failure, error) => {
      await db.prepare("DELETE FROM account").run();
      await account("demo-owner", GOOGLE_CALENDAR_SCOPES.join(" "), true);
      await task();
      await settings();
      failNext = failure;
      await sync();
      expect((await connection())?.last_error).toBe(error);
      expect(calls).toHaveLength(0);
      expect(events()).toHaveLength(0);
      if (error === "quota")
        expect(Number((await connection())?.next_sync_at)).toBeGreaterThan(
          Date.now() + 800000,
        );
    },
  );
  it("honors an OFF or version change while an external operation is in flight", async () => {
    await task("calendar-a");
    await task("calendar-b");
    await settings();
    beforeOutbound = async (call) => {
      if (call.method === "POST" && call.path.endsWith("/events")) {
        beforeOutbound = null;
        await saveCalendarSettings(context(), {
          enabled: false,
          taskScope: "assigned",
          projectIds: [],
          version: 1,
        });
      }
    };
    await sync();
    expect(events()).toHaveLength(1);
    expect(await calendarStatus(context())).toMatchObject({
      enabled: false,
      version: 2,
      lastSyncAt: null,
      syncing: false,
    });
    const n = calls.length;
    await sync();
    expect(calls.length).toBe(n);
  });
  it("retains deletion acknowledgements if synchronization is disabled mid-delete", async () => {
    await task();
    await settings();
    await sync();
    await db
      .prepare(
        "UPDATE tasks SET due_date=NULL,version=version+1 WHERE id='calendar-task'",
      )
      .run();
    beforeOutbound = async (call) => {
      if (call.method === "DELETE") {
        beforeOutbound = null;
        await saveCalendarSettings(context(), {
          enabled: false,
          taskScope: "assigned",
          projectIds: [],
          version: 1,
        });
      }
    };
    await sync();
    expect(events()).toHaveLength(0);
    await db
      .prepare(
        "UPDATE tasks SET due_date='2030-10-15',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await saveCalendarSettings(context(), {
      enabled: true,
      taskScope: "assigned",
      projectIds: [],
      version: 2,
    });
    await sync();
    expect(events()).toHaveLength(1);
  });
  it("repairs a Google-side event deletion and can explicitly recreate a missing calendar", async () => {
    await task();
    await settings();
    await sync();
    const cal = [...calendars.values()][0],
      old = events()[0].id as string;
    cal.events.delete(old);
    cal.deleted.add(old);
    await db
      .prepare(
        "UPDATE tasks SET title='変更',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await sync();
    expect(events()).toHaveLength(1);
    expect(events()[0].id).not.toBe(old);
    calendars.clear();
    await sync();
    expect(await calendarStatus(context())).toMatchObject({
      calendarMissing: true,
    });
    await restartCalendarCreation(context(), 1);
    await sync();
    expect(events()).toHaveLength(1);
    expect(await calendarStatus(context())).toMatchObject({
      calendarMissing: false,
      error: null,
    });
  });
  it("limits concurrent user actions and refuses restarting another state", async () => {
    await settings();
    await expect(restartCalendarCreation(context(), 1)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => requestCalendarSync(context())),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(
      results
        .filter((r) => r.status === "rejected")
        .every(
          (r) =>
            r.status === "rejected" && r.reason.code === "TOO_MANY_REQUESTS",
        ),
    ).toBe(true);
  });
  it("fails closed when the feature is not configured, without querying migration tables", async () => {
    const ctx = {
      ...context(),
      env: {
        ...env,
        GOOGLE_CALENDAR_ENABLED: undefined,
        DB: {
          prepare: () => {
            throw new Error("Unexpected query");
          },
        } as unknown as D1Database,
      },
    };
    expect(await calendarStatus(ctx)).toMatchObject({
      available: false,
      taskScope: "assigned",
      enabled: false,
    });
  });
});

describe("Google calendar limited by plan", () => {
  // Users whose sync the server asked to start.
  let dispatched: string[] = [];
  const limitedEnv = () =>
    ({
      ...env,
      PLAN_LIMITS_ENABLED: "true",
      SYNC: {
        idFromName: (name: string) => name,
        get: (name: string) => ({
          fetch: async () => {
            dispatched.push(name);
            return new Response("ok");
          },
        }),
      },
    }) as unknown as Env;
  const background: Promise<unknown>[] = [];
  const limited = (): Context => ({
    ...context(),
    env: limitedEnv(),
    waitUntil: (promise) => background.push(promise),
  });
  const plus = (user = "demo-owner") =>
    db
      .prepare(
        "INSERT INTO subscriptions(user_id,source,active,expires_at,updated_at) VALUES(?,'manual',1,NULL,?)",
      )
      .bind(user, new Date().toISOString())
      .run();
  const free = () =>
    db.prepare("DELETE FROM subscriptions WHERE user_id='demo-owner'").run();
  const enable = (version: number, enabled = true) =>
    saveCalendarSettings(limited(), {
      enabled,
      taskScope: "assigned",
      projectIds: [],
      version,
    });
  const refused = {
    code: "FORBIDDEN",
    message: "Googleカレンダー連携は、今のプランでは使えません",
    data: { planLimit: "calendar", upgrade: "self" },
  };
  // Settles the background dispatches, then every periodic and project one.
  const triggerAll = async () => {
    await Promise.all(background.splice(0));
    dispatched = [];
    calls.length = 0;
    await db
      .prepare("UPDATE google_calendar_connections SET next_sync_at=0")
      .run();
    await dispatchDueCalendars(limitedEnv());
    queueCalendarProject(limited(), "project-web");
    await Promise.all(background.splice(0));
    await syncCalendarUser(limitedEnv(), "demo-owner");
  };
  beforeEach(async () => {
    dispatched = [];
    background.length = 0;
    // Someone else's Plus must never count: an unqualified user_id in the SQL
    // would match this row.
    await plus("demo-member");
  });

  it("フリーは有効にできないが、無効にはできる", async () => {
    await expect(enable(0)).rejects.toMatchObject(refused);
    expect(await connection()).toBeNull();
    await plus();
    await enable(0);
    await free();
    await expect(enable(1)).rejects.toMatchObject(refused);
    expect(await connection()).toMatchObject({ enabled: 1, version: 1 });
    expect(await enable(1, false)).toMatchObject({
      enabled: false,
      planAllowed: false,
    });
  });

  it("フリーは手動の同期も作り直しもできず、行は変わらない", async () => {
    await plus();
    await enable(0);
    await free();
    await db
      .prepare(
        "UPDATE google_calendar_connections SET creation_pending=1,next_sync_at=9999999999999,failure_count=3",
      )
      .run();
    const before = await connection();
    await expect(requestCalendarSync(limited())).rejects.toMatchObject(refused);
    await expect(restartCalendarCreation(limited(), 1)).rejects.toMatchObject(
      refused,
    );
    expect(await connection()).toEqual(before);
  });

  it("フリーの間は定期の同期も更新からの同期も Google を呼ばず、プラスに戻るとそのまま同期する", async () => {
    await plus();
    await task();
    await enable(0);
    await syncCalendarUser(limitedEnv(), "demo-owner");
    expect(events()).toHaveLength(1);
    await free();
    await db
      .prepare(
        "UPDATE tasks SET title='変更した内容',version=version+1 WHERE id='calendar-task'",
      )
      .run();
    await triggerAll();
    expect(dispatched).toEqual([]);
    expect(calls).toEqual([]);
    expect(events()).toMatchObject([{ summary: "calendar-task" }]);
    expect(await connection()).toMatchObject({ enabled: 1, version: 1 });
    await plus();
    await triggerAll();
    expect(dispatched).toEqual(["calendar:demo-owner", "calendar:demo-owner"]);
    expect(events()).toMatchObject([{ summary: "変更した内容" }]);
  });

  it("status の planAllowed はプランに従い、切っている間は true", async () => {
    expect((await calendarStatus(limited())).planAllowed).toBe(false);
    expect((await calendarStatus(context())).planAllowed).toBe(true);
    await plus();
    expect((await calendarStatus(limited())).planAllowed).toBe(true);
  });
});
