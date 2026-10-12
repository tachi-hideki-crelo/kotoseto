import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

async function apply(db: D1Database, path: string) {
  for (const statement of (await readFile(path, "utf8"))
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
}
it("both confirmation migrations preserve old sessions and cascade challenges after logout", async () => {
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    d1Databases: ["DEPLOY", "GENERATED"],
  });
  try {
    const shapes = [];
    for (const [name, migration] of [
      ["DEPLOY", "packages/db/migrations/0014_login_confirmation.sql"],
      [
        "GENERATED",
        "packages/db/src/migrations/20261012220831_stormy_jazinda/migration.sql",
      ],
    ]) {
      const db = (await runtime.getD1Database(name)) as unknown as D1Database;
      for (const prior of (await readdir("packages/db/migrations"))
        .filter((n) => n.endsWith(".sql") && n < "0014")
        .sort())
        await apply(db, `packages/db/migrations/${prior}`);
      for (const statement of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
      const now = Date.now();
      await db
        .prepare(
          "INSERT INTO session(id,token,user_id,created_at,updated_at,expires_at) VALUES('old','test-only-token','demo-owner',?,?,?)",
        )
        .bind(now, now, now + 60_000)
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
            "SELECT email_confirmed AS confirmed FROM session WHERE id='old'",
          )
          .first(),
      ).toEqual({ confirmed: 1 });
      await db
        .prepare(
          "INSERT INTO login_confirmation_challenges(session_id,nonce,code_hash,sent_at,expires_at) VALUES('old','test-only-nonce','digest',?,?)",
        )
        .bind(now, now + 60_000)
        .run();
      await expect(
        db.prepare("UPDATE login_confirmation_challenges SET attempts=6").run(),
      ).rejects.toThrow();
      await expect(
        db
          .prepare("UPDATE login_confirmation_challenges SET delivered=2")
          .run(),
      ).rejects.toThrow();
      expect(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
      ).toEqual([]);
      shapes.push(
        (
          await db
            .prepare("PRAGMA table_info(login_confirmation_challenges)")
            .all()
        ).results.map(({ name, type, dflt_value }) => ({
          name,
          type,
          defaultValue: dflt_value === "false" ? "0" : dflt_value,
        })),
      );
      await db.prepare("DELETE FROM session WHERE id='old'").run();
      expect(
        (await db.prepare("SELECT * FROM login_confirmation_challenges").all())
          .results,
      ).toEqual([]);
    }
    expect(shapes[0]).toEqual(shapes[1]);
  } finally {
    await runtime.dispose();
  }
});
