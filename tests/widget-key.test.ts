import { readdir, readFile } from "node:fs/promises";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { cleanupMobile } from "../apps/server/src/jobs";
import type { Env } from "../packages/api/src/context";
import { SUSPEND_SQL } from "../packages/api/src/message-deletion";
import {
  findWidgetKey,
  revokeWidgetKey,
  widgetRefreshMinutes,
} from "../packages/api/src/widget-key";

const origin = "https://taskroom.example.test";
const password = "test-only-password-42";
const DAY = 86_400_000;
const mail = new Map<string, string>();
let mf: Miniflare, db: D1Database;
let requests = 0;
type Call = { cookie?: string; key?: string; method?: string; ip?: string };

async function request(path: string, body?: unknown, call: Call = {}) {
  return mf.dispatchFetch(`${origin}/api${path}`, {
    method: call.method ?? (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP":
        call.ip ?? `198.51.${(requests >> 8) % 250}.${++requests % 250}`,
      ...(call.key
        ? { Authorization: `Bearer ${call.key}` }
        : { Origin: origin }),
      ...(call.cookie ? { Cookie: call.cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
}
const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
const cookies = (response: { headers: { getSetCookie(): string[] } }) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
async function confirm(email: string, cookie: string) {
  await request("/auth/confirmation/send", {}, { cookie });
  const code = mail.get(email)?.match(/確認コードは (\d{6})/)?.[1];
  const response = await request(
    "/auth/confirmation/verify",
    { code },
    { cookie },
  );
  expect(response.status, await response.text()).toBe(200);
}
async function person() {
  const email = `${crypto.randomUUID()}@example.test`;
  const response = await request("/auth/sign-up/email", {
    name: "ウィジェット",
    email,
    password,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const cookie = cookies(response);
  const { user } = (await response.json()) as { user: { id: string } };
  await confirm(email, cookie);
  return { id: user.id, email, cookie };
}
type Someone = Awaited<ReturnType<typeof person>>;
async function issue(
  someone: { cookie: string },
  installationId: string = crypto.randomUUID(),
) {
  const response = await request(
    "/rpc/widgets/issueKey",
    { json: { installationId, platform: "android" } },
    { cookie: someone.cookie },
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const { json } = (await response.json()) as {
    json: { key: string; expiresAt: number; userId: string };
  };
  return { ...json, installationId };
}
const content = (key: string, slots = "1", cookie?: string) =>
  request(`/native/widget/content?slots=${slots}`, undefined, { key, cookie });
const works = async (key: string) => (await content(key)).status;
async function project(id: string, host: Someone, ...members: Someone[]) {
  const now = new Date().toISOString();
  await run(
    "INSERT INTO projects(id,workspace_id,name,color,host_id,created_at) VALUES(?,'workspace-main',?,'#62866b',?,?)",
    id,
    `企画 ${id}`,
    host.id,
    now,
  );
  for (const someone of [host, ...members])
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?)",
      id,
      someone.id,
      someone === host ? "admin" : "member",
    );
}
async function task(id: string, projectId: string, assignee: Someone) {
  const now = new Date().toISOString();
  await run(
    "INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,created_at,updated_at) VALUES(?,?,?,'説明','todo','high',?,?,?)",
    id,
    projectId,
    `見本 ${id}`,
    assignee.id,
    now,
    now,
  );
}

beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "production",
      APP_ORIGIN: origin,
      BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
      OWNER_EMAIL: "owner@example.test",
      RESEND_API_KEY: "test-only-mail-key",
      AUTH_MAIL_FROM: "auth@example.test",
      AUTH_EMAIL_ENABLED: "true",
    },
    outboundService: async (outgoing: {
      url: string;
      json(): Promise<unknown>;
    }) => {
      if (outgoing.url !== "https://api.resend.com/emails")
        throw new Error("Unexpected external request");
      const data = (await outgoing.json()) as { to: string[]; text: string };
      mail.set(data.to[0], data.text);
      return new RuntimeResponse(JSON.stringify({ id: crypto.randomUUID() }), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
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
beforeEach(async () => {
  // The daily sign-up cap and the mail limits are not what is tested here.
  await run("DELETE FROM request_limits");
});
afterAll(async () => {
  await mf?.dispose();
});

it("reads the owner's slots with the key alone and stores only its hash", async () => {
  const a = await person();
  await project("wk-read", a);
  await task("wk-read-task", "wk-read", a);
  const { key, expiresAt, userId } = await issue(a);
  expect(userId).toBe(a.id);
  expect(key).toMatch(/^kwk_[A-Za-z0-9_-]{43}$/);
  expect(Math.abs(expiresAt - (Date.now() + 90 * DAY))).toBeLessThan(60_000);

  await run(
    "INSERT INTO widget_slots(user_id,slot,kind,project_id,assignee,period,priority,updated_at) VALUES(?,1,'project','wk-read','all','all','all','x')",
    a.id,
  );
  const response = await content(key, "1,3");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body = (await response.json()) as {
    month: string;
    refreshAfterMinutes: number;
    slots: {
      slot: number;
      projectName: string | null;
      tasks: { id: string }[];
    }[];
  };
  // Only the slots asked for.
  expect(body.slots.map((slot) => slot.slot)).toEqual([1, 3]);
  expect(body.slots[0].tasks.map((item) => item.id)).toEqual(["wk-read-task"]);
  expect(body.slots[0].projectName).toBe("企画 wk-read");
  expect(body.month).toMatch(/^\d{4}-\d{2}$/);
  expect(body.refreshAfterMinutes).toBe(60);

  const stored = JSON.stringify(
    (await db.prepare("SELECT * FROM widget_keys").all()).results,
  );
  expect(stored).not.toContain(key);
  expect(stored).not.toContain(key.slice(4));
});

it("answers every unusable key with the same 401", async () => {
  const a = await person();
  const { key, installationId } = await issue(a);
  await run(
    "UPDATE widget_keys SET expires_at=? WHERE id=?",
    Date.now(),
    installationId,
  );
  const answers = [];
  for (const bad of [
    key,
    `kwk_${"A".repeat(43)}`,
    "kwk_short",
    `${key}x`,
    "' OR 1=1 --",
  ]) {
    const response = await content(bad);
    answers.push([response.status, await response.text()]);
  }
  expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  expect(answers[0][0]).toBe(401);
  expect((await request("/native/widget/content?slots=1")).status).toBe(401);
  // The app's login does not open the widget's own endpoints either.
  expect(
    (
      await request("/native/widget/content?slots=1", undefined, {
        cookie: a.cookie,
      })
    ).status,
  ).toBe(401);
});

it("opens nothing but the widget's endpoints", async () => {
  const a = await person();
  const { key } = await issue(a);
  expect(await works(key)).toBe(200);
  for (const path of [
    "/rpc/snapshot",
    "/rpc/widgets/read",
    "/rpc/widgets/issueKey",
    "/rpc/account/prepareDeletion",
  ])
    expect((await request(path, { json: {} }, { key })).status, path).toBe(401);
  expect(
    (
      await request("/native/widgets/2/calendar?month=2026-12", undefined, {
        key,
      })
    ).status,
  ).toBe(401);
  const session = await request("/auth/get-session", undefined, { key });
  expect(await session.json()).toBeNull();
  // Issuing needs a confirmed login.
  expect(
    (
      await request("/rpc/widgets/issueKey", {
        json: { installationId: crypto.randomUUID(), platform: "android" },
      })
    ).status,
  ).toBe(401);
});

it("keeps people apart: slots, completion and a cookie sent along", async () => {
  const a = await person(),
    b = await person();
  await project("wk-a", a);
  await task("wk-a-task", "wk-a", a);
  const keyA = await issue(a),
    keyB = await issue(b);
  // A slot saved by B for A's project shows nothing of it.
  await run(
    "INSERT INTO widget_slots(user_id,slot,kind,project_id,assignee,period,priority,updated_at) VALUES(?,1,'project','wk-a','all','all','all','x')",
    b.id,
  );
  const text = await (await content(keyB.key)).text();
  expect(text).not.toContain("wk-a-task");
  expect(text).not.toContain("企画 wk-a");
  const complete = (key: string, taskId: string) =>
    request(
      "/native/widget/complete",
      { taskId, operationId: crypto.randomUUID() },
      { key },
    );
  expect((await complete(keyB.key, "wk-a-task")).status).toBe(403);
  expect((await complete(keyB.key, "no-such-task")).status).toBe(404);
  expect(
    await db.prepare("SELECT status FROM tasks WHERE id='wk-a-task'").first(),
  ).toEqual({ status: "todo" });
  // The key decides, not A's cookie.
  expect(await (await content(keyB.key, "1", a.cookie)).text()).not.toContain(
    "wk-a-task",
  );
  expect((await complete(keyA.key, "wk-a-task")).status).toBe(200);
});

it("completes a task once, changing nothing else", async () => {
  const a = await person(),
    b = await person();
  await project("wk-done", a, b);
  await task("wk-done-task", "wk-done", b);
  const now = new Date().toISOString();
  await run(
    "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('wk-file','wk-done',?,'a.png','image/png',10,'objects/wk-file','h',1,?)",
    a.id,
    now,
  );
  await run(
    "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('wk-file','task','wk-done-task')",
  );
  // Saved by an older path: a start after the deadline would fail a full
  // check of the task, which completing it must not do.
  await run(
    "UPDATE tasks SET start_date='2026-12-31',due_date='2026-12-01' WHERE id='wk-done-task'",
  );
  const { key } = await issue(a);
  const row = () =>
    db
      .prepare(
        "SELECT title,description,priority,assignee_id,status,version,(SELECT COUNT(*) FROM attachment_links WHERE target_id='wk-done-task') AS files FROM tasks WHERE id='wk-done-task'",
      )
      .first<Record<string, unknown>>();
  const before = await row();
  const body = { taskId: "wk-done-task", operationId: crypto.randomUUID() };
  // Sent twice, as after a lost response.
  for (let i = 0; i < 2; i++) {
    const response = await request("/native/widget/complete", body, { key });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  }
  expect(await row()).toEqual({
    ...before,
    status: "done",
    version: Number(before?.version) + 1,
  });
  for (const bad of [
    {},
    { taskId: "wk-done-task" },
    { ...body, status: "todo" },
    { ...body, taskId: "../x" },
  ])
    expect(
      (await request("/native/widget/complete", bad, { key })).status,
    ).toBe(400);
  const large = await request(
    "/native/widget/complete",
    { ...body, note: "x".repeat(2000) },
    { key },
  );
  expect(large.status).toBe(413);
  expect(await large.json()).toHaveProperty("message");
});

it("does not complete a reopened task again when a request is repeated", async () => {
  const a = await person();
  await project("wk-again", a);
  const { key } = await issue(a);
  const status = async (id: string) =>
    (
      await db
        .prepare("SELECT status FROM tasks WHERE id=?")
        .bind(id)
        .first<{ status: string }>()
    )?.status;
  const complete = async (taskId: string, operationId: string) =>
    (await request("/native/widget/complete", { taskId, operationId }, { key }))
      .status;
  // Once for a task the request completed, once for one that already was.
  for (const [id, before] of [
    ["wk-again-open", "todo"],
    ["wk-again-done", "done"],
  ]) {
    await task(id, "wk-again", a);
    await run("UPDATE tasks SET status=? WHERE id=?", before, id);
    const operationId = crypto.randomUUID();
    expect(await complete(id, operationId)).toBe(200);
    expect(await status(id)).toBe("done");
    await run(
      "UPDATE tasks SET status='todo',version=version+1 WHERE id=?",
      id,
    );
    expect(await complete(id, operationId)).toBe(200);
    expect(await status(id)).toBe("todo");
    // The same operation never stands for another task.
    await task(`${id}-other`, "wk-again", a);
    expect(await complete(`${id}-other`, operationId)).toBe(409);
    expect(await status(`${id}-other`)).toBe("todo");
    // Nor for the app's own change of this task.
    const reopening = crypto.randomUUID();
    const { version } = (await db
      .prepare("SELECT version FROM tasks WHERE id=?")
      .bind(id)
      .first<{ version: number }>()) ?? { version: 0 };
    const reopened = await request(
      "/rpc/tasks/setStatus",
      { json: { id, version, status: "in_progress", operationId: reopening } },
      { cookie: a.cookie },
    );
    expect(reopened.status, await reopened.clone().text()).toBe(200);
    expect(await complete(id, reopening)).toBe(409);
    expect(await status(id)).toBe("in_progress");
    // A new tap does complete it.
    expect(await complete(id, crypto.randomUUID())).toBe(200);
    expect(await status(id)).toBe("done");
    // Repeated after the task is gone: what was asked for did happen.
    await run("DELETE FROM tasks WHERE id=?", id);
    expect(await complete(id, operationId)).toBe(200);
    expect(await complete(id, crypto.randomUUID())).toBe(404);
  }
});

it("refuses bad slot lists and months", async () => {
  const { key } = await issue(await person());
  for (const slots of ["", "0", "5", "1,", "1;2", "1,2,3,4,1"])
    expect((await content(key, slots)).status, slots).toBe(400);
  const month = (value: string) =>
    request(`/native/widget/calendar?slot=2&month=${value}`, undefined, {
      key,
    });
  expect((await month("2026-12")).status).toBe(200);
  expect((await month("2026-13")).status).toBe(400);
});

it("replaces the key of the same installation, also for another person", async () => {
  const a = await person(),
    b = await person();
  const first = await issue(a);
  const second = await issue(a, first.installationId);
  expect(await works(first.key)).toBe(401);
  expect(await works(second.key)).toBe(200);
  const other = await issue(b, first.installationId);
  expect(await works(second.key)).toBe(401);
  expect(await works(other.key)).toBe(200);
});

it("keeps the device's key until it gives it up, when it asks with its other id", async () => {
  const a = await person();
  const old = await issue(a);
  // The answer to this one is lost; the device still has the old key.
  const lost = await issue(a);
  expect(await works(old.key)).toBe(200);
  const next = await issue(a, lost.installationId);
  expect(await works(lost.key)).toBe(401);
  expect(await works(old.key)).toBe(200);
  await request("/native/widget/key", undefined, {
    key: old.key,
    method: "DELETE",
  });
  expect(await works(old.key)).toBe(401);
  expect(await works(next.key)).toBe(200);
  // Signing out ends both, also one the device never gave up.
  const spare = await issue(a, old.installationId);
  await request("/auth/sign-out", {}, { cookie: a.cookie });
  expect(await works(next.key)).toBe(401);
  expect(await works(spare.key)).toBe(401);
});

it("keeps the ten newest keys of a person", async () => {
  const a = await person();
  const keys = [];
  for (let i = 0; i < 11; i++) {
    keys.push(await issue(a));
    // Issued in this order, however fast the test runs.
    await run(
      "UPDATE widget_keys SET created_at=created_at-1000 WHERE user_id=?",
      a.id,
    );
  }
  expect(await works(keys[0].key)).toBe(401);
  expect(await works(keys[1].key)).toBe(200);
  expect(await works(keys[10].key)).toBe(200);
  // The newest stays even when the others look as new or newer.
  await run(
    "UPDATE widget_keys SET created_at=? WHERE user_id=?",
    Date.now() + DAY,
    a.id,
  );
  expect(await works((await issue(a)).key)).toBe(200);
});

it("keeps the key a device still uses, also as the oldest of ten", async () => {
  const a = await person();
  const used = await issue(a);
  // Nine newer ones of other devices.
  for (let i = 0; i < 9; i++) {
    const login = await request("/auth/sign-in/email", {
      email: a.email,
      password,
    });
    await run("UPDATE session SET email_confirmed=1 WHERE user_id=?", a.id);
    await issue({ cookie: cookies(login) });
  }
  await run(
    "UPDATE widget_keys SET created_at=created_at-1000 WHERE id=?",
    used.installationId,
  );
  // The answer to this one is lost, so the device goes on with the old key.
  await issue(a);
  expect(await works(used.key)).toBe(200);
  expect(
    await db
      .prepare("SELECT COUNT(*) n FROM widget_keys WHERE user_id=?")
      .bind(a.id)
      .first(),
  ).toEqual({ n: 10 });
});

it("ends the login's keys on sign out and leaves the other logins' alone", async () => {
  const a = await person();
  const login = await request("/auth/sign-in/email", {
    email: a.email,
    password,
  });
  const other = { cookie: cookies(login) };
  await run("UPDATE session SET email_confirmed=1 WHERE user_id=?", a.id);
  const mine = await issue(a),
    theirs = await issue(other);
  expect(
    (await request("/auth/sign-out", {}, { cookie: a.cookie })).status,
  ).toBe(200);
  expect(await works(mine.key)).toBe(401);
  expect(await works(theirs.key)).toBe(200);
});

it("lets the app give up its key without a login", async () => {
  const { key } = await issue(await person());
  expect(
    (
      await request("/native/widget/key", undefined, {
        key,
        method: "DELETE",
      })
    ).status,
  ).toBe(200);
  expect(await works(key)).toBe(401);
});

it("gives up only the key that was sent, not one issued meanwhile", async () => {
  const a = await person();
  const old = await issue(a);
  const found = await findWidgetKey(
    { DB: db } as unknown as Env,
    `Bearer ${old.key}`,
  );
  if (!found) throw new Error("The key must work first");
  const next = await issue(a, old.installationId);
  await revokeWidgetKey({ DB: db } as unknown as Env, found);
  expect(await works(next.key)).toBe(200);
});

it("cannot end a login without ending its keys", async () => {
  const a = await person();
  const { key } = await issue(a);
  // If the keys cannot be deleted, the login is not deleted either.
  await run(
    "CREATE TRIGGER test_block BEFORE DELETE ON widget_keys BEGIN SELECT RAISE(ABORT,'blocked'); END",
  );
  try {
    const refused = await request("/auth/sign-out", {}, { cookie: a.cookie });
    // Says so, and leaves the cookie, so the same sign-out can be retried.
    expect(refused.status).toBe(500);
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(
      await db
        .prepare("SELECT COUNT(*) AS n FROM session WHERE user_id=?")
        .bind(a.id)
        .first(),
    ).toEqual({ n: 1 });
  } finally {
    await run("DROP TRIGGER test_block");
  }
  const retried = await request("/auth/sign-out", {}, { cookie: a.cookie });
  expect(retried.status).toBe(200);
  expect(cookies(retried)).toContain("session_token=;");
  expect(await works(key)).toBe(401);
  // Signing out again, or without a login, is still fine.
  expect(
    (await request("/auth/sign-out", {}, { cookie: a.cookie })).status,
  ).toBe(200);
  expect((await request("/auth/sign-out", {})).status).toBe(200);
});

it("does not let another site sign someone out", async () => {
  const a = await person();
  const { key } = await issue(a);
  const response = await mf.dispatchFetch(`${origin}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "198.51.100.77",
      Origin: "https://evil.example.test",
      Cookie: a.cookie,
    },
    body: "{}",
  });
  expect(response.status).toBe(403);
  expect(await works(key)).toBe(200);
});

it("ends the keys of someone who sets a first password", async () => {
  const a = await person();
  await run("UPDATE account SET password=NULL WHERE user_id=?", a.id);
  const { key } = await issue(a);
  await run(
    "INSERT INTO account(id,account_id,provider_id,user_id,password,updated_at) VALUES(?,?,'credential',?,'hash',1)",
    crypto.randomUUID(),
    a.id,
    a.id,
  );
  expect(await works(key)).toBe(401);
  // An unrelated account update, such as new provider tokens, ends nothing.
  const next = await issue(a);
  await run("UPDATE account SET access_token='x' WHERE user_id=?", a.id);
  expect(await works(next.key)).toBe(200);
});

// The login is long gone, so nothing but the user's id connects the key.
async function expiredLogin() {
  const a = await person();
  const { key } = await issue(a);
  await run("UPDATE session SET expires_at=1 WHERE user_id=?", a.id);
  // Asking for the expired session makes the auth library delete it.
  await request("/auth/get-session", undefined, { cookie: a.cookie });
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM session WHERE user_id=?")
      .bind(a.id)
      .first(),
  ).toEqual({ n: 0 });
  expect(await works(key)).toBe(200);
  return { ...a, key };
}

it("ends every key on a password reset, also after the login expired", async () => {
  const a = await expiredLogin();
  // The sign-up code went to the same address less than a minute ago.
  await run("DELETE FROM request_limits");
  expect(
    (
      await request("/auth/request-password-reset", {
        email: a.email,
        redirectTo: `${origin}/reset-password`,
      })
    ).status,
  ).toBe(200);
  const link = mail.get(a.email)?.match(/https:\/\/\S+/)?.[0] ?? "";
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  const reset = await request("/auth/reset-password", {
    token,
    newPassword: "another-test-password-42",
  });
  expect(reset.status, await reset.clone().text()).toBe(200);
  expect(await works(a.key)).toBe(401);
});

it("ends every key on a password change, and none when it is refused", async () => {
  const a = await expiredLogin();
  const login = await request("/auth/sign-in/email", {
    email: a.email,
    password,
  });
  await run("UPDATE session SET email_confirmed=1 WHERE user_id=?", a.id);
  const change = (currentPassword: string) =>
    request(
      "/auth/change-password",
      { currentPassword, newPassword: "another-test-password-42" },
      { cookie: cookies(login) },
    );
  expect((await change("wrong-password-42")).status).toBe(400);
  expect(await works(a.key)).toBe(200);
  expect((await change(password)).status).toBe(200);
  expect(await works(a.key)).toBe(401);
});

it("ends every key on a suspension, also after the login expired", async () => {
  const a = await expiredLogin();
  // Refused by the suspension itself, before the key is even deleted.
  await run("UPDATE user SET suspended_at=1 WHERE id=?", a.id);
  expect(await works(a.key)).toBe(401);
  await run("UPDATE user SET suspended_at=NULL WHERE id=?", a.id);
  expect(await works(a.key)).toBe(200);
  await db.batch(
    SUSPEND_SQL.map((query, i) =>
      db.prepare(query).bind(...(i === 0 ? [Date.now(), a.id] : [a.id])),
    ),
  );
  await run("UPDATE user SET suspended_at=NULL WHERE id=?", a.id);
  expect(await works(a.key)).toBe(401);
});

it("ends every key when the account is deleted", async () => {
  const a = await person();
  const { key } = await issue(a);
  const response = await request(
    "/rpc/account/delete",
    {
      json: {
        decisions: [],
        confirmation: "退会する",
        operationId: crypto.randomUUID(),
      },
    },
    { cookie: a.cookie },
  );
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await works(key)).toBe(401);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM widget_keys WHERE user_id=?")
      .bind(a.id)
      .first(),
  ).toEqual({ n: 0 });
});

it("limits each person whatever key they use, and bad keys by address", async () => {
  const someone = await person();
  const a = await issue(someone),
    b = await issue(await person());
  // Another minute would start the count again.
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 15_000) await new Promise((resolve) => setTimeout(resolve, left));
  const statuses = [];
  for (let i = 0; i < 61; i++) statuses.push(await works(a.key));
  expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
  expect(statuses[60]).toBe(429);
  // A new key does not start a new count.
  const spare = await issue(someone);
  expect(await works(spare.key)).toBe(429);
  // Giving a key up still works.
  expect(
    (
      await request("/native/widget/key", undefined, {
        key: spare.key,
        method: "DELETE",
      })
    ).status,
  ).toBe(200);
  expect(await works(b.key)).toBe(200);
  const ip = "203.0.113.9";
  const bad = `kwk_${"B".repeat(43)}`;
  await request("/native/widget/content?slots=1", undefined, { key: bad, ip });
  await request("/native/widget/key", undefined, {
    key: bad,
    ip,
    method: "DELETE",
  });
  expect(
    await db
      .prepare("SELECT count FROM request_limits WHERE key LIKE ?")
      .bind(`${ip}:%`)
      .first(),
  ).toEqual({ count: 2 });
}, 90_000);

it("removes expired keys with the daily cleanup only", async () => {
  const old = await issue(await person()),
    live = await issue(await person());
  await run(
    "UPDATE widget_keys SET expires_at=? WHERE id=?",
    Date.now() - 1,
    old.installationId,
  );
  await cleanupMobile({ DB: db } as unknown as Env);
  const left = (
    await db.prepare("SELECT id FROM widget_keys").all<{ id: string }>()
  ).results.map((row) => row.id);
  expect(left).not.toContain(old.installationId);
  expect(left).toContain(live.installationId);
});

it("bounds the refresh interval the operator can set", () => {
  const minutes = (value?: string) =>
    widgetRefreshMinutes({ WIDGET_REFRESH_MINUTES: value } as Env);
  expect(minutes()).toBe(60);
  expect(minutes("180")).toBe(180);
  expect(minutes("5")).toBe(30);
  expect(minutes("99999")).toBe(1440);
  expect(minutes("often")).toBe(60);
  expect(minutes("")).toBe(60);
});
