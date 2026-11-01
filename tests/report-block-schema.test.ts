import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";

let mf: Miniflare, db: D1Database;
async function runSql(sql: string) {
  for (const statement of sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    await runSql(await readFile(`packages/db/migrations/${file}`, "utf8"));
  await runSql(await readFile("scripts/seed.sql", "utf8").then(splitSeed));
});
afterAll(async () => {
  await mf?.dispose();
});
// The seed file separates statements with semicolons; reuse the harness style.
function splitSeed(seed: string) {
  return seed
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n--> statement-breakpoint\n");
}
async function columns(table: string) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{
    name: string;
    type: string;
    notnull: number;
  }>();
  return results.map((c) => ({ ...c, type: c.type.toLowerCase() }));
}

it("creates the report and block tables", async () => {
  const now = new Date().toISOString();
  // A user cannot block themselves.
  await expect(
    db
      .prepare("INSERT INTO user_blocks VALUES('demo-owner','demo-owner',?)")
      .bind(now)
      .run(),
  ).rejects.toThrow(/CHECK/i);
  // A block works once and is unique per pair.
  await db
    .prepare("INSERT INTO user_blocks VALUES('demo-owner','demo-member',?)")
    .bind(now)
    .run();
  await expect(
    db
      .prepare("INSERT INTO user_blocks VALUES('demo-owner','demo-member',?)")
      .bind(now)
      .run(),
  ).rejects.toThrow(/UNIQUE|PRIMARY/i);
  // Reason and status are closed sets.
  const insert = (id: string, reason: string, status = "open") =>
    db
      .prepare(
        "INSERT INTO reports(id,reporter_id,target_user_id,reason,snapshot,status,created_at) VALUES(?,'demo-owner','demo-member',?,'{}',?,?)",
      )
      .bind(id, reason, status, now)
      .run();
  await expect(insert("r-abuse", "abuse")).rejects.toThrow(/CHECK/i);
  await expect(insert("r-status", "spam", "closed")).rejects.toThrow(/CHECK/i);
  await insert("r-ok", "spam");
  const report = await db
    .prepare(
      "SELECT note,resolution,closed_at,message_id,project_id FROM reports WHERE id='r-ok'",
    )
    .first();
  expect(report).toEqual({
    note: "",
    resolution: "",
    closed_at: null,
    message_id: null,
    project_id: null,
  });
  // Deleting a user cascades their blocks and clears the id on reports.
  await db
    .prepare(
      "INSERT INTO user(id,name,email) VALUES('rb-temp','Temp','rb-temp@example.test')",
    )
    .run();
  await db
    .prepare("INSERT INTO user_blocks VALUES('rb-temp','demo-owner',?)")
    .bind(now)
    .run();
  await db
    .prepare(
      "INSERT INTO reports(id,reporter_id,target_user_id,reason,snapshot,created_at) VALUES('r-temp','demo-owner','rb-temp','spam','{}',?)",
    )
    .bind(now)
    .run();
  await db.prepare("DELETE FROM user WHERE id='rb-temp'").run();
  expect(
    await db
      .prepare(
        "SELECT COUNT(*) AS n FROM user_blocks WHERE blocker_id='rb-temp'",
      )
      .first("n"),
  ).toBe(0);
  expect(
    await db
      .prepare("SELECT target_user_id FROM reports WHERE id='r-temp'")
      .first("target_user_id"),
  ).toBeNull();
  const user = await columns("user");
  expect(user.find((c) => c.name === "suspended_at")).toMatchObject({
    type: "integer",
    notnull: 0,
  });
  const notifications = await columns("notifications");
  expect(notifications.find((c) => c.name === "actor_id")).toMatchObject({
    type: "text",
    notnull: 0,
  });
});

it("indexes messages by author for the block relation lookup", async () => {
  const { results } = await db
    .prepare("PRAGMA index_list(messages)")
    .all<{ name: string }>();
  expect(results.map((index) => index.name)).toContain("message_author_idx");
  const { results: columns } = await db
    .prepare("PRAGMA index_info(message_author_idx)")
    .all<{ name: string }>();
  expect(columns.map((column) => column.name)).toEqual([
    "author_id",
    "project_id",
  ]);
});

// Mentions written before 0026 have no actor_id; the migration fills it in
// from the post's author so a block removes them too. Other kinds stay NULL.
it("fills in who sent the mentions made before the migration", async () => {
  const old = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  try {
    const legacy = (await old.getD1Database("DB")) as unknown as D1Database;
    const run = async (sql: string) => {
      for (const statement of sql
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean))
        await legacy.prepare(statement).run();
    };
    const files = (await readdir("packages/db/migrations"))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const at = files.indexOf("0026_report_block.sql");
    for (const file of files.slice(0, at))
      await run(await readFile(`packages/db/migrations/${file}`, "utf8"));
    await run(await readFile("scripts/seed.sql", "utf8").then(splitSeed));
    const now = new Date().toISOString();
    await legacy
      .prepare(
        "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES('legacy-post','project-web','demo-member','@owner',?,?)",
      )
      .bind(now, now)
      .run();
    await legacy
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,message_id,title,event_key,created_at) VALUES('legacy-mention','demo-owner','project-web','mention','legacy-post','mention','legacy:1',?),('legacy-gone','demo-owner','project-web','mention','missing-post','gone','legacy:2',?),('legacy-assigned','demo-owner','project-web','assigned',NULL,'assigned','legacy:3',?)",
      )
      .bind(now, now, now)
      .run();
    for (const file of files.slice(at))
      await run(await readFile(`packages/db/migrations/${file}`, "utf8"));
    const { results } = await legacy
      .prepare("SELECT id,actor_id AS actorId FROM notifications ORDER BY id")
      .all();
    expect(results).toEqual([
      { id: "legacy-assigned", actorId: null },
      { id: "legacy-gone", actorId: null },
      { id: "legacy-mention", actorId: "demo-member" },
    ]);
  } finally {
    await old.dispose();
  }
});
