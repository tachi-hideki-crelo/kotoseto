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

it("adds categories in both migration paths and leaves saved tasks as they are", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('migration test')}}",
    d1Databases: ["CLI", "DRIZZLE"],
  });
  try {
    const drizzle = (await readdir("packages/db/src/migrations")).find((name) =>
      name.endsWith("_task_categories"),
    );
    expect(drizzle).toBeDefined();
    const paths = [
      "packages/db/migrations/0033_task_categories.sql",
      `packages/db/src/migrations/${drizzle}/migration.sql`,
    ];
    const structures: unknown[] = [];
    for (const [index, binding] of ["CLI", "DRIZZLE"].entries()) {
      const db = (await mf.getD1Database(binding)) as unknown as D1Database;
      for (const file of (await readdir("packages/db/migrations"))
        .filter((file) => file.endsWith(".sql") && file < "0033")
        .sort())
        await apply(db, `packages/db/migrations/${file}`);
      for (const sql of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((value) => value.trim())
        .filter(Boolean))
        await db.prepare(sql).run();
      await db
        .prepare(
          "INSERT INTO widget_slots(user_id,slot,kind,assignee,period,priority,updated_at) VALUES('demo-owner',1,'mine','me','week','all','2027-01-01')",
        )
        .run();
      const tasks = () =>
        db.prepare("SELECT * FROM tasks ORDER BY id").all<object>();
      const before = (await tasks()).results;
      expect(before.length).toBeGreaterThan(0);

      await apply(db, paths[index]);
      expect((await tasks()).results).toEqual(
        before.map((row) => ({ ...row, category_ids: "[]" })),
      );
      expect(
        await db.prepare("SELECT category_ids FROM widget_slots").first(),
      ).toEqual({ category_ids: "[]" });
      structures.push(
        (
          await db
            .prepare(
              "SELECT type,name,sql FROM sqlite_master WHERE tbl_name='task_categories' ORDER BY type,name",
            )
            .all()
        ).results,
      );
      const add = (id: string, name: string, key: string) =>
        db
          .prepare(
            "INSERT INTO task_categories(id,project_id,name,name_key,emoji,color,position,created_at,updated_at) VALUES(?,'project-web',?,?,'🛒','#62866b',0,'2027-01-01','2027-01-01')",
          )
          .bind(id, name, key)
          .run();
      await add("c1", "買い物", "買い物");
      await expect(add("c2", "買い物", "買い物")).rejects.toThrow(/UNIQUE/);
      await expect(add("c3", "", "x")).rejects.toThrow(/CHECK/);
      await expect(add("c4", "あ".repeat(21), "y")).rejects.toThrow(/CHECK/);
    }
    expect(structures[0]).toEqual(structures[1]);
    // Only the SQL that Wrangler runs checks the form of the lists.
    const db = (await mf.getD1Database("CLI")) as unknown as D1Database;
    for (const value of ["", "{}", '["a","b","c","d"]'])
      await expect(
        db.prepare("UPDATE tasks SET category_ids=?").bind(value).run(),
        value,
      ).rejects.toThrow();
    await expect(
      db.prepare("UPDATE widget_slots SET category_ids='x'").run(),
    ).rejects.toThrow();
  } finally {
    await mf.dispose();
  }
});
