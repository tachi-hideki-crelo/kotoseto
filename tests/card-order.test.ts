import { describe, expect, it } from "vitest";
import { mergeCardOrder } from "../apps/web/src/lib/card-order";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  type Task,
  taskFieldsSchema,
  viewSchema,
} from "../packages/shared/src/index";

function task(id: string, dueDate: string, projectId = "project-web"): Task {
  return {
    ...taskFieldsSchema.parse({ title: id, dueDate }),
    id,
    projectId,
    sourceMessageId: null,
    version: 1,
    createdAt: "2026-10-11T00:00:00Z",
    updatedAt: "2026-10-11T00:00:00Z",
    completedAt: null,
  };
}
describe("personal card ordering", () => {
  it("keeps hidden task positions while moving visible cards and accepting new tasks", () => {
    expect(
      mergeCardOrder(["a", "hidden", "b", "a"], ["b", "a", "new"]),
    ).toEqual(["b", "hidden", "a", "new"]);
    expect(mergeCardOrder([], ["b", "a"])).toEqual(["b", "a"]);
    const previous = Array.from({ length: 2000 }, (_, i) => `hidden-${i}`);
    const merged = mergeCardOrder(previous, ["b", "a"]);
    expect(merged).toHaveLength(2000);
    expect(merged.slice(-2)).toEqual(["b", "a"]);
    expect(new Set(merged).size).toBe(2000);
  });
  it("sorts eligible cards only, retains the existing fallback for new tasks and other views", () => {
    const tasks = [
      task("a", "2026-10-11"),
      task("b", "2026-10-12"),
      task("new-later", "2026-10-15"),
      task("new-earlier", "2026-10-14"),
      task("secret", "2026-10-10", "project-private"),
    ];
    const view = viewSchema.parse({
      ...DEFAULT_LAYOUT.views[0],
      type: "cards",
      projectIds: ["project-web"],
      taskOrder: ["secret", "b", "a"],
    });
    expect(filterTasks(tasks, view, "demo-owner").map((t) => t.id)).toEqual([
      "b",
      "a",
      "new-earlier",
      "new-later",
    ]);
    expect(
      filterTasks(tasks, { ...view, type: "list" }, "demo-owner").map(
        (t) => t.id,
      ),
    ).toEqual(["a", "b", "new-earlier", "new-later"]);
    expect(
      filterTasks(tasks, { ...view, taskOrder: [] }, "demo-owner").map(
        (t) => t.id,
      ),
    ).toEqual(["a", "b", "new-earlier", "new-later"]);
  });
  it("rejects duplicates, invalid IDs and unbounded saved orders", () => {
    for (const taskOrder of [
      ["a", "a"],
      [""],
      Array.from({ length: 2001 }, (_, i) => `task-${i}`),
    ])
      expect(
        viewSchema.safeParse({ ...DEFAULT_LAYOUT.views[0], taskOrder }).success,
      ).toBe(false);
    expect(viewSchema.safeParse(DEFAULT_LAYOUT.views[0]).success).toBe(true);
  });
});
