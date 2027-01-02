import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import {
  categoriesOf,
  categoryFilterNames,
  type Snapshot,
  STATUS_LABELS,
  type Status,
  statusesForBoard,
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
  List,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Avatar,
  DescriptionMark,
  DueBadge,
  PriorityBadge,
  StatusBadge,
  TaskCheck,
  TaskLabels,
} from "./common";
import {
  CalendarTaskDragArea,
  useCalendarTaskDrop,
  useTaskDrag,
} from "./TaskCalendarDrag";

const TimelineView = lazy(() => import("./TimelineView"));
const CalendarView = lazy(() => import("./CalendarView"));
export const VIEW_ICONS = {
  list: List,
  calendar: CalendarDays,
  board: KanbanSquare,
  timeline: GanttChart,
};
export const VIEW_LABELS = {
  list: "一覧",
  calendar: "カレンダー",
  board: "ボード",
  timeline: "タイムライン",
};
interface Props {
  view: ViewConfig;
  effectiveView?: ViewConfig;
  tasks: Task[];
  // Whether the page narrows the tasks further, by words or by status.
  searching: boolean;
  snapshot: Snapshot;
  disabled: boolean;
  onOpen: (task: Task) => void;
  onChange: (task: Task, fields: Partial<TaskFields>) => Promise<boolean>;
  onAdd: (status?: Status) => void;
  onSettings: () => void;
  onDay: (date: string) => void;
  onResize: (width: ViewConfig["width"]) => Promise<void>;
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
  onChange: (fields: Partial<TaskFields>) => Promise<unknown>;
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
      className={`task-card task-open-surface ${task.status === "done" ? "task-done" : ""} ${draggable && !disabled ? "task-card-draggable" : ""} ${drag.isDragging ? "dragging" : ""}`}
      onMouseDown={
        draggable && !disabled
          ? (event) => {
              if (!startsDrag(event)) return;
              drag.listeners?.onMouseDown?.(event);
            }
          : undefined
      }
      onTouchStart={
        draggable && !disabled
          ? (event) => {
              if (!startsDrag(event)) return;
              drag.listeners?.onTouchStart?.(event);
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
const startsDrag = (event: { target: EventTarget }) =>
  !(event.target instanceof Element && event.target.closest(".task-check"));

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
  onChange?: (fields: Partial<TaskFields>) => Promise<unknown>;
  disabled: boolean;
  dragHandle?: ReactNode;
}) {
  const categories = categoriesOf(task.categoryIds, snapshot.categories);
  return (
    <>
      <div className="card-top">
        <TaskLabels task={task} snapshot={snapshot} />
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
          <button
            type="button"
            className="task-open-target"
            onClick={onOpen}
            // This button covers the card, with the emojis and cut names.
            title={
              categories.map((category) => category.name).join("、") ||
              undefined
            }
          >
            {task.title}
            <DescriptionMark task={task} />
          </button>
        ) : (
          <span className="card-name">
            {task.title}
            <DescriptionMark task={task} />
          </span>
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
      <div className="board-cards" data-view-fill>
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            snapshot={props.snapshot}
            onOpen={() => props.onOpen(task)}
            onChange={(fields) => props.onChange(task, fields)}
            disabled={props.disabled}
            draggable
          />
        ))}
      </div>
      {!tasks.length && <div className="board-empty">ここにタスクを移動</div>}
    </section>
  );
}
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
  const boardStatuses = (Object.keys(STATUS_LABELS) as Status[]).filter(
    (candidate) => {
      const column = context.droppableContainers.get(candidate);
      return column && !column.disabled;
    },
  );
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
  view,
  tasks,
  snapshot,
  disabled,
  onOpen,
  onChange,
  onAdd,
}: Pick<
  Props,
  "view" | "tasks" | "snapshot" | "disabled" | "onOpen" | "onChange" | "onAdd"
