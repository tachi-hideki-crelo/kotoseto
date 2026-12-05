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
    .filter((file) => file.endsWith(".sql") && file < "0028")
    .sort())
    await apply(db, `packages/db/migrations/${file}`);
  for (const sql of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await db.prepare(sql).run();
}
const count = async (db: D1Database, query: string) =>
  (await db.prepare(query).first<{ n: number }>())?.n;

it("creates the same user_guides table in both migration paths", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const drizzle = (await readdir("packages/db/src/migrations")).find((name) =>
      name.endsWith("_user_guides"),
    );
    expect(drizzle).toBeDefined();
    const paths = [
      "packages/db/migrations/0028_user_guides.sql",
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
              "SELECT type,name,sql FROM sqlite_master WHERE tbl_name='user_guides' ORDER BY type,name",
            )
            .all()
        ).results,
      );
      // Only the two layout platforms are accepted.
      await expect(
        db
          .prepare(
            "INSERT INTO user_guides(user_id,platform,guide,seen_at) VALUES('demo-owner','tablet','welcome','2026-12-05')",
          )
          .run(),
      ).rejects.toThrow();
    }
    expect(structures[1]).toEqual(structures[0]);
  } finally {
    await mf.dispose();
  }
});

// Both paths backfill, so a database migrated with drizzle-kit does not show
// the guide to everyone who already uses the app.
it.each([
  "packages/db/migrations/0028_user_guides.sql",
  "packages/db/src/migrations/20261204153552_user_guides/migration.sql",
])(
  "marks every existing user as having seen welcome on both platforms (%s)",
  async (migration) => {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('migration test')}}",
      d1Databases: ["DB"],
    });
    try {
      const db = (await mf.getD1Database("DB")) as unknown as D1Database;
      await seeded(db);
      const users = await count(db, "SELECT COUNT(*) AS n FROM user");
      expect(users).toBeGreaterThan(0);
      await apply(db, migration);
      expect(
        await count(
          db,
          "SELECT COUNT(*) AS n FROM user_guides WHERE guide='welcome' AND platform IN ('web','mobile')",
        ),
      ).toBe(2 * (users ?? 0));
      expect(
        await count(
          db,
          "SELECT COUNT(DISTINCT user_id) AS n FROM user_guides WHERE platform='mobile'",
        ),
      ).toBe(users);
      // Someone who signs up after the migration has not seen it yet.
      await db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES('later','later','later@example.test',1,0,0)",
        )
        .run();
      expect(
        await count(
          db,
          "SELECT COUNT(*) AS n FROM user_guides WHERE user_id='later'",
        ),
      ).toBe(0);
    } finally {
      await mf.dispose();
    }
  },
);
