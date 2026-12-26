import type { Task } from "@taskroom/shared";
import { deadlineInput, deadlineTimeInput } from "./deadline-input";

// What the edit form shows for a task, field by field.
export function taskEditValues(task: Task) {
  const start = {
    dueDate: task.startDate ?? null,
    dueAt: task.startAt ?? null,
  };
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    assigneeId: task.assigneeId,
    startDate: deadlineInput(start),
    startTime: deadlineTimeInput(start),
    dueDate: deadlineInput(task),
    dueTime: deadlineTimeInput(task),
  };
}
export type TaskEditValues = ReturnType<typeof taskEditValues>;

// Compared with what the form started with, not with the task as it is now:
// a change made elsewhere while typing is not this person's input.
export function taskEditValuesChanged(
  started: TaskEditValues | null,
  now: TaskEditValues,
): boolean {
  return (
    started !== null &&
    (Object.keys(started) as (keyof TaskEditValues)[]).some(
      (key) => started[key] !== now[key],
    )
  );
}
