import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { symmetricEncrypt } from "better-auth/crypto";
import { SignJWT } from "jose";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const SERVICES_ID = "dev.crelo.service";
const BUNDLE_ID = "dev.crelo.kotoseto";
const SECRET = "local-only-account-deletion-test-secret";
const CONFLICT_MESSAGE =
  "プロジェクトのメンバーが変わりました。退会の画面を開き直してください";
const op = () => crypto.randomUUID();
const revoked: { token: string | null; type: string | null }[] = [];
const appleRevoked: Record<string, string>[] = [];
// The HTTP status the intercepted Apple /auth/revoke answers with, by client ID.
let appleRevokeStatus = (_clientId: string) => 200;
const logs: string[] = [];
let mf: Miniflare, db: D1Database;
async function applePrivateKey() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const body = btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.exportKey("pkcs8", pair.privateKey),
      ),
    ),
  );
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----`;
}
const outbound = async (request: {
  url: string;
  text(): Promise<string>;
  headers: { get(key: string): string | null };
}) => {
  if (request.url === "https://oauth2.googleapis.com/revoke") {
    revoked.push({
      token: new URLSearchParams(await request.text()).get("token"),
      type: request.headers.get("Content-Type"),
    });
    return new RuntimeResponse(null, { status: 200 });
  }
  if (request.url === "https://appleid.apple.com/auth/revoke") {
    const form = new URLSearchParams(await request.text());
    appleRevoked.push({
      client_id: form.get("client_id") ?? "",
      token: form.get("token") ?? "",
      token_type_hint: form.get("token_type_hint") ?? "",
    });
    return new RuntimeResponse(null, {
      status: appleRevokeStatus(form.get("client_id") ?? ""),
    });
  }
  return new RuntimeResponse(null, { status: 404 });
};
const collectLogs = (
  stdout: NodeJS.ReadableStream,
  stderr: NodeJS.ReadableStream,
) => {
  for (const stream of [stdout, stderr])
    stream.on("data", (chunk) => logs.push(String(chunk)));
};
function client(
  user = "demo-owner",
  server?: () => Miniflare,
): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return (server?.() ?? mf).dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
async function migrate(db: D1Database) {
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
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
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: SECRET,
      OWNER_EMAIL: "owner@example.test",
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY1234567",
      APPLE_PRIVATE_KEY: await applePrivateKey(),
      APPLE_SERVICE_ID: SERVICES_ID,
    },
    outboundService: outbound,
    handleRuntimeStdio: collectLogs,
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db);
});
afterAll(async () => {
  await mf?.dispose();
});

describe("deleted accounts", () => {
  it("rejects a deleted user's dev session", async () => {
    await db
      .prepare("UPDATE user SET deleted_at=? WHERE id='demo-leaver'")
      .bind(Date.now())
      .run();
    try {
      await expect(client("demo-leaver").snapshot()).rejects.toMatchObject({
        status: 401,
      });
    } finally {
      await db
        .prepare("UPDATE user SET deleted_at=NULL WHERE id='demo-leaver'")
        .run();
    }
    expect((await client("demo-leaver").snapshot()).workspace?.id).toBe(
      "workspace-main",
    );
  });
});

const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
const first = <T = Record<string, unknown>>(
  query: string,
  ...values: unknown[]
) =>
  db
    .prepare(query)
    .bind(...values)
    .first<T>();
const count = async (query: string, ...values: unknown[]) =>
  (await first<{ n: number }>(query, ...values))?.n;
async function linkInvite(
  by: AppRouterClient,
  projectId: string,
  email = "link@example.test",
) {
  const created = await by.invitations.create({
    projectId,
    email,
    operationId: op(),
  });
  return { id: created.id, token: new URL(created.url).hash.slice(8) };
}
async function join(
  by: AppRouterClient,
  projectId: string,
  who: AppRouterClient,
) {
  const { token } = await linkInvite(by, projectId);
  await who.invitations.accept({ token, operationId: op() });
}

describe("account deletion", () => {
  const leaver = client("demo-leaver"),
    owner = client("demo-owner"),
    member = client("demo-member");
  let solo: string,
    sharedA: string,
    sharedB: string,
    ownerProject: string,
    pendingInvitation: string,
    addressedPending: string,
    neverJoinedPending: string,
    emailProject: string,
    deletionId: string;
  let all: (
    | { projectId: string; action: "transfer"; userId: string }
    | { projectId: string; action: "delete"; memberIds: string[] }
  )[];
  const PERSONAL: [string, string][] = [
    ["session", "user_id"],
    ["account", "user_id"],
    ["verification", "value"],
    ["personal_notes", "user_id"],
    ["page_layouts", "user_id"],
    ["mobile_page_layouts", "user_id"],
    ["widget_slots", "user_id"],
    ["notifications", "user_id"],
    ["push_devices", "user_id"],
    ["friends", "user_id"],
    ["user_profiles", "user_id"],
    ["profile_avatars", "user_id"],
    ["google_calendar_connections", "user_id"],
    ["google_calendar_events", "user_id"],
    ["workspace_members", "user_id"],
    ["storage_limits", "user_id"],
    ["project_members", "user_id"],
    ["chat_read_states", "user_id"],
    ["project_completion_preferences", "user_id"],
    ["task_completion_preferences", "user_id"],
    ["task_drafts", "user_id"],
  ];
  // Every row that belongs to the leaver, so a refused deletion can be
  // compared with the state before it.
  async function leaverState() {
    const state: Record<string, unknown> = {
      user: await first("SELECT * FROM user WHERE id='demo-leaver'"),
      projects: await count(
        "SELECT COUNT(*) AS n FROM projects WHERE id IN (?,?,?,?)",
        solo,
        sharedA,
        sharedB,
        ownerProject,
      ),
      hosts: (
        await db
          .prepare(
            "SELECT id,host_id FROM projects WHERE id IN (?,?) ORDER BY id",
          )
          .bind(sharedA, sharedB)
          .all()
      ).results,
      tasks: await count("SELECT COUNT(*) AS n FROM tasks"),
      assigned: await count(
        "SELECT COUNT(*) AS n FROM tasks WHERE assignee_id='demo-leaver'",
      ),
      fileDeletions: await count("SELECT COUNT(*) AS n FROM file_deletions"),
      invitations: (
        await db
          .prepare(
            "SELECT id,revoked,inviter_name FROM invitations WHERE inviter_id='demo-leaver' ORDER BY id",
          )
          .all()
      ).results,
      friendContacts: await count(
        "SELECT COUNT(*) AS n FROM friends WHERE contact_user_id='demo-leaver'",
      ),
      recurringActive: await count(
        "SELECT COUNT(*) AS n FROM recurring_tasks WHERE creator_id='demo-leaver' AND active=1",
      ),
    };
    for (const [table, column] of PERSONAL)
      state[table] = await count(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${column}='demo-leaver'`,
      );
    return state;
  }

  beforeAll(async () => {
    const create = async (by: AppRouterClient, name: string) =>
      (
        await by.projects.create({
          workspaceId: "workspace-main",
          name,
          color: "#62866b",
          operationId: op(),
        })
      ).id;
    solo = await create(leaver, "ひとりのプロジェクト");
    sharedA = await create(leaver, "共有A");
    sharedB = await create(leaver, "共有B");
    await join(leaver, sharedA, member);
    await join(leaver, sharedB, member);
    ownerProject = await create(owner, "持ち主のプロジェクト");
    await join(owner, ownerProject, leaver);
    // Creating invitations needs the admin role; the host stays demo-owner.
    await run(
      "UPDATE project_members SET role='admin' WHERE project_id=? AND user_id='demo-leaver'",
      ownerProject,
    );
    pendingInvitation = (await linkInvite(leaver, ownerProject)).id;
    // Invitations addressed to the leaver: one accepted (email-bound), one
    // still pending in a project the leaver leaves, one pending in a project
    // the leaver never joined.
    emailProject = await create(owner, "メールで招待されたプロジェクト");
    await leaver.invitations.acceptReceived({
      id: (
        await owner.invitations.create({
          projectId: emailProject,
          email: "leaver@example.test",
          operationId: op(),
        })
      ).id,
      operationId: op(),
    });
    addressedPending = (
      await owner.invitations.create({
        projectId: ownerProject,
        email: "Leaver@example.test",
        operationId: op(),
      })
    ).id;
    neverJoinedPending = (
      await owner.invitations.create({
        projectId: await create(owner, "参加していないプロジェクト"),
        email: "leaver@example.test",
        operationId: op(),
      })
    ).id;
    all = [
      { projectId: sharedA, action: "transfer", userId: "demo-member" },
      { projectId: sharedB, action: "delete", memberIds: ["demo-member"] },
    ];
    const now = new Date().toISOString();
    // Work in demo-owner's project that must survive the departure.
    await run(
      "INSERT INTO tasks(id,project_id,title,status,priority,assignee_id,created_at,updated_at) VALUES('leaver-task',?,'担当のタスク','todo','none','demo-leaver',?,?)",
      ownerProject,
      now,
      now,
    );
    await run(
      "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES('leaver-message',?,'demo-leaver','残る投稿',?,?)",
      ownerProject,
      now,
      now,
    );
    await run(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('leaver-attachment',?,'demo-leaver','a.png','image/png',10,'objects/leaver-attachment','h1',1,?)",
      ownerProject,
      now,
    );
    await run(
      "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('leaver-attachment','message','leaver-message')",
    );
    await run(
      "INSERT INTO recurring_tasks(id,project_id,creator_id,template_json,unit,interval,advance_days,next_occurrence,created_at,updated_at) VALUES('leaver-recurring',?,'demo-leaver','{\"assigneeId\":\"demo-leaver\"}','week',1,0,1,?,?)",
      ownerProject,
      now,
      now,
    );
    await run(
      "INSERT INTO chat_read_states(user_id,project_id,updated_at) VALUES('demo-leaver',?,?)",
      ownerProject,
      now,
    );
    await run(
      "INSERT INTO project_completion_preferences(user_id,project_id,updated_at) VALUES('demo-leaver',?,?)",
      ownerProject,
      now,
    );
    await run(
      "INSERT INTO task_completion_preferences(user_id,task_id,project_id,enabled,updated_at) VALUES('demo-leaver','leaver-task',?,1,?)",
      ownerProject,
      now,
    );
    // Content in sharedB, which the leaver deletes.
    await run(
      "INSERT INTO tasks(id,project_id,title,status,priority,created_at,updated_at) VALUES('shared-b-task',?,'消えるタスク','todo','none',?,?)",
      sharedB,
      now,
      now,
    );
    await run(
      "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES('shared-b-message',?,'demo-member','消える投稿',?,?)",
      sharedB,
      now,
      now,
    );
    await run(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('shared-b-attachment',?,'demo-member','b.png','image/png',10,'objects/shared-b-attachment','h2',1,?)",
      sharedB,
      now,
    );
    // Personal data.
    const expires = Date.now() + 86_400_000;
    for (const [query, ...values] of [
      [
        "INSERT INTO session(id,expires_at,token,updated_at,user_id) VALUES('leaver-session',?,'leaver-session-token',?,'demo-leaver')",
        expires,
        Date.now(),
      ],
      [
        "INSERT INTO login_confirmation_challenges(session_id,nonce,code_hash,sent_at,expires_at) VALUES('leaver-session','n','c',?,?)",
        Date.now(),
        expires,
      ],
      [
        "INSERT INTO account(id,account_id,provider_id,user_id,refresh_token,access_token,updated_at) VALUES('leaver-google','g-1','google','demo-leaver',?,?,?)",
        await symmetricEncrypt({
          key: SECRET,
          data: "test-only-google-refresh-token",
        }),
        await symmetricEncrypt({
          key: SECRET,
          data: "test-only-google-access-token",
        }),
        Date.now(),
      ],
      [
        "INSERT INTO verification(id,identifier,value,expires_at) VALUES('leaver-reset','reset-password:leaver-token','demo-leaver',?)",
        expires,
      ],
      [
        "INSERT INTO verification(id,identifier,value,expires_at) VALUES('leaver-mail','leaver@example.test','x',?)",
        expires,
      ],
      [
        "INSERT INTO personal_notes(id,user_id,title,created_at,updated_at) VALUES('leaver-note','demo-leaver','メモ',?,?)",
        now,
        now,
      ],
      [
        "INSERT INTO task_drafts(id,user_id,project_id,data,created_at,updated_at) VALUES('leaver-draft','demo-leaver',NULL,'{\"title\":\"下書き\"}',?,?)",
        now,
        now,
      ],
      [
        "INSERT INTO page_layouts(user_id,workspace_id,data) VALUES('demo-leaver','workspace-main','{}')",
      ],
      [
        "INSERT INTO mobile_page_layouts(user_id,workspace_id,data) VALUES('demo-leaver','workspace-main','{}')",
      ],
      [
        "INSERT INTO widget_slots(user_id,slot,kind,project_id,assignee,period,priority,updated_at) VALUES('demo-leaver',1,'tasks',?,'all','all','all',?)",
        solo,
        now,
      ],
      [
        "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at) VALUES('leaver-notification','demo-leaver',?,'mention','通知','leaver-notification',?)",
        ownerProject,
        now,
      ],
      [
        "INSERT INTO push_devices(id,user_id,session_id,token,platform,registered_at) VALUES('leaver-device','demo-leaver','leaver-session','ExponentPushToken[leaver]','ios',?)",
        now,
      ],
      [
        "INSERT INTO push_deliveries(notification_id,device_id,next_attempt_at,updated_at) VALUES('leaver-notification','leaver-device',?,?)",
        now,
        now,
      ],
      [
        "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('leaver-friend','demo-leaver','member@example.test','demo-member',?)",
        now,
      ],
      [
        "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('friend-of-leaver','demo-member','leaver@example.test','demo-leaver',?)",
        now,
      ],
      [
        "INSERT INTO profile_avatars(id,user_id,mime,size,object_key,hash,ready,created_at) VALUES('leaver-avatar','demo-leaver','image/png',10,'avatars/leaver','h3',1,?)",
        now,
      ],
      [
        "INSERT INTO user_profiles(user_id,name,avatar_id,updated_at) VALUES('demo-leaver','退会テスト用の表示名','leaver-avatar',?)",
        now,
      ],
      [
        "INSERT INTO google_calendar_connections(user_id,account_id,calendar_tag,created_at,updated_at) VALUES('demo-leaver','leaver-google','leaver-tag',?,?)",
        now,
        now,
      ],
      [
        "INSERT INTO google_calendar_events(user_id,task_id,calendar_id,event_id) VALUES('demo-leaver','leaver-task','cal','ev')",
      ],
      [
        "INSERT INTO storage_limits(user_id,bytes,updated_at) VALUES('demo-leaver',10,?)",
        now,
      ],
    ] as [string, ...unknown[]][])
      await run(query, ...values);
  });

  it("returns shared and solo host projects", async () => {
    const plan = await leaver.account.prepareDeletion();
    expect(plan.blocked).toBe(false);
    expect(plan.shared.map((p) => p.projectId).sort()).toEqual(
      [sharedA, sharedB].sort(),
    );
    expect(plan.shared[0].members.map((m) => m.id)).toEqual(["demo-member"]);
    expect(plan.shared.find((p) => p.projectId === sharedA)).toEqual({
      projectId: sharedA,
      name: "共有A",
      members: [{ id: "demo-member", name: "佐藤 美咲" }],
    });
    expect(plan.solo).toEqual([
      { projectId: solo, name: "ひとりのプロジェクト" },
    ]);
  });
  // Without PLAN_LIMITS_ENABLED here: a contract outlives a pause of the plans.
  it.each<[string, unknown[][], string | undefined]>([
    ["nothing on Free", [], undefined],
    [
      "the Web",
      [["revenuecat", 1, "2999-01-01T00:00:00.000Z", "stripe"]],
      "web",
    ],
    [
      "the App Store",
      [["revenuecat", 1, "2999-01-01T00:00:00.000Z", "app_store"]],
      "app_store",
    ],
    [
      "Google Play",
      [["revenuecat", 1, "2999-01-01T00:00:00.000Z", "play_store"]],
      "play_store",
    ],
    [
      "nothing for a Plus added by hand",
      [["manual", 1, null, null]],
      undefined,
    ],
    [
      "the purchase beside a Plus added by hand",
      [
        ["manual", 1, null, null],
        ["revenuecat", 1, "2999-01-01T00:00:00.000Z", "app_store"],
      ],
      "app_store",
    ],
    [
      "nothing for a purchase that has ended",
      [
        ["manual", 1, null, null],
        ["revenuecat", 0, "2026-01-01T00:00:00.000Z", "app_store"],
      ],
      undefined,
    ],
  ])("names where Plus was bought: %s", async (_name, sources, billing) => {
    try {
      for (const source of sources)
        await run(
          "INSERT INTO subscriptions(user_id,source,active,expires_at,store,updated_at) VALUES('demo-leaver',?,?,?,?,?)",
          ...source,
          new Date().toISOString(),
        );
      expect((await leaver.account.prepareDeletion()).billing).toBe(billing);
    } finally {
      await run("DELETE FROM subscriptions WHERE user_id='demo-leaver'");
    }
  });
  it("blocks the owner account", async () => {
    expect((await owner.account.prepareDeletion()).blocked).toBe(true);
    await expect(
      owner.account.delete({
        decisions: [],
        confirmation: "退会する",
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: "このアカウントはサービスの管理者のため、退会できません",
    });
  });
  it("rejects a wrong confirmation and missing or extra decisions", async () => {
    const before = await leaverState();
    await expect(
      leaver.account.delete({
        decisions: all,
        confirmation: "退会",
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "確認のため「退会する」と入力してください",
    });
    await expect(
      leaver.account.delete({
        decisions: all.slice(1),
        confirmation: "退会する",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409, message: CONFLICT_MESSAGE });
    await expect(
      leaver.account.delete({
        decisions: [
          ...all,
          { projectId: "project-web", action: "delete", memberIds: [] },
        ],
        confirmation: "退会する",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    const deleteB = (memberIds: string[]) => ({
      projectId: sharedB,
      action: "delete" as const,
      memberIds,
    });
    for (const decisions of [
      [all[0], all[1], all[1]],
      // Deleting with members other than those shown.
      [all[0], deleteB([])],
      [all[0], deleteB(["demo-member", "demo-outsider"])],
      [all[0], deleteB(["demo-member", "demo-member"])],
      [{ ...all[0], userId: "demo-outsider" }, all[1]],
      [{ ...all[0], userId: "demo-leaver" }, all[1]],
      [
        all[0],
        { projectId: solo, action: "delete" as const, memberIds: [] },
        all[1],
      ],
    ])
      await expect(
        leaver.account.delete({
          decisions,
          confirmation: "退会する",
          operationId: op(),
        }),
      ).rejects.toMatchObject({ status: 409 });
    expect(await leaverState()).toEqual(before);
    expect(revoked).toEqual([]);
  });
  it("changes nothing when someone joins a solo project after preparing", async () => {
    await join(leaver, solo, member);
    const before = await leaverState();
    await expect(
      leaver.account.delete({
        decisions: all,
        confirmation: "退会する",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 409, message: CONFLICT_MESSAGE });
    expect(await leaverState()).toEqual(before);
    expect(revoked).toEqual([]);
    await member.projects.leave({ projectId: solo, operationId: op() });
  });
  it("re-checks every plan condition inside the batch", async () => {
    const { deletionGuard } = await import("../packages/api/src/account");
    const ctx = {
      env: { DB: db },
      user: { id: "demo-leaver" },
    } as unknown as Context;
    const sets = {
      transfers: [{ projectId: sharedA, userId: "demo-member" }],
      chosen: [{ projectId: sharedB, memberIds: ["demo-member"] }],
      deletions: [sharedB, solo],
      solo: [solo],
      departures: [sharedA, ownerProject, emailProject],
    };
    const evaluate = async (value = sets) => {
      const guard = deletionGuard(ctx, value);
      return (
        await first<{ ok: number }>(
          `SELECT (${guard.query}) AS ok`,
          ...guard.values,
        )
      )?.ok;
    };
    expect(await evaluate()).toBe(1);
    // Someone joined a solo project.
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      solo,
    );
    expect(await evaluate()).toBe(0);
    await run(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      solo,
    );
    // Someone joined a shared project chosen for deletion.
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-outsider','member')",
      sharedB,
    );
    expect(await evaluate()).toBe(0);
    await run(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-outsider'",
      sharedB,
    );
    // A member of a project chosen for deletion left.
    await run(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      sharedB,
    );
    expect(await evaluate()).toBe(0);
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      sharedB,
    );
    // The transfer target left.
    await run(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      sharedA,
    );
    expect(await evaluate()).toBe(0);
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      sharedA,
    );
    // The leaver joined another project.
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES('project-web','demo-leaver','member')",
    );
    expect(await evaluate()).toBe(0);
    await run(
      "DELETE FROM project_members WHERE project_id='project-web' AND user_id='demo-leaver'",
    );
    // The leaver no longer hosts a project in the plan.
    await run("UPDATE projects SET host_id='demo-member' WHERE id=?", sharedB);
    expect(await evaluate()).toBe(0);
    await run("UPDATE projects SET host_id='demo-leaver' WHERE id=?", sharedB);
    // A hosted shared project without a decision.
    expect(
      await evaluate({
        ...sets,
        deletions: [solo],
        departures: [sharedA, sharedB, ownerProject, emailProject],
      }),
    ).toBe(0);
    // The account was already deleted.
    await run("UPDATE user SET deleted_at=1 WHERE id='demo-leaver'");
    expect(await evaluate()).toBe(0);
    await run("UPDATE user SET deleted_at=NULL WHERE id='demo-leaver'");
    expect(await evaluate()).toBe(1);
  });
  it("does not revoke Google access when the batch fails", async () => {
    await run(
      "CREATE TRIGGER fail_leaver_deletion BEFORE UPDATE ON user WHEN NEW.id='demo-leaver' AND NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'forced failure'); END",
    );
    const before = await leaverState();
    try {
      await expect(
        leaver.account.delete({
          decisions: all,
          confirmation: "退会する",
          operationId: op(),
        }),
      ).rejects.toBeDefined();
    } finally {
      await run("DROP TRIGGER fail_leaver_deletion");
    }
    expect(await leaverState()).toEqual(before);
    expect(revoked).toEqual([]);
  });
  it("deletes the account", async () => {
    deletionId = op();
    const result = await leaver.account.delete({
      decisions: all,
      confirmation: " 退会する ",
      operationId: deletionId,
    });
    expect(result).toEqual({ deleted: true });

    // Google access is revoked with the decrypted refresh token.
    expect(revoked).toEqual([
      {
        token: "test-only-google-refresh-token",
        type: "application/x-www-form-urlencoded",
      },
    ]);

    // sharedA moved to demo-member; the leaver is gone from it.
    expect(
      await first("SELECT host_id AS hostId FROM projects WHERE id=?", sharedA),
    ).toEqual({ hostId: "demo-member" });
    expect(
      await db
        .prepare(
          "SELECT user_id AS userId,role FROM project_members WHERE project_id=?",
        )
        .bind(sharedA)
        .all()
        .then((r) => r.results),
    ).toEqual([{ userId: "demo-member", role: "admin" }]);
    expect(
      await first(
        "SELECT user_id AS userId,kind,title FROM notifications WHERE event_key=?",
        `host:${deletionId}:${sharedA}`,
      ),
    ).toEqual({
      userId: "demo-member",
      kind: "host",
      title:
        "退会したユーザーさんから、プロジェクト「共有A」のホストを引き継ぎました",
    });
    // The leaver's real name never reaches another user's host notice.
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM notifications WHERE kind='host' AND title LIKE ?",
        "%退会テスト用%",
      ),
    ).toBe(0);

    // sharedB and solo are gone with their content.
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM projects WHERE id IN (?,?)",
        sharedB,
        solo,
      ),
    ).toBe(0);
    for (const table of ["tasks", "messages", "attachments", "project_members"])
      expect(
        await count(
          `SELECT COUNT(*) AS n FROM ${table} WHERE project_id IN (?,?)`,
          sharedB,
          solo,
        ),
        table,
      ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM file_deletions WHERE object_key IN ('objects/shared-b-attachment','avatars/leaver')",
      ),
    ).toBe(2);

    // demo-owner's project keeps the leaver's work.
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM project_members WHERE project_id=? AND user_id='demo-leaver'",
        ownerProject,
      ),
    ).toBe(0);
    expect(
      await first("SELECT assignee_id AS a FROM tasks WHERE id='leaver-task'"),
    ).toEqual({ a: null });
    expect(
      await first(
        "SELECT author_id AS a FROM messages WHERE id='leaver-message'",
      ),
    ).toEqual({ a: "demo-leaver" });
    expect(
      await first(
        "SELECT uploader_id AS a FROM attachments WHERE id='leaver-attachment'",
      ),
    ).toEqual({ a: "demo-leaver" });
    expect(
      await first(
        "SELECT active,json_extract(template_json,'$.assigneeId') AS assignee FROM recurring_tasks WHERE id='leaver-recurring'",
      ),
    ).toEqual({ active: 0, assignee: null });
    expect(
      await first(
        "SELECT revoked,inviter_name AS name FROM invitations WHERE id=?",
        pendingInvitation,
      ),
    ).toEqual({ revoked: 1, name: "退会したユーザー" });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM invitations WHERE inviter_id='demo-leaver' AND inviter_name<>'退会したユーザー'",
      ),
    ).toBe(0);
    // No invitation tied to the leaver keeps the address.
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM invitations WHERE accepted_by='demo-leaver' AND email<>'deleted-demo-leaver@deleted.invalid'",
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM invitations WHERE lower(email)='leaver@example.test'",
      ),
    ).toBe(0);
    expect(
      await first(
        "SELECT email,revoked,accepted_by AS acceptedBy FROM invitations WHERE id=?",
        addressedPending,
      ),
    ).toEqual({
      email: "deleted-demo-leaver@deleted.invalid",
      revoked: 1,
      acceptedBy: null,
    });
    expect(
      await first(
        "SELECT email,revoked,accepted_by AS acceptedBy FROM invitations WHERE id=?",
        neverJoinedPending,
      ),
    ).toEqual({
      email: "deleted-demo-leaver@deleted.invalid",
      revoked: 1,
      acceptedBy: null,
    });

    // The user row stays, without personal data.
    const user = await first<Record<string, unknown>>(
      "SELECT name,email,image,email_verified AS verified,deleted_at AS deletedAt FROM user WHERE id='demo-leaver'",
    );
    expect(user).toMatchObject({
      name: "退会したユーザー",
      email: "deleted-demo-leaver@deleted.invalid",
      image: null,
      verified: 0,
    });
    expect(user?.deletedAt).toEqual(expect.any(Number));

    for (const [table, column] of PERSONAL)
      expect(
        await count(
          `SELECT COUNT(*) AS n FROM ${table} WHERE ${column}='demo-leaver'`,
        ),
        table,
      ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM verification WHERE identifier IN ('leaver@example.test','reset-password:leaver-token')",
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM login_confirmation_challenges WHERE session_id='leaver-session'",
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM push_deliveries WHERE device_id='leaver-device'",
      ),
    ).toBe(0);
    expect(
      (
        await db
          .prepare("SELECT id FROM operations WHERE user_id='demo-leaver'")
          .all<{ id: string }>()
      ).results.map((r) => r.id),
    ).toEqual([deletionId]);
    expect(
      await first(
        "SELECT email,contact_user_id AS contact FROM friends WHERE id='friend-of-leaver'",
      ),
    ).toEqual({ email: "leaver@example.test", contact: null });
    expect(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
    ).toEqual([]);
    await expect(leaver.snapshot()).rejects.toMatchObject({ status: 401 });
  });
  it("lets the same email register again", async () => {
    // Sign-up itself is covered with a real session in its own instance below.
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM user WHERE lower(email)='leaver@example.test'",
      ),
    ).toBe(0);
    await run(
      "INSERT INTO user(id,name,email,email_verified) VALUES('leaver-again','再登録','leaver@example.test',1)",
    );
    expect(
      await first(
        "SELECT deleted_at AS d FROM user WHERE email='leaver@example.test'",
      ),
    ).toEqual({ d: null });
    await run("DELETE FROM user WHERE id='leaver-again'");
  });
  it("handles 120 host projects in one batch", async () => {
    const newcomer = client("demo-newcomer");
    await newcomer.snapshot();
    const now = new Date().toISOString();
    const solos = Array.from({ length: 120 }, (_, i) => `many-solo-${i}`);
    const joined = Array.from({ length: 110 }, (_, i) => `many-joined-${i}`);
    await db.batch([
      ...solos.flatMap((id) => [
        db
          .prepare(
            "INSERT INTO projects(id,workspace_id,host_id,name,color,created_at) VALUES(?,'workspace-main','demo-newcomer',?,'#62866b',?)",
          )
          .bind(id, id, now),
        db
          .prepare(
            "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-newcomer','admin')",
          )
          .bind(id),
      ]),
      ...joined.flatMap((id) => [
        db
          .prepare(
            "INSERT INTO projects(id,workspace_id,host_id,name,color,created_at) VALUES(?,'workspace-main','demo-owner',?,'#62866b',?)",
          )
          .bind(id, id, now),
        db
          .prepare(
            "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','admin'),(?,'demo-newcomer','member')",
          )
          .bind(id, id),
      ]),
    ]);
    const shared = (
      await newcomer.projects.create({
        workspaceId: "workspace-main",
        name: "みんなのプロジェクト",
        color: "#62866b",
        operationId: op(),
      })
    ).id;
    await join(newcomer, shared, member);
    const plan = await newcomer.account.prepareDeletion();
    expect(plan.solo).toHaveLength(120);
    expect(plan.shared.map((p) => p.projectId)).toEqual([shared]);
    expect(
      await newcomer.account.delete({
        decisions: [
          { projectId: shared, action: "transfer", userId: "demo-member" },
        ],
        confirmation: "退会する",
        operationId: op(),
      }),
    ).toEqual({ deleted: true });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM projects WHERE id LIKE 'many-solo-%'",
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM projects WHERE id LIKE 'many-joined-%'",
      ),
    ).toBe(110);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM project_members WHERE user_id='demo-newcomer'",
      ),
    ).toBe(0);
    expect(
      await first("SELECT host_id AS h FROM projects WHERE id=?", shared),
    ).toEqual({ h: "demo-member" });
  });
  it("keeps an anonymized row that is still referenced through the unconfirmed-user cleanup", async () => {
    const { cleanupUnconfirmedUsers } = await import("../apps/server/src/jobs");
    await cleanupUnconfirmedUsers(
      {
        DB: db,
        AUTH_EMAIL_ENABLED: "true",
      } as unknown as import("../packages/api/src/context").Env,
      new Date("2100-01-01T00:00:00.000Z"),
    );
    expect(
      await first(
        "SELECT name,deleted_at IS NOT NULL AS deleted FROM user WHERE id='demo-leaver'",
      ),
    ).toEqual({ name: "退会したユーザー", deleted: 1 });
    expect(
      await first(
        "SELECT author_id AS a FROM messages WHERE id='leaver-message'",
      ),
    ).toEqual({ a: "demo-leaver" });
  });
});

