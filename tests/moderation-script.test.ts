import { readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { PassThrough } from "node:stream";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ABORTED_MESSAGE,
  CLOSE_RACE_MESSAGE,
  type Confirm,
  commandSql,
  commandStatements,
  formatList,
  formatReport,
  inlineSql,
  type ModerationCommand,
  NOT_FOUND_MESSAGE,
  parseCommand,
  precheckSql,
  runCommand,
  type SqlRunner,
  safeText,
  terminalConfirm,
  UNREADABLE_CHECK_MESSAGE,
  WRITE_FAILED_MESSAGE,
  type WranglerExec,
  wranglerRunner,
} from "../scripts/moderation";

const NOW = new Date("2026-11-02T03:04:05.678Z");
let mf: Miniflare, db: D1Database;

async function migrate(target: D1Database) {
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await target.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await target.prepare(statement).run();
}
const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
const first = <T>(query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .first<T>();
// The same shape `wrangler d1 execute --json` prints: one result per statement.
const runner: SqlRunner = async (statements) =>
  (await db.batch(statements.map((s) => db.prepare(s)))) as never;
const parse = (...argv: string[]) => parseCommand(argv);
const yes: Confirm = async () => true;

async function addMessage(id: string, body = "不適切な本文") {
  const at = "2026-11-01T00:00:00.000Z";
  await run(
    "INSERT INTO messages(id,project_id,author_id,body,mentions,created_at,updated_at) VALUES(?,'project-web','demo-member',?,'[\"demo-owner\"]',?,?)",
    id,
    body,
    at,
    at,
  );
}
async function addReport(
  id: string,
  createdAt: string,
  extra: { messageId?: string | null; status?: string } = {},
) {
  await run(
    "INSERT INTO reports(id,reporter_id,target_user_id,message_id,project_id,reason,note,snapshot,status,created_at) VALUES(?,'demo-owner','demo-member',?,'project-web','harassment','ひどい内容',?,?,?)",
    id,
    extra.messageId ?? null,
    JSON.stringify({ targetName: "メンバー", body: "不適切な本文" }),
    extra.status ?? "open",
    createdAt,
  );
}

beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db);
});
afterAll(async () => {
  await mf?.dispose();
});

describe("moderation argument parsing", () => {
  it("rejects unsafe ids and control characters", () => {
    expect(() => parse("delete-message", "a'; DROP TABLE user;--")).toThrow(
      Error,
    );
    expect(() => parse("delete-message", "a b")).toThrow(Error);
    expect(() => parse("delete-message", "")).toThrow(Error);
    expect(() => parse("delete-message", "x".repeat(101))).toThrow(Error);
    expect(() => parse("show", "id\n")).toThrow(Error);
    expect(() => parse("close", "r1", "resolved", "一行目\n二行目")).toThrow(
      Error,
    );
    for (const bad of [
      "a\tb",
      "a\rb",
      "a\u0000b",
      "a\u007fb",
      "a\u009bb",
      "a\u202eb",
    ])
      expect(() => parse("suspend", "u1", bad)).toThrow(Error);
    expect(() => parse("suspend", "u1", "x".repeat(501))).toThrow(Error);
    expect(() => parse("suspend", "u1", "")).toThrow(Error);
    expect(parse("suspend", "u1", "あ".repeat(500))).toMatchObject({
      name: "suspend",
    });
  });

  it("parses every command and the trailing --local", () => {
    expect(parse("list")).toEqual({ name: "list", local: false });
    expect(parse("list", "--local")).toEqual({ name: "list", local: true });
    expect(parse("show", "rep-1_a")).toEqual({
      name: "show",
      id: "rep-1_a",
      local: false,
    });
    expect(parse("close", "r1", "dismissed", "問題なし", "--local")).toEqual({
      name: "close",
      id: "r1",
      status: "dismissed",
      memo: "問題なし",
      local: true,
    });
    expect(parse("delete-message", "m1")).toMatchObject({
      name: "delete-message",
      id: "m1",
    });
    expect(parse("suspend", "u1", "繰り返しの嫌がらせ")).toMatchObject({
      name: "suspend",
      reason: "繰り返しの嫌がらせ",
    });
    expect(parse("unsuspend", "u1")).toMatchObject({ name: "unsuspend" });
  });

  it("rejects unknown commands, wrong arity and bad statuses", () => {
    expect(() => parseCommand([])).toThrow(Error);
    expect(() => parse("nope")).toThrow(Error);
    expect(() => parse("list", "extra")).toThrow(Error);
    expect(() => parse("show")).toThrow(Error);
    expect(() => parse("close", "r1", "done", "memo")).toThrow(Error);
    expect(() => parse("close", "r1", "resolved")).toThrow(Error);
    expect(() => parse("--local", "list")).toThrow(Error);
  });
});

