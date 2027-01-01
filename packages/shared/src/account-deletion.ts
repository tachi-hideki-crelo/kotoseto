import type { AccountDeletionPlan, accountDeletionInput } from "./index";
import type { BillingStore } from "./plans";

// A rejected request means the server answered (an ORPCError carries a numeric
// status and a code). Anything else (no response, a gateway error, or a 401
// after the session may have been removed) leaves it unknown whether the
// account was deleted.
export function deletionOutcomeUnknown(error: unknown) {
  if (typeof error !== "object" || error === null) return true;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return (
    typeof status !== "number" ||
    typeof code !== "string" ||
    status >= 500 ||
    code === "UNAUTHORIZED"
  );
}

// Refused for want of a session: an earlier attempt whose reply was lost may
// have deleted the account (and every session), or the session just ended.
// Either way the device is signed out, so the client leaves like a deletion.
export function deletionSignedOut(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 401 || code === "UNAUTHORIZED";
}

export const ACCOUNT_DELETION_CONFIRMATION = "退会する";

export type AccountDeletionChoice =
  | { action: "transfer"; userId: string }
  | { action: "delete" };
export type AccountDeletionChoices = Record<
  string,
  AccountDeletionChoice | undefined
>;

function valid(
  project: AccountDeletionPlan["shared"][number],
  choice: AccountDeletionChoice | undefined,
) {
  if (!choice) return false;
  if (choice.action === "delete") return true;
  return project.members.some((m) => m.id === choice.userId);
}

// Step 1 is done once every shared project has a delete choice or a
// transfer target who is still a member of that project.
export function canContinue(
  plan: AccountDeletionPlan,
  choices: AccountDeletionChoices,
) {
  return plan.shared.every((project) =>
    valid(project, choices[project.projectId]),
  );
}

export function confirmationMatches(text: string) {
  return text.trim() === ACCOUNT_DELETION_CONFIRMATION;
}

// The `decisions` field of the delete request, in plan order. Projects
// without a valid choice are left out (the server then rejects the request).
export function decisionsFrom(
  plan: AccountDeletionPlan,
  choices: AccountDeletionChoices,
): ReturnType<typeof accountDeletionInput.parse>["decisions"] {
  return plan.shared.flatMap((project) => {
    const choice = choices[project.projectId];
    if (!choice || !valid(project, choice)) return [];
    return [
      choice.action === "delete"
        ? {
            projectId: project.projectId,
            action: "delete" as const,
            memberIds: project.members.map((m) => m.id),
          }
        : { projectId: project.projectId, ...choice },
    ];
  });
}

// Screen text shared by the web dialog and info page and the app (spec ch.4).
export const ACCOUNT_DELETION_ERASED = [
  "名前",
  "メールアドレス",
  "アイコン",
  "プロフィール",
  "個人メモ",
  "表示設定",
  "ウィジェットの設定",
  "通知",
  "ともだちリスト",
  "端末の登録",
  "購入の状態",
  "Googleカレンダー連携",
  "自分だけのプロジェクト",
  "削除を選んだプロジェクト",
] as const;
export const ACCOUNT_DELETION_KEPT =
  "ほかの人のプロジェクトでの投稿・作ったタスク・添付（「退会したユーザー」と表示されます）。運営者への通報の記録は、対応のために残り、閉じてから1年で消します。";
export const ACCOUNT_DELETION_GOOGLE_NOTE =
  "コトセトが作った専用カレンダーは、Google カレンダーに残ります。不要な場合は、Google カレンダー側で削除してください。";
export const ACCOUNT_DELETION_BACKUP_NOTE =
  "消したデータは、最長で約35日後にバックアップからも消えます。";
const BILLING_NOTES: Record<BillingStore, string> = {
  web: "退会と同時に解約します。残りの期間は使えなくなり、返金はありません。",
  app_store:
    "App Store で購入したプラスは、退会しても解約されません。先に、iPhone の「設定」→ 自分の名前 →「サブスクリプション」から解約してください。",
  play_store:
    "Google Play で購入したプラスは、退会しても解約されません。先に、Google Play の「定期購入」から解約してください。",
};
export function accountDeletionBillingNote(store: BillingStore): string {
  return BILLING_NOTES[store];
}
export const ACCOUNT_DELETION_NETWORK_ERROR =
  "通信を確認して、もう一度お試しください。ログイン画面に戻った場合は、退会は完了しています";
export const ACCOUNT_DELETION_SIGNED_OUT =
  "ログインの状態が切れたため、ログイン画面に戻りました。退会が完了していない場合は、ログインし直して、もう一度お試しください";
export const ACCOUNT_DELETION_CONFLICT =
  "プロジェクトのメンバーが変わりました。退会の画面を開き直してください";
export const ACCOUNT_DELETION_OWNER_BLOCKED =
  "このアカウントはサービスの管理者のため、退会できません";
