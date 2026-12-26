import { givesPlusSql } from "../packages/api/src/plan";
import {
  ABORTED_MESSAGE,
  CONFIRM_QUESTION,
  type Confirm,
  inlineSql,
  type Outcome,
  oneLineText,
  type SqlRunner,
  safeText,
  terminalConfirm,
  UNREADABLE_CHECK_MESSAGE,
  type WranglerExec,
  wranglerRunner,
} from "./moderation";

// The operator's commands for granting Plus by hand (source 'manual').
// `bun run plan <command> <email> [--local]` runs fixed SQL against D1 the same
// way scripts/moderation.ts does.

export type PlanCommand = { email: string; local: boolean } & (
  | { name: "show" }
  // expiresAt is null for a grant without an end.
  | { name: "grant"; expiresAt: string | null }
  | { name: "revoke" }
);

export const USAGE = [
  "使い方: bun run plan <命令> <メール> [--local]",
  "  show <メール>                          利用者と subscriptions の行を表示する",
  "  grant <メール> [--until YYYY-MM-DD]    手でプラスを付ける（--until は日本時間のその日の終わりまで。無ければ期限なし）",
  "  revoke <メール>                        手で付けたプラスを外す（RevenueCat の行は残す）",
  "--local を付けると、本番ではなくローカルの D1 に対して実行します。",
  "本番への書き込み（grant・revoke）は、実行前に y/N を聞かれます。",
].join("\n");

export const NO_USER_MESSAGE =
  "そのメールアドレスの利用者が見つかりません（退会済みは対象外です）";
export const MANY_USERS_MESSAGE =
  "そのメールアドレスに当たる利用者が複数います。何も変更していません";
export const NO_MANUAL_MESSAGE = "手で付けたプラスはありません";
export const PAST_UNTIL_MESSAGE =
  "--until が過去の日付です。何も変更していません";
export const UNCONFIRMED_WRITE_MESSAGE =
  "書き込みが反映されたことを確かめられませんでした。show で状態を確かめてから、もう一度実行してください";

function parseEmail(value: string | undefined): string {
  if (
    value === undefined ||
    value.length > 254 ||
    !/^[^\s@]+@[^\s@]+$/.test(value) ||
    safeText(value) !== value
  )
    throw new Error("メールアドレスを正しく指定してください");
  return value;
}

// The last millisecond of that day in Japan, in the toISOString() form
// packages/api/src/plan.ts compares as text.
function parseUntil(value: string | undefined): string {
  if (value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const end = new Date(`${value}T23:59:59.999+09:00`);
    // Date may roll 2027-02-30 over into March, so compare the day back.
    if (!Number.isNaN(end.getTime()) && end.toISOString().startsWith(value))
      return end.toISOString();
  }
  throw new Error("--until は実在する日付を YYYY-MM-DD で指定してください");
}

export function parsePlanCommand(argv: string[]): PlanCommand {
  const args = [...argv];
  const local = args.at(-1) === "--local";
  if (local) args.pop();
  const [name, email, ...rest] = args;
  if (name !== "show" && name !== "grant" && name !== "revoke")
    throw new Error(
      name ? `知らない命令です: ${safeText(name)}` : "命令を指定してください",
    );
  const until = name === "grant" && rest[0] === "--until";
  if (rest.length !== (until ? 2 : 0))
    throw new Error(`${name} の引数の数が正しくありません`);
  const base = { email: parseEmail(email), local };
  if (name !== "grant") return { ...base, name };
  return { ...base, name, expiresAt: until ? parseUntil(rest[1]) : null };
}

const MATCH = "lower(email)=lower(?) AND deleted_at IS NULL";
const COUNT_SQL = `SELECT COUNT(*) AS n FROM user WHERE ${MATCH}`;
const readSql = (now: Date) =>
  `SELECT u.id,u.name,u.email,sub.source,sub.active,${givesPlusSql(now)} AS gives_plus,sub.expires_at,sub.updated_at ` +
  "FROM user u LEFT JOIN subscriptions sub ON sub.user_id=u.id " +
  "WHERE lower(u.email)=lower(?) AND u.deleted_at IS NULL ORDER BY sub.source";
const GRANT_SQL =
  "INSERT INTO subscriptions(user_id,source,active,expires_at,updated_at) " +
  "SELECT id,'manual',1,?,? FROM user WHERE id=? AND deleted_at IS NULL " +
  "ON CONFLICT(user_id,source) DO UPDATE SET active=1,expires_at=excluded.expires_at,updated_at=excluded.updated_at";
const REVOKE_SQL =
  "DELETE FROM subscriptions WHERE user_id=? AND source='manual'";
