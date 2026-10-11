import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  type Snapshot,
  STATUS_LABELS,
  type Status,
  type Task,
  type TaskFields,
  type ViewConfig,
  viewSelections,
} from "@taskroom/shared";
import {
  CalendarDays,
  Check,
  GanttChart,
  GripVertical,
  KanbanSquare,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AttachmentList,
  Avatar,
  DueBadge,
  PriorityBadge,
  ProjectBadge,
  StatusBadge,
  TaskCheck,
} from "./common";

const TimelineView = lazy(() => import("./TimelineView"));
const CalendarView = lazy(() => import("./CalendarView"));
export const VIEW_ICONS = {
  list: List,
  calendar: CalendarDays,
  board: KanbanSquare,
  cards: LayoutGrid,
  timeline: GanttChart,
};
export const VIEW_LABELS = {
  list: "一覧",
  calendar: "カレンダー",
  board: "ボード",
  cards: "カード",
  timeline: "タイムライン",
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
  onDay: (date: string) => void;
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
  const drag = useDraggable({
    id: task.id,
    disabled: disabled || !draggable,
    data: { status: task.status },
  });
  return (
    <article
      ref={drag.setNodeRef}
      className={`task-card ${task.status === "done" ? "task-done" : ""} ${draggable && !disabled ? "task-card-draggable" : ""} ${drag.isDragging ? "dragging" : ""}`}
      onPointerDown={
        draggable && !disabled
          ? (event) => {
              if (
                event.target instanceof Element &&
                event.target.closest(".task-check")
              )
                return;
              drag.listeners?.onPointerDown?.(event);
            }
          : undefined
      }
    >
      <TaskCardContent
        task={task}
        snapshot={snapshot}
        onOpen={onOpen}
        onChange={onChange}
        disabled={disabled}
        dragHandle={
          draggable ? (
            <button
              ref={drag.setActivatorNodeRef}
              type="button"
              className="drag-handle"
              aria-label={`${task.title}を移動`}
              onKeyDown={(event) => drag.listeners?.onKeyDown?.(event)}
              {...drag.attributes}
              disabled={disabled}
            >
              <GripVertical size={14} />
            </button>
          ) : undefined
        }
      />
    </article>
  );
}
function TaskCardContent({
  task,
  snapshot,
  onOpen,
  onChange,
  disabled,
  dragHandle,
}: {
  task: Task;
  snapshot: Snapshot;
  onOpen?: () => void;
  onChange?: (fields: Partial<TaskFields>) => void;
  disabled: boolean;
  dragHandle?: ReactNode;
}) {
  return (
    <>
      <div className="card-top">
        <ProjectBadge
          project={snapshot.projects.find((p) => p.id === task.projectId)}
        />
        {dragHandle}
      </div>
      <div className="card-title">
        {onChange ? (
          <TaskCheck
            task={task}
            disabled={disabled}
            onToggle={() =>
              onChange({ status: task.status === "done" ? "todo" : "done" })
            }
          />
        ) : (
          <span
            className={`task-check ${task.status === "done" ? "checked" : ""}`}
          >
            {task.status === "done" && <Check size={12} />}
          </span>
        )}
        {onOpen ? (
          <button type="button" onClick={onOpen}>
            {task.title}
          </button>
        ) : (
          <span className="card-name">{task.title}</span>
        )}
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
    </>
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
const boardStatuses = Object.keys(STATUS_LABELS) as Status[];
const boardCollisionDetection: CollisionDetection = (context) =>
  context.pointerCoordinates
    ? pointerWithin(context)
    : rectIntersection(context);
const boardKeyboardCoordinates: KeyboardCoordinateGetter = (
  event,
  { context },
) => {
  if (event.code !== "ArrowLeft" && event.code !== "ArrowRight") return;
  event.preventDefault();
  const { active, over, collisionRect, droppableRects } = context;
  if (!active || !collisionRect) return;
  const status = (over?.id ?? active.data.current?.status) as Status;
  const next =
    boardStatuses[
      boardStatuses.indexOf(status) + (event.code === "ArrowRight" ? 1 : -1)
    ];
  if (!next || context.droppableContainers.get(next)?.disabled) return;
  const rect = droppableRects.get(next);
  if (rect)
    return {
      x: rect.left + (rect.width - collisionRect.width) / 2,
      y: rect.top + (rect.height - collisionRect.height) / 2,
    };
};
function BoardView({
  tasks,
  snapshot,
  disabled,
  onOpen,
  onChange,
  onAdd,
}: Pick<
  Props,
  "tasks" | "snapshot" | "disabled" | "onOpen" | "onChange" | "onAdd"
>) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTask = tasks.find((task) => task.id === activeId);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: boardKeyboardCoordinates }),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={boardCollisionDetection}
      onDragStart={({ active }) => setActiveId(String(active.id))}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={({ active, over }) => {
        setActiveId(null);
        if (disabled || !over) return;
        const task = tasks.find((candidate) => candidate.id === active.id);
        const status = boardStatuses.find((candidate) => candidate === over.id);
        if (task && status && task.status !== status)
          void onChange(task, { status });
      }}
    >
      <div className="board-grid">
        {boardStatuses.map((status) => (
          <BoardColumn
            key={status}
            status={status}
            tasks={tasks.filter((task) => task.status === status)}
            snapshot={snapshot}
            disabled={disabled}
            onOpen={onOpen}
            onChange={onChange}
            onAdd={onAdd}
          />
        ))}
      </div>
      {createPortal(
        <DragOverlay
          className="task-drag-overlay"
          zIndex={45}
          dropAnimation={null}
        >
          {activeTask && (
            <article
              className={`task-card task-drag-preview ${activeTask.status === "done" ? "task-done" : ""}`}
              aria-hidden="true"
            >
              <TaskCardContent
                task={activeTask}
                snapshot={snapshot}
                disabled={false}
                dragHandle={
                  <span className="drag-handle">
                    <GripVertical size={14} />
                  </span>
                }
              />
            </article>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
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
    onDay,
  } = props;
  const sort = useSortable({ id: view.id, disabled });
  const Icon = VIEW_ICONS[view.type];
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
        {viewSelections(view).projectIds.length > 0 && (
          <span
            className="panel-filter-dot"
            style={{
              background: snapshot.projects.find(
                (p) => p.id === viewSelections(view).projectIds[0],
              )?.color,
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
              className={`task-row project-task-row ${task.status === "done" ? "task-done" : ""}`}
              style={
                {
                  "--project-color":
                    snapshot.projects.find(
                      (project) => project.id === task.projectId,
                    )?.color ?? "#62866b",
                } as CSSProperties
              }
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
        <BoardView
          tasks={tasks}
          snapshot={snapshot}
          disabled={disabled}
          onOpen={onOpen}
          onChange={onChange}
          onAdd={onAdd}
        />
      )}
      {view.type === "calendar" && (
        <Suspense
          fallback={<div className="empty-inline">カレンダーを読み込み中…</div>}
        >
          <CalendarView
            tasks={tasks}
            snapshot={snapshot}
            onOpen={onOpen}
            onDay={onDay}
            disabled={disabled}
            onMove={onChange}
          />
        </Suspense>
      )}
      {view.type === "timeline" && (
        <Suspense
          fallback={
            <div className="empty-inline">タイムラインを読み込み中…</div>
          }
        >
          <TimelineView
            tasks={tasks}
            snapshot={snapshot}
            onOpen={onOpen}
            onChange={onChange}
            onAdd={onAdd}
            disabled={disabled}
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
