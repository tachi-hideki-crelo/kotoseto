import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  REPORT_REASON_LABELS,
  REPORT_REASONS,
  type ReportReason,
  type Snapshot,
} from "@taskroom/shared";
import { ChevronLeft, MoreHorizontal } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { refreshWorkspaceSnapshot } from "../lib/refresh-workspace";
import { rememberReportedMessage } from "../lib/reported-messages";
import { useOperation } from "../lib/workspace";
import { Button, Field, Modal } from "./common";

// 通報やブロックのあとに、畳み表示とともだち・招待・ブロック一覧を最新にする。失敗しても投げない。
export async function refreshAfterSafetyChange(
  queryClient: QueryClient,
  userId: string,
) {
  try {
    await refreshWorkspaceSnapshot(queryClient, userId);
  } catch {
    // The report or block already succeeded; the next sync catches up.
  }
  await Promise.all(
    ["friends", "friend-candidates", "received-invitations", "blocks"].map(
      (key) =>
        queryClient
          .invalidateQueries({ queryKey: [key, userId] })
          .catch(() => undefined),
    ),
  );
}

type View = "closed" | "menu" | "report" | "block";

export function SafetyMenu({
  snapshot,
  targetUserId,
  targetName,
  messageId,
  disabled,
  triggerLabel,
  onNotice,
}: {
  snapshot: Snapshot;
  targetUserId: string;
  targetName: string;
  messageId?: string;
  disabled: boolean;
  triggerLabel: string;
  // 行が消える画面では、呼び出し側が結果の文を持つ。
  onNotice?: (text: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const userId = snapshot.user.id;
  const blocked = !!snapshot.blockedUserIds?.includes(targetUserId);
  const [view, setView] = useState<View>("closed");
  const [reason, setReason] = useState<ReportReason | "">("");
  const [note, setNote] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const operation = useOperation();
  const reasonName = useId();
  const sendBlock = !blocked && alsoBlock;
  function show(next: View) {
    setError(null);
    setNotice(null);
    setView(next);
  }
  // A closed dialog keeps its draft; only a sent report clears it.
  function clearDraft() {
    setReason("");
    setNote("");
    setAlsoBlock(true);
  }
  // A toast sits under the backdrop of a dialog this menu is opened from, so
  // inside a dialog the outcome is shown next to the trigger instead.
  function announce(text: string) {
    // The caller's callback also works after this row has unmounted.
    if (onNotice) onNotice(text);
    else if (trigger.current?.closest("dialog")) setNotice(text);
    else toast.success(text);
  }
  async function run(send: () => Promise<string>) {
    if (disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    onNotice?.(null);
    let sent = false;
    try {
      announce(await send());
      sent = true;
      operation.reset();
      setView("closed");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
    // The refresh may be slow; the dialog must not stay locked meanwhile.
    if (sent) void refreshAfterSafetyChange(queryClient, userId);
  }
  function report(event: React.FormEvent) {
    event.preventDefault();
    if (!reason) return;
    void run(async () => {
      await api.reports.create({
        operationId: operation({
          report: targetUserId,
          messageId,
          reason,
          note,
          block: sendBlock,
        }),
        targetUserId,
        messageId,
        reason,
        note,
        block: sendBlock,
      });
      if (messageId) rememberReportedMessage(userId, messageId);
      clearDraft();
      return "通報を受け付けました。できるだけ早く確認します。";
    });
  }
  function blockPerson() {
    void run(async () => {
      await api.blocks.add({
        operationId: operation({ block: targetUserId }),
        userId: targetUserId,
      });
      return "ブロックしました";
    });
  }
  const close = () => {
    if (!busy) setView("closed");
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-button safety-trigger"
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => show("menu")}
      >
        <MoreHorizontal size={14} />
      </button>
      {notice && (
        <p className="safety-notice" role="status">
          {notice}
        </p>
      )}
      {view === "menu" && (
        <Modal title={`${targetName}について`} onClose={close}>
          <div className="modal-body safety-dialog">
            <Button variant="outline" onClick={() => show("report")}>
              通報する
            </Button>
            {!blocked && (
              <Button variant="destructive" onClick={() => show("block")}>
                ブロックする
              </Button>
            )}
          </div>
        </Modal>
      )}
      {view === "report" && (
        <Modal title="通報する" onClose={close}>
          <form className="modal-body stack-form" onSubmit={report}>
            <Button
              className="settings-back"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => show("menu")}
            >
              <ChevronLeft size={17} />
              戻る
            </Button>
            <p className="form-hint">
              {messageId
                ? `${targetName}さんのこの投稿を、運営に通報します。この端末では、通報した投稿を畳んで表示します。`
                : `${targetName}さんを運営に通報します。`}
            </p>
            <fieldset className="safety-reasons">
              <legend>通報の理由</legend>
              {REPORT_REASONS.map((value) => (
                <label className="safety-reason" key={value}>
                  <input
                    type="radio"
                    name={reasonName}
                    value={value}
                    checked={reason === value}
                    onChange={() => setReason(value)}
                  />
                  {REPORT_REASON_LABELS[value]}
                </label>
              ))}
            </fieldset>
            <Field label="詳しい内容（任意）">
              <textarea
                rows={4}
                maxLength={1000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            {!blocked && (
              <label className="safety-reason">
                <input
                  type="checkbox"
                  checked={alsoBlock}
                  onChange={(event) => setAlsoBlock(event.target.checked)}
                />
                この人もブロックする
              </label>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="task-delete-actions">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={close}
              >
                キャンセル
              </Button>
              <Button type="submit" disabled={busy || disabled || !reason}>
                {busy ? "送信中…" : "通報を送信"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {view === "block" && (
        <Modal title={`${targetName}をブロックしますか？`} onClose={close}>
          <div className="modal-body stack-form">
            <p className="form-hint">
              相手の投稿は畳んで表示され、相手からの通知と招待が届かなくなります。タスクやプロジェクトの共有はそのままです。相手には知らされません。解除は「設定」→「ブロック中のユーザー」からできます。
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="task-delete-actions">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={close}
              >
                キャンセル
              </Button>
              <Button
                variant="destructive"
                disabled={busy || disabled}
                onClick={blockPerson}
              >
                {busy ? "処理中…" : "ブロックする"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
