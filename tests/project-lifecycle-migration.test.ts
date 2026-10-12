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

it("preserves legacy data and derives hosts identically in both migration paths", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const structures = [];
    const paths = [
      "packages/db/migrations/0012_project_lifecycle.sql",
      "packages/db/src/migrations/20261012061426_project_lifecycle/migration.sql",
    ];
    for (const [index, binding] of ["CLI", "DRIZZLE"].entries()) {
      const db = (await mf.getD1Database(binding)) as unknown as D1Database;
      for (const file of (await readdir("packages/db/migrations"))
        .filter((file) => file.endsWith(".sql") && file < "0012")
        .sort())
        await apply(db, `packages/db/migrations/${file}`);
      for (const sql of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((value) => value.trim())
        .filter(Boolean))
        await db.prepare(sql).run();
      await db
        .prepare(
          "INSERT INTO projects(id,workspace_id,name,color,created_at) VALUES('no-host','workspace-main','旧プロジェクト','#6686b0','2026-10-12T00:00:00.000Z')",
        )
        .run();
      await db
        .prepare(
          "UPDATE project_members SET role='admin' WHERE project_id='project-brand' AND user_id='demo-member'",
        )
        .run();
      const tasksBefore = (
        await db.prepare("SELECT * FROM tasks ORDER BY id").all()
      ).results;
      await apply(db, paths[index]);
      expect(
        await db
          .prepare("SELECT host_id FROM projects WHERE id='project-web'")
          .first(),
      ).toEqual({ host_id: "demo-owner" });
      expect(
        await db
          .prepare("SELECT host_id FROM projects WHERE id='project-brand'")
          .first(),
      ).toEqual({ host_id: null });
      expect(
        await db
          .prepare("SELECT host_id FROM projects WHERE id='no-host'")
          .first(),
      ).toEqual({ host_id: null });
      expect(
        (await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
      ).toEqual(tasksBefore);
      expect(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
      ).toEqual([]);
      await expect(
        db
          .prepare(
            "INSERT INTO file_deletions(object_key,created_at) VALUES(NULL,'now')",
          )
          .run(),
      ).rejects.toThrow();
      structures.push({
        project: (await db.prepare("PRAGMA table_info(projects)").all())
          .results,
        foreignKeys: (
          await db.prepare("PRAGMA foreign_key_list(projects)").all()
        ).results,
        queue: (await db.prepare("PRAGMA table_info(file_deletions)").all())
          .results,
        index: (
          await db.prepare("PRAGMA index_info(file_deletion_created_idx)").all()
        ).results,
      });
    }
    expect(structures[0]).toEqual(structures[1]);
  } finally {
    await mf.dispose();
  }
});