const MANUAL_COUNT_SQL =
  "SELECT COUNT(*) AS n FROM subscriptions WHERE user_id=? AND source='manual'";
const GRANTED_COUNT_SQL = `${MANUAL_COUNT_SQL} AND active=1 AND expires_at IS ? AND updated_at=?`;

const text = (value: unknown) => oneLineText(String(value ?? "（不明）"));
const expiry = (value: unknown) =>
  value === null || value === undefined ? "期限なし" : text(value);

// gives_plus is the server's own answer; the rest only says why not.
const state = (row: Record<string, unknown>) =>
  row.gives_plus ? "有効" : row.active ? "無効（期限切れ）" : "無効";

const who = (row: Record<string, unknown>) =>
  `対象の名前: ${text(row.name)}  メールアドレス: ${text(row.email)}`;

function formatPlan(rows: Record<string, unknown>[]): string {
  const subscriptions = rows.filter((row) => row.source);
  return [
    who(rows[0]),
    ...(subscriptions.length
      ? subscriptions.map(
          (row) =>
            `${text(row.source)}: ${state(row)}  期限: ${expiry(row.expires_at)}  更新: ${text(row.updated_at)}`,
        )
      : ["subscriptions の行はありません"]),
  ].join("\n");
}

// The first count in the runner's answer, or null when there is none to read.
function countIn(answer: unknown): number | null {
  const n = Array.isArray(answer) ? answer[0]?.results?.[0]?.n : undefined;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export async function runPlanCommand(
  command: PlanCommand,
  now: Date,
  run: SqlRunner,
  // Asked before a write to the production D1 (never for --local). Without
  // one, a production write is refused: fail closed.
  confirm?: Confirm,
): Promise<Outcome> {
  if (
    command.name === "grant" &&
    command.expiresAt !== null &&
    command.expiresAt <= now.toISOString()
  )
    return { code: 1, out: PAST_UNTIL_MESSAGE };

  // Fail closed: go on only when the count is readable and exactly one.
  const n = countIn(await run([inlineSql(COUNT_SQL, [command.email])]));
  if (n === null) return { code: 1, out: UNREADABLE_CHECK_MESSAGE };
  if (n < 1) return { code: 1, out: NO_USER_MESSAGE };
  if (n > 1) return { code: 1, out: MANY_USERS_MESSAGE };

  const [read] = await run([inlineSql(readSql(now), [command.email])]);
  const rows = read?.results ?? [];
  const id = rows[0]?.id;
  if (typeof id !== "string") return { code: 1, out: UNREADABLE_CHECK_MESSAGE };
  if (command.name === "show") return { code: 0, out: formatPlan(rows) };
  if (command.name === "revoke" && !rows.some((row) => row.source === "manual"))
    return { code: 1, out: NO_MANUAL_MESSAGE };

  const until =
    command.name === "grant" ? `  期限: ${expiry(command.expiresAt)}` : "";
  if (!command.local) {
    const question = `命令: ${command.name}${until}\n${who(rows[0])}\n${CONFIRM_QUESTION}`;
    if (!confirm || !(await confirm(question)))
      return { code: 1, out: ABORTED_MESSAGE };
  }
  // Written by id, so the account that was confirmed is the one changed.
  await run(
    [
      command.name === "grant"
        ? inlineSql(GRANT_SQL, [command.expiresAt, now.toISOString(), id])
        : inlineSql(REVOKE_SQL, [id]),
    ],
    "write",
  );
  // The account may be gone since the question was asked, and the write then
  // changes nothing without failing. Claim only what can be read back.
  const [check, expected] =
    command.name === "grant"
      ? [
          inlineSql(GRANTED_COUNT_SQL, [
            id,
            command.expiresAt,
            now.toISOString(),
          ]),
          1,
        ]
      : [inlineSql(MANUAL_COUNT_SQL, [id]), 0];
  const found = await run([check]).then(countIn, () => null);
  if (found !== expected) return { code: 1, out: UNCONFIRMED_WRITE_MESSAGE };
  const done =
    command.name === "grant"
      ? "手でプラスを付けました"
      : "手で付けたプラスを外しました";
  return { code: 0, out: `${done}\n${who(rows[0])}${until}` };
}

export const planRunner = (local: boolean, exec?: WranglerExec) =>
  wranglerRunner(local, exec, "show");

function parseOrExit(argv: string[]): PlanCommand {
  try {
    return parsePlanCommand(argv);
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
    const { code, out } = await runPlanCommand(
      command,
      new Date(),
      planRunner(command.local),
      terminalConfirm,
    );
    (code === 0 ? console.log : console.error)(out);
    process.exit(code);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
