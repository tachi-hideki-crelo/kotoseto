import {
  categoriesInProject,
  categoriesOf,
  categoryFieldsSchema,
  categoryFilter,
  categoryNameKey,
  DEFAULT_LAYOUT,
  filterTasks,
  NO_CATEGORY,
  newCategoryLook,
  PROJECT_COLORS,
  STARTER_EMOJIS,
  type Task,
  type TaskCategory,
  taskCategoryIdsSchema,
  taskDraftFields,
  togglePickedCategory,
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

describe("names typed with an invisible character inside", () => {
  it("are the same as without it, also where it splits a letter", () => {
    expect(categoryNameKey("カ\u200B\u3099")).toBe(categoryNameKey("ガ"));
  });
});

describe("the categories picked for a task", () => {
  it("come in the project's order, without the deleted ones", () => {
    expect(
      categoriesOf(["a-shop", "gone", "a-design"], categories).map(
        ({ id }) => id,
      ),
    ).toEqual(["a-design", "a-shop"]);
    expect(categoriesOf(undefined, categories)).toEqual([]);
    expect(categoriesOf(["a-shop"], undefined)).toEqual([]);
  });

  it("follow the task to another project by name, and say what is missing", () => {
    const picked = ["a-design", "a-shop"];
    const there = categoriesInProject(picked, categories, "b");
    expect(there.ids).toEqual(["b-design"]);
    expect(there.missing.map(({ name }) => name)).toEqual(["買い物"]);
    // Back again: nothing was lost on the way.
    expect(categoriesInProject(picked, categories, "a")).toEqual({
      ids: picked,
      missing: [],
      over: [],
    });
  });

  it("keep an ID newer than the list until something else needs its place", () => {
    const picked = ["new", "a-design"];
    expect(categoriesInProject(picked, categories, "a")).toEqual({
      ids: ["a-design", "new"],
      missing: [],
      over: [],
    });
    expect(togglePickedCategory(picked, "a-shop", categories, "a")).toEqual([
      "new",
      "a-design",
      "a-shop",
    ]);
    // Only as many as needed give way.
    const more = togglePickedCategory(
      ["new", "other", "a-design"],
      "a-shop",
      categories,
      "a",
    );
    expect(categoriesInProject(more, categories, "a").ids).toEqual([
      "a-design",
      "a-shop",
      "new",
    ]);
  });

  it("are chosen and taken out again, also those of the other project's name", () => {
    expect(togglePickedCategory([], "a-shop", categories, "a")).toEqual([
      "a-shop",
    ]);
    expect(togglePickedCategory(["a-shop"], "a-shop", categories, "a")).toEqual(
      [],
    );
    expect(
      togglePickedCategory(["a-design", "a-shop"], "b-design", categories, "b"),
    ).toEqual(["a-shop"]);
  });

  it("stop at three, also after going to another project and back", () => {
    const many = [
      ...["1", "2", "3", "4"].map((n) => category(`a${n}`, "a", `い${n}`)),
      ...["5", "6", "7"].map((n) => category(`b${n}`, "b", `い${n}`)),
    ];
    const three = ["a1", "a2", "a3"];
    expect(togglePickedCategory(three, "a4", many, "a")).toEqual(three);
    const picked = ["b5", "b6", "b7"].reduce(
      (value, id) => togglePickedCategory(value, id, many, "b"),
      three,
    );
    expect(categoriesInProject(picked, many, "b").ids).toEqual([
      "b5",
      "b6",
      "b7",
    ]);
    expect(categoriesInProject(picked, many, "a").ids).toEqual(three);
  });

  it("keep what was picked in this project over what is there by name", () => {
    const list = [
      ...["1", "2", "3"].map((n) => category(`a${n}`, "a", `い${n}`)),
      ...["1", "2", "4", "5"].map((n) => category(`b${n}`, "b", `い${n}`)),
    ];
    // い1 by name, then い4 and い5 by hand; い2 is there by name as well.
    const picked = ["a1", "a2", "a3", "b4", "b5"];
    const there = categoriesInProject(picked, list, "b");
    expect(there.ids).toEqual(["b4", "b5", "b1"]);
    expect(there.over.map(({ id }) => id)).toEqual(["b2"]);
    expect(there.missing.map(({ id }) => id)).toEqual(["a3"]);
    // Taking one out does not put the left-over one on by itself.
    const after = togglePickedCategory(picked, "b4", list, "b");
    expect(categoriesInProject(after, list, "b")).toMatchObject({
      ids: ["b5", "b1"],
      over: [],
    });
  });
});

describe("the look of a new category", () => {
  it("is one the project does not use yet", () => {
    expect(newCategoryLook([])).toEqual({
      emoji: STARTER_EMOJIS[0],
      color: PROJECT_COLORS[0],
    });
    expect(
      newCategoryLook([
        { emoji: STARTER_EMOJIS[0], color: PROJECT_COLORS[0] },
        { emoji: STARTER_EMOJIS[2], color: PROJECT_COLORS[1] },
      ]),
    ).toEqual({ emoji: STARTER_EMOJIS[1], color: PROJECT_COLORS[2] });
    // All colors in use: the one used least.
    const look = newCategoryLook(
      [...PROJECT_COLORS, PROJECT_COLORS[0]].map((color) => ({
        emoji: "🛒",
        color,
      })),
    );
    expect(look.color).toBe(PROJECT_COLORS[1]);
  });
});
