import {
  categoriesInProject,
  MAX_PROJECT_CATEGORIES,
  MAX_TASK_CATEGORIES,
  type Snapshot,
  type TaskCategory,
  togglePickedCategory,
} from "@taskroom/shared";
import { Plus } from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";
import { useFocusAfter } from "../lib/use-focus-after";
import CategoryForm, { type CategoryFormState } from "./CategoryForm";

/** The categories of one project to choose up to three from, and to add to. */
export default function TaskCategoryField({
  snapshot,
  projectId,
  picked,
  onPick,
  disabled,
  onRefresh,
  onFormState,
}: {
  snapshot: Snapshot;
  projectId: string;
  // As chosen, also of a project chosen before; see categoriesInProject.
  picked: string[];
  onPick: (picked: string[]) => void;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  onFormState: (state: CategoryFormState) => void;
}) {
  const [adding, setAdding] = useState(false);
  // Made here and not in the snapshot yet.
  const [added, setAdded] = useState<TaskCategory[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfter();
  const known = snapshot.categories ?? [];
  const categories = [
    ...known,
    ...added.filter(({ id }) => !known.some((category) => category.id === id)),
  ];
  const own = categories.filter((category) => category.projectId === projectId);
  const { ids, missing } = categoriesInProject(picked, categories, projectId);
  const full =
    own.filter(({ id }) => ids.includes(id)).length >= MAX_TASK_CATEGORIES;
  // A failed refresh shows on the page; what was chosen here stays.
  const refresh = () => void onRefresh().catch(() => undefined);
  function close() {
    setAdding(false);
    onFormState("empty");
    focusAfter(() => addButton.current);
  }
  return (
    <div className="category-field">
      <fieldset disabled={disabled}>
        <legend>カテゴリ（{MAX_TASK_CATEGORIES}つまで）</legend>
        <div className="category-options">
          {own.map((category) => {
            const chosen = ids.includes(category.id);
            return (
              <button
                type="button"
                key={category.id}
                aria-pressed={chosen}
                disabled={full && !chosen}
                style={{ "--category-color": category.color } as CSSProperties}
                onClick={() =>
                  onPick(
                    togglePickedCategory(
                      picked,
                      category.id,
                      categories,
                      projectId,
                    ),
                  )
                }
              >
                <span aria-hidden="true">{category.emoji}</span>
                <span className="category-name">{category.name}</span>
              </button>
            );
          })}
          {!adding && own.length < MAX_PROJECT_CATEGORIES && (
            <button
              ref={addButton}
              type="button"
              className="category-add"
              onClick={() => setAdding(true)}
            >
              <Plus size={14} aria-hidden="true" />
              新しく作る
            </button>
          )}
        </div>
      </fieldset>
      {full && (
        <p className="form-hint" role="status">
          カテゴリは{MAX_TASK_CATEGORIES}
          つまで付けられます。ほかのものを付けるには、どれかを外してください。
        </p>
      )}
      {missing.length > 0 && (
        <p className="note-sharing-hint category-missing" role="status">
          {missing.map(({ name }) => `「${name}」`).join("")}
          は、選んだプロジェクトに無いため外れます。
        </p>
      )}
      {adding && (
        <CategoryForm
          projectId={projectId}
          userId={snapshot.user.id}
          siblings={own}
          submitLabel={full ? "作る" : "作って付ける"}
          disabled={disabled}
          onState={onFormState}
          onSaved={(category) => {
            setAdded((list) => [...list, category]);
            if (!full)
              onPick(
                togglePickedCategory(
                  picked,
                  category.id,
                  [...categories, category],
                  projectId,
                ),
              );
            close();
            refresh();
          }}
          onFailed={refresh}
          onCancel={close}
        />
      )}
    </div>
  );
}