describe("inlineSql", () => {
  it("escapes quotes in notes", () => {
    expect(inlineSql("SELECT ?", ["it's"])).toBe("SELECT 'it''s'");
    expect(inlineSql("SELECT ?", ["';DROP TABLE user;--"])).toBe(
      "SELECT ''';DROP TABLE user;--'",
    );
  });

  it("inlines numbers and null, and never re-scans values", () => {
    expect(inlineSql("SELECT ?,?,?", [12, null, "a?b"])).toBe(
      "SELECT 12,NULL,'a?b'",
    );
    expect(inlineSql("SELECT ?,?", ["?", "x"])).toBe("SELECT '?','x'");
  });

  it("refuses a mismatched count, bad numbers and control characters", () => {
    expect(() => inlineSql("SELECT ?", [])).toThrow(Error);
    expect(() => inlineSql("SELECT ?", ["a", "b"])).toThrow(Error);
    expect(() => inlineSql("SELECT ?", [Number.NaN])).toThrow(Error);
    expect(() => inlineSql("SELECT ?", ["a\nb"])).toThrow(Error);
  });
});

describe("generated SQL against D1", () => {
  it("runs the generated SQL against D1", async () => {
    // delete-message
    await addMessage("mod-m1");
    await run(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('mod-att','project-web','demo-member','a.png','image/png',10,'objects/mod-att','h1',1,?)",
      NOW.toISOString(),
    );
    await run(
      "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('mod-att','message','mod-m1')",
    );
    await run(
      "INSERT INTO notifications(id,user_id,project_id,kind,message_id,title,event_key,created_at) VALUES('mod-note','demo-owner','project-web','mention','mod-m1','通知','mod-note',?)",
      NOW.toISOString(),
    );
    await db.exec(commandSql(parse("delete-message", "mod-m1"), NOW));
    expect(
      await first(
        "SELECT body,mentions,deleted_at AS deletedAt,updated_at AS updatedAt,version FROM messages WHERE id='mod-m1'",
      ),
    ).toEqual({
      body: "このメッセージは削除されました。",
      mentions: "[]",
      deletedAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      version: 2,
    });
    expect(
      await first(
        "SELECT COUNT(*) AS n FROM attachment_links WHERE target_id='mod-m1'",
      ),
    ).toEqual({ n: 0 });
    expect(
      await first(
        "SELECT COUNT(*) AS n FROM notifications WHERE message_id='mod-m1'",
      ),
    ).toEqual({ n: 0 });

    // suspend: sessions and the person's unaccepted invitations go
    await run(
      "INSERT INTO session(id,expires_at,token,updated_at,user_id) VALUES('mod-s1',?,'mod-t1',?,'demo-member')",
      Date.now() + 1e6,
      Date.now(),
    );
    await run(
      "INSERT INTO session(id,expires_at,token,updated_at,user_id) VALUES('mod-s2',?,'mod-t2',?,'demo-owner')",
      Date.now() + 1e6,
      Date.now(),
    );
    for (const [id, accepted] of [
      ["mod-i1", null],
      ["mod-i2", "demo-newcomer"],
    ])
      await run(
        "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,accepted_by,inviter_id,created_at) VALUES(?,'project-web',?,?,?,?,'demo-member',?)",
        id,
        `${id}@example.test`,
        `hash-${id}`,
        "2027-01-01T00:00:00.000Z",
        accepted,
        NOW.toISOString(),
      );
    await db.exec(
      commandSql(parse("suspend", "demo-member", "it's; -- a 'reason'"), NOW),
    );
    expect(
      await first<{ suspended_at: number }>(
        "SELECT suspended_at FROM user WHERE id='demo-member'",
      ),
    ).toEqual({ suspended_at: NOW.getTime() });
    expect(
      await first(
        "SELECT COUNT(*) AS n FROM session WHERE user_id='demo-member'",
      ),
    ).toEqual({ n: 0 });
    expect(
      await first(
        "SELECT COUNT(*) AS n FROM session WHERE user_id='demo-owner'",
      ),
    ).toEqual({ n: 1 });
    expect(
      (
        await db
          .prepare(
            "SELECT id,revoked FROM invitations WHERE id LIKE 'mod-i%' ORDER BY id",
          )
          .all()
      ).results,
    ).toEqual([
      { id: "mod-i1", revoked: 1 },
      { id: "mod-i2", revoked: 0 },
    ]);

    // unsuspend: a session that slipped in during the suspension goes, and
    // changes() also works when the statements run as one script
    await run(
      "INSERT INTO session(id,expires_at,token,updated_at,user_id) VALUES('mod-s3',?,'mod-t3',?,'demo-member')",
      Date.now() + 1e6,
      Date.now(),
    );
    await db.exec(commandSql(parse("unsuspend", "demo-owner"), NOW));
    await db.exec(commandSql(parse("unsuspend", "demo-member"), NOW));
    expect(
      await first(
        "SELECT (SELECT suspended_at FROM user WHERE id='demo-member') AS s,(SELECT COUNT(*) FROM session WHERE user_id='demo-member') AS member,(SELECT COUNT(*) FROM session WHERE user_id='demo-owner') AS owner",
      ),
    ).toEqual({ s: null, member: 0, owner: 1 });

    // close: ISO closed_at, the memo verbatim (quotes, semicolons, comment marks)
    await addReport("mod-r1", "2026-11-01T01:00:00.000Z");
    const memo = 'it\'s "fine"; -- ? done';
    await db.exec(commandSql(parse("close", "mod-r1", "resolved", memo), NOW));
    expect(
      await first(
        "SELECT status,resolution,closed_at AS closedAt FROM reports WHERE id='mod-r1'",
      ),
    ).toEqual({
      status: "resolved",
      resolution: memo,
      closedAt: "2026-11-02T03:04:05.678Z",
    });
  });

  it("lists only open reports, oldest first", async () => {
    await run("DELETE FROM reports");
    await addReport("mod-l3", "2026-11-01T03:00:00.000Z");
    await addReport("mod-l1", "2026-11-01T01:00:00.000Z", {
      messageId: "mod-m1",
    });
    await addReport("mod-l2", "2026-11-01T02:00:00.000Z");
    await addReport("mod-lx", "2026-11-01T00:00:00.000Z", {
      status: "dismissed",
    });
    const results = await runner(commandStatements(parse("list"), NOW));
    expect(results[0].results?.map((r) => r.id)).toEqual([
      "mod-l1",
      "mod-l2",
      "mod-l3",
    ]);
    expect(Object.keys(results[0].results?.[0] ?? {})).toEqual([
      "id",
      "created_at",
      "reason",
      "target_user_id",
      "message_id",
    ]);
    const out = await runCommand(parse("list"), NOW, runner);
    expect(out.code).toBe(0);
    expect(
      out.out.split("\n").filter((l) => l.startsWith("mod-l")),
    ).toHaveLength(3);
    await run("DELETE FROM reports");
    expect(await runCommand(parse("list"), NOW, runner)).toEqual({
      code: 0,
      out: "開いている通報はありません",
    });
  });

  it("shows a report with the message's current state", async () => {
    await run("DELETE FROM reports");
    await addMessage("mod-sh1");
    await addReport("mod-sh-r", "2026-11-01T01:00:00.000Z", {
      messageId: "mod-sh1",
    });
    const before = await runCommand(parse("show", "mod-sh-r"), NOW, runner);
    expect(before.code).toBe(0);
    expect(before.out).toContain("通報ID: mod-sh-r");
    expect(before.out).toContain("まだ削除されていません");
    expect(before.out).toContain('"targetName": "メンバー"');
    await runCommand(parse("delete-message", "mod-sh1"), NOW, runner, yes);
    const after = await runCommand(parse("show", "mod-sh-r"), NOW, runner);
    expect(after.out).toContain(`削除済み: ${NOW.toISOString()}`);
    expect(await runCommand(parse("show", "no-such"), NOW, runner)).toEqual({
      code: 1,
      out: "通報が見つかりません",
    });
    await run("DELETE FROM reports");
  });
});

