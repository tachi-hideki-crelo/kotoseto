import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  MESSAGE_DELETION_SQL,
  messageDeletionValues,
  SUSPEND_SQL,
  UNSUSPEND_SQL,
} from "../packages/api/src/message-deletion";

// The operator's commands for reports, message deletions and suspensions.
// `bun run moderation <command> [--local]` runs fixed SQL through
// `wrangler d1 execute taskroom`: against the production D1 by default, against
// the local one with --local. `wrangler d1 execute --command` takes no bound
// parameters, so every value is validated first and then inlined as an escaped
// SQL literal (inlineSql).

export type ModerationCommand = { local: boolean } & (
  | { name: "list" }
  | { name: "show"; id: string }
  | {
      name: "close";
      id: string;
      status: "resolved" | "dismissed";
      memo: string;
    }
  | { name: "delete-message"; id: string }
  | { name: "suspend"; id: string; reason: string }
  | { name: "unsuspend"; id: string }
);

export const USAGE = [
  "使い方: bun run moderation <命令> [--local]",
  "  list                                         開いている通報の一覧（古い順）",
  "  show <通報ID>                                 通報1件の中身と、投稿の今の状態",
  '  close <通報ID> resolved|dismissed "<メモ>"    通報を閉じる',
  "  delete-message <投稿ID>                       投稿を消す（本人が消すときと同じ論理削除）",
  '  suspend <利用者ID> "<理由>"                   利用停止にする',
  "  unsuspend <利用者ID>                          利用停止を解除する",
  "--local を付けると、本番ではなくローカルの D1 に対して実行します。",
  "本番への書き込み（close・delete-message・suspend・unsuspend）は、実行前に y/N を聞かれます。",
].join("\n");

export const NOT_FOUND_MESSAGE = "対象が見つからないか、すでに処理済みです";
export const UNREADABLE_CHECK_MESSAGE =
  "確認の結果を読めませんでした。何も変更していません";

const ID_PATTERN = /^[\w-]{1,100}$/;
const TEXT_MAX_LENGTH = 500;
// Control characters (newline included), line/paragraph separators and bidi
// overrides: none of them belong in a one-line note, and a newline would also
// split the statement for D1's line-based exec.
const FORBIDDEN_TEXT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

function parseId(value: string | undefined, label: string): string {
  if (value === undefined || !ID_PATTERN.test(value))
    throw new Error(
      `${label}は英数字・ハイフン・アンダースコアの 1〜100 文字で指定してください`,
    );
  return value;
}

function parseText(value: string | undefined, label: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error(`${label}を指定してください`);
  if (FORBIDDEN_TEXT.test(value))
    throw new Error(`${label}に改行などの制御文字は使えません`);
  if ([...value].length > TEXT_MAX_LENGTH)
    throw new Error(`${label}は ${TEXT_MAX_LENGTH} 文字までです`);
  return value;
}

export function parseCommand(argv: string[]): ModerationCommand {
  const args = [...argv];
  const local = args.at(-1) === "--local";
  if (local) args.pop();
  const [name, ...rest] = args;
  const arity = (count: number) => {
    if (rest.length !== count)
      throw new Error(`${name} の引数の数が正しくありません`);
  };
  switch (name) {
    case "list":
      arity(0);
      return { name, local };
    case "show":
      arity(1);
      return { name, local, id: parseId(rest[0], "通報ID") };
    case "close": {
      arity(3);
      const status = rest[1];
      if (status !== "resolved" && status !== "dismissed")
        throw new Error("状態は resolved か dismissed で指定してください");
      return {
        name,
        local,
        id: parseId(rest[0], "通報ID"),
        status,
        memo: parseText(rest[2], "メモ"),
      };
    }
    case "delete-message":
      arity(1);
      return { name, local, id: parseId(rest[0], "投稿ID") };
    case "suspend":
      arity(2);
      return {
        name,
        local,
        id: parseId(rest[0], "利用者ID"),
        reason: parseText(rest[1], "理由"),
      };
    case "unsuspend":
      arity(1);
      return { name, local, id: parseId(rest[0], "利用者ID") };
    default:
      throw new Error(
        name ? `知らない命令です: ${safeText(name)}` : "命令を指定してください",
      );
  }
}

