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
it("marks no existing account as confirmed and every existing account as invitation-era", async () => {
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    d1Databases: ["DB"],
  });
  try {
    const db = (await runtime.getD1Database("DB")) as unknown as D1Database;
    for (const prior of (await readdir("packages/db/migrations"))
      .filter((n) => n.endsWith(".sql") && n < "0023")
      .sort())
      await apply(db, `packages/db/migrations/${prior}`);
    const now = Date.now();
    // No stored record proves an existing account passed a code: 0014 marked
    // old sessions confirmed, and sessions are confirmed without a code while
    // AUTH_EMAIL_ENABLED is off. Everyone is marked on their next passed code.
    for (const [id, verified] of [
      ["google-with-session", 1],
      ["password-verified", 1],
      ["unverified", 0],
    ] as const)
      await db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,?,?,?)",
        )
        .bind(id, id, `${id}@example.test`, verified, now, now)
        .run();
    await db
      .prepare(
        "INSERT INTO session(id,token,user_id,created_at,updated_at,expires_at,email_confirmed) VALUES('s','t','google-with-session',?,?,?,1)",
      )
      .bind(now, now, now + 60_000)
      .run();
    await apply(db, "packages/db/migrations/0023_login_confirmed.sql");
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM user WHERE login_confirmed_at IS NOT NULL",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    // Every account that exists when the migration runs predates open
    // registration, so all of them are marked as invitation-era accounts.
    expect(
      await db
        .prepare("SELECT COUNT(*) AS n FROM user WHERE invited_era=1")
        .first<{ n: number }>(),
    ).toEqual({ n: 3 });
    await db
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES('later','later','later@example.test',1,?,?)",
      )
      .bind(now, now)
      .run();
    expect(
      await db
        .prepare("SELECT invited_era AS era FROM user WHERE id='later'")
        .first<{ era: number }>(),
    ).toEqual({ era: 0 });
  } finally {
    await runtime.dispose();
  }
});
it("keeps the generated migration identical to the deployed one", async () => {
  const statements = (sql: string) =>
    sql
      .split("--> statement-breakpoint")
      .map((s) => s.replace(/^--.*$/gm, "").trim())
      .filter(Boolean);
  expect(
    statements(
      await readFile(
        "packages/db/src/migrations/20261030033918_login_confirmed/migration.sql",
        "utf8",
      ),
    ),
  ).toEqual(
    statements(
      await readFile("packages/db/migrations/0023_login_confirmed.sql", "utf8"),
    ),
  );
});
