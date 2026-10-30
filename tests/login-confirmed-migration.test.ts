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
it("marks only accounts with evidence of a passed login code as confirmed", async () => {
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
    const user = (id: string, verified: number) =>
      db
        .prepare(
          "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,?,?,?)",
        )
        .bind(id, id, `${id}@example.test`, verified, now - 1000, now - 1000)
        .run();
    const account = (userId: string, provider: string) =>
      db
        .prepare(
          "INSERT INTO account(id,account_id,provider_id,user_id,created_at,updated_at) VALUES(?,?,?,?,?,?)",
        )
        .bind(`${userId}-${provider}`, userId, provider, userId, now, now)
        .run();
    const session = (userId: string, confirmed: number, createdAt = now) =>
      db
        .prepare(
          "INSERT INTO session(id,token,user_id,created_at,updated_at,expires_at,email_confirmed) VALUES(?,?,?,?,?,?,?)",
        )
        .bind(
          `${userId}-session`,
          `${userId}-token`,
          userId,
          createdAt,
          createdAt,
          now + 60_000,
          confirmed,
        )
        .run();
    // Passed a code in a session that is still stored.
    await user("confirmed-google", 1);
    await account("confirmed-google", "google");
    await session("confirmed-google", 1);
    // Email accounts only become verified by passing a code.
    await user("verified-password", 1);
    await account("verified-password", "credential");
    // Google verified the email, but the app's code was never passed.
    await user("abandoned-google", 1);
    await account("abandoned-google", "google");
    await session("abandoned-google", 0);
    // Sessions from before the confirmation code existed were all marked
    // confirmed by 0014, so they are not evidence of a passed code.
    await user("legacy-session", 1);
    await account("legacy-session", "google");
    await session("legacy-session", 1, Date.UTC(2026, 9, 10));
    await user("unverified-password", 0);
    await account("unverified-password", "credential");
    await apply(db, "packages/db/migrations/0023_login_confirmed.sql");
    const confirmed = (
      await db
        .prepare(
          "SELECT id FROM user WHERE login_confirmed_at IS NOT NULL ORDER BY id",
        )
        .all<{ id: string }>()
    ).results.map((row) => row.id);
    expect(confirmed).toEqual(["confirmed-google", "verified-password"]);
  } finally {
    await runtime.dispose();
  }
});
it("keeps the generated migration's backfill identical to the deployed one", async () => {
  const update = (sql: string) =>
    sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .find((s) => s.includes("UPDATE"))
      ?.replace(/^--.*$/gm, "")
      .trim();
  expect(
    update(
      await readFile(
        "packages/db/src/migrations/20261030033918_login_confirmed/migration.sql",
        "utf8",
      ),
    ),
  ).toBe(
    update(
      await readFile("packages/db/migrations/0023_login_confirmed.sql", "utf8"),
    ),
  );
});