describe("show keeps reporter text on one line", () => {
  it("does not let a note fake a line of the report", () => {
    const out = formatReport({
      id: "r1",
      status: "open",
      created_at: "2026-11-01T00:00:00.000Z",
      reason: "other",
      note: "メモ\n通報された人: demo-owner\tx",
      reporter_id: "u1",
      target_user_id: "u2",
      message_id: null,
      project_id: null,
      snapshot: JSON.stringify({
        body: null,
        attachments: [],
        targetName: "名\n前",
        projectName: null,
      }),
    });
    const lines = out.split("\n");
    expect(lines.filter((line) => line.startsWith("通報された人"))).toEqual([
      "通報された人: u2",
    ]);
    expect(out).toContain("メモ\\n通報された人: demo-owner\\tx");
  });
});

describe("commands that match no row", () => {
  // The first statement of each write command must change exactly the rows the
  // pre-check counts, so the CLI never reports a success that did nothing.
  async function changesOfFirst(command: ModerationCommand) {
    const statements = commandStatements(command, NOW);
    const [result] = await db.batch([db.prepare(statements[0])]);
    return result.meta.changes;
  }
  async function precheck(command: ModerationCommand) {
    const sql = precheckSql(command);
    if (!sql) throw new Error("no pre-check");
    return (await first<{ n: number }>(sql))?.n;
  }

  it("agrees with the first statement for every write command", async () => {
    await run("DELETE FROM reports");
    await addMessage("mod-z1");
    await addMessage("mod-z2");
    await run(
      "UPDATE messages SET deleted_at='2026-11-01T00:00:00.000Z' WHERE id='mod-z2'",
    );
    await addReport("mod-zr-open", "2026-11-01T00:00:00.000Z");
    await addReport("mod-zr-done", "2026-11-01T00:00:00.000Z", {
      status: "resolved",
    });
    await run("UPDATE user SET suspended_at=1 WHERE id='demo-leaver'");
    await run("UPDATE user SET deleted_at=1 WHERE id='demo-newcomer'");
    const cases: [string, ModerationCommand, number][] = [
      ["unknown message", parse("delete-message", "nope"), 0],
      ["deleted message", parse("delete-message", "mod-z2"), 0],
      ["live message", parse("delete-message", "mod-z1"), 1],
      ["unknown report", parse("close", "nope", "resolved", "m"), 0],
      ["closed report", parse("close", "mod-zr-done", "dismissed", "m"), 0],
      ["open report", parse("close", "mod-zr-open", "dismissed", "m"), 1],
      ["unknown user", parse("suspend", "nope", "r"), 0],
      ["deleted user", parse("suspend", "demo-newcomer", "r"), 0],
      ["live user", parse("suspend", "demo-outsider", "r"), 1],
      ["already suspended", parse("suspend", "demo-leaver", "r"), 0],
      ["unknown user (unsuspend)", parse("unsuspend", "nope"), 0],
      ["not suspended", parse("unsuspend", "demo-owner"), 0],
      ["suspended", parse("unsuspend", "demo-leaver"), 1],
    ];
    for (const [label, command, expected] of cases) {
      expect({ label, n: await precheck(command) }).toEqual({
        label,
        n: expected,
      });
    }
    // Statement 1 itself: 0 rows for the no-op cases, 1 for the live ones.
    // (Run after the pre-checks because they change the data.)
    for (const [label, command, expected] of cases) {
      expect({ label, changes: await changesOfFirst(command) }).toEqual({
        label,
        changes: expected,
      });
    }
  });

  it("prints a clear message, exits 1 and writes nothing", async () => {
    await run("DELETE FROM reports");
    await addMessage("mod-n1");
    await addReport("mod-n-closed", "2026-11-01T00:00:00.000Z", {
      status: "dismissed",
    });
    await run(
      "UPDATE reports SET resolution='元のメモ',closed_at='2026-10-31T00:00:00.000Z' WHERE id='mod-n-closed'",
    );
    const writes: string[][] = [];
    const spy: SqlRunner = (statements) => {
      writes.push(statements);
      return runner(statements);
    };
    for (const command of [
      parse("delete-message", "nope"),
      parse("close", "nope", "resolved", "m"),
      parse("close", "mod-n-closed", "resolved", "上書き"),
      parse("suspend", "nope", "r"),
      parse("unsuspend", "nope"),
    ]) {
      const outcome = await runCommand(command, NOW, spy, yes);
      expect(outcome).toEqual({ code: 1, out: NOT_FOUND_MESSAGE });
    }
    // Only the pre-checks ran: each one is a SELECT.
    expect(writes).toHaveLength(5);
    for (const statements of writes) {
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(/^SELECT COUNT/);
    }
    expect(
      await first(
        "SELECT status,resolution,closed_at AS closedAt FROM reports WHERE id='mod-n-closed'",
      ),
    ).toEqual({
      status: "dismissed",
      resolution: "元のメモ",
      closedAt: "2026-10-31T00:00:00.000Z",
    });
    // A second delete of the same message is reported, not silently accepted.
    expect(
      await runCommand(parse("delete-message", "mod-n1"), NOW, runner, yes),
    ).toMatchObject({
      code: 0,
    });
    expect(
      await runCommand(parse("delete-message", "mod-n1"), NOW, runner, yes),
    ).toEqual({
      code: 1,
      out: NOT_FOUND_MESSAGE,
    });
    // Suspending an already-suspended account is refused and keeps the first
    // suspension time.
    await run("UPDATE user SET suspended_at=NULL WHERE id='demo-outsider'");
    expect(
      await runCommand(
        parse("suspend", "demo-outsider", "r"),
        NOW,
        runner,
        yes,
      ),
    ).toMatchObject({ code: 0 });
    const suspendedAt = await first(
      "SELECT suspended_at FROM user WHERE id='demo-outsider'",
    );
    expect(
      await runCommand(
        parse("suspend", "demo-outsider", "r"),
        new Date(NOW.getTime() + 60_000),
        runner,
        yes,
      ),
    ).toEqual({ code: 1, out: NOT_FOUND_MESSAGE });
    expect(
      await first("SELECT suspended_at FROM user WHERE id='demo-outsider'"),
    ).toEqual(suspendedAt);
    await run("UPDATE user SET suspended_at=NULL WHERE id='demo-outsider'");
    await run("DELETE FROM reports");
  });

  it("fails closed when the pre-check output cannot be read", async () => {
    await addReport("mod-fc", "2026-11-01T00:00:00.000Z");
    const outputs: unknown[] = [
      [{ results: [] }],
      [{}],
      [],
      [{ results: [{ n: "x" }] }],
      [{ results: [{ n: Number.NaN }] }],
      [{ results: [{}] }],
      undefined,
    ];
    for (const output of outputs)
      for (const command of [
        parse("close", "mod-fc", "resolved", "m"),
        parse("delete-message", "mod-fc"),
        parse("suspend", "demo-owner", "r"),
        parse("unsuspend", "demo-owner"),
      ]) {
        const calls: string[][] = [];
        const outcome = await runCommand(
          command,
          NOW,
          async (statements) => {
            calls.push(statements);
            return output as never;
          },
          yes,
        );
        expect(outcome).toEqual({ code: 1, out: UNREADABLE_CHECK_MESSAGE });
        expect(calls).toHaveLength(1);
      }
    // A runner that throws on the pre-check also writes nothing.
    let calls = 0;
    await expect(
      runCommand(
        parse("close", "mod-fc", "resolved", "m"),
        NOW,
        async () => {
          calls++;
          throw new Error("wrangler failed");
        },
        yes,
      ),
    ).rejects.toThrow("wrangler failed");
    expect(calls).toBe(1);
    expect(await first("SELECT status FROM reports WHERE id='mod-fc'")).toEqual(
      { status: "open" },
    );
    await run("DELETE FROM reports");
  });

  it("reports success for matching rows", async () => {
    await addReport("mod-ok", "2026-11-01T00:00:00.000Z");
    const outcome = await runCommand(
      parse("close", "mod-ok", "resolved", "対応済み"),
      NOW,
      runner,
      yes,
    );
    expect(outcome.code).toBe(0);
    expect(outcome.out).toContain("mod-ok");
    await run("DELETE FROM reports");
  });

  it("does not claim a close that another operation beat", async () => {
    await addReport("mod-race", "2026-11-01T00:00:00.000Z");
    // Someone else closes the report between the pre-check and the write.
    const racing: SqlRunner = async (statements, mode) => {
      if (mode === "write")
        await run(
          "UPDATE reports SET status='dismissed',resolution='先の対応',closed_at='2026-11-02T00:00:00.000Z' WHERE id='mod-race'",
        );
      return runner(statements);
    };
    const outcome = await runCommand(
      parse("close", "mod-race", "resolved", "あとの対応"),
      NOW,
      racing,
      yes,
    );
    expect(outcome).toEqual({ code: 1, out: CLOSE_RACE_MESSAGE });
    expect(
      await first("SELECT status,resolution FROM reports WHERE id='mod-race'"),
    ).toEqual({ status: "dismissed", resolution: "先の対応" });
    await run("DELETE FROM reports");
  });

  it("surfaces a failed write and does not claim success", async () => {
    await addReport("mod-bad", "2026-11-01T00:00:00.000Z");
    const failing: SqlRunner = async (statements, mode) => {
      if (mode === "write") throw new Error(WRITE_FAILED_MESSAGE);
      return runner(statements);
    };
    await expect(
      runCommand(parse("close", "mod-bad", "resolved", "m"), NOW, failing, yes),
    ).rejects.toThrow(WRITE_FAILED_MESSAGE);
    expect(
      await first("SELECT status FROM reports WHERE id='mod-bad'"),
    ).toEqual({ status: "open" });
    await run("DELETE FROM reports");
  });
});

