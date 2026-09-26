import {
  PRIORITY_LABELS,
  type Project,
  STATUS_LABELS,
  type ViewConfig,
} from "@taskroom/shared";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Field, Modal } from "./common";
import { VIEW_ICONS, VIEW_LABELS } from "./Views";
export default function ViewDialog({
  view,
  projects,
  onClose,
  onSave,
  onDelete,
  canDelete,
}: {
  view: ViewConfig;
  projects: Project[];
  onClose: () => void;
  onSave: (view: ViewConfig) => Promise<void>;
  onDelete: () => Promise<void>;
  canDelete: boolean;
}) {
  const [value, setValue] = useState(view),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const change = <K extends keyof ViewConfig>(key: K, v: ViewConfig[K]) =>
    setValue({ ...value, [key]: v });
  return (
    <Modal title="ビューの設定" onClose={onClose}>
      <form
        className="modal-body stack-form"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void onSave(value)
            .then(onClose)
            .catch(() =>
              setError(
                "保存できませんでした。入力は保持されています。接続と最新の設定を確認してください。",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <Field label="ビューの名前">
          <input
            value={value.title}
            required
            maxLength={80}
            onChange={(e) => change("title", e.target.value)}
          />
        </Field>
        <div className="view-types">
          {(Object.keys(VIEW_LABELS) as ViewConfig["type"][]).map((type) => {
            const Icon = VIEW_ICONS[type];
            return (
              <button
                type="button"
                key={type}
                className={value.type === type ? "selected" : ""}
                onClick={() => change("type", type)}
              >
                <Icon size={21} />
                {VIEW_LABELS[type]}
              </button>
            );
          })}
        </div>
        <div className="form-grid">
          <Field label="横幅（PC）">
            <select
              value={value.width}
              onChange={(e) =>
                change("width", Number(e.target.value) as 1 | 2 | 3)
              }
            >
              <option value="1">1列分</option>
              <option value="2">2列分</option>
              <option value="3">全幅</option>
            </select>
          </Field>
          <Field label="プロジェクト">
            <select
              value={value.projectId ?? ""}
              onChange={(e) => change("projectId", e.target.value || null)}
            >
              <option value="">すべて</option>
              {projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="ステータス">
            <select
              value={value.status}
              onChange={(e) =>
                change("status", e.target.value as ViewConfig["status"])
              }
            >
              <option value="all">すべて</option>
              {Object.entries(STATUS_LABELS).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="担当者">
            <select
              value={value.assignee}
              onChange={(e) =>
                change("assignee", e.target.value as ViewConfig["assignee"])
              }
            >
              <option value="all">全員</option>
              <option value="me">自分</option>
              <option value="unassigned">未割り当て</option>
            </select>
          </Field>
          <Field label="優先度">
            <select
              value={value.priority}
              onChange={(e) =>
                change("priority", e.target.value as ViewConfig["priority"])
              }
            >
              <option value="all">すべて</option>
              {Object.entries(PRIORITY_LABELS).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="期限の範囲">
            <select
              value={value.period}
              onChange={(e) =>
                change("period", e.target.value as ViewConfig["period"])
              }
            >
              <option value="all">すべて</option>
              <option value="today">今日</option>
              <option value="week">今日から7日間</option>
              <option value="overdue">期限超過</option>
            </select>
          </Field>
          <Field label="並び順">
            <select
              value={value.sort}
              onChange={(e) =>
                change("sort", e.target.value as ViewConfig["sort"])
              }
            >
              <option value="due">期限が近い順</option>
              <option value="priority">優先度が高い順</option>
              <option value="updated">更新が新しい順</option>
            </select>
          </Field>
        </div>
        <p className="form-hint">
          この設定はあなたのページに保存され、ほかの端末にも同期されます。
        </p>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {canDelete && (
            <Button
              type="button"
              variant="ghost"
              className="delete-button"
              onClick={() => {
                setBusy(true);
                void onDelete()
                  .then(onClose)
                  .catch(() =>
                    setError(
                      "保存できませんでした。入力は保持されています。接続と最新の設定を確認してください。",
                    ),
                  )
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
            >
              <Trash2 size={14} />
              ビューを削除
            </Button>
          )}
          <Button type="submit" className="primary-button" disabled={busy}>
            設定を保存
          </Button>
        </div>
      </form>
    </Modal>
  );
}
