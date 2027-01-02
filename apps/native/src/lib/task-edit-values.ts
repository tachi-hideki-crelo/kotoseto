import type { Task } from "@taskroom/shared";
import { deadlineInput, deadlineTimeInput } from "./deadline-input";
import { normalizeTimeInput } from "./time-input";

/** Equal for the same categories, in whichever order they were picked. */
export const pickedKey = (categoryIds: readonly string[] = []) =>
  [...categoryIds].sort().join();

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
    categories: pickedKey(task.categoryIds),
  };
}
export type TaskEditValues = ReturnType<typeof taskEditValues>;

// A time still being typed ("9") counts as what it would be saved as (09:00).
const comparable = (values: TaskEditValues): TaskEditValues => ({
  ...values,
  startTime: normalizeTimeInput(values.startTime) || values.startTime,
  dueTime: normalizeTimeInput(values.dueTime) || values.dueTime,
});

// Compared with what the form started with, not with the task as it is now:
// a change made elsewhere while typing is not this person's input.
export function taskEditValuesChanged(
  started: TaskEditValues | null,
  now: TaskEditValues,
): boolean {
  if (!started) return false;
  const before = comparable(started);
  const after = comparable(now);
  return (Object.keys(before) as (keyof TaskEditValues)[]).some(
    (key) => before[key] !== after[key],
  );
}
