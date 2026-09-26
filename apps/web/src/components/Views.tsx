import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  type Snapshot,
  STATUS_LABELS,
  type Status,
  type Task,
  type TaskFields,
  type ViewConfig,
} from "@taskroom/shared";
import {
  CalendarDays,
  GripVertical,
  KanbanSquare,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { lazy, Suspense } from "react";
import {
  AttachmentList,
  Avatar,
  DueBadge,
  PriorityBadge,
  ProjectBadge,
  StatusBadge,
  TaskCheck,
} from "./common";

const CalendarView = lazy(() => import("./CalendarView"));
export const VIEW_ICONS = {
  list: List,
  calendar: CalendarDays,
  board: KanbanSquare,
  cards: LayoutGrid,
};
export const VIEW_LABELS = {
  list: "一覧",
  calendar: "カレンダー",
  board: "ボード",
  cards: "カード",
};
interface Props {
  view: ViewConfig;
  tasks: Task[];
  snapshot: Snapshot;
  disabled: boolean;
  onOpen: (task: Task) => void;
  onChange: (task: Task, fields: Partial<TaskFields>) => Promise<boolean>;
  onAdd: (status?: Status) => void;
  onSettings: () => void;
}
function TaskCard({
  task,
  snapshot,
  onOpen,
  onChange,
  disabled,
  draggable = false,
}: {
  task: Task;
  snapshot: Snapshot;
  onOpen: () => void;
  onChange: (fields: Partial<TaskFields>) => void;
  disabled: boolean;
  draggable?: boolean;
}) {
  const drag = useDraggable({ id: task.id, disabled: disabled || !draggable });
  return (
    <article
      ref={drag.setNodeRef}
      className={`task-card ${task.status === "done" ? "task-done" : ""} ${drag.isDragging ? "dragging" : ""}`}
      style={
        drag.isDragging
          ? { transform: CSS.Translate.toString(drag.transform), zIndex: 30 }
          : undefined
      }
    >
      <div className="card-top">
        <ProjectBadge
          project={snapshot.projects.find((p) => p.id === task.projectId)}
        />
        {draggable && (
          <button
            type="button"
            className="drag-handle"
            aria-label={`${task.title}を移動`}
            {...drag.listeners}
            {...drag.attributes}
            disabled={disabled}
          >
            <GripVertical size={14} />
          </button>
        )}
      </div>
      <div className="card-title">
        <TaskCheck
          task={task}
          disabled={disabled}
          onToggle={() =>
            onChange({ status: task.status === "done" ? "todo" : "done" })
          }
        />
        <button type="button" onClick={onOpen}>
          {task.title}
        </button>
      </div>
      {task.description && (
        <p className="card-description">{task.description}</p>
      )}
      <div className="card-footer">
        <PriorityBadge priority={task.priority} />
        <DueBadge task={task} />
        <Avatar
          person={snapshot.people.find((p) => p.id === task.assigneeId)}
        />
      </div>
    </article>
  );
}
function BoardColumn({
  status,
  tasks,
  ...props
}: { status: Status; tasks: Task[] } & Pick<
  Props,
  "snapshot" | "disabled" | "onOpen" | "onChange" | "onAdd"
>) {
  const drop = useDroppable({ id: status, disabled: props.disabled });
  return (
    <section
      ref={drop.setNodeRef}
      className={`board-column board-${status} ${drop.isOver ? "is-over" : ""}`}
    >
      <div className="board-heading">
        <StatusBadge status={status} />
        <span className="count">{tasks.length}</span>
        <button
          type="button"
          className="icon-button"
          aria-label={`${STATUS_LABELS[status]}にタスクを追加`}
          onClick={() => props.onAdd(status)}
          disabled={props.disabled}
        >
          <Plus size={15} />
        </button>
      </div>
      <div className="board-cards">
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            snapshot={props.snapshot}
            onOpen={() => props.onOpen(task)}
            onChange={(fields) => void props.onChange(task, fields)}
            disabled={props.disabled}
            draggable
          />
        ))}
      </div>
      {!tasks.length && <div className="board-empty">ここにタスクを移動</div>}
    </section>
  );
}
export function ViewPanel(props: Props) {
  const {
    view,
    tasks,
    snapshot,
    disabled,
    onOpen,
    onChange,
    onAdd,
    onSettings,
  } = props;
  const sort = useSortable({ id: view.id, disabled });
  const Icon = VIEW_ICONS[view.type];
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  return (
    <section
      ref={sort.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
      }}
      className={`view-panel view-${view.type} ${sort.isDragging ? "panel-dragging" : ""}`}
      data-width={view.width}
      aria-label={view.title}
    >
      <div className="panel-header">
        <button
          type="button"
          className="drag-handle panel-grip"
          aria-label={`${view.title}の配置を変更`}
          {...sort.attributes}
          {...sort.listeners}
          disabled={disabled}
        >
          <GripVertical size={15} />
        </button>
        <Icon size={16} />
        <h2>{view.title}</h2>
        <span className="count">{tasks.length}</span>
        <span className="panel-spacer" />
        {view.projectId && (
          <span
            className="panel-filter-dot"
            style={{
              background: snapshot.projects.find((p) => p.id === view.projectId)
                ?.color,
            }}
          />
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={`${view.title}の表示設定`}
          onClick={onSettings}
          disabled={disabled}
        >
          <MoreHorizontal size={18} />
        </button>
      </div>
      {view.type === "list" && (
        <div className="task-table">
          <div className="table-head">
            <span>タスク名</span>
            <span>優先度</span>
            <span>担当</span>
            <span>期限</span>
          </div>
          {tasks.map((task) => (
            <div
              className={`task-row ${task.status === "done" ? "task-done" : ""}`}
              key={task.id}
            >
              <div className="task-name-cell">
                <TaskCheck
                  task={task}
                  disabled={disabled}
                  onToggle={() =>
                    void onChange(task, {
                      status: task.status === "done" ? "todo" : "done",
                    })
                  }
                />
                <button
                  type="button"
                  className="task-name"
                  onClick={() => onOpen(task)}
                >
                  <span>{task.title}</span>
                  <ProjectBadge
                    project={snapshot.projects.find(
                      (p) => p.id === task.projectId,
                    )}
                  />
                </button>
              </div>
              <PriorityBadge priority={task.priority} />
              <Avatar
                person={snapshot.people.find((p) => p.id === task.assigneeId)}
              />
              <DueBadge task={task} />
            </div>
          ))}
          {!tasks.length && (
            <div className="empty-inline">表示するタスクはありません</div>
          )}
          <button
            type="button"
            className="add-row"
            onClick={() => onAdd()}
            disabled={disabled}
          >
            <Plus size={15} />
            タスクを追加
          </button>
        </div>
      )}
      {view.type === "board" && (
        <DndContext
          sensors={sensors}
          onDragEnd={(event) => {
            const task = tasks.find((t) => t.id === event.active.id);
            const status = String(event.over?.id);
            if (task && status in STATUS_LABELS && task.status !== status)
              void onChange(task, { status: status as Status });
          }}
        >
          <div className="board-grid">
            {(Object.keys(STATUS_LABELS) as Status[]).map((status) => (
              <BoardColumn
                key={status}
                status={status}
                tasks={tasks.filter((t) => t.status === status)}
                snapshot={snapshot}
                disabled={disabled}
                onOpen={onOpen}
                onChange={onChange}
                onAdd={onAdd}
              />
            ))}
          </div>
        </DndContext>
      )}
      {view.type === "calendar" && (
        <Suspense
          fallback={<div className="empty-inline">カレンダーを読み込み中…</div>}
        >
          <CalendarView
            tasks={tasks}
            snapshot={snapshot}
            onOpen={onOpen}
            disabled={disabled}
            onMove={onChange}
          />
        </Suspense>
      )}
      {view.type === "cards" && (
        <div className="gallery-grid">
          {tasks.map((task) => (
            <div key={task.id}>
              <TaskCard
                task={task}
                snapshot={snapshot}
                onOpen={() => onOpen(task)}
                onChange={(fields) => void onChange(task, fields)}
                disabled={disabled}
              />
              <AttachmentList
                attachments={snapshot.attachments
                  .filter(
                    (a) => a.targetType === "task" && a.targetId === task.id,
                  )
                  .slice(0, 1)}
              />
            </div>
          ))}
          <button
            type="button"
            className="gallery-add"
            onClick={() => onAdd()}
            disabled={disabled}
          >
            <Plus size={20} />
            新しいタスク
          </button>
        </div>
      )}
    </section>
  );
}