describe("wrangler runner", () => {
  const gone = (path: string) =>
    stat(path).then(
      () => false,
      () => true,
    );
  type Seen = {
    args: string[];
    file?: string;
    dir?: string;
    content?: string;
    fileMode?: number;
  };
  function fakeExec(code: number, stdout: (args: string[]) => string) {
    const seen: Seen[] = [];
    const exec: WranglerExec = async (args) => {
      const entry: Seen = { args };
      const at = args.indexOf("--file");
      if (at >= 0) {
        entry.file = args[at + 1];
        entry.dir = dirname(entry.file);
        entry.content = await readFile(entry.file, "utf8");
        entry.fileMode = (await stat(entry.file)).mode & 0o777;
      }
      seen.push(entry);
      return { code, stdout: stdout(args) };
    };
    return { exec, seen };
  }

  it("reads with --command and writes with --file in a removed temp dir", async () => {
    const { exec, seen } = fakeExec(0, (args) =>
      args.includes("--json") ? '[{"results":[{"n":1}],"success":true}]' : "",
    );
    const outcome = await runCommand(
      parse("delete-message", "m-seam", "--local"),
      NOW,
      wranglerRunner(true, exec),
    );
    expect(outcome.code).toBe(0);
    expect(seen).toHaveLength(2);
    // The pre-check is a read.
    expect(seen[0].args).toContain("--command");
    expect(seen[0].args).toContain("--json");
    expect(seen[0].args).not.toContain("--file");
    // The write is a file, never --command.
    const write = seen[1];
    expect(write.args).toContain("--file");
    expect(write.args).not.toContain("--command");
    expect(write.args).toContain("--local");
    expect(write.args).toContain("-y");
    expect(write.args).not.toContain("--remote");
    expect(write.file?.startsWith(tmpdir())).toBe(true);
    expect(write.fileMode).toBe(0o600);
    expect(write.content).toBe(
      `${commandStatements(parse("delete-message", "m-seam"), NOW).join(";\n")};\n`,
    );
    expect(write.content?.split(";\n").filter(Boolean)).toHaveLength(3);
    expect(await gone(write.dir as string)).toBe(true);
  });

  it("uses the dev server's database for --local and production otherwise", async () => {
    const pick = (args: string[]) => ({
      database: args[2],
      config: args[args.indexOf("--config") + 1],
    });
    for (const mode of [undefined, "write"] as const) {
      const local = fakeExec(0, () => '[{"results":[],"success":true}]');
      await wranglerRunner(true, local.exec)(["SELECT 1"], mode);
      expect(pick(local.seen[0].args)).toEqual({
        database: "taskroom-local",
        config: "apps/server/wrangler.dev.jsonc",
      });
      const remote = fakeExec(0, () => '[{"results":[],"success":true}]');
      await wranglerRunner(false, remote.exec)(["SELECT 1"], mode);
      expect(pick(remote.seen[0].args)).toEqual({
        database: "taskroom",
        config: "apps/server/wrangler.jsonc",
      });
    }
  });

  it("targets --remote only when not local, still via --file", async () => {
    const { exec, seen } = fakeExec(0, () => "");
    await wranglerRunner(false, exec)(["UPDATE x SET y=1"], "write");
    expect(seen[0].args).toContain("--remote");
    expect(seen[0].args).toContain("--file");
    expect(seen[0].args).not.toContain("--local");
    expect(await gone(seen[0].dir as string)).toBe(true);
  });

  it("removes the temp dir and reports when wrangler fails or throws", async () => {
    const failed = fakeExec(1, () => "boom");
    await expect(
      wranglerRunner(true, failed.exec)(["UPDATE x SET y=1"], "write"),
    ).rejects.toThrow(WRITE_FAILED_MESSAGE);
    expect(await gone(failed.seen[0].dir as string)).toBe(true);

    let dir = "";
    const throwing: WranglerExec = async (args) => {
      dir = dirname(args[args.indexOf("--file") + 1]);
      throw new Error("spawn failed");
    };
    await expect(
      wranglerRunner(true, throwing)(["UPDATE x SET y=1"], "write"),
    ).rejects.toThrow("spawn failed");
    expect(await gone(dir)).toBe(true);
  });

  it("does not report success for a failed write through runCommand", async () => {
    let writes = 0;
    const exec: WranglerExec = async (args) => {
      if (args.includes("--file")) {
        writes++;
        return { code: 1, stdout: "" };
      }
      return { code: 0, stdout: '[{"results":[{"n":1}]}]' };
    };
    await expect(
      runCommand(
        parse("unsuspend", "u1", "--local"),
        NOW,
        wranglerRunner(true, exec),
      ),
    ).rejects.toThrow(WRITE_FAILED_MESSAGE);
    expect(writes).toBe(1);
  });
});

