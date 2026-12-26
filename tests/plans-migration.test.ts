import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

async function apply(db: D1Database, path: string) {
  for (const sql of (await readFile(path, "utf8"))
    .split("--> statement-breakpoint")
    .map((value) => value.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
}
async function seeded(db: D1Database) {
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql") && file < "0029")
    .sort())
    await apply(db, `packages/db/migrations/${file}`);
  for (const sql of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
}

it("adds the plan tables and columns the same way in both migration paths", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const drizzle = (await readdir("packages/db/src/migrations")).find((name) =>
      name.endsWith("_plans"),
    );
    expect(drizzle).toBeDefined();
    const paths = [
      "packages/db/migrations/0029_plans.sql",
      `packages/db/src/migrations/${drizzle}/migration.sql`,
    ];
    const structures: unknown[] = [];
    for (const [index, binding] of ["CLI", "DRIZZLE"].entries()) {
      const db = (await mf.getD1Database(binding)) as unknown as D1Database;
      await seeded(db);
      await apply(db, paths[index]);
      structures.push(
        (
          await db
            .prepare(
              "SELECT type,name,sql FROM sqlite_master WHERE tbl_name IN ('subscriptions','projects') ORDER BY type,name",
            )
            .all()
        ).results,
      );
      // Existing projects keep the free retention with no grace, mail or warning.
      const projects = await db
        .prepare(
          "SELECT COUNT(*) AS total, SUM(retention_tier='free' AND retention_grace_until IS NULL AND retention_mail IS NULL AND retention_mail_failed_at IS NULL AND retention_warned_at IS NULL) AS initial FROM projects",
        )
        .first<{ total: number; initial: number }>();
      expect(projects?.total).toBeGreaterThan(0);
      expect(projects?.initial).toBe(projects?.total);
      // Only the two known sources are accepted.
      await expect(
        db
          .prepare(
            "INSERT INTO subscriptions(user_id,source,active,updated_at) VALUES('demo-owner','other',1,'2026-12-26')",
          )
          .run(),
      ).rejects.toThrow();
    }
    expect(structures[1]).toEqual(structures[0]);
  } finally {
    await mf.dispose();
  }
});
