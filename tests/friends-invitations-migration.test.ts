import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

async function apply(db: D1Database, file: string) {
  for (const sql of (await readFile(file, "utf8"))
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
}
it("both additive migrations preserve old invitations and tasks, identify known hosts, and enforce private contact constraints", async () => {
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('test')}}",
    d1Databases: ["DEPLOY", "GENERATED"],
  });
  try {
    const shapes = [];
    for (const [binding, migration] of [
      ["DEPLOY", "packages/db/migrations/0015_friends_invitations.sql"],
      [
        "GENERATED",
        "packages/db/src/migrations/20261014212358_friends_invitations/migration.sql",
      ],
    ]) {
      const db = (await runtime.getD1Database(
        binding,
      )) as unknown as D1Database;
      for (const file of (await readdir("packages/db/migrations"))
        .filter((n) => n.endsWith(".sql") && n < "0015")
        .sort())
        await apply(db, `packages/db/migrations/${file}`);
      for (const statement of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
      await db
        .prepare(
          "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
        )
        .run();
      await db
        .prepare(
          "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,accepted_by,created_at) VALUES('legacy-invitation','project-web','member@example.test','test-only-token-hash','2027-01-01T00:00:00.000Z','demo-member','2026-01-01T00:00:00.000Z')",
        )
        .run();
      const before = (await db.prepare("SELECT * FROM tasks ORDER BY id").all())
        .results;
      await apply(db, migration);
      expect(
        (await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
      ).toEqual(before);
      expect(
        await db
          .prepare(
            "SELECT token_hash,accepted_by,inviter_id,mail_status FROM invitations WHERE id='legacy-invitation'",
          )
          .first(),
      ).toEqual({
        token_hash: "test-only-token-hash",
        accepted_by: "demo-member",
        inviter_id: "demo-owner",
        mail_status: "legacy",
      });
      await expect(
        db
          .prepare(
            "UPDATE invitations SET mail_status='invalid' WHERE id='legacy-invitation'",
          )
          .run(),
      ).rejects.toThrow();
      await expect(
        db
          .prepare(
            "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('self','demo-owner','owner@example.test','demo-owner','now')",
          )
          .run(),
      ).rejects.toThrow();
      await db
        .prepare(
          "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('saved','demo-owner','member@example.test','demo-member','now')",
        )
        .run();
      await expect(
        db
          .prepare(
            "INSERT INTO friends(id,user_id,email,created_at) VALUES('duplicate','demo-owner','member@example.test','now')",
          )
          .run(),
      ).rejects.toThrow();
      expect(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
      ).toEqual([]);
      shapes.push({
        friends: (await db.prepare("PRAGMA table_info(friends)").all()).results,
        invites: (await db.prepare("PRAGMA table_info(invitations)").all())
          .results,
        index: (
          await db.prepare("PRAGMA index_info(friend_owner_email_idx)").all()
        ).results,
      });
    }
    expect(shapes[0]).toEqual(shapes[1]);
  } finally {
    await runtime.dispose();
  }
});