>) {
  const boardStatuses = statusesForBoard(view);
  const calendarDrop = useCalendarTaskDrop();
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTask = tasks.find((task) => task.id === activeId);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Touch drags need a long press so vertical scrolling is never hijacked.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: boardKeyboardCoordinates }),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={(context) =>
        calendarDrop.hit(context.pointerCoordinates)
          ? []
          : boardCollisionDetection(context)
      }
      onDragStart={({ active }) => {
        setActiveId(String(active.id));
        calendarDrop.begin(tasks.find((task) => task.id === active.id));
      }}
      onDragMove={() => calendarDrop.preview()}
      onDragCancel={() => {
        setActiveId(null);
        calendarDrop.cancel();
      }}
      onDragEnd={({ active, over }) => {
        setActiveId(null);
        const task = tasks.find((candidate) => candidate.id === active.id);
        if (calendarDrop.finish(task, disabled, onChange)) return;
        if (disabled || !over) return;
        const status = boardStatuses.find((candidate) => candidate === over.id);
        if (task && status && task.status !== status)
          void onChange(task, { status });
      }}
    >
      <div className={`board-grid board-columns-${boardStatuses.length}`}>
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

function TaskListRow({
  task,
  snapshot,
  disabled,
  onOpen,
  onChange,
}: Pick<Props, "snapshot" | "disabled" | "onOpen" | "onChange"> & {
  task: Task;
}) {
  const drag = useTaskDrag(task, disabled);
  return (
    <article
      ref={drag.ref}
      onMouseDown={drag.onMouseDown}
      onTouchStart={drag.onTouchStart}
      className={`task-row project-task-row task-open-surface ${disabled ? "" : "task-external-draggable"} ${task.status === "done" ? "task-done" : ""} ${drag.isDragging ? "dragging" : ""}`}
      style={
        {
          "--project-color":
            snapshot.projects.find((project) => project.id === task.projectId)
              ?.color ?? "#62866b",
        } as CSSProperties
      }
    >
      <div className="task-name-cell">
        <TaskCheck
          task={task}
          disabled={disabled}
          onToggle={() =>
            onChange(task, {
              status: task.status === "done" ? "todo" : "done",
            })
          }
        />
        <button
          type="button"
          className="task-name task-open-target"
          onClick={() => onOpen(task)}
        >
          <span>{task.title}</span>
          <DescriptionMark task={task} />
          <TaskLabels task={task} snapshot={snapshot} />
        </button>
      </div>
      <PriorityBadge priority={task.priority} />
      <Avatar person={snapshot.people.find((p) => p.id === task.assigneeId)} />
      <DueBadge task={task} />
    </article>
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
    onResize,
  } = props;
  const sort = useSortable({
    id: view.id,
    disabled,
    animateLayoutChanges: () => false,
  });
  const [resizeWidth, setResizeWidth] = useState<ViewConfig["width"] | null>(
    null,
  );
  const resize = useRef<{
    x: number;
    physicalWidth: number;
    gap: number;
    unit: number;
    columns: number;
    side: "left" | "right";
    width: ViewConfig["width"];
  } | null>(null);
  const Icon = VIEW_ICONS[view.type];
  // Why the view is empty, unless the page's own search may be the reason.
  const filteredBy =
    tasks.length || props.searching
      ? []
      : categoryFilterNames(
          viewSelections(view).categoryIds,
          snapshot.categories ?? [],
        );
  const filterNote = filteredBy.length > 0 && (
    <p className="view-filter-note">
      {filteredBy.map((name) => `「${name}」`).join("")}で絞り込んでいます
    </p>
  );
  return (
    <section
      ref={sort.setNodeRef}
      className={`view-panel view-${view.type} ${sort.isDragging ? "panel-dragging" : ""} ${resizeWidth ? "panel-resizing" : ""}`}
      data-width={resizeWidth ?? view.width}
      data-view-id={view.id}
      aria-label={view.title}
    >
      <div
        className={`panel-header ${disabled ? "" : "panel-header-draggable"}`}
        role="toolbar"
        aria-label={`${view.title}の操作`}
        onMouseDown={(event) => {
          if (
            disabled ||
            event.button !== 0 ||
            (event.target instanceof Element &&
              event.target.closest("button:not(.panel-grip)"))
          )
            return;
          sort.listeners?.onMouseDown?.(event);
        }}
        onTouchStart={(event) => {
          if (
            disabled ||
            (event.target instanceof Element &&
              event.target.closest("button:not(.panel-grip)"))
          )
            return;
          sort.listeners?.onTouchStart?.(event);
        }}
      >
        <button
          type="button"
          className="drag-handle panel-grip"
          aria-label={`${view.title}の配置を変更`}
          {...sort.attributes}
          ref={sort.setActivatorNodeRef}
          onKeyDown={(event) => sort.listeners?.onKeyDown?.(event)}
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
      {view.type !== "list" && filterNote}
      {view.type === "list" && (
        <CalendarTaskDragArea
          tasks={tasks}
          snapshot={snapshot}
          disabled={disabled}
          onChange={onChange}
        >
          <div className="task-table" data-view-fill>
            <div className="table-head">
              <span>タスク名</span>
              <span>優先度</span>
              <span>担当</span>
              <span>期限</span>
            </div>
            {tasks.map((task) => (
              <TaskListRow
                key={task.id}
                task={task}
                snapshot={snapshot}
                disabled={disabled}
                onOpen={onOpen}
                onChange={onChange}
              />
            ))}
            {!tasks.length && (
              <div className="empty-inline">
                表示するタスクはありません
                {filterNote}
              </div>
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
        </CalendarTaskDragArea>
      )}
      {view.type === "board" && (
        <BoardView
          view={props.effectiveView ?? view}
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
      {(["left", "right"] as const).map((side) => (
        <button
          key={side}
          type="button"
          className={`view-resize-handle resize-${side}`}
          aria-label={`${view.title}の横幅を変更（${side === "left" ? "左" : "右"}側）`}
          disabled={disabled}
          onPointerDown={(event) => {
            if (disabled || event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            const panel = event.currentTarget.parentElement,
              grid = panel?.parentElement;
            if (!panel || !grid) return;
            const style = getComputedStyle(grid),
              columns = style.gridTemplateColumns.split(" ").length;
            if (columns < 2) return;
            const gap = Number.parseFloat(style.columnGap) || 0;
            resize.current = {
              x: event.clientX,
              physicalWidth: panel.getBoundingClientRect().width,
              gap,
              unit: (grid.clientWidth - gap * (columns - 1)) / columns,
              columns,
              side,
              width: view.width,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = resize.current;
            if (!start) return;
            const delta =
              (event.clientX - start.x) * (start.side === "right" ? 1 : -1);
            if (Math.abs(delta) < 8) {
              start.width = view.width;
              setResizeWidth(null);
              return;
            }
            start.width = Math.max(
              1,
              Math.min(
                start.columns,
                Math.round(
                  (start.physicalWidth + delta + start.gap) /
                    (start.unit + start.gap),
                ),
              ),
            ) as ViewConfig["width"];
            setResizeWidth(start.width);
          }}
          onPointerUp={(event) => {
            const width = resize.current?.width;
            resize.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            if (!disabled && width && width !== view.width)
              void onResize(width).catch(() => undefined);
            setResizeWidth(null);
          }}
          onPointerCancel={() => {
            resize.current = null;
            setResizeWidth(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              resize.current = null;
              setResizeWidth(null);
              return;
            }
            if (disabled || !["ArrowLeft", "ArrowRight"].includes(event.key))
              return;
            event.preventDefault();
            const width = Math.max(
              1,
              Math.min(3, view.width + (event.key === "ArrowRight" ? 1 : -1)),
            ) as ViewConfig["width"];
            if (width !== view.width)
              void onResize(width).catch(() => undefined);
          }}
        />
      ))}
    </section>
  );
}
