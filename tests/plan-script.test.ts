import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ABORTED_MESSAGE,
  type Confirm,
  type SqlRunner,
  UNREADABLE_CHECK_MESSAGE,
  type WranglerExec,
} from "../scripts/moderation";
import {
  parsePlanCommand,
  planRunner,
  runPlanCommand,
  UNCONFIRMED_WRITE_MESSAGE,
} from "../scripts/plan";

const NOW = new Date("2026-12-26T03:04:05.678Z");
const EMAIL = "member@example.test";
let mf: Miniflare, db: D1Database;

const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
// As strict as wranglerRunner: a write returns nothing, and only a write may
// change anything.
const runner: SqlRunner = async (statements, mode = "read") => {
  for (const statement of statements)
    expect(/^SELECT /.test(statement) ? "read" : "write").toBe(mode);
  const results = await db.batch(statements.map((s) => db.prepare(s)));
  return mode === "read" ? (results as never) : [];
};
const parse = (...argv: string[]) => parsePlanCommand(argv);
const yes: Confirm = async () => true;
const plan = (
  argv: string[],
  now = NOW,
  confirm: Confirm | undefined = yes,
  run = runner,
) => runPlanCommand(parsePlanCommand(argv), now, run, confirm);
const rows = async () =>
  (
    await db
      .prepare(
        "SELECT user_id,source,active,expires_at,updated_at FROM subscriptions ORDER BY user_id,source",
      )
      .all()
  ).results;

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
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
beforeEach(async () => {
  await run("DELETE FROM subscriptions");
});
afterAll(async () => {
  await mf?.dispose();
});

describe("plan argument parsing", () => {
  it("is run by `bun run plan`", async () => {
    const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
    expect(scripts.plan).toBe("bun scripts/plan.ts");
  });

  it("parses every command, --until and the trailing --local", () => {
    expect(parse("show", EMAIL)).toEqual({
      name: "show",
      email: EMAIL,
      local: false,
    });
    expect(parse("grant", EMAIL, "--local")).toEqual({
      name: "grant",
      email: EMAIL,
      expiresAt: null,
      local: true,
    });
    expect(parse("grant", EMAIL, "--until", "2028-02-29")).toMatchObject({
      expiresAt: "2028-02-29T14:59:59.999Z",
    });
    expect(parse("revoke", EMAIL)).toEqual({
      name: "revoke",
      email: EMAIL,
      local: false,
    });
  });

  it("不正なメールと過去の --until を断る", async () => {
    for (const email of [
      "",
      "member",
      "a b@example.test",
      "a@example.test\n",
      "a\u0000@example.test",
      "a\u202e@example.test",
      `${"a".repeat(250)}@example.test`,
    ])
      expect(() => parse("show", email)).toThrow(Error);
    for (const until of [
      "2027-02-30",
      "2027-13-01",
      "2027-3-31",
      "tomorrow",
      "",
    ])
      expect(() => parse("grant", EMAIL, "--until", until)).toThrow(Error);
    for (const argv of [
      [],
      ["nope", EMAIL],
      ["show"],
      ["show", EMAIL, "extra"],
      ["grant", EMAIL, "--until"],
      ["grant", EMAIL, "2027-03-31"],
      ["revoke", EMAIL, "--until", "2027-03-31"],
    ])
      expect(() => parsePlanCommand(argv)).toThrow(Error);

    const past = await plan(["grant", EMAIL, "--until", "2026-12-25"]);
    expect(past.code).toBe(1);
    expect(past.out).toContain("過去");
    expect(await rows()).toEqual([]);
    // Today in Japan time is still in the future.
    expect((await plan(["grant", EMAIL, "--until", "2026-12-26"])).code).toBe(
      0,
    );
  });
});

