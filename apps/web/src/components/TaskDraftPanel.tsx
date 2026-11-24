import {
  isNotFoundError,
  type Project,
  type TaskDraft,
  taskDraftLabel,
  taskDraftVersionKey,
} from "@taskroom/shared";
import { FileClock, LoaderCircle, Trash2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Button } from "./common";

// The person's saved task drafts, shown inside the new-task dialog. Picking
// one continues it; a form with unsaved input asks before it is replaced.

export function TaskDraftPanel({
  projects,
  disabled,
  uploading,
  saving,
  unsaved,
  currentDraftId,
  onOpen,
  onSaveCurrent,
}: {
  projects: Pick<Project, "id" | "name">[];
  disabled: boolean;
  // A file still uploading would land in the form after the draft replaced
  // it, so no draft opens until it finishes.
  uploading: boolean;
  // The dialog is saving: opening a draft now would replace the form under
  // that save.
  saving: boolean;
  unsaved: boolean;
  currentDraftId?: string;
  onOpen: (draft: TaskDraft) => void;
  // Keeps what the form holds as a draft first; false when it could not.
  onSaveCurrent: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<TaskDraft[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<TaskDraft | null>(null);
  // A deletion cannot be undone, so it is confirmed first.
  const [removing, setRemoving] = useState<TaskDraft | null>(null);
  // Each draft's deletion keeps its operation until it succeeds, so a retry
  // replays it even after other drafts were deleted meanwhile.
  const deletions = useRef(new Map<string, string>());
  // Only the latest request's answer is shown: an earlier one that arrives
  // late never puts an old list back.
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    const request = ++latestLoad.current;
    setError("");
    try {
      const { drafts: listed } = await api.drafts.list();
      if (request !== latestLoad.current) return null;
      setDrafts(listed);
      // An open question follows the draft as now listed (or closes when the
      // draft is gone), so it never acts on an old version.
      const latest = (draft: TaskDraft | null) =>
        draft ? (listed.find((item) => item.id === draft.id) ?? null) : null;
      setPending(latest);
      setRemoving(latest);
      // A deletion is kept for retry only while its version is still listed.
      const current = new Set(listed.map(taskDraftVersionKey));
      for (const key of deletions.current.keys())
        if (!current.has(key)) deletions.current.delete(key);
      return listed;
    } catch (cause) {
      if (request === latestLoad.current) setError(errorMessage(cause));
      return null;
    }
  }, []);
  // Opens the draft as it is now: another device may have changed or deleted
  // it since the list was read.
  async function openLatest(draft: TaskDraft) {
    setBusy(true);
    setError("");
    try {
      const latest = await api.drafts.get({ id: draft.id });
      setPending(null);
      onOpen(latest);
    } catch (cause) {
      await load();
      setError(
        isNotFoundError(cause)
          ? "この下書きはほかの端末で削除されました。"
          : errorMessage(cause),
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove(draft: TaskDraft) {
    setBusy(true);
    setError("");
    const key = taskDraftVersionKey(draft);
    const operationId = deletions.current.get(key) ?? crypto.randomUUID();
    deletions.current.set(key, operationId);
    try {
      await api.drafts.delete({
        id: draft.id,
        version: draft.version,
        operationId,
      });
      deletions.current.delete(key);
      setRemoving(null);
      await load();
    } catch (cause) {
      // Reload first: loading clears the message. The question stays open
      // while the draft is still there, so deleting again is one press away.
      // Reloading also points the question at the version now listed.
      await load();
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  const shown = drafts?.filter((draft) => draft.id !== currentDraftId) ?? [];
  return (
    <div className="task-drafts">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-expanded={open}
        onClick={() => {
          // Reload on opening: another device may have changed the drafts,
          // so the old list is not shown meanwhile.
          if (!open) {
            setDrafts(null);
            void load();
          }
          setOpen(!open);
        }}
      >
        <FileClock size={14} />
        {/* Every saved draft counts, the one open here included. */}
        下書き{drafts ? `（${drafts.length}件）` : ""}
      </Button>
      {open && (
        <section className="task-drafts-list" aria-label="下書き">
          <p className="form-hint">
            下書きはアカウントに保存され、ほかの端末でも続きを書けます。添付ファイルは保存されません。
          </p>
          {drafts === null && !error && (
            <LoaderCircle size={15} className="spin" />
          )}
          {drafts !== null && !shown.length && (
            <p className="form-hint">
              {drafts.length
                ? "ほかの下書きはありません（いま開いている下書きは一覧に出しません）。"
                : "下書きはありません。"}
            </p>
          )}
          {shown.map((draft) => {
            const project = projects.find(
              (item) => item.id === draft.projectId,
            );
            return (
              <div key={draft.id} className="task-draft-row">
                <button
                  type="button"
                  className="task-draft-open"
                  disabled={disabled || busy || uploading || saving}
                  onClick={() => {
                    setRemoving(null);
                    if (unsaved) setPending(draft);
                    else void openLatest(draft);
                  }}
                >
                  <strong>{taskDraftLabel(draft.fields)}</strong>
                  <span>
                    {project ? `${project.name} · ` : ""}
                    {new Date(draft.updatedAt).toLocaleString("ja-JP", {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    に保存
                  </span>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`下書き「${taskDraftLabel(draft.fields)}」を削除`}
                  disabled={disabled || busy || uploading || saving}
                  onClick={() => {
                    setPending(null);
                    setRemoving(draft);
                  }}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            );
          })}
          {removing && (
            <div className="task-draft-confirm" role="alertdialog">
              <p>
                下書き「{taskDraftLabel(removing.fields)}
                」を削除しますか？元に戻せません。
              </p>
              <div className="form-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRemoving(null)}
                >
                  やめる
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={disabled || busy || uploading || saving}
                  onClick={() => void remove(removing)}
                >
                  削除する
                </Button>
              </div>
            </div>
          )}
          {pending && (
            <div className="task-draft-confirm" role="alertdialog">
              <p>
                入力中の内容があります。下書き「
                {taskDraftLabel(pending.fields)}
                」を開く前に、いまの入力を下書きに保存しますか？
              </p>
              <div className="form-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPending(null)}
                >
                  やめる
                </Button>
                {/* Keep what was typed as a draft, then open this one. */}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || busy || uploading || saving}
                  onClick={() =>
                    void onSaveCurrent().then((saved) => {
                      if (saved) void openLatest(pending);
                    })
                  }
                >
                  下書きに保存して開く
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || busy || uploading || saving}
                  onClick={() => void openLatest(pending)}
                >
                  保存せずに開く
                </Button>
              </div>
            </div>
          )}
          {error && (
            <div className="form-error" role="alert">
              <p>{error}</p>
              {/* The list may be out of date after a failure: read it again
                  so the next try uses each draft's current version. */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void load().then((listed) => {
                    if (!listed) return;
                    setRemoving((current) =>
                      current
                        ? (listed.find((item) => item.id === current.id) ??
                          null)
                        : null,
                    );
                  })
                }
              >
                一覧を読み直す
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
