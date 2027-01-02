import {
  openTaskLabel,
  type Snapshot,
  type Status,
  type Task,
} from "@taskroom/shared";
import { ChevronRight } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { Avatar, DueBadge, StatusBadge, TaskCheck, TaskLabels } from "./common";

export default function TaskDetailRow({
  task,
  snapshot,
  disabled,
  onOpen,
  onStatus,
}: {
  task: Task;
  snapshot: Snapshot;
  disabled: boolean;
  onOpen: (task: Task) => void;
  onStatus: (task: Task, status: Status) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const project = snapshot.projects.find((item) => item.id === task.projectId);
  return (
    <div
      className={`summary-detail-task project-task-row task-open-surface ${task.status === "done" ? "task-done" : ""}`}
      style={
        { "--project-color": project?.color ?? "#62866b" } as CSSProperties
      }
    >
      <TaskCheck
        task={task}
        disabled={disabled || busy}
        onToggle={() => {
          if (busy || disabled) return;
          setBusy(true);
          return onStatus(
            task,
            task.status === "done" ? "todo" : "done",
          ).finally(() => setBusy(false));
        }}
      />
      <button
        type="button"
        className="summary-detail-open task-open-target"
        onClick={() => onOpen(task)}
        aria-label={openTaskLabel(task, snapshot.categories)}
      >
        <span className="summary-detail-task-content">
          <strong>{task.title}</strong>
          <span>
            <StatusBadge status={task.status} />
            <DueBadge task={task} />
            <TaskLabels task={task} snapshot={snapshot} />
          </span>
        </span>
        <Avatar
          person={snapshot.people.find(
            (person) =>
              person.id === task.assigneeId &&
              person.projectId === task.projectId,
          )}
        />
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
