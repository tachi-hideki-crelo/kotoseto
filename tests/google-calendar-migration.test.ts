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
it("both additive migrations preserve tasks and encrypted accounts, retain cleanup mappings and enforce user constraints", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('test')}}",
    d1Databases: ["DEPLOY", "GENERATED"],
  });
  try {
    const shapes = [];
    for (const [binding, file] of [
      ["DEPLOY", "packages/db/migrations/0016_google_calendar.sql"],
      [
        "GENERATED",
        "packages/db/src/migrations/20261015072245_google_calendar/migration.sql",
      ],
    ]) {
      const db = (await mf.getD1Database(binding)) as unknown as D1Database;
      for (const prior of (await readdir("packages/db/migrations"))
        .filter((n) => n.endsWith(".sql") && n < "0016")
        .sort())
        await apply(db, "packages/db/migrations/" + prior);
      for (const sql of (await readFile("scripts/seed.sql", "utf8"))
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(sql).run();
      await db
        .prepare(
          "INSERT INTO account(id,account_id,provider_id,user_id,access_token,refresh_token,updated_at) VALUES('calendar-account','test-google','google','demo-owner','fake-encrypted-access','fake-encrypted-refresh',0)",
        )
        .run();
      const before = (await db.prepare("SELECT * FROM tasks ORDER BY id").all())
          .results,
        accounts = (await db.prepare("SELECT * FROM account").all()).results;
      await apply(db, file);
      expect(
        (await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
      ).toEqual(before);
      expect((await db.prepare("SELECT * FROM account").all()).results).toEqual(
        accounts,
      );
      await db
        .prepare(
          "INSERT INTO google_calendar_connections(user_id,account_id,calendar_tag,created_at,updated_at) VALUES('demo-owner','calendar-account','test-tag','now','now')",
        )
        .run();
      expect(
        await db
          .prepare(
            "SELECT enabled,task_scope,project_ids,version FROM google_calendar_connections",
          )
          .first(),
      ).toEqual({
        enabled: 0,
        task_scope: "assigned",
        project_ids: "[]",
        version: 1,
      });
      await db
        .prepare(
          "INSERT INTO google_calendar_events(user_id,task_id,calendar_id,event_id,fingerprint) VALUES('demo-owner','task-wireframe','calendar-test','event-test','hash-test')",
        )
        .run();
      await db.prepare("DELETE FROM tasks WHERE id='task-wireframe'").run();
      expect(
        await db.prepare("SELECT task_id FROM google_calendar_events").first(),
      ).toEqual({ task_id: "task-wireframe" });
      await db.prepare("DELETE FROM account WHERE id='calendar-account'").run();
      expect(
        await db
          .prepare("SELECT account_id FROM google_calendar_connections")
          .first(),
      ).toEqual({ account_id: null });
      for (const assignment of [
        "enabled=2",
        "task_scope='all'",
        "project_ids='{}'",
        "version=0",
        "creation_pending=3",
        "failure_count=-1",
      ])
        await expect(
          db
            .prepare("UPDATE google_calendar_connections SET " + assignment)
            .run(),
        ).rejects.toThrow();
      await expect(
        db.prepare("UPDATE google_calendar_events SET removed=2").run(),
      ).rejects.toThrow();
      await expect(
        db
          .prepare(
            "INSERT INTO google_calendar_connections(user_id,calendar_tag,created_at,updated_at) VALUES('missing-user','other-tag','now','now')",
          )
          .run(),
      ).rejects.toThrow();
      expect(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
      ).toEqual([]);
      shapes.push({
        connections: (
          await db
            .prepare("PRAGMA table_info(google_calendar_connections)")
            .all()
        ).results,
        events: (
          await db.prepare("PRAGMA table_info(google_calendar_events)").all()
        ).results,
        index: (
          await db.prepare("PRAGMA index_info(google_calendar_due_idx)").all()
        ).results,
      });
    }
    expect(shapes[0]).toEqual(shapes[1]);
  } finally {
    await mf.dispose();
  }
});
