import {
  type Snapshot,
  type Status,
  shiftCalendarMonth,
  type Task,
  type TaskFields,
  timelineDays,
  timelineRange,
  timelineSpan,
  tokyoDate,
} from "@taskroom/shared";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { DescriptionMark, ProjectBadge, TaskCheck } from "./common";
import { CalendarTaskDragArea, useTaskDrag } from "./TaskCalendarDrag";

function TimelineTaskRow({
  task,
  disabled,
  children,
  unscheduled = false,
}: {
  task: Task;
  disabled: boolean;
  children: ReactNode;
  unscheduled?: boolean;
}) {
  const drag = useTaskDrag(task, disabled);
  return (
    <article
      ref={drag.ref}
      onMouseDown={drag.onMouseDown}
      onTouchStart={drag.onTouchStart}
      className={`${unscheduled ? "timeline-unscheduled-task task-open-surface" : "timeline-row"} ${disabled ? "" : "task-external-draggable"} ${task.status === "done" ? "task-done" : ""} ${drag.isDragging ? "dragging" : ""}`}
    >
      {children}
    </article>
  );
}

export default function TimelineView({
  tasks,
  snapshot,
  onOpen,
  onChange,
  onAdd,
  disabled,
}: {
  tasks: Task[];
  snapshot: Snapshot;
  onOpen: (task: Task) => void;
  onChange: (task: Task, fields: Partial<TaskFields>) => Promise<boolean>;
  onAdd: (status?: Status) => void;
  disabled: boolean;
}) {
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [limit, setLimit] = useState(50);
  const days = useMemo(() => timelineDays(month), [month]);
  const projects = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project])),
    [snapshot.projects],
  );
  const scheduled = tasks.flatMap((task) => {
    const span = timelineSpan(task, days);
    return span ? [{ task, span }] : [];
  });
  const unscheduled = tasks.filter((task) => !timelineRange(task));
  const today = tokyoDate();
  function changeMonth(offset: number) {
    setMonth((value) => shiftCalendarMonth(value, offset));
    setLimit(50);
  }
  const gridStyle = { "--timeline-days": days.length } as CSSProperties;
  return (
    <CalendarTaskDragArea
      tasks={tasks}
      snapshot={snapshot}
      disabled={disabled}
      onChange={onChange}
    >
      <div className="timeline-container">
        <div className="timeline-toolbar">
          <strong aria-live="polite">
            {Number(month.slice(0, 4))}年{Number(month.slice(5))}月
          </strong>
          <div className="timeline-navigation">
            <button
              type="button"
              className="icon-button"
              aria-label="タイムラインの前の月"
              onClick={() => changeMonth(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="タイムラインの次の月"
              onClick={() => changeMonth(1)}
            >
              <ChevronRight size={18} />
            </button>
            <button
              type="button"
              className="toolbar-button"
              onClick={() => {
                setMonth(today.slice(0, 7));
                setLimit(50);
              }}
            >
              今月
            </button>
            <button
              type="button"
              className="toolbar-button"
              disabled={disabled}
              onClick={() => onAdd()}
            >
              <Plus size={16} />
              タスクを追加
            </button>
          </div>
        </div>
        <p className="timeline-hint">開始から期限までの期間を表示 · 日本時間</p>
        <section
          className="timeline-scroll"
          data-view-fill
          aria-label="タスクの期間（横にスクロールできます）"
        >
          <div className="timeline-grid" style={gridStyle}>
            <div className="timeline-row timeline-header">
              <div className="timeline-task-label">タスク / プロジェクト</div>
              <div className="timeline-dates">
                {days.map((day) => {
                  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
                  return (
                    <div
                      key={day}
                      className={`timeline-date ${day === today ? "is-today" : ""} ${weekday === 0 || weekday === 6 ? "is-weekend" : ""}`}
                    >
                      <span>{Number(day.slice(8))}</span>
                      <small className="timeline-weekday">
                        {["日", "月", "火", "水", "木", "金", "土"][weekday]}
                      </small>
                    </div>
                  );
                })}
              </div>
            </div>
            {scheduled.slice(0, limit).map(({ task, span }) => {
              const project = projects.get(task.projectId);
              return (
                <TimelineTaskRow key={task.id} task={task} disabled={disabled}>
                  <div className="timeline-task-label task-open-surface">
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
                      className="timeline-task-title task-open-target"
                      onClick={() => onOpen(task)}
                    >
                      <span className="timeline-task-text">{task.title}</span>
                      <DescriptionMark task={task} />
                      <ProjectBadge project={project} />
                    </button>
                  </div>
                  <div className="timeline-track task-open-surface">
                    {days.map((day, index) => (
                      <div
                        key={day}
                        aria-hidden="true"
                        style={{ gridColumn: index + 1 }}
                        className={`timeline-track-day ${day === today ? "is-today" : ""}`}
                      />
                    ))}
                    <button
                      type="button"
                      className={`timeline-bar task-open-target ${span.continuesBefore ? "continues-before" : ""} ${span.continuesAfter ? "continues-after" : ""}`}
                      style={
                        {
                          gridColumn: `${span.offset + 1} / span ${span.length}`,
                          "--project-color": project?.color ?? "#62866b",
                        } as CSSProperties
                      }
                      onClick={() => onOpen(task)}
                      aria-label={`${task.title}、${span.start}から${span.end}、詳細を開く`}
                      title={`${task.title} · ${span.start} 〜 ${span.end}`}
                    >
                      <span>
                        {task.status === "done" ? "✓ " : ""}
                        {task.title}
                      </span>
                    </button>
                  </div>
                </TimelineTaskRow>
              );
            })}
          </div>
        </section>
        {!scheduled.length && (
          <div className="empty-inline">
            この月に予定されているタスクはありません
          </div>
        )}
        {scheduled.length > limit && (
          <button
            type="button"
            className="add-row"
            onClick={() => setLimit((value) => value + 50)}
          >
            さらに表示（残り{scheduled.length - limit}件）
          </button>
        )}
        {unscheduled.length > 0 && (
          <details className="timeline-unscheduled">
            <summary>日付未設定のタスク · {unscheduled.length}件</summary>
            {unscheduled.slice(0, limit).map((task) => (
              <TimelineTaskRow
                key={task.id}
                task={task}
                disabled={disabled}
                unscheduled
              >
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
                  className="timeline-task-title task-open-target"
                  onClick={() => onOpen(task)}
                >
                  <span className="timeline-task-text">{task.title}</span>
                  <DescriptionMark task={task} />
                  <ProjectBadge project={projects.get(task.projectId)} />
                </button>
              </TimelineTaskRow>
            ))}
            {unscheduled.length > limit && (
              <button
                type="button"
                className="add-row"
                onClick={() => setLimit((value) => value + 50)}
              >
                さらに表示
              </button>
            )}
          </details>
        )}
      </div>
    </CalendarTaskDragArea>
  );
}
