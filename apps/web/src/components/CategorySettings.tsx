import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  MAX_PROJECT_CATEGORIES,
  type Project,
  type Snapshot,
  type TaskCategory,
} from "@taskroom/shared";
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useFocusAfter } from "../lib/use-focus-after";
import { useOperation } from "../lib/workspace";
import CategoryForm from "./CategoryForm";
import { ConfirmAction } from "./ConfirmAction";
import { Button, Field } from "./common";

/** Where a project's members make, change and sort its categories. */
export default function CategorySettings({
  snapshot,
  project,
  canDelete,
  disabled,
  onRefresh,
}: {
  snapshot: Snapshot;
  project: Project;
  canDelete: boolean;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const categories = (snapshot.categories ?? []).filter(
    (category) => category.projectId === project.id,
  );
  // The new order until the snapshot has it.
  const [order, setOrder] = useState<string[] | null>(null);
  const wanted = useRef<{ ids: string[]; done: string } | null>(null);
  // One added elsewhere meanwhile comes last, as in the project.
  const rank = (id: string) => {
    const index = order?.indexOf(id) ?? -1;
    return index < 0 ? Number.POSITIVE_INFINITY : index;
  };
  const shown = order
    ? [...categories].sort((a, b) =>
        rank(a.id) === rank(b.id) ? 0 : rank(a.id) - rank(b.id),
      )
    : categories;
  const sources = snapshot.projects.filter(
    (other) =>
      other.id !== project.id &&
      snapshot.categories?.some((category) => category.projectId === other.id),
  );
  // "new", or the ID of the category being edited.
  const [editing, setEditing] = useState<string | null>(null);
  // One form at a time: opening another would drop what is typed in this one.
  const formOpen = editing !== null;
  const [copying, setCopying] = useState(false);
  const [source, setSource] = useState("");
  // None once the chosen one is gone: another is never taken in its place.
  const from = sources.find((other) => other.id === source);
  if (copying && !sources.length) setCopying(false);
  const [deleting, setDeleting] = useState<TaskCategory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  if (editing && editing !== "new" && !shown.some(({ id }) => id === editing)) {
    setEditing(null);
    setNotice("編集していたカテゴリは、ほかの参加者が削除しました");
  }
  const lock = useRef(false);
  const section = useRef<HTMLElement>(null);
  const operation = useOperation();
  const focusAfter = useFocusAfter();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const refresh = () => onRefresh().catch(() => undefined);
  function focus(selector: string) {
    focusAfter(() => section.current?.querySelector<HTMLElement>(selector));
  }
  function begin() {
    setError("");
    setNotice("");
  }
  async function run(
    work: () => Promise<string>,
    reload = refresh,
  ): Promise<boolean> {
    if (disabled || lock.current) return false;
    lock.current = true;
    setBusy(true);
    begin();
    try {
      const done = await work();
      operation.reset();
      await reload();
      setNotice(done);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      await refresh();
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // Pressing on while an order is being saved counts too: the last order is
  // saved after it.
  async function move(from: number, to: number) {
    if (disabled || to < 0 || to >= shown.length) return;
    if (lock.current && !wanted.current) return;
    const saving = Boolean(wanted.current);
    wanted.current = {
      ids: arrayMove(shown, from, to).map(({ id }) => id),
      done: `「${shown[from].name}」を${to + 1}番目に移動しました`,
    };
    setOrder(wanted.current.ids);
    if (saving) return;
    let next = wanted.current;
    await run(
      async () => {
        do {
          next = wanted.current ?? next;
          const input = { projectId: project.id, ids: next.ids };
          await api.categories.reorder({
            ...input,
            operationId: operation(input),
          });
          operation.reset();
          await refresh();
        } while (next !== wanted.current);
        return next.done;
      },
      // Already read again after the last order.
      async () => undefined,
    );
    wanted.current = null;
    setOrder(null);
  }
  async function copy() {
    if (!from) return;
    const done = await run(async () => {
      const input = { fromProjectId: from.id, projectId: project.id };
      const { copied } = await api.categories.copy({
        ...input,
        operationId: operation(input),
      });
      return copied
        ? `「${from.name}」から${copied}個のカテゴリをコピーしました`
        : `「${from.name}」のカテゴリは、すべて同じ名前のものがあります`;
    });
    if (done) setCopying(false);
  }
  async function remove(category: TaskCategory) {
    const done = await run(async () => {
      const input = { id: category.id };
      await api.categories.delete({ ...input, operationId: operation(input) });
      return `「${category.name}」を削除しました`;
    });
    if (done) setDeleting(null);
  }
  function closeForm(saved?: string) {
    const from = editing;
    setEditing(null);
    if (saved) {
      setNotice(saved);
      void refresh();
    }
    focus(
      from === "new" ? "[data-category-add]" : `[data-category-edit="${from}"]`,
    );
  }
  return (
    <section ref={section} className="member-settings category-settings">
      <h3>カテゴリ</h3>
      <p className="muted small">
        {shown.length
          ? "このプロジェクトのタスクに付けられます。参加者全員で共有します。"
          : "カテゴリを作ると、タスクを種類ごとに見分けられます。参加者全員で共有します。"}
      </p>
      {shown.length > 0 && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          accessibility={{
            screenReaderInstructions: {
              draggable:
                "スペースキーで持ち上げ、上下の矢印キーで移動し、スペースキーで確定します。Escapeキーで取り消します。",
            },
            announcements: {
              onDragStart: () => "並び替えを開始しました。",
              onDragOver: ({ over }) =>
                over
                  ? `${shown.findIndex(({ id }) => id === over.id) + 1}番目に移動します。`
                  : undefined,
              onDragEnd: () => "並び替えを確定しました。",
              onDragCancel: () => "並び替えを取り消しました。",
            },
          }}
          onDragEnd={({ active, over }) => {
            const from = shown.findIndex(({ id }) => id === active.id);
            const to = shown.findIndex(({ id }) => id === over?.id);
            if (from >= 0 && to >= 0 && from !== to) void move(from, to);
          }}
        >
          <SortableContext
            items={shown.map(({ id }) => id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="category-list">
              {shown.map((category, index) =>
                editing === category.id ? (
                  <li key={category.id}>
                    <CategoryForm
                      projectId={project.id}
                      userId={snapshot.user.id}
                      category={category}
                      siblings={shown.filter(({ id }) => id !== category.id)}
                      submitLabel="保存する"
                      disabled={disabled || busy}
                      onSaved={({ name }) =>
                        closeForm(`「${name}」を保存しました`)
                      }
                      onFailed={() => void refresh()}
                      onCancel={() => closeForm()}
                    />
                  </li>
                ) : (
                  <CategoryRow
                    key={category.id}
                    category={category}
                    first={index === 0}
                    last={index === shown.length - 1}
                    disabled={disabled}
                    canEdit={!formOpen && !copying}
                    canDelete={canDelete}
                    onMove={(step) => {
                      const to = index + step;
                      void move(index, to);
                      // The button pressed is off at the ends of the list.
                      if (to === 0 || to === shown.length - 1)
                        focus(
                          `[data-category-${step < 0 ? "down" : "up"}="${category.id}"]`,
                        );
                    }}
                    onEdit={() => {
                      begin();
                      setEditing(category.id);
                    }}
                    onDelete={() => {
                      begin();
                      setDeleting(category);
                    }}
                  />
                ),
              )}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      {editing === "new" && (
        <CategoryForm
          projectId={project.id}
          userId={snapshot.user.id}
          siblings={shown}
          submitLabel="作る"
          disabled={disabled || busy}
          onSaved={({ name }) => closeForm(`「${name}」を作りました`)}
          onFailed={() => void refresh()}
          onCancel={() => closeForm()}
        />
      )}
      {copying && (
        <div className="category-copy">
          <Field label="コピー元のプロジェクト">
            <select
              value={from?.id ?? ""}
              onChange={(event) => setSource(event.target.value)}
              disabled={disabled || busy}
            >
              {!from && <option value="">選んでください</option>}
              {sources.map((other) => (
                <option key={other.id} value={other.id}>
                  {other.emoji} {other.name}
                </option>
              ))}
            </select>
          </Field>
          <p className="form-hint">
            同じ名前のカテゴリは増やさず、無いものだけを追加します。
          </p>
          <div className="form-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setCopying(false)}
            >
              やめる
            </Button>
            <Button
              disabled={disabled || busy || !from}
              onClick={() => void copy()}
            >
              {busy ? "コピー中…" : "コピーする"}
            </Button>
          </div>
        </div>
      )}
      {error && !deleting && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="form-success" role="status">
          {notice}
        </p>
      )}
      {editing !== "new" && !copying && (
        <div className="category-actions">
          <Button
            variant="outline"
            data-category-add
            disabled={
              disabled || formOpen || shown.length >= MAX_PROJECT_CATEGORIES
            }
            onClick={() => {
              begin();
              setEditing("new");
            }}
          >
            <Plus size={15} />
            カテゴリを作る
          </Button>
          {sources.length > 0 && shown.length < MAX_PROJECT_CATEGORIES && (
            <Button
              variant="ghost"
              disabled={disabled || formOpen}
              onClick={() => {
                begin();
                setSource(sources[0].id);
                setCopying(true);
              }}
            >
              ほかのプロジェクトからコピー
            </Button>
          )}
        </div>
      )}
      {shown.length >= MAX_PROJECT_CATEGORIES && (
        <p className="form-hint">
          カテゴリは1つのプロジェクトに{MAX_PROJECT_CATEGORIES}個までです。
        </p>
      )}
      {deleting && (
        <ConfirmAction
          title="カテゴリを削除"
          confirmText="カテゴリを削除する"
          busy={busy}
          disabled={disabled}
          error={error}
          onClose={() => {
            setError("");
            setDeleting(null);
          }}
          onConfirm={() => void remove(deleting)}
        >
          <p>
            「{deleting.emoji} {deleting.name}」を削除しますか？
          </p>
          <p className="form-hint">
            タスクは消えません。このカテゴリだけが、参加者全員のタスクから外れます。元に戻すことはできません。
          </p>
        </ConfirmAction>
      )}
    </section>
  );
}

function CategoryRow({
  category,
  first,
  last,
  disabled,
  canEdit,
  canDelete,
  onMove,
  onEdit,
  onDelete,
}: {
  category: TaskCategory;
  first: boolean;
  last: boolean;
  disabled: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onMove: (step: -1 | 1) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const sort = useSortable({ id: category.id, disabled });
  return (
    <li
      ref={sort.setNodeRef}
      className={`category-row ${sort.isDragging ? "dragging" : ""}`}
      style={{
        transform: CSS.Translate.toString(sort.transform),
        transition: sort.transition,
      }}
    >
      <button
        type="button"
        className="drag-handle"
        {...sort.attributes}
        {...sort.listeners}
        ref={sort.setActivatorNodeRef}
        aria-label={`${category.name}を並べ替え`}
        disabled={disabled}
      >
        <GripVertical size={15} />
      </button>
      <span
        className="category-badge"
        style={{ "--category-color": category.color } as CSSProperties}
      >
        <span className="category-emoji" aria-hidden="true">
          {category.emoji}
        </span>
        <span className="category-name">{category.name}</span>
      </span>
      <button
        type="button"
        className="icon-button"
        data-category-up={category.id}
        aria-label={`${category.name}を上へ移動`}
        disabled={disabled || first}
        onClick={() => onMove(-1)}
      >
        <ArrowUp size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        data-category-down={category.id}
        aria-label={`${category.name}を下へ移動`}
        disabled={disabled || last}
        onClick={() => onMove(1)}
      >
        <ArrowDown size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        data-category-edit={category.id}
        aria-label={`${category.name}を編集`}
        disabled={disabled || !canEdit}
        onClick={onEdit}
      >
        <Pencil size={15} />
      </button>
      {canDelete && (
        <button
          type="button"
          className="icon-button"
          aria-label={`${category.name}を削除`}
          disabled={disabled}
          onClick={onDelete}
        >
          <Trash2 size={15} />
        </button>
      )}
    </li>
  );
}
