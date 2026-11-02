import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const op = () => crypto.randomUUID();
const mails = new Map<
  string,
  { to: string[]; subject: string; text: string }
>();
let mf: Miniflare, db: D1Database;
function client(
  user = "demo-owner",
  target: () => Miniflare = () => mf,
): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return target().dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
const owner = client("demo-owner"),
  member = client("demo-member"),
  outsider = client("demo-outsider");
const OWNER_EMAIL = "owner@example.test";
const NOT_FOUND = { code: "NOT_FOUND", message: "見つかりません" };

async function boot(emailEnabled: boolean) {
  const instance = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-block-test-secret-not-a-production-key",
      OWNER_EMAIL,
      ...(emailEnabled
        ? {
            RESEND_API_KEY: "test-only-resend-key",
            AUTH_MAIL_FROM: "mail@example.test",
            AUTH_EMAIL_ENABLED: "true",
          }
        : {}),
    },
    outboundService: async (request: {
      url: string;
      json(): Promise<unknown>;
      headers: { get(key: string): string | null };
    }) => {
      if (request.url !== "https://api.resend.com/emails")
        return new RuntimeResponse("Unexpected outbound request", {
          status: 500,
        });
      const data = (await request.json()) as {
        to: string[];
        subject: string;
        text: string;
      };
      const id = request.headers.get("Idempotency-Key") ?? "";
      mails.set(id, data);
      return new RuntimeResponse(JSON.stringify({ id }), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const database = (await instance.getD1Database(
    "DB",
  )) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((value) => value.trim())
      .filter(Boolean))
      await database.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await database.prepare(statement).run();
  return { instance, database };
}
let previewMf: Miniflare;
beforeAll(async () => {
  ({ instance: mf, database: db } = await boot(true));
  ({ instance: previewMf } = await boot(false));
});
afterAll(async () => {
  await mf?.dispose();
  await previewMf?.dispose();
});
beforeEach(async () => {
  mails.clear();
  await db.prepare("DELETE FROM request_limits").run();
  await db.prepare("DELETE FROM user_blocks").run();
  await db
    .prepare(
      "DELETE FROM friends WHERE user_id IN ('demo-owner','demo-member')",
    )
    .run();
});

const mailsTo = (email: string) =>
  [...mails.values()].filter((mail) => mail.to.includes(email));
async function project(who: AppRouterClient, workspaceId = "workspace-main") {
  return (
    await who.projects.create({
      workspaceId,
      name: "ブロック招待の検証",
      color: "#6686b0",
      operationId: op(),
    })
  ).id;
}
const received = async () =>
  (await owner.invitations.received({})).invitations.map((i) => i.id);