describe("plan commands against D1", () => {
  it("grant は manual の行を作り、2 回目は期限だけを変える", async () => {
    const first = await plan(["grant", EMAIL, "--until", "2027-03-31"]);
    expect(first.code).toBe(0);
    expect(await rows()).toEqual([
      {
        user_id: "demo-member",
        source: "manual",
        active: 1,
        expires_at: "2027-03-31T14:59:59.999Z",
        updated_at: NOW.toISOString(),
      },
    ]);
    const later = new Date("2026-12-27T00:00:00.000Z");
    expect((await plan(["grant", EMAIL], later)).code).toBe(0);
    expect(await rows()).toEqual([
      {
        user_id: "demo-member",
        source: "manual",
        active: 1,
        expires_at: null,
        updated_at: later.toISOString(),
      },
    ]);
  });

  it("revoke は manual の行だけを消し、revenuecat の行を残す", async () => {
    await plan(["grant", EMAIL]);
    await run(
      "INSERT INTO subscriptions(user_id,source,active,updated_at) VALUES('demo-member','revenuecat',1,?)",
      NOW.toISOString(),
    );
    expect((await plan(["revoke", EMAIL])).code).toBe(0);
    expect(await rows()).toMatchObject([{ source: "revenuecat" }]);
    const again = await plan(["revoke", EMAIL]);
    expect(again.code).toBe(1);
    expect(await rows()).toMatchObject([{ source: "revenuecat" }]);
  });

  it("show は名前・メールと、行の一覧（無ければ無いこと）を出す", async () => {
    const none = await plan(["show", EMAIL], NOW, undefined);
    expect(none.code).toBe(0);
    expect(none.out).toContain("佐藤 美咲");
    expect(none.out).toContain(EMAIL);
    expect(none.out).toContain("subscriptions の行はありません");
    await plan(["grant", EMAIL, "--until", "2027-03-31"]);
    await run(
      "INSERT INTO subscriptions(user_id,source,active,updated_at) VALUES('demo-member','revenuecat',0,'2026-12-01T00:00:00.000Z')",
    );
    const some = await plan(["show", EMAIL], NOW, undefined);
    for (const text of [
      "manual",
      "有効",
      "2027-03-31T14:59:59.999Z",
      NOW.toISOString(),
      "revenuecat",
      "無効",
      "期限なし",
    ])
      expect(some.out).toContain(text);
  });

  it("show は、期限を過ぎた行を有効と出さない", async () => {
    await run(
      "INSERT INTO subscriptions(user_id,source,active,expires_at,updated_at) VALUES('demo-member','manual',1,?,?)",
      NOW.toISOString(),
      NOW.toISOString(),
    );
    const at = async (ms: number) =>
      (await plan(["show", EMAIL], new Date(NOW.getTime() + ms))).out;
    expect(await at(-1)).toContain("manual: 有効  期限: 2026-12-26T03:04:05");
    // The end itself is no longer Plus, as in packages/api/src/plan.ts.
    for (const ms of [0, 1])
      expect(await at(ms)).toContain("manual: 無効（期限切れ）  期限:");
    await run("UPDATE subscriptions SET active=0");
    expect(await at(-1)).toContain("manual: 無効  期限:");
  });

  it("書き込みが反映されていなければ、成功と言わない", async () => {
    const lost: SqlRunner = async (statements, mode) =>
      mode === "write" ? [] : runner(statements, mode);
    const failed = { code: 1, out: UNCONFIRMED_WRITE_MESSAGE };
    expect(await plan(["grant", EMAIL], NOW, yes, lost)).toEqual(failed);
    // The account was deleted while the question was on screen.
    const leave: Confirm = async () => {
      await run("UPDATE user SET deleted_at=1 WHERE id='demo-member'");
      return true;
    };
    try {
      expect(await plan(["grant", EMAIL], NOW, leave)).toEqual(failed);
    } finally {
      await run("UPDATE user SET deleted_at=NULL WHERE id='demo-member'");
    }
    expect(await rows()).toEqual([]);

    // An earlier grant is still there: not the one asked for now.
    await plan(["grant", EMAIL, "--until", "2027-03-31"]);
    const later = new Date(NOW.getTime() + 1000);
    for (const until of [
      ["--until", "2027-04-30"],
      ["--until", "2027-03-31"],
    ])
      expect(await plan(["grant", EMAIL, ...until], later, yes, lost)).toEqual(
        failed,
      );
    expect(await plan(["revoke", EMAIL], later, yes, lost)).toEqual(failed);
    expect(await rows()).toHaveLength(1);
  });

  it("書いたあとの確認を読めなければ、成功と言わない", async () => {
    const unreadableAnswer = () => undefined as never;
    const failure = () => {
      throw new Error("wrangler failed");
    };
    for (const [name, answer] of [
      ["grant", unreadableAnswer],
      ["grant", failure],
      ["revoke", unreadableAnswer],
    ] as const) {
      let written = false;
      const unreadable: SqlRunner = async (statements, mode) => {
        if (written) return answer();
        written = mode === "write";
        return runner(statements, mode);
      };
      expect(await plan([name, EMAIL], NOW, yes, unreadable)).toEqual({
        code: 1,
        out: UNCONFIRMED_WRITE_MESSAGE,
      });
    }
  });

  it("書き込みの失敗の案内は、この道具にある命令だけを挙げる", async () => {
    const exec: WranglerExec = async () => ({ code: 1, stdout: "" });
    const error: Error = await planRunner(true, exec)(
      ["DELETE FROM subscriptions"],
      "write",
    ).then(
      () => new Error("no failure"),
      (error) => error,
    );
    expect(error.message).toContain("show で状態を確かめてから");
    expect(error.message).not.toContain("list");
    expect(UNCONFIRMED_WRITE_MESSAGE).toContain("show で");
  });

  it("知らないメール・退会済み（deleted_at あり）では code 1 で、何も書かない", async () => {
    await run(
      "INSERT INTO subscriptions(user_id,source,active,updated_at) VALUES('demo-leaver','manual',1,'2026-12-01T00:00:00.000Z')",
    );
    await run("UPDATE user SET deleted_at=1 WHERE id='demo-leaver'");
    const before = await rows();
    for (const email of ["nobody@example.test", "leaver@example.test"])
      for (const name of ["show", "grant", "revoke"])
        expect((await plan([name, email])).code).toBe(1);
    expect(await rows()).toEqual(before);
  });

  it("本番への書き込みは確認が無ければ中止する", async () => {
    const questions: string[] = [];
    const no: Confirm = async (question) => {
      questions.push(question);
      return false;
    };
    for (const confirm of [no, undefined])
      expect(
        await runPlanCommand(parse("grant", EMAIL), NOW, runner, confirm),
      ).toEqual({ code: 1, out: ABORTED_MESSAGE });
    expect(questions[0]).toContain("佐藤 美咲");
    expect(questions[0]).toContain(EMAIL);
    expect(await rows()).toEqual([]);
    // --local never asks.
    expect((await plan(["grant", EMAIL, "--local"], NOW, no)).code).toBe(0);
    expect(questions).toHaveLength(1);
    // revoke asks too.
    expect(await plan(["revoke", EMAIL], NOW, no)).toEqual({
      code: 1,
      out: ABORTED_MESSAGE,
    });
    expect(await rows()).toHaveLength(1);
  });

  it("メールの大文字・小文字を区別しない", async () => {
    expect((await plan(["grant", "Member@Example.TEST"])).code).toBe(0);
    expect(await rows()).toMatchObject([{ user_id: "demo-member" }]);
  });

  it("同じメールに当たる利用者が 2 人いれば、何も書かない", async () => {
    await run(
      "INSERT INTO user(id,name,email,email_verified) VALUES('dup-a','A','Dup@example.test',1),('dup-b','B','dup@example.test',1)",
    );
    expect((await plan(["grant", "dup@example.test"])).code).toBe(1);
    expect(await rows()).toEqual([]);
  });

  it("確認の読み取りが数値を返さなければ、何も書かない", async () => {
    for (const output of [[], [{ results: [{ n: "1" }] }], undefined]) {
      const calls: string[][] = [];
      expect(
        await runPlanCommand(
          parse("grant", EMAIL),
          NOW,
          async (statements) => {
            calls.push(statements);
            return output as never;
          },
          yes,
        ),
      ).toEqual({ code: 1, out: UNREADABLE_CHECK_MESSAGE });
      expect(calls).toHaveLength(1);
    }
  });
});