// Fills the `?` placeholders of a template with escaped SQL literals. Strings
// become '...' with quotes doubled; numbers must be finite; null is NULL. The
// values are never re-scanned, so a `?` inside a value stays as it is.
export function inlineSql(
  template: string,
  values: (string | number | null)[],
): string {
  const parts = template.split("?");
  if (parts.length - 1 !== values.length)
    throw new Error("SQL のプレースホルダの数と値の数が合いません");
  let sql = parts[0];
  values.forEach((value, i) => {
    sql += literal(value) + parts[i + 1];
  });
  return sql;
}

function literal(value: string | number | null): string {
  if (value === null) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("数値が正しくありません");
    return String(value);
  }
  if (typeof value !== "string") throw new Error("値の型が正しくありません");
  // Defense in depth: parseCommand already refuses these.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(value))
    throw new Error("SQL に制御文字は入れられません");
  return `'${value.replaceAll("'", "''")}'`;
}

const LIST_SQL =
  "SELECT id,created_at,reason,target_user_id,message_id FROM reports WHERE status='open' ORDER BY created_at,id";
const SHOW_SQL =
  "SELECT r.id,r.reporter_id,r.target_user_id,r.message_id,r.project_id,r.reason,r.note,r.snapshot,r.status,r.resolution,r.created_at,r.closed_at," +
  "m.id AS message_row,m.deleted_at AS message_deleted_at," +
  "u.suspended_at AS target_suspended_at,u.deleted_at AS target_deleted_at " +
  "FROM reports r LEFT JOIN messages m ON m.id=r.message_id LEFT JOIN user u ON u.id=r.target_user_id WHERE r.id=?";
const CLOSE_SQL =
  "UPDATE reports SET status=?,resolution=?,closed_at=? WHERE id=? AND status='open'";

// The statements a command runs, in order. For delete, suspend, unsuspend and
// close the first one is the UPDATE that says whether anything was done.
export function commandStatements(
  command: ModerationCommand,
  now: Date,
): string[] {
  switch (command.name) {
    case "list":
      return [LIST_SQL];
    case "show":
      return [inlineSql(SHOW_SQL, [command.id])];
    case "close":
      return [
        inlineSql(CLOSE_SQL, [
          command.status,
          command.memo,
          // The daily cleanup compares closed_at as ISO text.
          now.toISOString(),
          command.id,
        ]),
      ];
    case "delete-message": {
      const values = messageDeletionValues(command.id, now.toISOString());
      return MESSAGE_DELETION_SQL.map((template, i) =>
        inlineSql(template, values[i] as (string | number | null)[]),
      );
    }
    case "suspend":
      return SUSPEND_SQL.map((template, i) =>
        inlineSql(
          template,
          [[now.getTime(), command.id], [command.id], [command.id]][i],
        ),
      );
    case "unsuspend":
      return UNSUSPEND_SQL.map((template) => inlineSql(template, [command.id]));
  }
}

// One SQL string for `--command`; the statements are joined with `;`.
export function commandSql(command: ModerationCommand, now: Date): string {
  return commandStatements(command, now).join(";");
}

