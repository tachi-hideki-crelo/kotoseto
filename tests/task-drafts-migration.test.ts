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

it("creates the same task_drafts table in both migration paths", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const drizzle = (await readdir("packages/db/src/migrations")).find((name) =>
      name.endsWith("_task_drafts"),
    );
    expect(drizzle).toBeDefined();
    const paths = [
      "packages/db/migrations/0027_task_drafts.sql",
      `packages/db/src/migrations/${drizzle}/migration.sql`,
    ];
    const structures: unknown[] = [];
    for (const [index, binding] of ["CLI", "DRIZZLE"].entries()) {
      const db = (await mf.getD1Database(binding)) as unknown as D1Database;
      for (const file of (await readdir("packages/db/migrations"))
        .filter((file) => file.endsWith(".sql") && file < "0027")
        .sort())
        await apply(db, `packages/db/migrations/${file}`);
      for (const sql of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((value) => value.trim())
        .filter(Boolean))
        await db.prepare(sql).run();
      await apply(db, paths[index]);
      structures.push(
        (
          await db
            .prepare(
              "SELECT type,name,sql FROM sqlite_master WHERE tbl_name='task_drafts' ORDER BY type,name",
            )
            .all()
        ).results,
      );
      // A deleted project's drafts keep their input and lose the project.
      await db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,color,created_at) VALUES('draft-gone','workspace-main','消すプロジェクト','#123456','2026-11-24')",
        )
        .run();
      await db
        .prepare(
          `INSERT INTO task_drafts(id,user_id,project_id,data,created_at,updated_at) VALUES('draft-1','demo-owner','draft-gone','{"title":"残す"}','2026-11-24','2026-11-24')`,
        )
        .run();
      await db.prepare("DELETE FROM projects WHERE id='draft-gone'").run();
      expect(
        await db
          .prepare("SELECT project_id,data FROM task_drafts WHERE id='draft-1'")
          .first(),
      ).toEqual({ project_id: null, data: '{"title":"残す"}' });
      // Unreadable or oversized data is refused.
      await expect(
        db
          .prepare(
            "INSERT INTO task_drafts(id,user_id,data,created_at,updated_at) VALUES('draft-2','demo-owner','not json','2026-11-24','2026-11-24')",
          )
          .run(),
      ).rejects.toThrow();
    }
    expect(structures[1]).toEqual(structures[0]);
  } finally {
    await mf.dispose();
  }
});