describe("account deletion with a real session", () => {
  const origin = "https://taskroom.example.test";
  const mail = new Map<string, string>();
  let real: Miniflare,
    realDb: D1Database,
    requestNumber = 0;
  async function request(path: string, body?: unknown, cookie = "") {
    return real.dispatchFetch(`${origin}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
  }
  async function signUp(email: string) {
    const response = await request("/auth/sign-up/email", {
      name: "本物のセッション",
      email,
      password: "test-only-password-42",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const { user } = (await response.json()) as { user: { id: string } };
    expect((await request("/auth/confirmation/send", {}, cookie)).status).toBe(
      200,
    );
    const code = mail.get(email)?.match(/確認コードは (\d{6})/)?.[1];
    expect(
      (await request("/auth/confirmation/verify", { code }, cookie)).status,
    ).toBe(200);
    return { cookie, id: user.id };
  }
  beforeAll(async () => {
    real = new Miniflare({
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
      outboundService: async (request: {
        url: string;
        json(): Promise<unknown>;
      }) => {
        if (request.url === "https://api.resend.com/emails") {
          const data = (await request.json()) as { to: string[]; text: string };
          mail.set(data.to[0], data.text);
          return new RuntimeResponse(
            JSON.stringify({ id: crypto.randomUUID() }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error("Unexpected external request");
      },
    });
    realDb = (await real.getD1Database("DB")) as unknown as D1Database;
    await migrate(realDb);
    // Free leaver@example.test for a real password account.
    await realDb
      .prepare("DELETE FROM workspace_members WHERE user_id='demo-leaver'")
      .run();
    await realDb.prepare("DELETE FROM user WHERE id='demo-leaver'").run();
  });
  afterAll(async () => {
    await real?.dispose();
  });
  it("ends a real session and lets the same email sign up again", async () => {
    const email = "leaver@example.test";
    const { cookie, id } = await signUp(email);
    expect((await request("/rpc/snapshot", { json: {} }, cookie)).status).toBe(
      200,
    );
    expect(
      (
        await request("/auth/request-password-reset", {
          email,
          redirectTo: `${origin}/reset-password`,
        })
      ).status,
    ).toBe(200);
    expect(
      await realDb
        .prepare(
          "SELECT COUNT(*) AS n FROM verification WHERE value=? AND identifier LIKE 'reset-password:%'",
        )
        .bind(id)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
    const deleted = await request(
      "/rpc/account/delete",
      {
        json: { decisions: [], confirmation: "退会する", operationId: op() },
      },
      cookie,
    );
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(((await deleted.json()) as { json: unknown }).json).toEqual({
      deleted: true,
    });
    expect((await request("/rpc/snapshot", { json: {} }, cookie)).status).toBe(
      401,
    );
    expect(
      await realDb
        .prepare(
          "SELECT (SELECT COUNT(*) FROM verification WHERE value=?)+(SELECT COUNT(*) FROM session WHERE user_id=?)+(SELECT COUNT(*) FROM account WHERE user_id=?) AS n",
        )
        .bind(id, id, id)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    // Advance only the fixture's per-recipient mail window (as in
    // auth-confirmation.test.ts); the real limiter is tested there.
    await realDb
      .prepare(
        "DELETE FROM request_limits WHERE key LIKE 'mail:recipient:%:minute:%'",
      )
      .run();
    const again = await signUp(email);
    expect(again.id).not.toBe(id);
    expect(
      await realDb
        .prepare("SELECT email,deleted_at AS d FROM user WHERE id=?")
        .bind(again.id)
        .first(),
    ).toEqual({ email, d: null });
    expect(
      (await request("/rpc/snapshot", { json: {} }, again.cookie)).status,
    ).toBe(200);
  });
});

describe("Apple token revocation on account deletion", () => {
  const person = client("demo-outsider");
  let mfOff: Miniflare, dbOff: D1Database;
  const rest = { decisions: [], confirmation: "退会する" };
  const idToken = (aud: string | string[]) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(aud)
      .sign(new TextEncoder().encode("test-only-not-verified"));
  const encrypted = (data: string) => symmetricEncrypt({ key: SECRET, data });
  async function addApple(
    target: D1Database,
    tokens: { refresh?: string; access?: string; id?: string },
  ) {
    await target
      .prepare(
        "INSERT INTO account(id,account_id,provider_id,user_id,refresh_token,access_token,id_token,updated_at) VALUES('outsider-apple','apple-sub','apple','demo-outsider',?,?,?,?)",
      )
      .bind(
        tokens.refresh ? await encrypted(tokens.refresh) : null,
        tokens.access ? await encrypted(tokens.access) : null,
        tokens.id ?? null,
        Date.now(),
      )
      .run();
  }
  // The deleted user row is only anonymized, so put it back for the next case.
  async function reset(target: D1Database) {
    await target.batch([
      target.prepare("DELETE FROM account WHERE user_id='demo-outsider'"),
      target.prepare(
        "UPDATE user SET deleted_at=NULL,name='別チームのユーザー',email='outsider@example.test',email_verified=1 WHERE id='demo-outsider'",
      ),
      target.prepare(
        "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) VALUES('workspace-private','demo-outsider')",
      ),
    ]);
    appleRevoked.length = 0;
    appleRevokeStatus = () => 200;
    logs.length = 0;
  }
  const hasLog = (event: string) =>
    logs.some((line) =>
      line.includes(JSON.stringify({ event, provider: "apple" })),
    );
  const leave = (by = person) =>
    by.account.delete({ ...rest, operationId: op() });

  beforeAll(async () => {
    mfOff = new Miniflare({
      modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
      compatibilityDate: "2026-07-30",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      r2Buckets: ["FILES", "BACKUPS"],
      durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
      bindings: {
        APP_ENV: "development",
        APP_ORIGIN: "http://localhost",
        BETTER_AUTH_SECRET: SECRET,
        OWNER_EMAIL: "owner@example.test",
        APPLE_TEAM_ID: "TEAM123456",
      },
      outboundService: outbound,
      handleRuntimeStdio: collectLogs,
    });
    dbOff = (await mfOff.getD1Database("DB")) as unknown as D1Database;
    await migrate(dbOff);
    await reset(db);
  });
  afterAll(async () => {
    await mfOff?.dispose();
  });

  it("guards the deletion on the Apple tokens it read", async () => {
    const { appleTokenGuard } = await import("../packages/api/src/account");
    await addApple(db, { refresh: "test-only-apple-refresh" });
    const read = await db
      .prepare(
        "SELECT refresh_token,access_token,id_token FROM account WHERE user_id='demo-outsider' AND provider_id='apple'",
      )
      .all<{
        refresh_token: string | null;
        access_token: string | null;
        id_token: string | null;
      }>();
    const holds = async () =>
      (
        await db
          .prepare(`SELECT ${appleTokenGuard.query} AS ok`)
          .bind(...appleTokenGuard.values("demo-outsider", read.results))
          .first<{ ok: number }>()
      )?.ok;
    expect(await holds()).toBe(1);
    // A concurrent native-token call stores a new refresh token.
    await db
      .prepare(
        "UPDATE account SET refresh_token=? WHERE user_id='demo-outsider' AND provider_id='apple'",
      )
      .bind(await encrypted("test-only-apple-refresh-2"))
      .run();
    expect(await holds()).toBe(0);
    // Without Apple rows, nothing can differ.
    expect(
      (
        await db
          .prepare(`SELECT ${appleTokenGuard.query} AS ok`)
          .bind(...appleTokenGuard.values("demo-member", []))
          .first<{ ok: number }>()
      )?.ok,
    ).toBe(1);
    await reset(db);
  });

  it("revokes with the bundle ID found in the ID token", async () => {
    await addApple(db, {
      refresh: "test-only-apple-refresh",
      access: "test-only-apple-access",
      id: await idToken(BUNDLE_ID),
    });
    await expect(leave()).resolves.toEqual({ deleted: true });
    expect(appleRevoked).toEqual([
      {
        client_id: BUNDLE_ID,
        token: "test-only-apple-refresh",
        token_type_hint: "refresh_token",
      },
    ]);
    expect(hasLog("token_revoke_failed")).toBe(false);
    await reset(db);
  });
  it("revokes with the Services ID found in the ID token", async () => {
    await addApple(db, {
      refresh: "test-only-apple-refresh",
      id: await idToken([SERVICES_ID, "other"]),
    });
    await leave();
    expect(appleRevoked.map((r) => r.client_id)).toEqual([SERVICES_ID]);
    await reset(db);
  });
  it("falls back to the Services ID when the ID token has no audience", async () => {
    await addApple(db, { refresh: "test-only-apple-refresh", id: "garbage" });
    await leave();
    expect(appleRevoked.map((r) => r.client_id)).toEqual([SERVICES_ID]);
    await reset(db);
  });
  it("revokes an access token alone with the access_token hint", async () => {
    await addApple(db, {
      access: "test-only-apple-access",
      id: await idToken(SERVICES_ID),
    });
    await leave();
    expect(appleRevoked).toEqual([
      {
        client_id: SERVICES_ID,
        token: "test-only-apple-access",
        token_type_hint: "access_token",
      },
    ]);
    await reset(db);
  });
  // A Web sign-in's Services-ID refresh token stays when a later iOS sign-in
  // replaces the ID token (bundle-ID aud) without a new refresh token.
  it("retries once with the other client ID when Apple refuses the first", async () => {
    for (const [aud, first, other] of [
      [BUNDLE_ID, BUNDLE_ID, SERVICES_ID],
      [SERVICES_ID, SERVICES_ID, BUNDLE_ID],
    ]) {
      appleRevokeStatus = (clientId) => (clientId === first ? 400 : 200);
      await addApple(db, {
        refresh: "test-only-apple-refresh",
        id: await idToken(aud),
      });
      await expect(leave()).resolves.toEqual({ deleted: true });
      expect(appleRevoked).toEqual(
        [first, other].map((client_id) => ({
          client_id,
          token: "test-only-apple-refresh",
          token_type_hint: "refresh_token",
        })),
      );
      expect(hasLog("token_revoke_failed")).toBe(false);
      await reset(db);
    }
  });
  it("falls through to the Services ID when the ID token has another audience", async () => {
    appleRevokeStatus = (clientId) => (clientId === SERVICES_ID ? 200 : 400);
    await addApple(db, {
      refresh: "test-only-apple-refresh",
      id: await idToken("com.example.other"),
    });
    await expect(leave()).resolves.toEqual({ deleted: true });
    expect(appleRevoked.map((r) => r.client_id)).toEqual([
      "com.example.other",
      SERVICES_ID,
    ]);
    expect(hasLog("token_revoke_failed")).toBe(false);
    await reset(db);
  });
  it("completes the deletion and logs when Apple refuses both client IDs", async () => {
    appleRevokeStatus = () => 400;
    await addApple(db, {
      refresh: "test-only-apple-refresh",
      id: await idToken(BUNDLE_ID),
    });
    await expect(leave()).resolves.toEqual({ deleted: true });
    expect(appleRevoked.map((r) => r.client_id)).toEqual([
      BUNDLE_ID,
      SERVICES_ID,
    ]);
    await expect.poll(() => hasLog("token_revoke_failed")).toBe(true);
    expect(logs.join("")).not.toContain("test-only-apple-refresh");
    expect(
      await db
        .prepare(
          "SELECT deleted_at IS NOT NULL AS gone FROM user WHERE id='demo-outsider'",
        )
        .first(),
    ).toEqual({ gone: 1 });
    await reset(db);
  });
  it("does not revoke Apple access when the batch fails", async () => {
    await addApple(db, {
      refresh: "test-only-apple-refresh",
      id: await idToken(BUNDLE_ID),
    });
    await db
      .prepare(
        "CREATE TRIGGER fail_outsider_deletion BEFORE UPDATE ON user WHEN NEW.id='demo-outsider' AND NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'forced failure'); END",
      )
      .run();
    try {
      await expect(leave()).rejects.toBeDefined();
    } finally {
      await db.prepare("DROP TRIGGER fail_outsider_deletion").run();
    }
    expect(appleRevoked).toEqual([]);
    await reset(db);
  });
  it("skips the revoke and logs it when the Apple secrets are unset", async () => {
    await addApple(dbOff, {
      refresh: "test-only-apple-refresh",
      id: await idToken(BUNDLE_ID),
    });
    await expect(leave(client("demo-outsider", () => mfOff))).resolves.toEqual({
      deleted: true,
    });
    expect(appleRevoked).toEqual([]);
    await expect.poll(() => hasLog("token_revoke_skipped")).toBe(true);
    await reset(dbOff);
  });
});
