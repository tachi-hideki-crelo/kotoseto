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
it("generated and deployable preference migrations preserve existing data and enforce member/task lifetimes", async () => {
  const previousSnapshot = JSON.parse(
    await readFile(
      "packages/db/src/migrations/20261012061426_project_lifecycle/snapshot.json",
      "utf8",
    ),
  );
  const nextSnapshot = JSON.parse(
    await readFile(
      "packages/db/src/migrations/20261012195243_flat_sprite/snapshot.json",
      "utf8",
    ),
  );
  expect(nextSnapshot.prevIds).toContain(previousSnapshot.id);
  for (const definition of previousSnapshot.ddl)
    expect(nextSnapshot.ddl).toContainEqual(definition);
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    d1Databases: ["DEPLOY", "GENERATED"],
  });
  try {
    const records = [];
    const paths = [
      "packages/db/migrations/0013_completion_notifications.sql",
      "packages/db/src/migrations/20261012195243_flat_sprite/migration.sql",
    ];
    for (let i = 0; i < paths.length; i++) {
      const db = (await mf.getD1Database(
        i === 0 ? "DEPLOY" : "GENERATED",
      )) as unknown as D1Database;
      for (const name of (await readdir("packages/db/migrations"))
        .filter((n) => n.endsWith(".sql") && n < "0013")
        .sort())
        await apply(db, `packages/db/migrations/${name}`);
      for (const statement of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
      const before = (await db.prepare("SELECT * FROM tasks ORDER BY id").all())
        .results;
      await apply(db, paths[i]);
      expect(
        (await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
      ).toEqual(before);
      expect(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
      ).toEqual([]);
      await db
        .prepare(
          "INSERT INTO project_completion_preferences(user_id,project_id,enabled,updated_at) VALUES('demo-member','project-web',1,'now')",
        )
        .run();
      await db
        .prepare(
          "INSERT INTO task_completion_preferences(user_id,task_id,project_id,enabled,updated_at) VALUES('demo-member','task-wireframe','project-web',0,'now')",
        )
        .run();
      await expect(
        db
          .prepare(
            "INSERT INTO project_completion_preferences(user_id,project_id,enabled,updated_at) VALUES('demo-outsider','project-web',1,'now')",
          )
          .run(),
      ).rejects.toThrow();
      await expect(
        db.prepare("UPDATE task_completion_preferences SET enabled=2").run(),
      ).rejects.toThrow();
      await expect(
        db.prepare("UPDATE project_completion_preferences SET version=0").run(),
      ).rejects.toThrow();
      records.push({
        projects: (
          await db
            .prepare("PRAGMA table_info(project_completion_preferences)")
            .all()
        ).results,
        tasks: (
          await db
            .prepare("PRAGMA table_info(task_completion_preferences)")
            .all()
        ).results,
        indexes: (
          await db.prepare("PRAGMA index_info(task_completion_task_idx)").all()
        ).results,
        foreignKeys: (
          await db
            .prepare("PRAGMA foreign_key_list(task_completion_preferences)")
            .all()
        ).results,
      });
      await db
        .prepare(
          "DELETE FROM project_members WHERE user_id='demo-member' AND project_id='project-web'",
        )
        .run();
      expect(
        (await db.prepare("SELECT * FROM project_completion_preferences").all())
          .results,
      ).toEqual([]);
      expect(
        (await db.prepare("SELECT * FROM task_completion_preferences").all())
          .results,
      ).toEqual([]);
      await db
        .prepare(
          "INSERT INTO task_completion_preferences(user_id,task_id,project_id,enabled,updated_at) VALUES('demo-owner','task-wireframe','project-web',1,'now')",
        )
        .run();
      await db.prepare("DELETE FROM tasks WHERE id='task-wireframe'").run();
      expect(
        (await db.prepare("SELECT * FROM task_completion_preferences").all())
          .results,
      ).toEqual([]);
    }
    expect(records[0]).toEqual(records[1]);
  } finally {
    await mf.dispose();
  }
});