// Counts the rows the first statement of a write command can still change,
// with the same condition as that statement. The wrangler `--json` output of a
// local run carries no `meta.changes`, so this is asked in a call of its own
// before anything is written.
export function precheckSql(command: ModerationCommand): string | null {
  switch (command.name) {
    case "close":
      return inlineSql(
        "SELECT COUNT(*) AS n FROM reports WHERE id=? AND status='open'",
        [command.id],
      );
    case "delete-message":
      return inlineSql(
        "SELECT COUNT(*) AS n FROM messages WHERE id=? AND deleted_at IS NULL",
        [command.id],
      );
    case "suspend":
      return inlineSql(
        "SELECT COUNT(*) AS n FROM user WHERE id=? AND deleted_at IS NULL AND suspended_at IS NULL",
        [command.id],
      );
    case "unsuspend":
      return inlineSql(
        "SELECT COUNT(*) AS n FROM user WHERE id=? AND suspended_at IS NOT NULL",
        [command.id],
      );
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Running

export type SqlResult = {
  results?: Record<string, unknown>[];
  success?: boolean;
};
// Runs statements in order. "read" returns one result per statement, in the
// shape of `wrangler d1 execute --json`; "write" resolves once everything was
// applied (its result is not used) and rejects when it was not.
export type SqlRunner = (
  statements: string[],
  mode?: "read" | "write",
) => Promise<SqlResult[]>;
export type Outcome = { code: 0 | 1; out: string };
// Asks the operator a yes/no question and resolves true only for a clear yes.
export type Confirm = (question: string) => Promise<boolean>;

export const ABORTED_MESSAGE = "中止しました。何も変更していません";
export const CLOSE_RACE_MESSAGE =
  "この通報は、先に別の操作で閉じられていました。メモは保存していません。show で確かめてください";
export const CONFIRM_QUESTION =
  "本番の D1 に書き込みます。よろしいですか？ (y/N)";

const rowsOf = (results: SqlResult[], index = 0) =>
  results[index]?.results ?? [];

export async function runCommand(
  command: ModerationCommand,
  now: Date,
  run: SqlRunner,
  // Asked before a write to the production D1 (never for --local). Without
  // one, a production write is refused: fail closed.
  confirm?: Confirm,
): Promise<Outcome> {
  if (command.name === "list") {
    return {
      code: 0,
      out: formatList(rowsOf(await run(commandStatements(command, now)))),
    };
  }
  if (command.name === "show") {
    const [row] = rowsOf(await run(commandStatements(command, now)));
    if (!row) return { code: 1, out: "通報が見つかりません" };
    return { code: 0, out: formatReport(row) };
  }
  const check = precheckSql(command);
  if (check) {
    // Fail closed: write only when the pre-check returned a row whose `n` is
    // a finite number of at least 1. Anything else changes nothing.
    const checked: unknown = await run([check]);
    const n = Array.isArray(checked)
      ? (checked[0] as SqlResult | undefined)?.results?.[0]?.n
      : undefined;
    if (typeof n !== "number" || !Number.isFinite(n))
      return { code: 1, out: UNREADABLE_CHECK_MESSAGE };
    if (n < 1) return { code: 1, out: NOT_FOUND_MESSAGE };
  }
  if (!command.local) {
    // For an account, show who it is, so the operator never suspends the
    // wrong person (or their own account) by a mistyped id.
    let who = "";
    if (command.name === "suspend" || command.name === "unsuspend") {
      const [row] = rowsOf(
        await run([
          inlineSql("SELECT name,email FROM user WHERE id=?", [command.id]),
        ]),
      );
      who = `\n対象の名前: ${oneLineText(String(row?.name ?? "（不明）"))}  メールアドレス: ${oneLineText(String(row?.email ?? "（不明）"))}`;
    }
    const question = `${describeWrite(command)}${who}\n${CONFIRM_QUESTION}`;
    if (!confirm || !(await confirm(question)))
      return { code: 1, out: ABORTED_MESSAGE };
  }
  await run(commandStatements(command, now), "write");
  // The pre-check and the write are separate calls, so another close may land
  // in between; then this UPDATE changed nothing. Read the row back and only
  // claim the close when it carries this command's time and memo.
  if (command.name === "close") {
    const [row] = rowsOf(
      await run([
        inlineSql(
          "SELECT status,resolution,closed_at FROM reports WHERE id=?",
          [command.id],
        ),
      ]),
    );
    if (
      row?.status !== command.status ||
      row?.resolution !== command.memo ||
      row?.closed_at !== now.toISOString()
    )
      return { code: 1, out: CLOSE_RACE_MESSAGE };
  }
  return { code: 0, out: doneMessage(command) };
}

// What the operator is about to do, shown before the confirmation question.
function describeWrite(command: ModerationCommand): string {
  switch (command.name) {
    case "close":
      return `命令: close  対象の通報: ${command.id}  状態: ${command.status}\nメモ: ${safeText(command.memo)}`;
    case "delete-message":
      return `命令: delete-message  対象の投稿: ${command.id}`;
    case "suspend":
      return `命令: suspend  対象の利用者: ${command.id}\n理由: ${safeText(command.reason)}`;
    case "unsuspend":
      return `命令: unsuspend  対象の利用者: ${command.id}`;
    default:
      return "";
  }
}

export type PromptIo = {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
};

// Reads one line from the terminal. No terminal, end of input or anything
// other than y/yes (any case) is a no.
export async function terminalConfirm(
  question: string,
  io: PromptIo = { input: process.stdin, output: process.stderr },
): Promise<boolean> {
  if (!io.input.isTTY) return false;
  const rl = createInterface({ input: io.input, output: io.output });
  try {
    const answer = await new Promise<string>((resolve) => {
      rl.once("close", () => resolve(""));
      rl.question(`${question} `, resolve);
    });
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function doneMessage(command: ModerationCommand): string {
  switch (command.name) {
    case "close":
      return `通報 ${command.id} を ${command.status === "resolved" ? "解決済み (resolved)" : "対応なし (dismissed)"} で閉じました`;
    case "delete-message":
      return `投稿 ${command.id} を削除しました（本文の置き換え、メンション・添付のリンク・通知の削除）`;
    case "suspend":
      return [
        `利用者 ${command.id} を利用停止にしました（セッションと、送った未承諾の招待も取り消しました）`,
        `理由: ${safeText(command.reason)}`,
        "理由はデータベースに残りません。記録するときは、通報を close するメモに書いてください",
      ].join("\n");
    case "unsuspend":
      return `利用者 ${command.id} の利用停止を解除しました（取り消した招待は戻りません）`;
    default:
      return "";
  }
}

// ---------------------------------------------------------------------------
// Output

// Text from the database can carry terminal escape sequences and bidi
// controls; show them as visible escapes instead of letting them act.
export function safeText(text: string): string {
  return text.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (char) => `\\u{${char.codePointAt(0)?.toString(16).padStart(4, "0")}}`,
  );
}

// safeText on one line: newlines and tabs become visible too, for values
// that must not be able to start a line of their own (the confirmation).
export function oneLineText(text: string): string {
  return safeText(text)
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
}

const cell = (value: unknown) =>
  value === null || value === undefined ? "-" : safeText(String(value));

export function formatList(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "開いている通報はありません";
  const columns = [
    "id",
    "created_at",
    "reason",
    "target_user_id",
    "message_id",
  ];
  const table = [
    columns,
    ...rows.map((row) => columns.map((c) => cell(row[c]))),
  ];
  const widths = columns.map((_, i) =>
    Math.max(...table.map((line) => line[i].length)),
  );
  return [
    ...table.map((line) =>
      line
        .map((value, i) => value.padEnd(widths[i]))
        .join("  ")
        .trimEnd(),
    ),
    "",
    `開いている通報: ${rows.length} 件（古い順）`,
  ].join("\n");
}

const when = (ms: unknown) =>
  typeof ms === "number" || (typeof ms === "string" && /^\d+$/.test(ms))
    ? new Date(Number(ms)).toISOString()
    : cell(ms);

export function formatReport(row: Record<string, unknown>): string {
  let snapshot = String(row.snapshot ?? "");
  try {
    snapshot = JSON.stringify(JSON.parse(snapshot), null, 2);
  } catch {
    // Show the raw text when the snapshot is not JSON.
  }
  const message = !row.message_id
    ? "なし（人の通報）"
    : row.message_row == null
      ? `${cell(row.message_id)}（見つかりません）`
      : row.message_deleted_at
        ? `${cell(row.message_id)}（削除済み: ${cell(row.message_deleted_at)}）`
        : `${cell(row.message_id)}（まだ削除されていません）`;
  const target = row.target_user_id
    ? `${cell(row.target_user_id)}${
        row.target_deleted_at
          ? `（退会済み: ${when(row.target_deleted_at)}）`
          : row.target_suspended_at
            ? `（利用停止中: ${when(row.target_suspended_at)}）`
            : ""
      }`
    : "-（アカウントは削除済み）";
  const closed =
    row.status === "open"
      ? "まだ閉じていません"
      : `${cell(row.closed_at)} / メモ: ${oneLineText(String(row.resolution ?? "-"))}`;
  return [
    `通報ID: ${cell(row.id)}`,
    `状態: ${cell(row.status)}（${closed}）`,
    `作成: ${cell(row.created_at)}`,
    `理由: ${cell(row.reason)}`,
    `詳しい内容: ${row.note ? oneLineText(String(row.note)) : "（なし）"}`,
    `通報した人: ${cell(row.reporter_id)}`,
    `通報された人: ${target}`,
    `投稿: ${message}`,
    `プロジェクト: ${cell(row.project_id)}`,
    "通報したときの写し:",
    safeText(snapshot),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// wrangler

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WRANGLER = fileURLToPath(
  new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
);
// --local works on the same database as the dev server (bun run dev).
const database = (local: boolean) =>
  local
    ? { name: "taskroom-local", config: "apps/server/wrangler.dev.jsonc" }
    : { name: "taskroom", config: "apps/server/wrangler.jsonc" };

export type WranglerExec = (
  args: string[],
) => Promise<{ code: number | null; stdout: string }>;

const execWrangler: WranglerExec = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn("node", [WRANGLER, ...args], {
      cwd: ROOT,
      // stdin and stderr stay with the operator in case wrangler asks.
      stdio: ["inherit", "pipe", "inherit"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
  });

// `reads` names the script's commands that show the state.
const writeFailedMessage = (reads: string) =>
  `書き込みの途中で止まりました。変更は反映されていない可能性が高いですが、確実ではありません。${reads} で状態を確かめてから、もう一度実行してください`;
export const WRITE_FAILED_MESSAGE = writeFailedMessage("show か list");

// Reads (list, show, the pre-check) go through `--command --json`. Writes go
// through `--file`: wrangler runs a remote SQL file as one unit and rolls the
// database back if it fails, which a multi-statement `--command` is not
// documented to do. The file lives in a fresh 0700 directory that is always
// removed afterwards.
export function wranglerRunner(
  local: boolean,
  exec: WranglerExec = execWrangler,
  reads = "show か list",
): SqlRunner {
  const target = local ? "--local" : "--remote";
  const db = database(local);
  return async (statements, mode = "read") => {
    if (mode === "write") {
      const dir = await mkdtemp(join(tmpdir(), "moderation-"));
      try {
        const file = join(dir, "write.sql");
        await writeFile(file, `${statements.join(";\n")};\n`, { mode: 0o600 });
        const { code, stdout } = await exec([
          "d1",
          "execute",
          db.name,
          target,
          "--file",
          file,
          // Without -y a remote file run stops to ask for confirmation.
          "-y",
          "--config",
          db.config,
        ]);
        if (code !== 0)
          throw new Error(
            `wrangler が失敗しました (終了コード ${code})\n${writeFailedMessage(reads)}${stdout.trim() ? `\n${safeText(stdout.trim())}` : ""}`,
          );
        return [];
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    const { code, stdout } = await exec([
      "d1",
      "execute",
      db.name,
      target,
      "--json",
      "--command",
      statements.join(";"),
      "--config",
      db.config,
    ]);
    if (code !== 0)
      throw new Error(
        `wrangler が失敗しました (終了コード ${code})${stdout.trim() ? `\n${safeText(stdout.trim())}` : ""}`,
      );
    try {
      const parsed: unknown = JSON.parse(stdout);
      if (!Array.isArray(parsed)) throw new Error("not an array");
      return parsed as SqlResult[];
    } catch {
      throw new Error(
        `wrangler の出力を読めませんでした\n${safeText(stdout.trim())}`,
      );
    }
  };
}

function parseOrExit(argv: string[]): ModerationCommand {
  try {
    return parseCommand(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return process.exit(1);
  }
}

if (import.meta.main) {
  const command = parseOrExit(process.argv.slice(2));
  console.error(
    command.local
      ? "[ローカルの D1 に対して実行します]"
      : "[本番の D1 に対して実行します]",
  );
  try {
    const { code, out } = await runCommand(
      command,
      new Date(),
      wranglerRunner(command.local),
      terminalConfirm,
    );
    (code === 0 ? console.log : console.error)(out);
    process.exit(code);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
