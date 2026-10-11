import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { Snapshot, Task, TaskFields } from "@taskroom/shared";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { calendarDeadline } from "../lib/calendar-deadline";
import { DueBadge, ProjectBadge } from "./common";

type DayTarget = { node: HTMLElement; date: string };
type ChangeTask = (task: Task, fields: Partial<TaskFields>) => Promise<boolean>;
interface CalendarDrop {
  register: (node: HTMLElement, date: string) => void;
  unregister: (node: HTMLElement) => void;
  begin: (task: Task | undefined) => void;
  hit: (point: { x: number; y: number } | null) => boolean;
  preview: () => void;
  finish: (
    task: Task | undefined,
    disabled: boolean,
    change: ChangeTask,
  ) => boolean;
  cancel: () => void;
}
const CalendarDropContext = createContext<CalendarDrop | null>(null);

// Board and card sorting keep their own dnd-kit contexts. Share only actual
// calendar day targets so a cross-view drop cannot reorder or change status.
export function TaskCalendarDragProvider({
  children,
}: {
  children: ReactNode;
}) {
  const days = useRef(new Map<HTMLElement, string>());
  const active = useRef<Task | undefined>(undefined);
  const target = useRef<DayTarget | null>(null);
  const candidate = useRef<DayTarget | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const drop = useMemo<CalendarDrop>(() => {
    const select = (next: DayTarget | null) => {
      if (target.current?.node === next?.node) return;
      target.current?.node.removeAttribute("data-task-drop");
      target.current = next;
      const valid =
        next && active.current && calendarDeadline(active.current, next.date);
      next?.node.setAttribute("data-task-drop", valid ? "allowed" : "invalid");
      setAnnouncement(
        next
          ? valid
            ? `${next.date}に期限を変更`
            : "開始より前に期限は設定できません"
          : "",
      );
    };
    const cancel = () => {
      select(null);
      candidate.current = null;
      active.current = undefined;
    };
    return {
      register: (node, date) => {
        days.current.set(node, date);
      },
      unregister: (node) => {
        days.current.delete(node);
        if (target.current?.node === node) select(null);
        if (candidate.current?.node === node) candidate.current = null;
      },
      begin: (task) => {
        cancel();
        active.current = task;
      },
      cancel,
      preview: () => select(candidate.current),
      hit: (point) => {
        const under = point && document.elementFromPoint(point.x, point.y);
        if (point && under && active.current) {
          for (const [node, date] of days.current) {
            // Ignore covered/scrolled-away cells, but allow a period bar that
            // visually extends from another cell of the same calendar.
            if (!node.closest(".fc")?.contains(under)) continue;
            const rect = node.getBoundingClientRect();
            if (
              point.x >= rect.left &&
              point.x < rect.right &&
              point.y >= rect.top &&
              point.y < rect.bottom
            ) {
              candidate.current = { node, date };
              return true;
            }
          }
        }
        candidate.current = null;
        return false;
      },
      finish: (task, disabled, change) => {
        const destination = candidate.current;
        cancel();
        if (!destination) return false;
        if (!task || disabled) return true;
        const fields = calendarDeadline(task, destination.date);
        if (!fields) {
          toast.error("期限は開始以降の日付・日時を指定してください");
        } else if (
          task.dueDate !== fields.dueDate ||
          (task.dueAt && fields.dueAt
            ? Date.parse(task.dueAt) !== Date.parse(fields.dueAt)
            : task.dueAt !== fields.dueAt)
        ) {
          void change(task, fields)
            .then((ok) => {
              if (ok) toast.success(`期限を${destination.date}に変更しました`);
            })
            .catch(() =>
              toast.error("期限を変更できませんでした。再度お試しください。"),
            );
        }
        return true;
      },
    };
  }, []);
  useEffect(
    () => () => {
      target.current?.node.removeAttribute("data-task-drop");
      days.current.clear();
    },
    [],
  );
  return (
    <CalendarDropContext value={drop}>
      {children}
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </CalendarDropContext>
  );
}

export function useCalendarTaskDrop() {
  const drop = useContext(CalendarDropContext);
  if (!drop) throw new Error("Calendar task dragging requires its provider");
  return drop;
}

export function useTaskDrag(task: Task, disabled: boolean) {
  const drag = useDraggable({ id: task.id, disabled });
  const allowed = (event: MouseEvent | TouchEvent) =>
    !disabled &&
    !(
      event.target instanceof Element &&
      event.target.closest(".task-check,a,input,textarea,select")
    );
  return {
    ref: drag.setNodeRef,
    isDragging: drag.isDragging,
    onMouseDown: (event: MouseEvent) => {
      if (allowed(event)) drag.listeners?.onMouseDown?.(event);
    },
    onTouchStart: (event: TouchEvent) => {
      if (allowed(event)) drag.listeners?.onTouchStart?.(event);
    },
  };
}

// List/timeline tasks are not sortable; their drag only changes a calendar date.
export function CalendarTaskDragArea({
  tasks,
  snapshot,
  disabled,
  onChange,
  children,
}: {
  tasks: Task[];
  snapshot: Snapshot;
  disabled: boolean;
  onChange: ChangeTask;
  children: ReactNode;
}) {
  const drop = useCalendarTaskDrop();
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTask = tasks.find((task) => task.id === activeId);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 6 },
    }),
  );
  const collision: CollisionDetection = (context) => {
    drop.hit(context.pointerCoordinates);
    return [];
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={({ active }) => {
        setActiveId(String(active.id));
        drop.begin(tasks.find((task) => task.id === active.id));
      }}
      onDragCancel={() => {
        setActiveId(null);
        drop.cancel();
      }}
      onDragMove={() => drop.preview()}
      onDragEnd={({ active }) => {
        setActiveId(null);
        drop.finish(
          tasks.find((task) => task.id === active.id),
          disabled,
          onChange,
        );
      }}
    >
      {children}
      {createPortal(
        <DragOverlay
          className="task-drag-overlay"
          zIndex={45}
          dropAnimation={null}
          style={{ maxWidth: 360 }}
        >
          {activeTask && (
            <article className="task-card task-drag-preview" aria-hidden="true">
              <div className="card-top">
                <ProjectBadge
                  project={snapshot.projects.find(
                    (p) => p.id === activeTask.projectId,
                  )}
                />
              </div>
              <div className="card-title">
                <span className="card-name">{activeTask.title}</span>
              </div>
              <div className="card-footer">
                <DueBadge task={activeTask} />
              </div>
            </article>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
