import {
  categoryFieldsSchema,
  categoryFilter,
  categoryNameKey,
  DEFAULT_LAYOUT,
  filterTasks,
  NO_CATEGORY,
  type Task,
  type TaskCategory,
  taskCategoryIdsSchema,
  taskDraftFields,
  viewSchema,
} from "@taskroom/shared";
import { describe, expect, it } from "vitest";

const category = (id: string, projectId: string, name: string) =>
  ({
    id,
    projectId,
    name,
    emoji: "🎨",
    color: "#62866b",
    position: 0,
    version: 1,
  }) satisfies TaskCategory;
const categories = [
  category("a-design", "a", "デザイン"),
  category("a-shop", "a", "買い物"),
  category("b-design", "b", "ﾃﾞｻﾞｲﾝ"),
  category("b-call", "b", "連絡"),
];

describe("category names", () => {
  const parse = (name: string) =>
    categoryFieldsSchema.safeParse({ name, emoji: "🛒", color: "#62866b" });

  it("trims, and takes 1 to 20 characters", () => {
    expect(parse("  買い物 ").data?.name).toBe("買い物");
    for (const character of ["あ", "𠮷", "🛒"]) {
      expect(parse(character.repeat(20)).success, character).toBe(true);
      expect(parse(character.repeat(21)).success, character).toBe(false);
    }
    for (const name of ["", "   "])
      expect(parse(name).success, JSON.stringify(name)).toBe(false);
  });

  it("refuses what cannot be seen or would break a line", () => {
    for (const name of [
      ...["\u200B", "\u3000", "\u3164", "\uFFA0", "\u2800", "\uFE0F"],
      ...["a\nb", "a\u0000", "a\u202Eb"],
    ])
      expect(parse(name).success, JSON.stringify(name)).toBe(false);
  });

  it("takes only listed emojis and colors", () => {
    const fields = { name: "買い物", emoji: "🛒", color: "#62866b" };
    expect(categoryFieldsSchema.safeParse(fields).success).toBe(true);
    for (const change of [
      { emoji: "<b>" },
      { emoji: null },
      { color: "#ffffff" },
      { color: "red;" },
    ])
      expect(
        categoryFieldsSchema.safeParse({ ...fields, ...change }).success,
      ).toBe(false);
  });

  it("compares names as they read", () => {
    const key = categoryNameKey("Web デザイン");
    for (const name of ["ＷＥＢ デザイン", "web ﾃﾞｻﾞｲﾝ", " Web\u200B デザイン "])
      expect(categoryNameKey(name), name).toBe(key);
    for (const mark of ["\uFE0F", "\u3164", "\u00AD", "\u{E0041}"])
      expect(categoryNameKey(`Web${mark}  デザイン`)).toBe(key);
    expect(categoryNameKey("Webデザイン")).not.toBe(key);
  });

  it("allows three different categories on a task", () => {
    expect(taskCategoryIdsSchema.safeParse(["a", "b", "c"]).success).toBe(true);
    expect(taskCategoryIdsSchema.safeParse(["a", "a"]).success).toBe(false);
    expect(taskCategoryIdsSchema.safeParse(["a", "b", "c", "d"]).success).toBe(
      false,
    );
  });
});

describe("filtering by category", () => {
  const ids = (selected: string[]) => {
    const filter = categoryFilter(selected, categories);
    return filter && { none: filter.none, ids: [...filter.ids].sort() };
  };

  it("takes the same name in every project, and ignores unknown IDs", () => {
    expect(ids(["a-design"])).toEqual({
      none: false,
      ids: ["a-design", "b-design"],
    });
    expect(ids(["gone", "a-shop"])).toEqual({ none: false, ids: ["a-shop"] });
    expect(ids([NO_CATEGORY])).toEqual({ none: true, ids: [] });
    expect(ids([NO_CATEGORY, "gone"])).toEqual({ none: true, ids: [] });
    // Nothing known is left: the same as no filter.
    expect(ids(["gone"])).toBeNull();
    expect(ids([])).toBeNull();
  });

  it("shows the tasks with any of the chosen ones", () => {
    const task = (id: string, categoryIds?: string[]) =>
      ({ id, title: id, categoryIds }) as unknown as Task;
    const tasks = [
      task("1", ["a-design", "a-shop"]),
      task("2", ["b-design"]),
      task("3", ["b-call"]),
      task("4", []),
      // From an older cache.
      task("5"),
    ];
    const shown = (categoryIds: string[] | undefined) =>
      filterTasks(
        tasks,
        { ...DEFAULT_LAYOUT.views[0], categoryIds },
        "me",
        new Date(),
        categories,
      ).map((item) => item.id);
    expect(shown(undefined)).toEqual(["1", "2", "3", "4", "5"]);
    expect(shown(["a-design"])).toEqual(["1", "2"]);
    expect(shown(["a-shop", "b-call"])).toEqual(["1", "3"]);
    expect(shown([NO_CATEGORY, "b-call"])).toEqual(["3", "4", "5"]);
    expect(shown(["gone"])).toHaveLength(5);
  });

  it("is saved with a view, up to 200 IDs", () => {
    const view = { id: "v", title: "v", type: "list", width: 1 };
    const save = (length: number) =>
      viewSchema.safeParse({
        ...view,
        categoryIds: Array.from({ length }, (_, i) => `c${i}`),
      });
    expect(save(200).data?.categoryIds).toHaveLength(200);
    expect(save(201).success).toBe(false);
    expect(viewSchema.parse(view)).not.toHaveProperty("categoryIds");
  });
});

it("keeps a form's categories in its draft, and leaves them out when it has none to say", () => {
  const form = {
    title: "",
    description: "",
    status: "todo" as const,
    priority: "none" as const,
    assigneeId: null,
    startDate: "",
    startTime: "",
    dueDate: "",
    dueTime: "",
    recurrence: null,
  };
  expect(taskDraftFields({ ...form, categoryIds: [] }).categoryIds).toEqual([]);
  expect(taskDraftFields(form)).not.toHaveProperty("categoryIds");
});
