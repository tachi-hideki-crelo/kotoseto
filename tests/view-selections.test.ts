import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  type Task,
  viewForScope,
  viewSchema,
  viewSelections,
} from "../packages/shared/src/index";

const view = DEFAULT_LAYOUT.views[0];
const now = new Date("2026-10-11T00:00:00Z");
function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "one",
    title: id,
    description: "",
    status: "todo",
    priority: "high",
    assigneeId: "owner",
    dueDate: "2026-10-11",
    dueAt: null,
    version: 1,
    sourceMessageId: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    completedAt: null,
    ...fields,
  };
}
describe("page view scope", () => {
  it("keeps Home filters intact when another page overrides a hidden filter", () => {
    const saved = {
      ...view,
      projectId: "other",
      projectIds: ["other"],
      assignee: "unassigned" as const,
      assignees: ["unassigned"],
    };
    expect(viewForScope(saved, {})).toBe(saved);
    const scoped = viewForScope(saved, { projectId: "one", mine: true });
    expect(viewSelections(scoped)).toMatchObject({
      projectIds: ["one"],
      assignees: ["me"],
    });
    expect(viewSelections(saved)).toMatchObject({
      projectIds: ["other"],
      assignees: ["unassigned"],
    });
    expect(
      filterTasks(
        [
          task("own"),
          task("unassigned", { assigneeId: null }),
          task("other", { projectId: "other" }),
        ],
        scoped,
        "owner",
        now,
      ).map((task) => task.id),
    ).toEqual(["own"]);
  });
  it("replaces only the hidden group and keeps all visible filters effective", () => {
    const saved = {
      ...view,
      projectIds: ["other"],
      assignees: ["unassigned"],
      statuses: ["todo" as const],
      priorities: ["high" as const],
      periods: ["today" as const],
    };
    const tasks = [
      task("own"),
      task("none", { assigneeId: null }),
      task("other-own", { projectId: "other" }),
      task("other-none", { projectId: "other", assigneeId: null }),
      task("low", { priority: "low" }),
      task("done", { status: "done" }),
      task("tomorrow", { dueDate: "2026-10-12" }),
    ];
    expect(
      filterTasks(tasks, viewForScope(saved, { mine: true }), "owner", now).map(
        (task) => task.id,
      ),
    ).toEqual(["other-own"]);
    expect(
      filterTasks(
        tasks,
        viewForScope(saved, { projectId: "one" }),
        "owner",
        now,
      ).map((task) => task.id),
    ).toEqual(["none"]);
    expect(
      filterTasks(
        tasks,
        viewForScope(saved, { projectId: "one", mine: true }),
        "owner",
        now,
      ).map((task) => task.id),
    ).toEqual(["own"]);
  });
});
describe("multi-select views", () => {
  it("inherits scalar filters from legacy layouts, while explicit empty arrays mean all", () => {
    const old = {
      ...view,
      projectId: "one",
      status: "todo" as const,
      assignee: "me" as const,
      priority: "high" as const,
      period: "today" as const,
    };
    expect(viewSelections(old)).toEqual({
      projectIds: ["one"],
      statuses: ["todo"],
      assignees: ["me"],
      priorities: ["high"],
      periods: ["today"],
      // Older layouts have no categories to filter by.
      categoryIds: [],
    });
    const all = {
      ...old,
      projectIds: [],
      statuses: [],
      assignees: [],
      priorities: [],
      periods: [],
    };
    expect(
      filterTasks(
        [
          task("unrestricted", {
            projectId: "other",
            status: "done",
            priority: "low",
            assigneeId: null,
            dueDate: null,
          }),
        ],
        all,
        "owner",
        now,
      ),
    ).toHaveLength(1);
  });
  it("uses OR within each group and AND between all five groups for every display type", () => {
    const tasks = [
      task("own"),
      task("other", {
        projectId: "two",
        status: "in_progress",
        priority: "medium",
        assigneeId: "member",
        dueDate: "2026-10-10",
      }),
      task("none", { assigneeId: null }),
      task("wrong-project", { projectId: "three" }),
      task("wrong-status", { status: "done" }),
      task("wrong-priority", { priority: "low" }),
      task("wrong-assignee", { assigneeId: "outsider" }),
      task("wrong-day", { dueDate: "2026-11-01" }),
    ];
    for (const type of ["list", "calendar", "board"] as const) {
      const selected = {
        ...view,
        type,
        projectIds: ["one", "two"],
        statuses: ["todo", "in_progress"] as const,
        priorities: ["high", "medium"] as const,
        assignees: ["me", "unassigned", "user:member"],
        periods: ["today", "overdue"] as const,
      };
      expect(
        filterTasks(
          tasks,
          {
            ...selected,
            statuses: [...selected.statuses],
            priorities: [...selected.priorities],
            periods: [...selected.periods],
          },
          "owner",
          now,
        )
          .map((item) => item.id)
          .sort(),
      ).toEqual(["none", "other", "own"]);
    }
  });
  it("handles Tokyo midnight and keeps completed timed tasks out of overdue selections", () => {
    const tasks = [
      task("yesterday", { dueDate: "2026-10-10" }),
      task("today"),
      task("timed", { dueDate: null, dueAt: "2026-10-10T15:00:00Z" }),
      task("done", {
        dueDate: null,
        dueAt: "2026-10-10T14:59:00Z",
        status: "done",
      }),
    ];
    const selected = { ...view, periods: ["overdue"] as "overdue"[] };
    expect(
      filterTasks(tasks, selected, "owner", new Date("2026-10-10T14:59:59Z")),
    ).toHaveLength(0);
    expect(
      filterTasks(tasks, selected, "owner", new Date("2026-10-10T15:00:01Z"))
        .map((item) => item.id)
        .sort(),
    ).toEqual(["timed", "yesterday"]);
  });
  it("rejects duplicate, malformed and excessive selections instead of silently broadening access", () => {
    for (const fields of [
      { projectIds: ["one", "one"] },
      { statuses: ["todo", "todo"] },
      { assignees: ["user:bad'"] },
      { assignees: ["all"] },
      { priorities: ["all"] },
      { periods: ["all"] },
      { projectIds: Array.from({ length: 33 }, (_, i) => `p-${i}`) },
      { assignees: Array.from({ length: 33 }, (_, i) => `user:u-${i}`) },
    ])
      expect(viewSchema.safeParse({ ...view, ...fields }).success).toBe(false);
  });
});