describe("blocked users' invitations and friend requests", () => {
  it("names the inviter's id on a received invitation", async () => {
    await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    const { invitations } = await owner.invitations.received({});
    expect(invitations[0]?.inviter?.id).toBe("demo-member");
  });

  it("hides a blocked inviter's new invitation without telling them", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const blocked = await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    expect(blocked.mailStatus).toBe("sent");
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);
    expect(await received()).not.toContain(blocked.id);
    // A resend must not reach the blocker either.
    expect(
      (await member.invitations.resend({ id: blocked.id })).mailStatus,
    ).toBe("sent");
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);

    // Same address again: clear the per-recipient limit the first send used.
    await db.prepare("DELETE FROM request_limits").run();
    const open = await outsider.invitations.create({
      projectId: await project(outsider, "workspace-private"),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    expect(open.mailStatus).toBe("sent");
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(1);
    expect(await received()).toContain(open.id);
  });

  it("refuses to add an email-only candidate who belongs to a blocked user", async () => {
    // A pending invitation has no user id yet, only the address.
    const invite = await owner.invitations.create({
      projectId: await project(owner),
      email: "member@example.test",
      operationId: op(),
    });
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    await expect(
      owner.friends.add({ invitationId: invite.id, operationId: op() }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS n FROM friends WHERE user_id='demo-owner'",
          )
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });

  it("shows the same result to the inviter as an unblocked invite", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const blocked = await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    const open = await outsider.invitations.create({
      projectId: await project(outsider, "workspace-private"),
      email: "newcomer@example.test",
      operationId: op(),
    });
    expect(Object.keys(blocked).sort()).toEqual(Object.keys(open).sort());
    expect(blocked.mailStatus).toBe(open.mailStatus);
    expect(blocked.mailError).toBe(open.mailError);
    expect(blocked.mailRetryable).toBe(open.mailRetryable);
    expect(Object.keys(blocked.friendCandidate).sort()).toEqual(
      Object.keys(open.friendCandidate).sort(),
    );
    expect(blocked.url).toMatch(/#invite=/);
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);
    expect(mailsTo("newcomer@example.test")).toHaveLength(1);
    // Replaying the same operation keeps returning the same answer.
    const input = {
      projectId: await project(member),
      email: "outsider@example.test",
      operationId: op(),
    };
    const first = await member.invitations.create(input);
    expect(await member.invitations.create(input)).toEqual(first);
  });

  it("applies the same recipient limits to a blocked recipient", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const sendTwice = async (
      sender: AppRouterClient,
      workspaceId: string,
      email: string,
    ) => {
      const projectId = await project(sender, workspaceId);
      const first = await sender.invitations.create({
        projectId,
        email,
        operationId: op(),
      });
      const second = await sender.invitations.create({
        projectId,
        email,
        operationId: op(),
      });
      return { first, second };
    };
    // No limit reset between the two sends: the second one trips the
    // per-recipient limit for an ordinary address, so it must for a blocker.
    const blocked = await sendTwice(member, "workspace-main", OWNER_EMAIL);
    const open = await sendTwice(
      outsider,
      "workspace-private",
      "newcomer@example.test",
    );
    expect(open.first.mailStatus).toBe("sent");
    expect(open.second.mailStatus).toBe("failed");
    for (const key of ["mailStatus", "mailError", "mailRetryable"] as const) {
      expect(blocked.first[key]).toBe(open.first[key]);
      expect(blocked.second[key]).toBe(open.second[key]);
    }
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);
    expect(mailsTo("newcomer@example.test")).toHaveLength(1);
    // A resend answers the same way as for an ordinary address.
    const resent = (inv: { id: string }, who: AppRouterClient) =>
      who.invitations.resend({ id: inv.id });
    expect(await resent(blocked.second, member)).toEqual(
      await resent(open.second, outsider),
    );
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);
  });

  it("keeps a blocked inviter off the recipient limits that login codes share", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const keys = async (prefix: string) =>
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM request_limits WHERE key LIKE ?")
          .bind(`${prefix}%`)
          .first<{ n: number }>()
      )?.n;
    await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    // The suppressed mail is counted on keys of its own (same limits, so the
    // inviter sees the same answers), never on the ones a login code uses.
    expect(await keys("mail:recipient:")).toBe(0);
    expect(await keys("mail:recipient-suppressed:")).toBe(2);
    await outsider.invitations.create({
      projectId: await project(outsider, "workspace-private"),
      email: "newcomer@example.test",
      operationId: op(),
    });
    expect(await keys("mail:recipient:")).toBe(2);
  });

  it("answers a blocked recipient like any other when mail is not configured", async () => {
    const as = (user: string) => client(user, () => previewMf);
    const [o, m, out] = [
      as("demo-owner"),
      as("demo-member"),
      as("demo-outsider"),
    ];
    await o.blocks.add({ userId: "demo-member", operationId: op() });
    const blocked = await m.invitations.create({
      projectId: await project(m),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    const open = await out.invitations.create({
      projectId: await project(out, "workspace-private"),
      email: "newcomer@example.test",
      operationId: op(),
    });
    expect(open.mailStatus).toBe("preview");
    expect(blocked.mailStatus).toBe(open.mailStatus);
    expect(blocked.mailError).toBe(open.mailError);
    expect(blocked.mailRetryable).toBe(open.mailRetryable);
    expect(
      (await o.invitations.received({})).invitations.map((i) => i.id),
    ).not.toContain(blocked.id);
    expect(mailsTo(OWNER_EMAIL)).toHaveLength(0);
  });

  it("keeps the invitation link usable", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const projectId = await project(member);
    const invite = await member.invitations.create({
      projectId,
      email: OWNER_EMAIL,
      operationId: op(),
    });
    const token = invite.url.split("#invite=")[1];
    expect(
      await owner.invitations.accept({ token, operationId: op() }),
    ).toEqual({ projectId, friendCandidate: null });
    expect(
      await db
        .prepare(
          "SELECT 1 AS ok FROM project_members WHERE project_id=? AND user_id='demo-owner'",
        )
        .bind(projectId)
        .first(),
    ).toMatchObject({ ok: 1 });
  });

  it("does not add a blocked person as a friend or candidate", async () => {
    await member.friends.add({
      projectId: "project-web",
      userId: "demo-owner",
      operationId: op(),
    });
    const invite = await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    await owner.invitations.accept({
      token: invite.url.split("#invite=")[1],
      operationId: op(),
    });
    const candidates = async () =>
      (await owner.friends.candidates({})).candidates.map(
        (c) => "invitationId" in c.source && c.source.invitationId,
      );
    expect(await candidates()).toContain(invite.id);

    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    await expect(
      owner.friends.add({
        projectId: "project-web",
        userId: "demo-member",
        operationId: op(),
      }),
    ).rejects.toMatchObject(NOT_FOUND);
    await expect(
      owner.friends.add({ invitationId: invite.id, operationId: op() }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(await candidates()).not.toContain(invite.id);
    expect(
      (await owner.friends.list({})).friends.some(
        (f) => f.userId === "demo-member",
      ),
    ).toBe(false);

    await owner.blocks.remove({ userId: "demo-member", operationId: op() });
    expect(await candidates()).toContain(invite.id);
    await owner.friends.add({
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    });
  });

  it("hides a pending invitation to a blocked person from the candidates", async () => {
    const invite = await owner.invitations.create({
      projectId: await project(owner),
      email: "Member@example.test",
      operationId: op(),
    });
    const candidates = async () =>
      (await owner.friends.candidates({})).candidates.map(
        (c) => "invitationId" in c.source && c.source.invitationId,
      );
    expect(await candidates()).toContain(invite.id);
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(await candidates()).not.toContain(invite.id);
    await owner.blocks.remove({ userId: "demo-member", operationId: op() });
    expect(await candidates()).toContain(invite.id);
  });

  it("hides an invitation sent before the block, and shows it again after unblocking", async () => {
    const invite = await member.invitations.create({
      projectId: await project(member),
      email: OWNER_EMAIL,
      operationId: op(),
    });
    expect(await received()).toContain(invite.id);
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(await received()).not.toContain(invite.id);
    await owner.blocks.remove({ userId: "demo-member", operationId: op() });
    expect(await received()).toContain(invite.id);
  });
});