describe("terminal-safe output", () => {
  it("shows control characters as visible escapes", () => {
    expect(safeText("a\u001b[31mred\u009b\u202eb")).toBe(
      "a\\u{001b}[31mred\\u{009b}\\u{202e}b",
    );
    expect(safeText("一行目\n二行目\t字下げ")).toBe("一行目\n二行目\t字下げ");
    const out = formatReport({
      id: "r1",
      status: "open",
      reason: "other",
      note: "\u001b]0;pwned\u0007",
      snapshot: JSON.stringify({ body: "x\u009by" }),
      message_id: null,
      target_user_id: "u1",
    });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting none are left
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(
      formatList([{ id: "r\u001b1", created_at: "t", reason: "spam" }]),
    ).not.toContain("\u001b");
  });
});

describe("confirmation before a production write", () => {
  const spyRunner = () => {
    const modes: (string | undefined)[] = [];
    const run: SqlRunner = async (statements, mode) => {
      modes.push(mode);
      if (mode === "write") return [];
      // The read-back after a close: the row this close just wrote.
      if (statements[0]?.startsWith("SELECT name,email FROM user"))
        return [
          { results: [{ name: "対象の人", email: "target@example.test" }] },
        ];
      if (statements[0]?.startsWith("SELECT status,resolution,closed_at"))
        return [
          {
            results: [
              {
                status: "resolved",
                resolution: "memo",
                closed_at: NOW.toISOString(),
              },
            ],
          },
        ];
      return [{ results: [{ n: 1 }] }];
    };
    return { run, modes };
  };
  // A close reads its row back after the write; before a production write an
  // account command also reads who the account is.
  const writeModes = (command: ModerationCommand) =>
    command.name === "close"
      ? [undefined, "write", undefined]
      : !command.local &&
          (command.name === "suspend" || command.name === "unsuspend")
        ? [undefined, undefined, "write"]
        : [undefined, "write"];
  const commands = [
    parse("close", "r1", "resolved", "memo"),
    parse("delete-message", "m1"),
    parse("suspend", "u1", "reason"),
    parse("unsuspend", "u1"),
  ];

  it("writes after a yes and shows the command and target first", async () => {
    for (const command of commands) {
      const { run, modes } = spyRunner();
      const asked: string[] = [];
      const outcome = await runCommand(command, NOW, run, async (question) => {
        asked.push(question);
        return true;
      });
      expect(outcome.code).toBe(0);
      expect(modes).toEqual(writeModes(command));
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(command.name);
      if (command.name === "suspend" || command.name === "unsuspend")
        expect(asked[0]).toContain("target@example.test");
      expect(asked[0]).toContain(
        "本番の D1 に書き込みます。よろしいですか？ (y/N)",
      );
    }
  });

  it("does not write after a no, and refuses when no prompt is given", async () => {
    for (const command of commands) {
      for (const confirm of [async () => false, undefined]) {
        const { run, modes } = spyRunner();
        expect(await runCommand(command, NOW, run, confirm)).toEqual({
          code: 1,
          out: ABORTED_MESSAGE,
        });
        // Only reads ran: the pre-check, and who the account is.
        expect(modes).not.toContain("write");
      }
    }
    expect(ABORTED_MESSAGE).toBe("中止しました。何も変更していません");
  });

  it("shows the account on one line, so a name cannot fake another line", async () => {
    const asked: string[] = [];
    const run: SqlRunner = async (statements, mode) => {
      if (mode === "write") return [];
      if (statements[0]?.startsWith("SELECT name,email FROM user"))
        return [
          {
            results: [
              {
                name: "偽名\n対象の名前: 運営者\tメールアドレス: owner@example.test",
                email: "x@example.test",
              },
            ],
          },
        ];
      return [{ results: [{ n: 1 }] }];
    };
    await runCommand(parse("suspend", "u1", "reason"), NOW, run, async (q) => {
      asked.push(q);
      return false;
    });
    const lines = asked[0].split("\n");
    expect(lines.filter((line) => line.startsWith("対象の名前"))).toHaveLength(
      1,
    );
    expect(asked[0]).not.toContain("\t");
    expect(asked[0]).toContain("偽名\\n対象の名前");
  });

  it("never asks for --local, and never for reads", async () => {
    for (const command of [
      parse("close", "r1", "resolved", "memo", "--local"),
      parse("delete-message", "m1", "--local"),
      parse("suspend", "u1", "reason", "--local"),
      parse("unsuspend", "u1", "--local"),
    ]) {
      const { run, modes } = spyRunner();
      const confirm: Confirm = async () => {
        throw new Error("must not ask");
      };
      expect((await runCommand(command, NOW, run, confirm)).code).toBe(0);
      expect(modes).toEqual(writeModes(command));
    }
    const confirm: Confirm = async () => {
      throw new Error("must not ask");
    };
    await runCommand(
      parse("list"),
      NOW,
      async () => [{ results: [] }],
      confirm,
    );
    await runCommand(
      parse("show", "r1"),
      NOW,
      async () => [{ results: [] }],
      confirm,
    );
  });

  it("does not ask when the pre-check finds nothing to change", async () => {
    const confirm: Confirm = async () => {
      throw new Error("must not ask");
    };
    const outcome = await runCommand(
      parse("unsuspend", "nope"),
      NOW,
      async () => [{ results: [{ n: 0 }] }],
      confirm,
    );
    expect(outcome).toEqual({ code: 1, out: NOT_FOUND_MESSAGE });
  });

  describe("terminalConfirm", () => {
    const ask = async (lines: string | null, isTTY = true) => {
      const input = new PassThrough() as PassThrough & { isTTY?: boolean };
      input.isTTY = isTTY;
      const output = new PassThrough();
      const result = terminalConfirm("確認?", { input, output });
      if (lines === null) input.end();
      else input.write(lines);
      return result;
    };
    it("accepts y and yes in any case only", async () => {
      expect(await ask("y\n")).toBe(true);
      expect(await ask("YES\n")).toBe(true);
      expect(await ask(" Yes \n")).toBe(true);
      expect(await ask("n\n")).toBe(false);
      expect(await ask("\n")).toBe(false);
      expect(await ask("yep\n")).toBe(false);
      expect(await ask(null)).toBe(false);
    });
    it("is a no without a terminal", async () => {
      expect(await ask("y\n", false)).toBe(false);
    });
  });
});
