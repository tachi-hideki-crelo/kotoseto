import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { bootstrapWorkspace } from "../packages/api/src/services";

let mf: Miniflare, db: D1Database, emptyDb: D1Database;
const op = () => crypto.randomUUID();
function client(user = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return mf.dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
const owner = client("demo-owner");
const member = client("demo-member");
const outsider = client("demo-outsider");
const newcomer = client("demo-newcomer");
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
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB", "EMPTY_DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-open-registration-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  emptyDb = (await mf.getD1Database("EMPTY_DB")) as unknown as D1Database;
  await migrate(db);
  await migrate(emptyDb);
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("open registration workspace", () => {
  it("adds a newly registered user to the main workspace without exposing other projects", async () => {
    const snapshot = await newcomer.snapshot();
    expect(snapshot.workspace?.id).toBe("workspace-main");
    expect(snapshot.projects).toEqual([]);
    const { id } = await newcomer.projects.create({
      workspaceId: "workspace-main",
      name: "はじめてのプロジェクト",
      color: "#62866b",
      operationId: op(),
    });
    expect((await newcomer.snapshot()).projects.map((p) => p.id)).toEqual([id]);
    expect((await newcomer.snapshot()).people.map((p) => p.id)).toEqual([
      "demo-newcomer",
    ]);
  });
  it("keeps a member in the main workspace on later snapshots without writing", async () => {
    expect((await newcomer.snapshot()).workspace?.id).toBe("workspace-main");
    expect((await newcomer.snapshot()).workspace?.id).toBe("workspace-main");
    const statements: string[] = [];
    const ctx = {
      env: {
        DB: {
          prepare: (query: string) => {
            statements.push(query);
            return db.prepare(query);
          },
        },
        OWNER_EMAIL: "owner@example.test",
      },
      user: { id: "demo-newcomer", email: "newcomer@example.test" },
    } as unknown as Context;
    await bootstrapWorkspace(ctx);
    expect(
      statements.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/i.test(q)),
    ).toEqual([]);
  });
  it("lets the local session switcher pick the newcomer seed user", async () => {
    const pick = (userId: string) =>
      mf.dispatchFetch("http://localhost/api/dev/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
    const response = await pick("demo-newcomer");
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toContain(
      "taskroom_dev=demo-newcomer;",
    );
    expect((await pick("someone-unknown")).status).toBe(400);
  });
  it("does nothing for a non-owner while the main workspace does not exist", async () => {
    const ctx = {
      env: { DB: emptyDb, OWNER_EMAIL: "owner@example.test" },
      user: { id: "first-user", email: "first@example.test" },
    } as unknown as Context;
    await expect(bootstrapWorkspace(ctx)).resolves.toBeUndefined();
    expect(
      (
        await emptyDb
          .prepare("SELECT COUNT(*) AS n FROM workspace_members")
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});

describe("invitation links", () => {
  async function invite(email: string) {
    const project = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "リンク招待",
      color: "#62866b",
      operationId: op(),
    });
    const created = await owner.invitations.create({
      projectId: project.id,
      email,
      operationId: op(),
    });
    return {
      project,
      id: created.id,
      token: new URL(created.url).hash.slice(8),
    };
  }
  const acceptedBy = async (id: string) =>
    (
      await db
        .prepare("SELECT accepted_by AS a FROM invitations WHERE id=?")
        .bind(id)
        .first<{ a: string | null }>()
    )?.a;
  it("keeps legacy-format invitation links bound to their address", async () => {
    // Invitations from before 0015 record the host, not the real creator, as
    // inviter_id, so departure cannot revoke them by creator; their links keep
    // requiring the invited address.
    const other = await invite("legacy-other@example.test");
    const own = await invite("newcomer@example.test");
    await db
      .prepare("UPDATE invitations SET mail_status='legacy' WHERE id IN (?,?)")
      .bind(other.id, own.id)
      .run();
    await expect(
      newcomer.invitations.accept({ token: other.token, operationId: op() }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await acceptedBy(other.id)).toBeNull();
    expect(
      (
        await newcomer.invitations.accept({
          token: own.token,
          operationId: op(),
        })
      ).projectId,
    ).toBe(own.project.id);
  });
  it("lets a signed-in user with a different email accept a link once", async () => {
    const { project, id, token } = await invite("someone-else@example.test");
    expect(
      (await newcomer.invitations.accept({ token, operationId: op() }))
        .projectId,
    ).toBe(project.id);
    expect(await acceptedBy(id)).toBe("demo-newcomer");
    expect(
      await db
        .prepare(
          "SELECT role FROM project_members WHERE project_id=? AND user_id='demo-newcomer'",
        )
        .bind(project.id)
        .first(),
    ).toEqual({ role: "member" });
    await expect(
      outsider.invitations.accept({ token, operationId: op() }),
    ).rejects.toMatchObject({
      status: 403,
      message: "招待リンクが期限切れか、すでに使われています。",
    });
  });
  it("revokes a removed admin's pending links so they cannot rejoin through them", async () => {
    const { project } = await invite("someone-else@example.test");
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','admin')",
      )
      .bind(project.id)
      .run();
    const created = await member.invitations.create({
      projectId: project.id,
      email: "pending-friend@example.test",
      operationId: op(),
    });
    await owner.projects.removeMember({
      projectId: project.id,
      userId: "demo-member",
      operationId: op(),
    });
    await expect(
      member.invitations.accept({
        token: new URL(created.url).hash.slice(8),
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await acceptedBy(created.id)).toBeNull();
    expect(
      await db
        .prepare(
          "SELECT 1 FROM project_members WHERE project_id=? AND user_id='demo-member'",
        )
        .bind(project.id)
        .first(),
    ).toBeNull();
  });
  it("links the inviter's friend entry only when the accepting email matches the invitation", async () => {
    const friendRow = (email: string) =>
      db
        .prepare(
          "SELECT contact_user_id AS c FROM friends WHERE user_id='demo-owner' AND email=?",
        )
        .bind(email)
        .first<{ c: string | null }>();
    const addFriend = (email: string) =>
      db
        .prepare(
          "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES(?,?,?,NULL,?)",
        )
        .bind(
          crypto.randomUUID(),
          "demo-owner",
          email,
          new Date().toISOString(),
        )
        .run();
    await addFriend("friend-link@example.test");
    const other = await invite("friend-link@example.test");
    await newcomer.invitations.accept({
      token: other.token,
      operationId: op(),
    });
    expect(await acceptedBy(other.id)).toBe("demo-newcomer");
    expect((await friendRow("friend-link@example.test"))?.c).toBeNull();
    await addFriend("newcomer@example.test");
    const own = await invite("newcomer@example.test");
    await newcomer.invitations.accept({ token: own.token, operationId: op() });
    expect((await friendRow("newcomer@example.test"))?.c).toBe("demo-newcomer");
  });
  it("does not consume the link when the inviter or an existing member opens it", async () => {
    const { project, id, token } = await invite("someone-else@example.test");
    expect(
      (await owner.invitations.accept({ token, operationId: op() })).projectId,
    ).toBe(project.id);
    expect(await acceptedBy(id)).toBeNull();
    const shared = await owner.invitations.create({
      projectId: "project-web",
      email: "someone-else@example.test",
      operationId: op(),
    });
    const sharedToken = new URL(shared.url).hash.slice(8);
    expect(
      (
        await member.invitations.accept({
          token: sharedToken,
          operationId: op(),
        })
      ).projectId,
    ).toBe("project-web");
    expect(await acceptedBy(shared.id)).toBeNull();
    expect(
      (await newcomer.invitations.accept({ token, operationId: op() }))
        .projectId,
    ).toBe(project.id);
    expect(await acceptedBy(id)).toBe("demo-newcomer");
  });
  it("consumes an invitation addressed to an existing member's own email when accepted by id", async () => {
    const shared = await owner.invitations.create({
      projectId: "project-web",
      email: "member@example.test",
      operationId: op(),
    });
    await member.invitations.acceptReceived({
      id: shared.id,
      operationId: op(),
    });
    expect(await acceptedBy(shared.id)).toBe("demo-member");
  });
  it("explains a rejected received-list invitation without mentioning a link", async () => {
    const { id } = await invite("someone-else@example.test");
    await expect(
      newcomer.invitations.acceptReceived({ id, operationId: op() }),
    ).rejects.toMatchObject({
      message:
        "この招待は期限切れか、ログイン中のメールアドレス宛てではありません。",
    });
  });
  it("still requires the email to match when accepting from the received list", async () => {
    const { id } = await invite("someone-else@example.test");
    await expect(
      newcomer.invitations.acceptReceived({ id, operationId: op() }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
