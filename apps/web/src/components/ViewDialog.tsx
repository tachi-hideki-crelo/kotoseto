import {
  categoryChoices,
  chosenCategoryIds,
  MAX_FILTER_CATEGORIES,
  NO_CATEGORY,
  NO_CATEGORY_LABEL,
  type Person,
  PRIORITY_LABELS,
  type Project,
  planLimitErrorData,
  STATUS_LABELS,
  type TaskCategory,
  type ViewConfig,
  viewForScope,
  viewSelections,
} from "@taskroom/shared";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { Button, Field, Modal } from "./common";
import MultiSelect from "./MultiSelect";
import { VIEW_ICONS, VIEW_LABELS } from "./Views";
export default function ViewDialog({
  view,
  projects,
  categories,
  people,
  projectId,
  mine,
  onClose,
  onSave,
  onDelete,
  canDelete,
}: {
  view: ViewConfig;
  projects: Project[];
  categories: TaskCategory[];
  people: Person[];
  projectId: string | null;
  mine: boolean;
  onClose: () => void;
  onSave: (view: ViewConfig) => Promise<void>;
  onDelete: () => Promise<void>;
  canDelete: boolean;
}) {
  const [value, setValue] = useState(view),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [refusal, setRefusal] = useState("");
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  function failed(cause: unknown) {
    if (planLimitErrorData(cause)) {
      setError("");
      setRefusal(errorMessage(cause));
      reveal(cause);
    } else
      setError(
        "保存できませんでした。入力は保持されています。接続と最新の設定を確認してください。",
      );
  }
  const change = <K extends keyof ViewConfig>(key: K, v: ViewConfig[K]) =>
    setValue({ ...value, [key]: v });
  const selected = viewSelections(viewForScope(value, { projectId, mine }));
  const choices = categoryChoices(
    // Also the ones it opened with, so that taking one out can be undone.
    [...viewSelections(view).categoryIds, ...selected.categoryIds],
    selected.projectIds,
    projects,
    categories,
  );
  const disabled = busy;
  return (
    <Modal title="ビューの設定" onClose={onClose}>
      <form
        className="modal-body stack-form"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setRefusal("");
          void onSave(value)
            .then(onClose)
            .catch(failed)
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
          <MultiSelect
            label="プロジェクト"
            values={selected.projectIds}
            options={projects.map((project) => ({
              value: project.id,
              label: `${project.emoji ? `${project.emoji} ` : ""}${project.name}`,
            }))}
            disabled={disabled || Boolean(projectId)}
            onChange={(projectIds) =>
              setValue({ ...value, projectId: null, projectIds })
            }
          />
          {(choices.length > 0 ||
            selected.categoryIds.includes(NO_CATEGORY)) && (
            <MultiSelect
              label="カテゴリ"
              values={[
                ...choices
                  .filter(({ ids }) =>
                    ids.some((id) => selected.categoryIds.includes(id)),
                  )
                  .map((choice) => choice.value),
                ...(selected.categoryIds.includes(NO_CATEGORY)
                  ? [NO_CATEGORY]
                  : []),
              ]}
              options={[
                ...choices.map(({ value, emoji, name, here }) => ({
                  value,
                  label: `${emoji} ${name}${here ? "" : "（選んだプロジェクトに無し）"}`,
                })),
                { value: NO_CATEGORY, label: NO_CATEGORY_LABEL },
              ]}
              disabled={disabled}
              // [] rather than nothing, which would keep the saved ones.
              onChange={(values) => {
                // More would be cut when saving; say so and keep the choice.
                setError(
                  values.length > MAX_FILTER_CATEGORIES
                    ? `カテゴリは${MAX_FILTER_CATEGORIES}種類まで選べます。ほかのものを選ぶには、どれかを外してください。`
                    : "",
                );
                if (values.length > MAX_FILTER_CATEGORIES) return;
                change(
                  "categoryIds",
                  chosenCategoryIds(
                    values,
                    choices,
                    selected.categoryIds,
                    categories,
                  ),
                );
              }}
            />
          )}
          <MultiSelect
            label="ステータス"
            values={selected.statuses}
            options={Object.entries(STATUS_LABELS).map(([value, label]) => ({
              value: value as Exclude<ViewConfig["status"], "all">,
              label,
            }))}
            disabled={disabled}
            onChange={(statuses) =>
              setValue({ ...value, status: "all", statuses })
            }
          />
          <MultiSelect
            label="担当者"
            values={selected.assignees}
            options={[
              { value: "me", label: "自分" },
              { value: "unassigned", label: "未割り当て" },
              ...[
                ...new Map(
                  people.map((person) => [person.id, person]),
                ).values(),
              ].map((person) => ({
                value: `user:${person.id}`,
                label: person.name,
              })),
            ]}
            disabled={disabled || mine}
            onChange={(assignees) =>
              setValue({ ...value, assignee: "all", assignees })
            }
          />
          <MultiSelect
            label="優先度"
            values={selected.priorities}
            options={Object.entries(PRIORITY_LABELS).map(([value, label]) => ({
              value: value as Exclude<ViewConfig["priority"], "all">,
              label,
            }))}
            disabled={disabled}
            onChange={(priorities) =>
              setValue({ ...value, priority: "all", priorities })
            }
          />
          <MultiSelect
            label="期限の範囲"
            values={selected.periods}
            options={[
              { value: "today", label: "今日" },
              { value: "week", label: "今日から7日間" },
              { value: "overdue", label: "期限超過" },
              { value: "none", label: "未設定" },
            ]}
            disabled={disabled}
            onChange={(periods) =>
              setValue({ ...value, period: "all", periods })
            }
          />
          <Field label="並び順">
            <select
              value={value.sort}
              onChange={(e) =>
                setValue({
                  ...value,
                  sort: e.target.value as ViewConfig["sort"],
                })
              }
            >
              <option value="due">期限が近い順</option>
              <option value="priority">優先度が高い順</option>
              <option value="updated">更新が新しい順</option>
            </select>
          </Field>
        </div>
        <p className="form-hint">
          同じ項目では選んだいずれかに一致するタスクを表示します。
          この設定はあなたのページに保存され、ほかの端末にも同期されます。
        </p>
        {(refusal || error) && (
          <p ref={errorRef} role="alert" className="form-error">
            {refusal || error}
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
                setRefusal("");
                void onDelete()
                  .then(onClose)
                  .catch(failed)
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
