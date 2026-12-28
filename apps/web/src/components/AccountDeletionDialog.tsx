import { ORPCError } from "@orpc/client";
import {
  ACCOUNT_DELETION_BACKUP_NOTE,
  ACCOUNT_DELETION_CONFLICT,
  ACCOUNT_DELETION_ERASED,
  ACCOUNT_DELETION_GOOGLE_NOTE,
  ACCOUNT_DELETION_KEPT,
  ACCOUNT_DELETION_NETWORK_ERROR,
  ACCOUNT_DELETION_OWNER_BLOCKED,
  type AccountDeletionChoices,
  type AccountDeletionPlan,
  accountDeletionBillingNote,
  canContinue,
  confirmationMatches,
  decisionsFrom,
  deletionOutcomeUnknown,
  deletionSignedOut,
} from "@taskroom/shared";
import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { Button, Field, Modal } from "./common";

type Step = 1 | 2 | 3;
export default function AccountDeletionDialog({
  disabled,
  onClose,
  onDeleted,
}: {
  disabled: boolean;
  onClose: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [plan, setPlan] = useState<AccountDeletionPlan | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [choices, setChoices] = useState<AccountDeletionChoices>({});
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useOperation();
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await api.account.prepareDeletion();
      if (!mounted.current) return false;
      setPlan(next);
      return true;
    } catch (cause) {
      if (mounted.current) setLoadError(errorMessage(cause));
      return false;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function submit() {
    if (!plan || disabled || lock.current || !confirmationMatches(text)) return;
    if (!canContinue(plan, choices)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const decisions = decisionsFrom(plan, choices);
      const confirmation = text.trim();
      await api.account.delete({
        decisions,
        confirmation,
        operationId: operation({ decisions, confirmation }),
      });
      // The server has removed every session; leave without touching the UI.
      await onDeleted();
    } catch (cause) {
      if (!mounted.current) return;
      // Signed out (see deletionSignedOut): the login screen comes next.
      if (deletionSignedOut(cause)) await onDeleted();
      else if (cause instanceof ORPCError && cause.code === "CONFLICT") {
        // Membership changed after the plan was prepared: nothing was deleted.
        operation.reset();
        setChoices({});
        setText("");
        setStep(1);
        setPlan(null);
        const reloaded = await load();
        if (mounted.current && reloaded) setError(ACCOUNT_DELETION_CONFLICT);
      } else
        setError(
          deletionOutcomeUnknown(cause)
            ? ACCOUNT_DELETION_NETWORK_ERROR
            : errorMessage(cause),
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const close = () => {
    if (!busy) onClose();
  };
  const memberName = (projectId: string, userId: string) =>
    plan?.shared
      .find((p) => p.projectId === projectId)
      ?.members.find((m) => m.id === userId)?.name;
  return (
    <Modal title="退会" onClose={close} closeOnBackdrop={false}>
      <div className="modal-body stack-form account-deletion">
        {!plan ? (
          loadError ? (
            <>
              <p className="form-error" role="alert">
                {loadError}
              </p>
              <div className="task-delete-actions">
                <Button variant="outline" onClick={onClose}>
                  閉じる
                </Button>
                <Button onClick={() => void load()}>再試行</Button>
              </div>
            </>
          ) : (
            <p className="form-hint" role="status">
              <LoaderCircle size={14} className="spin" /> 読み込んでいます…
            </p>
          )
        ) : plan.blocked ? (
          <>
            <p>{ACCOUNT_DELETION_OWNER_BLOCKED}</p>
            <div className="task-delete-actions">
              <Button variant="outline" onClick={onClose}>
                閉じる
              </Button>
            </div>
          </>
        ) : (
          <>
            {step === 1 && (
              <>
                <h3>ホストのプロジェクト</h3>
                {plan.shared.length > 0 && (
                  <p className="form-hint">
                    ほかのメンバーもいるプロジェクトは、ホストを譲るか、削除するかを選んでください。すべて選ぶと次へ進めます。
                  </p>
                )}
                {plan.shared.map((project) => {
                  const choice = choices[project.projectId];
                  return (
                    <Field
                      key={project.projectId}
                      label={`${project.name}の扱い`}
                    >
                      <select
                        value={
                          choice?.action === "transfer"
                            ? `transfer:${choice.userId}`
                            : (choice?.action ?? "")
                        }
                        disabled={busy}
                        onChange={(e) => {
                          const value = e.target.value;
                          setError(null);
                          setChoices((current) => ({
                            ...current,
                            [project.projectId]: value.startsWith("transfer:")
                              ? {
                                  action: "transfer",
                                  userId: value.slice("transfer:".length),
                                }
                              : value === "delete"
                                ? { action: "delete" }
                                : undefined,
                          }));
                        }}
                      >
                        <option value="">選んでください</option>
                        {project.members.map((m) => (
                          <option key={m.id} value={`transfer:${m.id}`}>
                            {m.name}に譲る
                          </option>
                        ))}
                        <option value="delete">削除する</option>
                      </select>
                    </Field>
                  );
                })}
                {plan.solo.length > 0 && (
                  <div>
                    <p className="form-hint">
                      ほかのメンバーがいないプロジェクトは、退会と同時に削除されます。
                    </p>
                    <ul>
                      {plan.solo.map((project) => (
                        <li key={project.projectId}>
                          {project.name}（削除されます）
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {plan.shared.length === 0 && plan.solo.length === 0 && (
                  <p className="form-hint">
                    ホストを務めているプロジェクトはありません。
                  </p>
                )}
                {error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="task-delete-actions">
                  <Button variant="outline" onClick={close}>
                    キャンセル
                  </Button>
                  <Button
                    className="primary-button"
                    disabled={disabled || !canContinue(plan, choices)}
                    onClick={() => {
                      setError(null);
                      setStep(2);
                    }}
                  >
                    次へ
                  </Button>
                </div>
              </>
            )}
            {step === 2 && (
              <>
                <h3>確認</h3>
                <section>
                  <h4>消えるもの</h4>
                  <ul>
                    {ACCOUNT_DELETION_ERASED.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>
                <section>
                  <h4>残るもの</h4>
                  <p>{ACCOUNT_DELETION_KEPT}</p>
                </section>
                {(plan.shared.length > 0 || plan.solo.length > 0) && (
                  <section>
                    <h4>プロジェクトの扱い</h4>
                    <ul>
                      {plan.solo.map((project) => (
                        <li key={project.projectId}>
                          {project.name}：削除されます
                        </li>
                      ))}
                      {plan.shared.map((project) => {
                        const choice = choices[project.projectId];
                        return (
                          <li key={project.projectId}>
                            {project.name}：
                            {choice?.action === "transfer"
                              ? `${memberName(project.projectId, choice.userId)}に譲る`
                              : "削除する"}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                {plan.billing && (
                  <section>
                    <h4>プラスの契約</h4>
                    <p>{accountDeletionBillingNote(plan.billing)}</p>
                  </section>
                )}
                <section>
                  <h4>Google カレンダー</h4>
                  <p>{ACCOUNT_DELETION_GOOGLE_NOTE}</p>
                </section>
                <section>
                  <h4>バックアップ</h4>
                  <p>{ACCOUNT_DELETION_BACKUP_NOTE}</p>
                </section>
                <div className="task-delete-actions">
                  <Button variant="outline" onClick={() => setStep(1)}>
                    戻る
                  </Button>
                  <Button
                    className="primary-button"
                    disabled={disabled}
                    onClick={() => setStep(3)}
                  >
                    次へ
                  </Button>
                </div>
              </>
            )}
            {step === 3 && (
              <>
                <h3>退会の確定</h3>
                <p className="form-hint">
                  この操作は取り消せません。確定するには、下の欄に「退会する」と入力してください。
                </p>
                <Field label="確認のため「退会する」と入力してください">
                  <input
                    value={text}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(e) => {
                      setText(e.target.value);
                      setError(null);
                    }}
                  />
                </Field>
                {error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="task-delete-actions">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setStep(2);
                    }}
                  >
                    戻る
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={disabled || busy || !confirmationMatches(text)}
                    onClick={() => void submit()}
                  >
                    {busy ? "処理中…" : "退会する"}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
